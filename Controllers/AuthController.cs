using ERPES.ControlTower.Core.DTOs;
using ERPES.ControlTower.Core.Entities;
using ERPES.ControlTower.Infrastructure.Data;
using ERPES.ControlTower.Infrastructure.Security;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;

namespace ERPES.ControlTower.Controllers;

[ApiController]
[Route("api/v1/auth")]
public class AuthController : ControllerBase
{
    private const string InvalidCredentials = "E-posta veya parola hatalı.";
    private const string EmailTaken = "Bu e-posta adresiyle zaten bir hesap var.";

    private readonly ApplicationDbContext _dbContext;
    private readonly IPasswordHasher<AppUser> _hasher;

    private readonly HubSessionRegistry _hubSessions;
    private readonly IConfiguration _configuration;

    public AuthController(
        ApplicationDbContext dbContext,
        IPasswordHasher<AppUser> hasher,
        HubSessionRegistry hubSessions,
        IConfiguration configuration)
    {
        _dbContext = dbContext;
        _hasher = hasher;
        _hubSessions = hubSessions;
        _configuration = configuration;
    }

    [AllowAnonymous]
    [EnableRateLimiting(SecuritySetup.AuthRateLimit)]
    [HttpPost("register")]
    public async Task<IActionResult> Register([FromBody] RegisterDto dto)
    {
        var email = AppUser.NormalizeEmail(dto.Email);
        if (await _dbContext.AppUsers.AnyAsync(u => u.Email == email))
            return Conflict(new { error = EmailTaken });

        // Self-registration never grants more than Viewer; an administrator raises the role.
        var user = new AppUser { Email = email, FullName = dto.FullName.Trim(), Role = UserRoles.Viewer };
        user.PasswordHash = _hasher.HashPassword(user, dto.Password);
        _dbContext.AppUsers.Add(user);

        try
        {
            await _dbContext.SaveChangesAsync();
        }
        catch (DbUpdateException)
        {
            // Unique index: a parallel request registered the same address first.
            return Conflict(new { error = EmailTaken });
        }

        await SignInAsync(user);
        return Ok(UserDto.From(user));
    }

    [AllowAnonymous]
    [EnableRateLimiting(SecuritySetup.AuthRateLimit)]
    [HttpPost("login")]
    public async Task<IActionResult> Login([FromBody] LoginDto dto)
    {
        var email = AppUser.NormalizeEmail(dto.Email);
        var user = await _dbContext.AppUsers.FirstOrDefaultAsync(u => u.Email == email);
        if (user == null)
        {
            // Spend the same hashing time so the response does not reveal whether the account exists.
            _hasher.HashPassword(new AppUser(), dto.Password);
            return Unauthorized(new { error = InvalidCredentials });
        }

        var result = _hasher.VerifyHashedPassword(user, user.PasswordHash, dto.Password);
        if (result == PasswordVerificationResult.Failed)
            return Unauthorized(new { error = InvalidCredentials });

        if (result == PasswordVerificationResult.SuccessRehashNeeded)
        {
            user.PasswordHash = _hasher.HashPassword(user, dto.Password);
            await _dbContext.SaveChangesAsync();
        }

        await SignInAsync(user);
        return Ok(UserDto.From(user));
    }

    // Not rate limited: there is no secret to guess and nothing is stored, and a whole hall of
    // visitors can share one address.
    [AllowAnonymous]
    [HttpPost("guest")]
    public async Task<IActionResult> Guest()
    {
        if (!SecuritySetup.GuestAccessEnabled(_configuration))
            return NotFound(new { error = "Misafir girişi kapalı." });

        await HttpContext.SignInAsync(
            CookieAuthenticationDefaults.AuthenticationScheme, SecuritySetup.CreateGuestPrincipal());
        return Ok(UserDto.Guest());
    }

    [AllowAnonymous]
    [HttpPost("logout")]
    public async Task<IActionResult> Logout()
    {
        await HttpContext.SignOutAsync(CookieAuthenticationDefaults.AuthenticationScheme);
        return NoContent();
    }

    [HttpGet("me")]
    public async Task<IActionResult> Me()
    {
        if (User.IsGuest()) return Ok(UserDto.Guest());

        var user = await CurrentUserAsync();
        return user == null ? Unauthorized() : Ok(UserDto.From(user));
    }

    [EnableRateLimiting(SecuritySetup.AuthRateLimit)]
    [HttpPost("password")]
    public async Task<IActionResult> ChangePassword([FromBody] ChangePasswordDto dto)
    {
        if (User.IsGuest()) return StatusCode(StatusCodes.Status403Forbidden, new { error = "Misafir oturumunda parola yoktur." });

        var user = await CurrentUserAsync();
        if (user == null) return Unauthorized();

        if (_hasher.VerifyHashedPassword(user, user.PasswordHash, dto.CurrentPassword) == PasswordVerificationResult.Failed)
            return BadRequest(new { error = "Mevcut parola hatalı." });

        user.PasswordHash = _hasher.HashPassword(user, dto.NewPassword);
        user.SecurityStamp = AppUser.NewStamp(); // ends every other session
        await _dbContext.SaveChangesAsync();
        _hubSessions.Disconnect(user.Id);
        await SignInAsync(user);
        return NoContent();
    }

    private async Task<AppUser?> CurrentUserAsync()
    {
        var id = User.GetUserId();
        return id.HasValue ? await _dbContext.AppUsers.FindAsync(id.Value) : null;
    }

    private Task SignInAsync(AppUser user) => HttpContext.SignInAsync(
        CookieAuthenticationDefaults.AuthenticationScheme, SecuritySetup.CreatePrincipal(user));
}
