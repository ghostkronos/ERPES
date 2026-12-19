using System.Threading.Channels;
using ERPES.ControlTower.Core.DTOs;
using ERPES.ControlTower.Infrastructure.Data;
using ERPES.ControlTower.Infrastructure.Security;
using Microsoft.AspNetCore.Authorization;
using ERPES.ControlTower.Services;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace ERPES.ControlTower.Controllers;

/// <summary>Dashboard state, radar, decisions on proposals and scenario simulation.</summary>
[ApiController]
[Route("api/v1/operations")]
public class OperationsController : ControllerBase
{
    private readonly IPrescriptiveDecisionEngine _decisionEngine;
    private readonly LogisticsRadarService _radarService;
    private readonly ChannelWriter<TelemetryDto> _channel;
    private readonly ILogger<OperationsController> _logger;
    private readonly SimClock _clock;
    private readonly ApplicationDbContext _dbContext;
    private readonly SnapshotCache _snapshots;
    private readonly IServiceScopeFactory _scopeFactory;

    public OperationsController(
        IPrescriptiveDecisionEngine decisionEngine,
        LogisticsRadarService radarService,
        ChannelWriter<TelemetryDto> channel,
        ILogger<OperationsController> logger,
        SimClock clock,
        ApplicationDbContext dbContext,
        SnapshotCache snapshots,
        IServiceScopeFactory scopeFactory)
    {
        _snapshots = snapshots;
        _scopeFactory = scopeFactory;
        _dbContext = dbContext;
        _clock = clock;
        _decisionEngine = decisionEngine;
        _radarService = radarService;
        _channel = channel;
        _logger = logger;
    }

    /// <summary>Returns the full dashboard state.</summary>
    [HttpGet("state")]
    public async Task<ActionResult<DashboardStateDto>> GetState()
    {
        var state = await _snapshots.GetAsync("state", null, async () =>
        {
            using var scope = _scopeFactory.CreateScope();
            return await scope.ServiceProvider.GetRequiredService<IPrescriptiveDecisionEngine>().GetDashboardStateAsync();
        });
        return Ok(state);
    }

    /// <summary>Returns the logistics radar snapshot (fleet and live feeds).</summary>
    [HttpGet("radar")]
    public async Task<ActionResult<LogisticsRadarDto>> GetLiveRadar()
    {
        // Every open dashboard asks for this at once after a broadcast; the service opens its own scope.
        var radar = await _snapshots.GetAsync("radar", _clock.Current, _radarService.GetLiveRadarSnapshotAsync);
        return Ok(radar);
    }

    /// <summary>Approves a proposed material or staff transfer order.</summary>
    [HttpPost("approve-action")]
    [Authorize(Policy = Policies.Operate)]
    public async Task<IActionResult> ApproveAction([FromBody] ActionApprovalDto dto)
    {
        // The approver comes from the session; a client-supplied name is never trusted.
        var approver = User.GetActor();
        _logger.LogInformation("Prescriptive action approved: Type={Type}, OrderId={OrderId}, UserId={UserId}",
            dto.ActionType, dto.OrderId, User.GetUserId());

        // Dispatch by order type; a null result means the order does not exist.
        if (dto.ActionType == "MaterialTransfer" && dto.OrderId.HasValue)
        {
            var result = await _decisionEngine.ApproveMaterialTransferAsync(dto.OrderId.Value, approver);
            if (result == null)
                return NotFound(new { error = "Malzeme transfer emri bulunamadı." });
            if (result.Status == "Proposed")
                return Conflict(new { error = "Donör tesiste kalan stok bu sevkiyatı karşılamıyor veya sevkiyat artık kârlı değil. Öneriyi reddedebilirsiniz." });
            return Ok(new { success = true, order = result });
        }
        else if (dto.ActionType == "WorkerTransfer" && dto.OrderId.HasValue)
        {
            var result = await _decisionEngine.ApproveWorkerTransferAsync(dto.OrderId.Value, approver);
            if (result == null)
                return NotFound(new { error = "Personel transfer emri bulunamadı." });
            return Ok(new { success = true, order = result });
        }

        return BadRequest(new { error = "Geçersiz işlem tipi veya eksik emir numarası." });
    }

    /// <summary>Rejects a proposed transfer order with an operator reason.</summary>
    [HttpPost("reject-action")]
    [Authorize(Policy = Policies.Operate)]
    public async Task<IActionResult> RejectAction([FromBody] ActionRejectionDto dto)
    {
        // Reason must be 3-300 characters without control characters.
        var reason = dto.Reason?.Trim() ?? string.Empty;
        if (reason.Length is < 3 or > 300 || reason.Any(c => char.IsControl(c) && c is not ('\n' or '\r' or '\t')))
            return BadRequest(new { error = "Red gerekçesi 3-300 karakter olmalı ve özel karakter içermemelidir." });

        string? status = null;
        if (dto.ActionType == "MaterialTransfer" && dto.OrderId.HasValue)
        {
            status = (await _decisionEngine.RejectMaterialTransferAsync(dto.OrderId.Value, reason, User.GetActor()))?.Status;
        }
        else if (dto.ActionType == "WorkerTransfer" && dto.OrderId.HasValue)
        {
            status = (await _decisionEngine.RejectWorkerTransferAsync(dto.OrderId.Value, reason, User.GetActor()))?.Status;
        }
        else
        {
            return BadRequest(new { error = "Geçersiz işlem tipi veya eksik emir numarası." });
        }

        // Map the engine result: missing, rejected, or already decided.
        return status switch
        {
            null => NotFound(new { error = "Transfer emri bulunamadı." }),
            "Rejected" => Ok(new { success = true }),
            _ => Conflict(new { error = "Bu emir artık onay beklemiyor." })
        };
    }

    /// <summary>Queues a sea-logistics disruption scenario.</summary>
    [HttpPost("simulate/rotterdam-crisis")]
    [Authorize(Policy = Policies.Administer)]
    public async Task<IActionResult> SimulateRotterdamCrisis() => await QueueScenarioAsync(
        await SupplyDisruptionAsync("MarineLogistics"), "Deniz lojistik krizi senaryosu başlatıldı.");

    /// <summary>Queues an air-cargo delay scenario.</summary>
    [HttpPost("simulate/air-cargo-delay")]
    [Authorize(Policy = Policies.Administer)]
    public async Task<IActionResult> SimulateAirCargoDelay() => await QueueScenarioAsync(
        await SupplyDisruptionAsync("AirCargo"), "Hava kargo rötar senaryosu başlatıldı.");

    /// <summary>Queues a plant staff-shortage scenario.</summary>
    [HttpPost("simulate/workforce-bottleneck")]
    [Authorize(Policy = Policies.Administer)]
    public async Task<IActionResult> SimulateWorkforceBottleneck() => await QueueScenarioAsync(
        EventCatalog.PlantEvent(await AnswerableShortagesAsync()), "Personel darboğazı senaryosu başlatıldı.");

    private async Task<List<ShortageOption>> AnswerableShortagesAsync() =>
        WorkforceSelection.AnswerableShortages(await Staffing.LoadAsync(_dbContext), _clock.Now);

    // Builds a supply disruption that avoids places already on hold.
    private async Task<TelemetryDto> SupplyDisruptionAsync(string sourceType)
    {
        var simNow = _clock.Now;
        var holds = await HoldSchedule.LoadAsync(_dbContext, simNow);
        var stock = await StockSelection.LoadAsync(_dbContext);
        return EventCatalog.SupplyDisruption(sourceType, simNow, holds, stock, await AnswerableShortagesAsync());
    }

    // Scenarios go through the ingestion channel like real telemetry (202 Accepted).
    private async Task<IActionResult> QueueScenarioAsync(TelemetryDto chosen, string message)
    {
        await _channel.WriteAsync(chosen, HttpContext.RequestAborted);
        return Accepted(new { message, scenarioTitle = chosen.Description, telemetry = chosen });
    }

    /// <summary>Queues one randomly chosen scenario.</summary>
    [HttpPost("simulate/random-crisis")]
    [Authorize(Policy = Policies.Administer)]
    public async Task<IActionResult> SimulateRandomCrisis()
    {
        int roll = Random.Shared.Next(3);
        if (roll == 0) return await SimulateRotterdamCrisis();
        if (roll == 1) return await SimulateAirCargoDelay();
        return await SimulateWorkforceBottleneck();
    }

    /// <summary>Restores plants, stock and staff to the seeded state (audit log is kept).</summary>
    [HttpPost("reset")]
    [Authorize(Policy = Policies.Administer)]
    public async Task<IActionResult> ResetSystem()
    {
        await _decisionEngine.ResetStateAsync(User.GetActor());
        return Ok(new { message = "Tüm tesisler, stoklar ve personel kadroları başlangıç durumuna sıfırlandı." });
    }
}
