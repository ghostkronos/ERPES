using ERPES.ControlTower.Core.DTOs;
using ERPES.ControlTower.Core.Entities;
using ERPES.ControlTower.Hubs;
using ERPES.ControlTower.Infrastructure.Channels;
using ERPES.ControlTower.Infrastructure.Data;
using ERPES.ControlTower.Infrastructure.Security;
using Microsoft.AspNetCore.Authorization;
using ERPES.ControlTower.Services;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.SignalR;
using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace ERPES.ControlTower.Controllers;

[ApiController]
[Route("api/v1/workforce")]
public class WorkforceController : ControllerBase
{
    private readonly ApplicationDbContext _dbContext;
    private readonly IPrescriptiveDecisionEngine _decisionEngine;
    private readonly IHubContext<TelemetryHub> _hubContext;
    private readonly IConfiguration _configuration;
    private readonly IWebHostEnvironment _env;
    private readonly ILogger<WorkforceController> _logger;
    private readonly IngestionChannel _ingestionChannel;
    private readonly SimClock _clock;

    public WorkforceController(
        ApplicationDbContext dbContext,
        IPrescriptiveDecisionEngine decisionEngine,
        IHubContext<TelemetryHub> hubContext,
        IConfiguration configuration,
        IWebHostEnvironment env,
        ILogger<WorkforceController> logger,
        IngestionChannel ingestionChannel,
        SimClock clock)
    {
        _clock = clock;
        _ingestionChannel = ingestionChannel;
        _dbContext = dbContext;
        _decisionEngine = decisionEngine;
        _hubContext = hubContext;
        _configuration = configuration;
        _env = env;
        _logger = logger;
    }

    [HttpGet("overview")]
    public async Task<IActionResult> GetWorkforceOverview()
    {
        var plants = await _dbContext.Plants.ToListAsync();
        var allWorkers = await _dbContext.Workers
            .Include(w => w.HomePlant)
            .Include(w => w.CurrentPlant)
            .OrderByDescending(w => w.IsMobilityAccepted)
            .ThenByDescending(w => w.SkillScore)
            .ToListAsync();

        var transferOrders = await _dbContext.WorkerTransferOrders
            .Include(o => o.Worker)
            .Include(o => o.FromPlant)
            .Include(o => o.ToPlant)
            .OrderByDescending(o => o.CreatedAt)
            .ToListAsync();

        var roles = allWorkers.Select(w => w.RoleOrSkill).Distinct().OrderBy(r => r).ToList();

        return Ok(new
        {
            plants,
            workers = allWorkers,
            transferOrders,
            roles
        });
    }

    private async Task<Plant?> ResolvePlantAsync(int plantId)
    {
        var p = await _dbContext.Plants.FindAsync(plantId);
        if (p != null) return p;

        if (plantId == 1) return await _dbContext.Plants.FirstOrDefaultAsync(x => x.Code == "PLANT-A");
        if (plantId == 2) return await _dbContext.Plants.FirstOrDefaultAsync(x => x.Code == "PLANT-B");
        if (plantId == 3) return await _dbContext.Plants.FirstOrDefaultAsync(x => x.Code == "PLANT-C");
        return null;
    }

    private void AddAudit(string action, int orderId, string summary, string? reason = null)
    {
        var entry = AuditEntry.By(User.GetActor(), action, summary);
        entry.OrderType = "Worker";
        entry.OrderId = orderId;
        // The column holds at most 300 characters on PostgreSQL.
        entry.Reason = reason?.Length > 300 ? reason[..300] : reason;
        _dbContext.AuditEntries.Add(entry);
    }

    /// <summary>
    /// [Architect] LINQ Workforce Optimization Endpoint:
    /// Ranks eligible mobile workers by minimal transfer cost & highest skill score without causing deficit at donor plant.
    /// </summary>
    [HttpPost("optimize")]
    [Authorize(Policy = Policies.Operate)]
    public async Task<IActionResult> OptimizeWorkforceAllocation([FromBody] WorkerTransferRequestDto request)
    {
        var targetPlant = await ResolvePlantAsync(request.TargetPlantId);
        if (targetPlant == null)
            return NotFound(new { error = "Hedef fabrika bulunamadı." });

        int duration = Math.Max(1, request.DurationDays);
        var proposedSavings = (await _dbContext.WorkerTransferOrders
                .Where(o => o.Status == "Proposed" && o.ToPlantId == targetPlant.Id)
                .ToListAsync())
            .GroupBy(o => o.WorkerId)
            .ToDictionary(g => g.Key, g => g.First().PreventedPenaltyAmount);

        int neededCount = Math.Max(1, request.DeficitCount);
        var eligiblePool = await _dbContext.Workers
            .Include(w => w.CurrentPlant)
            .Include(w => w.HomePlant)
            .Where(w => w.CurrentPlantId != targetPlant.Id)
            .Where(w => w.IsMobilityAccepted == true && w.Status == "Active")
            .Where(w => w.CurrentPlant != null && w.CurrentPlant.CurrentWorkerCount > w.CurrentPlant.RequiredWorkerCount)
            .Where(w => string.IsNullOrEmpty(request.RequiredRoleOrSkill) ||
                        request.RequiredRoleOrSkill == "Tümü" ||
                        w.RoleOrSkill.Contains(request.RequiredRoleOrSkill))
            .OrderBy(w => w.MobilityAllowanceRate)
            .ThenByDescending(w => w.SkillScore)
            .ToListAsync();

        var candidates = new List<Worker>();
        var remainingSurplusByPlant = new Dictionary<int, int>();
        foreach (var worker in eligiblePool)
        {
            if (candidates.Count >= neededCount) break;
            if (worker.CurrentPlant == null) continue;

            if (!remainingSurplusByPlant.TryGetValue(worker.CurrentPlantId, out int surplus))
            {
                surplus = worker.CurrentPlant.CurrentWorkerCount - worker.CurrentPlant.RequiredWorkerCount;
            }
            if (surplus <= 0) continue;

            remainingSurplusByPlant[worker.CurrentPlantId] = surplus - 1;
            candidates.Add(worker);
        }

        var rankedResults = candidates.Select(w =>
        {
            decimal travelCost = 200m;
            decimal totalCost = (w.MobilityAllowanceRate * duration) + travelCost;
            decimal preventedPenalty = proposedSavings.GetValueOrDefault(w.Id);
            return new
            {
                worker = w,
                durationDays = duration,
                dailyAllowance = w.MobilityAllowanceRate,
                travelCost,
                totalEstimatedCost = totalCost,
                preventedPenaltyAmount = preventedPenalty,
                netRoi = preventedPenalty - totalCost
            };
        }).ToList();

        return Ok(new
        {
            targetPlant = targetPlant.Name,
            requiredRole = request.RequiredRoleOrSkill,
            requestedCount = request.DeficitCount,
            matchedCount = rankedResults.Count,
            totalCost = rankedResults.Sum(r => r.totalEstimatedCost),
            totalPreventedPenalty = rankedResults.Sum(r => r.preventedPenaltyAmount),
            candidates = rankedResults
        });
    }

    /// <summary>
    /// Direct 1-Click Worker Dispatch with strict QA enforcement of IsMobilityAccepted == true
    /// </summary>
    [HttpPost("dispatch")]
    [Authorize(Policy = Policies.Operate)]
    public Task<IActionResult> DispatchWorker([FromBody] DirectWorkerDispatchDto dto) =>
        _ingestionChannel.RunExclusiveAsync(() => ApplyDispatchAsync(dto));

    private async Task<IActionResult> ApplyDispatchAsync(DirectWorkerDispatchDto dto)
    {
        var worker = await _dbContext.Workers
            .Include(w => w.CurrentPlant)
            .FirstOrDefaultAsync(w => w.Id == dto.WorkerId);

        if (worker == null)
            return NotFound(new { error = "Personel bulunamadı." });

        if (!worker.IsMobilityAccepted)
        {
            return BadRequest(new
            {
                error = $"Sözleşme Kısıtı: {worker.FullName} isimli personelin sözleşmesi sabit kadro statüsünde olduğu için başka bir fabrikaya görevlendirilemez!"
            });
        }

        if (worker.Status != "Active")
        {
            return BadRequest(new
            {
                error = $"{worker.FullName} şu anda aktif görevlendirilebilir durumda değil (Durum: {worker.Status})."
            });
        }

        var fromPlant = await ResolvePlantAsync(worker.CurrentPlantId);
        var toPlant = await ResolvePlantAsync(dto.ToPlantId);
        if (fromPlant == null || toPlant == null)
            return BadRequest(new { error = "Kaynak veya hedef fabrika geçersiz." });

        if (worker.CurrentPlantId == toPlant.Id)
        {
            return BadRequest(new { error = "Personel zaten seçilen hedef fabrikada görev yapmaktadır." });
        }

        if (fromPlant.CurrentWorkerCount <= fromPlant.RequiredWorkerCount)
        {
            return BadRequest(new
            {
                error = $"Kadro Kısıtı: {fromPlant.Name} tesisinde fazladan personel bulunmadığı için ({fromPlant.CurrentWorkerCount}/{fromPlant.RequiredWorkerCount}) görevlendirme yapılamaz."
            });
        }

        int days = Math.Max(1, dto.DurationDays);
        decimal cost = (worker.MobilityAllowanceRate * days) + 200m;
        // Control characters are dropped: PostgreSQL rejects some of them.
        var reason = new string((dto.Reason ?? string.Empty).Where(c => !char.IsControl(c)).ToArray()).Trim();

        await using var transaction = await _dbContext.Database.BeginTransactionAsync();

        // A proposal for the same destination is what gets carried out (its saving counts once);
        // the worker's other proposals are cancelled so they cannot be approved later.
        var pendingProposedOrders = await _dbContext.WorkerTransferOrders
            .Where(o => o.WorkerId == worker.Id && o.Status == "Proposed")
            .ToListAsync();
        var proposal = pendingProposedOrders.FirstOrDefault(o => o.ToPlantId == toPlant.Id);
        foreach (var pending in pendingProposedOrders.Where(o => o != proposal))
        {
            pending.Status = "Cancelled";
        }

        var order = proposal ?? new WorkerTransferOrder
        {
            WorkerId = worker.Id,
            ToPlantId = toPlant.Id,
            CreatedAt = DateTime.UtcNow
        };
        // A shorter assignment than proposed saves proportionally less.
        if (proposal != null)
        {
            int proposedDays = Math.Max(1, (int)Math.Round((proposal.EndDate - proposal.StartDate).TotalDays));
            if (days < proposedDays)
                order.PreventedPenaltyAmount = Math.Round(order.PreventedPenaltyAmount * days / proposedDays, 0);
        }

        order.FromPlantId = fromPlant.Id;
        order.Reason = reason.Length > 0
            ? reason
            : $"{toPlant.Name} {worker.RoleOrSkill} hattı kapasite dengeleme görevlendirmesi";
        order.StartDate = DateTime.UtcNow;
        order.EndDate = DateTime.UtcNow.AddDays(days);
        order.EstimatedCost = cost;
        order.Status = "InTransit";
        order.DepartedAt = _clock.Now;
        order.ArrivesAt = order.DepartedAt + RoutePlanner.TravelTime(
            RoutePlanner.Between(fromPlant, toPlant), RoutePlanner.VanKmh);
        if (proposal == null) _dbContext.WorkerTransferOrders.Add(order);

        worker.Status = "InTransit";
        worker.CurrentPlantId = toPlant.Id;

        fromPlant.CurrentWorkerCount = Math.Max(0, fromPlant.CurrentWorkerCount - 1);
        fromPlant.ActiveCapacityPercent = Math.Round(Math.Min(115.0, fromPlant.ActiveCapacityPercent + 5.5), 1);
        toPlant.CurrentWorkerCount++;
        toPlant.ActiveCapacityPercent = Math.Round(Math.Max(60.0, toPlant.ActiveCapacityPercent - 6.5), 1);

        var openSeverities = await _dbContext.ExternalTelemetryAlerts
            .Where(a => !a.IsResolved && a.TargetPlantId == toPlant.Id)
            .Select(a => a.Severity)
            .ToListAsync();
        toPlant.Status = openSeverities.Any(s => string.Equals(s, "Critical", StringComparison.OrdinalIgnoreCase))
            ? "Critical"
            : (openSeverities.Count > 0 ? "Warning" : "Normal");

        await _dbContext.SaveChangesAsync(); // assigns the order id used by the audit entry

        await ShortageAlerts.CloseWithoutProposalsAsync(
            _dbContext, pendingProposedOrders.Select(o => o.ToPlantId));
        var cancelledTargetIds = pendingProposedOrders.Where(o => o.Status == "Cancelled").Select(o => o.ToPlantId).ToList();
        var cancelledCities = await _dbContext.Plants
            .Where(p => cancelledTargetIds.Contains(p.Id))
            .Select(p => p.City)
            .ToListAsync();
        var cancelledNote = cancelledCities.Count > 0
            ? $" (iptal edilen öneri: {string.Join(", ", cancelledCities)})"
            : string.Empty;
        AddAudit(AuditActions.WorkerDispatched, order.Id,
            $"{worker.FullName}: {fromPlant.City} → {toPlant.City}, {days} gün{cancelledNote}", order.Reason);
        await KpiCalculator.SaveWithKpisAsync(_dbContext);
        await transaction.CommitAsync();

        var hydratedOrder = await _dbContext.WorkerTransferOrders
            .Include(o => o.Worker)
            .Include(o => o.FromPlant)
            .Include(o => o.ToPlant)
            .FirstOrDefaultAsync(o => o.Id == order.Id);

        await _hubContext.Clients.All.SendAsync("ReceiveActionApproved", new
        {
            ActionType = "WorkerTransfer",
            OrderId = order.Id,
            Status = "InTransit",
            Message = $"Personel görevlendirildi: {worker.FullName} ({worker.RoleOrSkill}) {fromPlant.City} ➔ {toPlant.City} tesisine sevk edildi!"
        });

        var state = await _decisionEngine.GetDashboardStateAsync();
        await _hubContext.Clients.All.SendAsync("ReceiveStateUpdate", state);

        return Ok(new { success = true, order = hydratedOrder ?? order });
    }

    [HttpPost("recall/{orderId}")]
    [Authorize(Policy = Policies.Operate)]
    public Task<IActionResult> RecallWorkerToHomePlant(int orderId) =>
        _ingestionChannel.RunExclusiveAsync(() => ApplyRecallAsync(orderId));

    private async Task<IActionResult> ApplyRecallAsync(int orderId)
    {
        var order = await _dbContext.WorkerTransferOrders
            .Include(o => o.Worker)
            .Include(o => o.FromPlant)
            .Include(o => o.ToPlant)
            .FirstOrDefaultAsync(o => o.Id == orderId);

        if (order == null || order.Worker == null)
            return NotFound(new { error = "Görevlendirme kaydı bulunamadı." });

        if (order.Status == "Completed")
            return Ok(new { success = true, order });

        if (order.Status != "InTransit")
            return BadRequest(new { error = "Yalnızca aktif görevde olan personel ana fabrikasına geri döndürülebilir." });

        var currentPlant = await _dbContext.Plants.FindAsync(order.Worker.CurrentPlantId);
        var homePlant = await _dbContext.Plants.FindAsync(order.Worker.HomePlantId);

        if (currentPlant != null && homePlant != null && currentPlant.Id != homePlant.Id)
        {
            currentPlant.CurrentWorkerCount = Math.Max(0, currentPlant.CurrentWorkerCount - 1);
            currentPlant.ActiveCapacityPercent = Math.Round(Math.Min(115.0, currentPlant.ActiveCapacityPercent + 6.5), 1);

            homePlant.CurrentWorkerCount++;
            homePlant.ActiveCapacityPercent = Math.Round(Math.Max(60.0, homePlant.ActiveCapacityPercent - 5.5), 1);
        }

        order.Status = "Completed";
        order.EndDate = DateTime.UtcNow;
        order.Worker.Status = "Active";
        order.Worker.CurrentPlantId = order.Worker.HomePlantId;

        AddAudit(AuditActions.WorkerRecalled, order.Id,
            $"{order.Worker.FullName} ana fabrikasına döndü ({homePlant?.City})");
        await KpiCalculator.SaveWithKpisAsync(_dbContext);

        var state = await _decisionEngine.GetDashboardStateAsync();
        await _hubContext.Clients.All.SendAsync("ReceiveStateUpdate", state);

        return Ok(new { success = true, message = $"{order.Worker.FullName} ana fabrikasına döndü.", order });
    }
}

public class DirectWorkerDispatchDto
{
    public int WorkerId { get; set; }
    public int ToPlantId { get; set; }
    public int DurationDays { get; set; } = 7;
    public string? Reason { get; set; }
}
