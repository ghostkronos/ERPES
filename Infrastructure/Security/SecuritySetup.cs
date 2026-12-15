using System.Globalization;
using System.Security.Claims;
using System.Threading.RateLimiting;
using ERPES.ControlTower.Core.DTOs;
using ERPES.ControlTower.Core.Entities;
using ERPES.ControlTower.Infrastructure.Data;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.AspNetCore.Identity;

namespace ERPES.ControlTower.Infrastructure.Security;

/// <summary>Authorization policy names.</summary>
public static class Policies
{
    /// <summary>Operators and admins: approve, dispatch, recall.</summary>
    public const string Operate = "Operate";

    /// <summary>Admins only: simulations, reset, user management.</summary>
    public const string Administer = "Administer";
}

/// <summary>Cookie auth, roles, rate limit, CSRF header check and claim helpers.</summary>
public static class SecuritySetup
{
    public const string AuthRateLimit = "auth";

    /// <summary>Header every state-changing browser request must carry (cross-site forms cannot set it).</summary>
    public const string CsrfHeader = "X-Requested-With";
    public const string CsrfHeaderValue = "erpes";
    public const string ApiKeyHeader = "X-Api-Key";

    private const string StampClaim = "erpes:stamp";
    private const string GuestClaim = "erpes:guest";

    /// <summary>Lets visitors open the dashboard read-only without an account (on by default).</summary>
    public static bool GuestAccessEnabled(IConfiguration configuration) =>
        configuration.GetValue("Auth:GuestAccess", true);

    public static IServiceCollection AddErpesSecurity(this IServiceCollection services, IConfiguration configuration)
    {
        // Password hashing and hub connection tracking.
        services.AddSingleton<IPasswordHasher<AppUser>, PasswordHasher<AppUser>>();
        services.AddSingleton<HubSessionRegistry>();

        // Applied only behind a trusted proxy (see TrustsProxy).
        services.Configure<ForwardedHeadersOptions>(options =>
        {
            options.ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto;
            options.KnownIPNetworks.Clear();
            options.KnownProxies.Clear();
        });

        // Cookie session: HttpOnly, SameSite=Strict, 8 h sliding.
        services.AddAuthentication(CookieAuthenticationDefaults.AuthenticationScheme)
            .AddCookie(options =>
            {
                options.Cookie.Name = "erpes.session";
                options.Cookie.HttpOnly = true;
                options.Cookie.SameSite = SameSiteMode.Strict;
                options.Cookie.SecurePolicy = CookieSecurePolicy.SameAsRequest;
                options.ExpireTimeSpan = TimeSpan.FromHours(8);
                options.SlidingExpiration = true;
                // API clients get status codes, never HTML redirects.
                options.Events.OnRedirectToLogin = context => WriteStatus(context.Response, 401);
                options.Events.OnRedirectToAccessDenied = context => WriteStatus(context.Response, 403);
                options.Events.OnValidatePrincipal = ValidateSessionAsync;
            });

        // Everything needs sign-in unless marked anonymous; role policies for state changes.
        services.AddAuthorizationBuilder()
            .SetFallbackPolicy(new AuthorizationPolicyBuilder().RequireAuthenticatedUser().Build())
            .AddPolicy(Policies.Operate, p => p.RequireRole(UserRoles.Operator, UserRoles.Admin))
            .AddPolicy(Policies.Administer, p => p.RequireRole(UserRoles.Admin));

        // Per-IP fixed-window limiter for login/register/password endpoints.
        var permitsPerMinute = configuration.GetValue("Auth:RateLimitPerMinute", 10);
        services.AddRateLimiter(options =>
        {
            options.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
            options.OnRejected = async (context, token) => await context.HttpContext.Response.WriteAsJsonAsync(
                new { error = "Çok fazla deneme yapıldı. Lütfen bir dakika sonra tekrar deneyin." }, token);
            options.AddPolicy(AuthRateLimit, http => RateLimitPartition.GetFixedWindowLimiter(
                http.Connection.RemoteIpAddress?.ToString() ?? "unknown",
                _ => new FixedWindowRateLimiterOptions
                {
                    PermitLimit = permitsPerMinute,
                    Window = TimeSpan.FromMinutes(1),
                    QueueLimit = 0
                }));
        });

        return services;
    }

    /// <summary>
    /// Render terminates TLS at its proxy, so the forwarded scheme and client address are needed there.
    /// A directly exposed instance must ignore them, or a client could pick its own rate-limit bucket.
    /// </summary>
    public static bool TrustsProxy(IConfiguration configuration) =>
        configuration.GetValue("Proxy:TrustForwardedHeaders", !string.IsNullOrEmpty(configuration["RENDER"]));

    /// <summary>Builds the cookie identity (id, name, role, security stamp) for an account.</summary>
    public static ClaimsPrincipal CreatePrincipal(AppUser user)
    {
        var identity = new ClaimsIdentity(
        [
            new Claim(ClaimTypes.NameIdentifier, user.Id.ToString(CultureInfo.InvariantCulture)),
            new Claim(ClaimTypes.Name, user.FullName),
            new Claim(ClaimTypes.Role, user.Role),
            new Claim(StampClaim, user.SecurityStamp)
        ], CookieAuthenticationDefaults.AuthenticationScheme);

        return new ClaimsPrincipal(identity);
    }

    /// <summary>A visitor session: the Viewer role and no account behind it, so no user id.</summary>
    public static ClaimsPrincipal CreateGuestPrincipal() => new(new ClaimsIdentity(
    [
        new Claim(ClaimTypes.Name, UserDto.GuestName),
        new Claim(ClaimTypes.Role, UserRoles.Viewer),
        new Claim(GuestClaim, "1")
    ], CookieAuthenticationDefaults.AuthenticationScheme));

    /// <summary>True for a visitor session.</summary>
    public static bool IsGuest(this ClaimsPrincipal principal) => principal.HasClaim(c => c.Type == GuestClaim);

    /// <summary>Account id from the claims, or null (guest).</summary>
    public static int? GetUserId(this ClaimsPrincipal principal) =>
        int.TryParse(principal.FindFirstValue(ClaimTypes.NameIdentifier), CultureInfo.InvariantCulture, out var id)
            ? id
            : null;

    /// <summary>Who performed an action, for audit entries.</summary>
    public static Actor GetActor(this ClaimsPrincipal principal) =>
        new(principal.GetUserId(), principal.Identity?.Name ?? string.Empty);

    /// <summary>
    /// Rejects state-changing /api requests without the CSRF header.
    /// Machine clients that authenticate with an API key carry no cookie and are exempt.
    /// </summary>
    public static IApplicationBuilder UseCsrfHeaderCheck(this IApplicationBuilder app) =>
        app.Use(async (context, next) =>
        {
            var request = context.Request;
            bool unsafeMethod = !(HttpMethods.IsGet(request.Method) || HttpMethods.IsHead(request.Method) ||
                                  HttpMethods.IsOptions(request.Method));

            if (unsafeMethod && request.Path.StartsWithSegments("/api") &&
                !request.Headers.ContainsKey(ApiKeyHeader) &&
                request.Headers[CsrfHeader] != CsrfHeaderValue)
            {
                context.Response.StatusCode = StatusCodes.Status400BadRequest;
                await context.Response.WriteAsJsonAsync(new { error = "İstek doğrulanamadı." });
                return;
            }

            await next(context);
        });

    // Runs per authenticated request so role changes and password changes apply immediately.
    private static async Task ValidateSessionAsync(CookieValidatePrincipalContext context)
    {
        // Guests are valid only while guest access is on.
        var principal = context.Principal;
        if (principal != null && principal.IsGuest())
        {
            if (!GuestAccessEnabled(context.HttpContext.RequestServices.GetRequiredService<IConfiguration>()))
            {
                context.RejectPrincipal();
                await context.HttpContext.SignOutAsync(CookieAuthenticationDefaults.AuthenticationScheme);
            }
            return;
        }

        // Accounts: reject sessions whose account is gone or whose stamp changed.
        var db = context.HttpContext.RequestServices.GetRequiredService<ApplicationDbContext>();
        var userId = principal?.GetUserId();
        var user = userId.HasValue ? await db.AppUsers.FindAsync(userId.Value) : null;

        if (principal == null || user == null || principal.FindFirstValue(StampClaim) != user.SecurityStamp)
        {
            context.RejectPrincipal();
            await context.HttpContext.SignOutAsync(CookieAuthenticationDefaults.AuthenticationScheme);
            return;
        }

        // Pick up a role change without requiring a new sign-in.
        if (!principal.IsInRole(user.Role))
        {
            context.ReplacePrincipal(CreatePrincipal(user));
            context.ShouldRenew = true;
        }
    }

    // Turkish JSON body for API 401/403 instead of a redirect.
    private static Task WriteStatus(HttpResponse response, int status)
    {
        response.StatusCode = status;
        var message = status == 401
            ? "Oturum açmanız gerekiyor."
            : "Bu işlem için yetkiniz yok.";
        return response.WriteAsJsonAsync(new { error = message });
    }
}
