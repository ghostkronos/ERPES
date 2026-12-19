using ERPES.ControlTower.Core.DTOs;
using ERPES.ControlTower.Core.Entities;
using ERPES.ControlTower.Hubs;
using ERPES.ControlTower.Infrastructure.Channels;
using ERPES.ControlTower.Infrastructure.Data;
using ERPES.ControlTower.Infrastructure.Security;
using ERPES.ControlTower.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.SignalR;
using Microsoft.EntityFrameworkCore;

namespace ERPES.ControlTower.Controllers;

/// <summary>The shared demo clock: pace, forward jumps and the way back to today.</summary>
[ApiController]
[Route("api/v1/simulation")]
public class SimulationController : ControllerBase
{
    private const int MaxAdvanceMinutes = 60 * 24 * 60;

    private readonly ApplicationDbContext _dbContext;
    private readonly SimClock _clock;
    private readonly IngestionChannel _ingestionChannel;
    private readonly IHubContext<TelemetryHub> _hubContext;

    public SimulationController(ApplicationDbContext dbContext, SimClock clock,
        IngestionChannel ingestionChannel, IHubContext<TelemetryHub> hubContext)
    {
        _dbContext = dbContext;
        _clock = clock;
        _ingestionChannel = ingestionChannel;
        _hubContext = hubContext;
    }

    /// <summary>Returns the current demo clock reading.</summary>
    [HttpGet("clock")]
    public ActionResult<ClockDto> GetClock() => Ok(ClockDto.From(_clock.Current));

    /// <summary>Changes speed, jumps forward or returns to today; serialized by the mutation lock.</summary>
    [HttpPut("clock")]
    [Authorize(Policy = Policies.Administer)]
    public Task<IActionResult> ChangeClock([FromBody] ClockChangeDto dto) =>
        _ingestionChannel.RunExclusiveAsync(() => ApplyChangeAsync(dto));

    // Validates the request, applies it in one transaction, then publishes and broadcasts.
    private async Task<IActionResult> ApplyChangeAsync(ClockChangeDto dto)
    {
        if (dto.Speed is int requested && !SimClock.Speeds.Contains(requested))
            return BadRequest(new { error = "Geçersiz hız değeri." });
        if (dto.AdvanceMinutes is < 1 or > MaxAdvanceMinutes)
            return BadRequest(new { error = "İleri sarma 1 dakika ile 60 gün arasında olmalıdır." });
        // Combined moves would shift travelling orders without moving the clock to match.
        if ((dto.JumpTo is null ? 0 : 1) + (dto.AdvanceMinutes is null ? 0 : 1) + (dto.ResetToNow ? 1 : 0) > 1)
            return BadRequest(new { error = "Tek seferde yalnızca bir zaman değişikliği yapılabilir." });

        // Compute the target demo time for the requested move.
        var realNow = DateTime.UtcNow;
        var simNow = _clock.Current.At(realNow);
        var target = simNow;

        // Nothing would change: no audit entry, no broadcast.
        var current = _clock.Current;
        if (dto.JumpTo is null && dto.AdvanceMinutes is null && !dto.ResetToNow
            && (dto.Speed is null || dto.Speed == current.Speed)
            && (dto.AutoEvents is null || dto.AutoEvents == current.AutoEvents))
            return Ok(ClockDto.From(current));

        if (dto.JumpTo is DateTime jumpTo)
        {
            // A time without offset is read as UTC.
            target = jumpTo.Kind == DateTimeKind.Unspecified
                ? DateTime.SpecifyKind(jumpTo, DateTimeKind.Utc)
                : jumpTo.ToUniversalTime();
            if (target <= simNow)
                return BadRequest(new { error = "Geçmiş bir tarihe gidilemez." });
            if (target > simNow.AddMinutes(MaxAdvanceMinutes))
                return BadRequest(new { error = "Yalnızca en fazla 60 gün ileriye gidilebilir." });
        }
        else if (dto.AdvanceMinutes is int minutes)
        {
            target = simNow.AddMinutes(minutes);
        }
        else if (dto.ResetToNow)
        {
            target = realNow;
        }
        var next = new ClockReading(realNow, target, dto.Speed ?? _clock.Current.Speed,
            dto.AutoEvents ?? _clock.Current.AutoEvents);

        // Persist the new clock and audit entry atomically; the in-memory clock changes only after commit.
        await using var transaction = await _dbContext.Database.BeginTransactionAsync();
        if (dto.ResetToNow) await SimClock.ShiftTravellingOrdersAsync(_dbContext, realNow - simNow);

        var row = await _dbContext.SimulationStates.OrderBy(s => s.Id).FirstAsync();
        row.AnchorRealUtc = next.AnchorRealUtc;
        row.AnchorSimUtc = next.AnchorSimUtc;
        row.Speed = next.Speed;
        row.AutoEvents = next.AutoEvents;
        var events = dto.AutoEvents is null ? "" : $" Otomatik olaylar {(next.AutoEvents ? "açık" : "kapalı")}.";
        _dbContext.AuditEntries.Add(AuditEntry.By(User.GetActor(), AuditActions.ClockChanged,
            (dto.ResetToNow ? $"Demo saati bugüne döndürüldü (hız {next.Speed}×)."
                : $"Demo saati: {next.AnchorSimUtc:dd.MM.yyyy HH:mm} UTC, hız {next.Speed}×.") + events));
        await _dbContext.SaveChangesAsync();
        await transaction.CommitAsync();

        // Publish after commit, then notify all connected dashboards.
        _clock.Publish(next);
        var result = ClockDto.From(next);
        await _hubContext.Clients.All.SendAsync("ReceiveClockUpdate", result);
        return Ok(result);
    }
}
