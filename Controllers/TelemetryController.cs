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

    // Constant-time key comparison; placeholder keys never count.
    private bool HasValidApiKey(string? expected) =>
        !string.IsNullOrWhiteSpace(expected) &&
        // The example file's placeholder is public: it never counts as a key.
        !expected.StartsWith("YOUR_", StringComparison.Ordinal) &&
        CryptographicOperations.FixedTimeEquals(
            Encoding.UTF8.GetBytes(Request.Headers[SecuritySetup.ApiKeyHeader].ToString()),
            Encoding.UTF8.GetBytes(expected));
}
