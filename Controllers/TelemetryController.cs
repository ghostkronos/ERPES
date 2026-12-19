using System.Security.Cryptography;
using System.Text;
using System.Threading.Channels;
using ERPES.ControlTower.Core.DTOs;
using ERPES.ControlTower.Core.Entities;
using ERPES.ControlTower.Infrastructure.Data;
using ERPES.ControlTower.Infrastructure.Security;
using ERPES.ControlTower.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace ERPES.ControlTower.Controllers;

/// <summary>Telemetry ingest (queue only) and recent alert listing.</summary>
[ApiController]
[Route("api/v1/telemetry")]
public class TelemetryController : ControllerBase
{
    private readonly ApplicationDbContext _dbContext;
    private readonly ILogger<TelemetryController> _logger;

    public TelemetryController(
        ApplicationDbContext dbContext,
        ILogger<TelemetryController> logger)
    {
        _dbContext = dbContext;
        _logger = logger;
    }

    /// <summary>Machine clients send X-Api-Key (Telemetry:ApiKey); signed-in administrators may also post.</summary>
    [AllowAnonymous]
    [HttpPost("/api/v1/telemetry/ingest")]
    public async Task<IActionResult> IngestData(
        [FromBody] TelemetryDto payload,
        [FromServices] ChannelWriter<TelemetryDto> channel,
        [FromServices] IConfiguration configuration)
    {
        // Authorize: valid API key or admin session; otherwise 401/403.
        if (!HasValidApiKey(configuration["Telemetry:ApiKey"]) && !User.IsInRole(UserRoles.Admin))
        {
            return User.Identity?.IsAuthenticated == true
                ? StatusCode(StatusCodes.Status403Forbidden, new { error = "Bu işlem için yetkiniz yok." })
                : Unauthorized(new { error = "Geçerli bir API anahtarı gerekiyor." });
        }

        // Shape checks on the payload itself (no database work); control characters are stripped first.
        payload.SourceType = StripControl(payload.SourceType);
        payload.EventType = StripControl(payload.EventType);
        payload.TransportCode = StripControl(payload.TransportCode);
        payload.MaterialCode = StripControl(payload.MaterialCode);
        payload.LocationCode = StripControl(payload.LocationCode);
        payload.Description = StripControl(payload.Description);
        if (payload.SourceType.Length is 0 or > MaxCode || payload.EventType.Length is 0 or > MaxCode)
            return BadRequest(new { error = "Kaynak türü ve olay türü zorunludur (en fazla 60 karakter)." });
        if ((payload.TransportCode?.Length ?? 0) > MaxCode || (payload.MaterialCode?.Length ?? 0) > MaxCode
            || (payload.LocationCode?.Length ?? 0) > MaxCode)
            return BadRequest(new { error = "Kod alanları en fazla 60 karakter olabilir." });
        if ((payload.Description?.Length ?? 0) > MaxDescription)
            return BadRequest(new { error = "Açıklama en fazla 500 karakter olabilir." });
        var severity = Severities.FirstOrDefault(s =>
            string.Equals(s, payload.Severity?.Trim(), StringComparison.OrdinalIgnoreCase));
        if (severity == null)
            return BadRequest(new { error = "Önem derecesi geçersiz (Low, Medium, Warning, High, Critical)." });
        payload.Severity = severity;
        if (payload.DelayHours is < 0 or > 720)
            return BadRequest(new { error = "Gecikme süresi 0-720 saat olmalıdır." });

        // Validate hold location against the static catalog.
        if (payload.LocationCode != null && FleetCatalog.Location(payload.LocationCode) == null)
            return BadRequest(new { error = "Bilinmeyen konum kodu." });
        if (payload.LocationCode != null && !EventCatalog.HoldsSomeone(payload))
            return BadRequest(new { error = "Uçak arızası için bu havalimanını kullanan bir uçuş kodu gerekiyor." });

        // Request path only enqueues; the background consumer does the work.
        _logger.LogInformation("Telemetry payload queued: Source={Source}, Event={Event}",
            payload.SourceType, payload.EventType);

        await channel.WriteAsync(payload, HttpContext.RequestAborted);
        return Accepted(new IngestResultDto());
    }

    /// <summary>Returns the 20 latest alerts, optionally only unresolved ones.</summary>
    [HttpGet("alerts")]
    public async Task<ActionResult<List<ExternalTelemetryAlert>>> GetAlerts([FromQuery] bool? unresolvedOnly)
    {
        var query = _dbContext.ExternalTelemetryAlerts
            .Include(a => a.TargetPlant)
            .AsQueryable();

        if (unresolvedOnly == true)
        {
            query = query.Where(a => !a.IsResolved);
        }

        var alerts = await query.OrderByDescending(a => a.CreatedAt).Take(20).ToListAsync();
        return Ok(alerts);
    }

    private const int MaxCode = 60;
    private const int MaxDescription = 500;
    private static readonly string[] Severities = ["Low", "Medium", "Warning", "High", "Critical"];

    // Drops control characters (PostgreSQL rejects some) and trims; null stays null.
    [return: System.Diagnostics.CodeAnalysis.NotNullIfNotNull(nameof(value))]
    private static string? StripControl(string? value) =>
        value == null ? null : new string(value.Where(c => !char.IsControl(c)).ToArray()).Trim();

    // Constant-time key comparison; placeholder keys never count.
    private bool HasValidApiKey(string? expected) =>
        !string.IsNullOrWhiteSpace(expected) &&
        // The example file's placeholder is public: it never counts as a key.
        !expected.StartsWith("YOUR_", StringComparison.Ordinal) &&
        CryptographicOperations.FixedTimeEquals(
            Encoding.UTF8.GetBytes(Request.Headers[SecuritySetup.ApiKeyHeader].ToString()),
            Encoding.UTF8.GetBytes(expected));
}
