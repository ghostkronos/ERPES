using System.Text.Json.Serialization;
using ERPES.ControlTower.Core.Entities;
using ERPES.ControlTower.Hubs;
using ERPES.ControlTower.Infrastructure.Channels;
using ERPES.ControlTower.Infrastructure.Data;
using ERPES.ControlTower.Infrastructure.Security;
using ERPES.ControlTower.Services;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Npgsql;

var builder = WebApplication.CreateBuilder(args);

// Every request body here is a small JSON object. Bodies are read before authorization runs inside the
// action, so the server default (about 30 MB) would let anonymous callers exhaust the memory.
builder.WebHost.ConfigureKestrel(options => options.Limits.MaxRequestBodySize = 64 * 1024);

// 1. Controllers & JSON Serialization
// Cycle-safe JSON and a uniform { error } body for model validation failures.
builder.Services.AddControllers()
    .AddJsonOptions(options =>
    {
        options.JsonSerializerOptions.ReferenceHandler = ReferenceHandler.IgnoreCycles;
        options.JsonSerializerOptions.DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull;
    })
    .ConfigureApiBehaviorOptions(options =>
    {
        // Same { error } shape the dashboard already understands.
        // Our attribute messages are Turkish; framework and JSON parser text (English) is replaced, never echoed.
        options.InvalidModelStateResponseFactory = context =>
        {
            const string generic = "İstek geçersiz: alanları kontrol edin.";
            static bool IsOurs(Microsoft.AspNetCore.Mvc.ModelBinding.ModelError e) =>
                e.Exception == null && !string.IsNullOrWhiteSpace(e.ErrorMessage) &&
                !new[] { "The ", "A ", "An ", "Unexpected", "Invalid", "Failed", "Error", "JSON", "Could not", "Cannot", "Input", "Required" }
                    .Any(p => e.ErrorMessage.StartsWith(p, StringComparison.Ordinal));
            var errors = context.ModelState.Values.SelectMany(v => v.Errors).ToList();
            var ours = errors.Where(IsOurs).Select(e => e.ErrorMessage).Distinct().ToList();
            return new Microsoft.AspNetCore.Mvc.BadRequestObjectResult(new
            {
                error = ours.Count > 0 && ours.Count == errors.Select(e => e.ErrorMessage).Distinct().Count()
                    ? string.Join(" ", ours)
                    : generic
            });
        };
    });

// 2. EF Core Code-First DbContext (PostgreSQL / Supabase compatible + SQLite zero-config fallback)
// PostgreSQL only when the Supabase connection string has Host=; otherwise SQLite.
var supabaseConn = builder.Configuration.GetConnectionString("SupabaseConnection");
var defaultConn = builder.Configuration.GetConnectionString("DefaultConnection") ?? "Data Source=controltower.db";

bool usePostgres = !string.IsNullOrWhiteSpace(supabaseConn) && supabaseConn.Contains("Host=", StringComparison.OrdinalIgnoreCase);
if (usePostgres)
{
    // Supabase's session pooler rejects connections above its pool size (usually 15). Extra requests must
    // wait here instead; 7 also leaves room for the old and new instance during a deploy.
    var pool = new NpgsqlConnectionStringBuilder(supabaseConn);
    pool.MaxPoolSize = Math.Min(pool.MaxPoolSize, Math.Max(1, builder.Configuration.GetValue("Database:MaxPoolSize", 7)));
    pool.MinPoolSize = Math.Min(pool.MinPoolSize, pool.MaxPoolSize);
    supabaseConn = pool.ConnectionString;
}

builder.Services.AddSingleton<SnapshotCache>();
builder.Services.AddSingleton<SnapshotInvalidator>();
builder.Services.AddSingleton<DatabaseProbe>();
builder.Services.AddDbContext<ApplicationDbContext>((services, options) =>
{
    options.AddInterceptors(services.GetRequiredService<SnapshotInvalidator>());
    if (usePostgres)
    {
        options.UseNpgsql(supabaseConn);
    }
    else
    {
        options.UseSqlite(defaultConn);
    }
});

// 3. System.Threading.Channels Decoupled Ingestion Pipeline
// One bounded channel instance shared as writer/reader through DI.
var ingestionChannel = new IngestionChannel(capacity: 5000);
builder.Services.AddSingleton(ingestionChannel);
builder.Services.AddSingleton(ingestionChannel.Writer);
builder.Services.AddSingleton(ingestionChannel.Reader);

// 4. SignalR Real-Time Broadcast Engine (match controller cycle-safe JSON serializer settings)
builder.Services.AddSignalR()
    .AddJsonProtocol(options =>
    {
        options.PayloadSerializerOptions.ReferenceHandler = ReferenceHandler.IgnoreCycles;
        options.PayloadSerializerOptions.DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull;
    });

// 5. Domain Services & Background Queue Consumer
builder.Services.AddHttpClient(LiveCargoFeed.ClientName, client =>
{
    client.Timeout = TimeSpan.FromSeconds(5);
    client.DefaultRequestHeaders.UserAgent.ParseAdd("ERPES-ControlTower/1.0");
});
builder.Services.AddSingleton<LiveCargoFeed>();
// The User-Agent carries the configured contact, so the feed sets it per request.
builder.Services.AddHttpClient(LiveVesselFeed.ClientName, client => client.Timeout = TimeSpan.FromSeconds(5));
builder.Services.AddSingleton<LiveVesselFeed>();
builder.Services.AddSingleton<SimClock>();
builder.Services.AddScoped<LogisticsRadarService>();
builder.Services.AddScoped<IPrescriptiveDecisionEngine, PrescriptiveDecisionEngine>();
builder.Services.AddHostedService<BackgroundQueueService>();
builder.Services.AddHostedService<ArrivalService>();
builder.Services.AddHostedService<RandomEventService>();

// 6. Cookie authentication, roles, login rate limit (same-origin app: no CORS)
builder.Services.AddErpesSecurity(builder.Configuration);

// Build the pipeline: seed data first, then middleware, then endpoints.
var app = builder.Build();

// Auto-initialize & seed database
// Scoped work at startup: schema/seed, demo clock, KPI refresh, owner admin account.
using (var scope = app.Services.CreateScope())
{
    var dbContext = scope.ServiceProvider.GetRequiredService<ApplicationDbContext>();
    DbInitializer.Initialize(dbContext);
    await app.Services.GetRequiredService<SimClock>().LoadAsync(dbContext);
    // Upgraded databases may still hold KPI values written by older code.
    await KpiCalculator.SaveWithKpisAsync(dbContext);
    AdminBootstrapper.EnsureAdmin(
        dbContext,
        scope.ServiceProvider.GetRequiredService<IPasswordHasher<AppUser>>(),
        app.Configuration,
        app.Logger);
}

// Honor X-Forwarded-* only behind a trusted proxy (e.g. Render).
if (SecuritySetup.TrustsProxy(app.Configuration))
{
    app.UseForwardedHeaders();
}
app.UseSecurityHeaders();
app.UseAuthentication();

// The dashboard page itself is only served to signed-in users; "/" serves the public landing page.
app.Use(async (context, next) =>
{
    // Extra leading slashes still resolve to the same static file.
    var path = context.Request.Path.Value?.TrimStart('/', '\\') ?? string.Empty;
    bool isDashboard = string.Equals(path, "index.html", StringComparison.OrdinalIgnoreCase);
    if (isDashboard)
    {
        // Never serve a cached dashboard after sign-out or an update.
        context.Response.Headers.CacheControl = "no-store";
        if (context.User.Identity?.IsAuthenticated != true)
        {
            context.Response.Redirect("/login.html");
            return;
        }
    }

    await next(context);
});

// Serve landing.html at "/" instead of index.html.
var defaultFiles = new DefaultFilesOptions();
defaultFiles.DefaultFileNames.Clear();
defaultFiles.DefaultFileNames.Add("landing.html");
app.UseDefaultFiles(defaultFiles);
// Order matters: routing, rate limiter, CSRF header check, then authorization.
app.UseStaticFiles();
app.UseRouting();
app.UseRateLimiter();
app.UseCsrfHeaderCheck();
app.UseAuthorization();

// Endpoints: REST controllers and both SignalR hub paths.
app.MapControllers();
app.MapHub<TelemetryHub>("/hubs/telemetry");
app.MapHub<TelemetryHub>("/hubs/control-tower");

// Anonymous probe for the hosting platform. Always 200 while the app runs: restarting it would not cure
// a busy database, only disconnect every viewer.
app.MapGet("/healthz", async (DatabaseProbe probe) =>
        Results.Ok(new { status = "ok", database = await probe.IsReachableAsync() ? "ok" : "unreachable" }))
    .AllowAnonymous();

// Keep-alive for external uptime monitors: no database, no auth, no rate limit, tiny body.
// HEAD is allowed because many monitors default to it (a MapGet-only endpoint does not match HEAD).
app.MapMethods("/ping", ["GET", "HEAD"], (HttpContext context) =>
    {
        context.Response.Headers.CacheControl = "no-store";
        return Results.Text("ok");
    })
    .AllowAnonymous();

app.Run();
