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

/// <summary>Staff mobility: overview, skill matrix, candidate ranking, dispatch and recall.</summary>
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

    /// <summary>Returns plants, workers, staff orders and distinct roles.</summary>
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

        // All staff orders with their worker and plants, newest first.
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

    /// <summary>
    /// Who is where, by role. <c>baseline</c> is the home roster and <c>lendable</c> is what selection
    /// would release now; travelling workers are present nowhere.
    /// </summary>
    [HttpGet("skill-matrix")]
    public async Task<IActionResult> GetSkillMatrix()
    {
        var plants = await _dbContext.Plants.AsNoTracking().OrderBy(p => p.Id).ToListAsync();
        var workers = await _dbContext.Workers.AsNoTracking().ToListAsync();
        var history = await WorkforceSelection.LoadHistoryAsync(_dbContext);
        // Link each worker to its plant (the lists are read untracked).
        var plantsById = plants.ToDictionary(p => p.Id);
        workers.ForEach(w => w.CurrentPlant = plantsById.GetValueOrDefault(w.CurrentPlantId));

        var simNow = _clock.Now;
        var roles = workers.Select(w => w.RoleOrSkill).Distinct().OrderBy(r => r).ToList();

        return Ok(new
        {
            roles,
            plants = plants.Select(p => new
            {
                plantId = p.Id,
                plantCode = p.Code,
                city = p.City,
                // One cell per plant and role: present, baseline (home roster), gap and lendable.
                cells = roles.Select(role =>
                {
                    var here = workers
                        .Where(w => w.RoleOrSkill == role && w.CurrentPlantId == p.Id && w.Status != "InTransit")
                        .ToList();
                    int baseline = workers.Count(w => w.RoleOrSkill == role && w.HomePlantId == p.Id);
                    return new
                    {
                        role,
                        present = here.Count,
                        baseline,
                        gap = here.Count - baseline,
                        lendable = WorkforceSelection.Pick(here, int.MaxValue, simNow, history).Count
                    };
                })
            })
        });
    }

    // Finds a plant by id, or null.
    private async Task<Plant?> ResolvePlantAsync(int plantId) => await _dbContext.Plants.FindAsync(plantId);

    // Adds a worker-order audit entry; saved with the caller's transaction.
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
        if (request.DurationDays is < 1 or > 30)
            return BadRequest(new { error = "Görev süresi 1-30 gün olmalıdır." });
        if (request.DeficitCount is < 1 or > 50)
            return BadRequest(new { error = "Personel sayısı 1-50 arasında olmalıdır." });

        var targetPlant = await ResolvePlantAsync(request.TargetPlantId);
        if (targetPlant == null)
            return NotFound(new { error = "Hedef tesis bulunamadı." });

        // Savings already proposed per worker for this target plant.
        int duration = request.DurationDays;
        var proposedSavings = (await _dbContext.WorkerTransferOrders
                .Where(o => o.Status == "Proposed" && o.ToPlantId == targetPlant.Id)
                .ToListAsync())
            .GroupBy(o => o.WorkerId)
            .ToDictionary(g => g.Key, g => g.First().PreventedPenaltyAmount);

        // Candidate pool: mobile, active workers elsewhere, filtered by role.
        int neededCount = request.DeficitCount;
        var pool = await _dbContext.Workers
            .Include(w => w.CurrentPlant)
            .Include(w => w.HomePlant)
            .Where(w => w.CurrentPlantId != targetPlant.Id)
            .Where(w => w.IsMobilityAccepted == true && w.Status == "Active")
            .Where(w => string.IsNullOrEmpty(request.RequiredRoleOrSkill) ||
                        request.RequiredRoleOrSkill == "Tümü" ||
                        w.RoleOrSkill.Contains(request.RequiredRoleOrSkill))
            .ToListAsync();

        // Shared selection rules (resting, donor surplus, ranking) pick the candidates.
        var history = await WorkforceSelection.LoadHistoryAsync(_dbContext);
        var simNow = _clock.Now;
        var candidates = WorkforceSelection.Pick(pool, neededCount, simNow, history);
        // Left out only because they are resting.
        int restingCount = pool.Count(w => WorkforceSelection.IsResting(w, simNow) &&
            w.CurrentPlant != null && WorkforceSelection.Surplus(w.CurrentPlant, history) > 0);

        // Cost = daily allowance * days + fixed travel cost; ROI = prevented penalty - cost.
        var rankedResults = candidates.Select(w =>
        {
            decimal travelCost = 200m;
            decimal totalCost = (w.MobilityAllowanceRate * duration) + travelCost;
            decimal preventedPenalty = proposedSavings.GetValueOrDefault(w.Id);
            return new
            {
                worker = w,
                assignmentCount = history.Assignments.GetValueOrDefault(w.Id),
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
            restingCount,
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
        dto.DurationDays is < 1 or > 30
            ? Task.FromResult<IActionResult>(BadRequest(new { error = "Görev süresi 1-30 gün olmalıdır." }))
            : _ingestionChannel.RunExclusiveAsync(() => ApplyDispatchAsync(dto));

    // Runs under the mutation lock; re-checks eligibility before moving the worker.
    private async Task<IActionResult> ApplyDispatchAsync(DirectWorkerDispatchDto dto)
    {
        // Eligibility checks: contract, status, rest period, plants, donor surplus.
        var worker = await _dbContext.Workers
            .Include(w => w.CurrentPlant)
            .FirstOrDefaultAsync(w => w.Id == dto.WorkerId);

        if (worker == null)
            return NotFound(new { error = "Personel bulunamadı." });

        if (!worker.IsMobilityAccepted)
        {
            return BadRequest(new
            {
                error = $"Sözleşme Kısıtı: {worker.FullName} isimli personelin sözleşmesi sabit kadro statüsünde olduğu için başka bir tesise görevlendirilemez!"
            });
        }

        if (worker.Status != "Active")
        {
            return BadRequest(new
            {
                error = $"{worker.FullName} şu anda aktif görevlendirilebilir durumda değil (Durum: {worker.Status})."
            });
        }

        var simNow = _clock.Now;
        if (WorkforceSelection.IsResting(worker, simNow))
        {
            // Shown in Türkiye time (UTC+3), like the dashboard.
            return BadRequest(new
            {
                error = $"Personel dinlenmede ({worker.RestUntil!.Value.AddHours(3):dd.MM.yyyy HH:mm} tarihine kadar)."
            });
        }

        var fromPlant = await ResolvePlantAsync(worker.CurrentPlantId);
        var toPlant = await ResolvePlantAsync(dto.ToPlantId);
        if (fromPlant == null || toPlant == null)
            return BadRequest(new { error = "Kaynak veya hedef tesis geçersiz." });

        if (worker.CurrentPlantId == toPlant.Id)
        {
            return BadRequest(new { error = "Personel zaten seçilen hedef tesiste görev yapmaktadır." });
        }

        var history = await WorkforceSelection.LoadHistoryAsync(_dbContext);
        if (WorkforceSelection.Surplus(fromPlant, history) <= 0)
        {
            int visitors = history.Visitors.GetValueOrDefault(fromPlant.Id);
            var visitorNote = visitors > 0 ? $", {visitors} geçici görevli hariç tutulur" : string.Empty;
            return BadRequest(new
            {
                error = $"Kadro Kısıtı: {fromPlant.Name} tesisinde fazladan personel bulunmadığı için ({fromPlant.CurrentWorkerCount}/{fromPlant.RequiredWorkerCount}{visitorNote}) görevlendirme yapılamaz."
            });
        }

        // Cost and sanitized reason for the order.
        int days = dto.DurationDays;
        decimal cost = (worker.MobilityAllowanceRate * days) + 200m;
        // Control characters are dropped: PostgreSQL rejects some of them.
        var reason = new string((dto.Reason ?? string.Empty).Where(c => !char.IsControl(c)).ToArray()).Trim();

        // Order, plant status, KPIs and audit commit in one transaction.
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

        // Reuse the matching proposal or create a new order.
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

        // Fill the order and start the movement on the demo clock.
        order.FromPlantId = fromPlant.Id;
        order.Reason = reason.Length > 0
            ? reason
            : $"{toPlant.Name} {worker.RoleOrSkill} hattı kapasite dengeleme görevlendirmesi";
        order.EstimatedCost = cost;
        WorkforceMovement.Depart(order, worker, fromPlant, toPlant, simNow, TimeSpan.FromDays(days));
        if (proposal == null) _dbContext.WorkerTransferOrders.Add(order);

        // Recompute target plant status from its open alerts.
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
        // Name the cancelled proposals in the audit entry.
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
        _clock.InvalidateArrivals();

        // Reload with navigation properties for the response.
        var hydratedOrder = await _dbContext.WorkerTransferOrders
            .Include(o => o.Worker)
            .Include(o => o.FromPlant)
            .Include(o => o.ToPlant)
            .FirstOrDefaultAsync(o => o.Id == order.Id);

        // Broadcast after commit: action notice, then full state.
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

    /// <summary>Brings a travelling or on-site worker back to the home plant.</summary>
    [HttpPost("recall/{orderId}")]
    [Authorize(Policy = Policies.Operate)]
    public Task<IActionResult> RecallWorkerToHomePlant(int orderId) =>
        _ingestionChannel.RunExclusiveAsync(() => ApplyRecallAsync(orderId));

    // Runs under the mutation lock; finished orders are a no-op.
    private async Task<IActionResult> ApplyRecallAsync(int orderId)
    {
        var order = await _dbContext.WorkerTransferOrders
            .Include(o => o.Worker)
            .Include(o => o.FromPlant)
            .Include(o => o.ToPlant)
            .FirstOrDefaultAsync(o => o.Id == orderId);

        if (order == null || order.Worker == null)
            return NotFound(new { error = "Görevlendirme kaydı bulunamadı." });

        if (order.Status is "Completed" or "Recalled")
            return Ok(new { success = true, order });

        if (order.Status is not ("InTransit" or "OnSite"))
            return BadRequest(new { error = "Yalnızca aktif görevde olan personel ana tesisine geri döndürülebilir." });

        // Move the worker back, record audit and KPIs, then broadcast.
        var hostPlant = await _dbContext.Plants.FindAsync(order.ToPlantId);
        var homePlant = await _dbContext.Plants.FindAsync(order.Worker.HomePlantId);
        if (hostPlant == null || homePlant == null)
            return BadRequest(new { error = "Kaynak veya hedef tesis geçersiz." });

        WorkforceMovement.Return(order, order.Worker, hostPlant, homePlant, _clock.Now);

        AddAudit(AuditActions.WorkerRecalled, order.Id,
            $"{order.Worker.FullName} ana tesisine döndü ({homePlant.City})");
        await KpiCalculator.SaveWithKpisAsync(_dbContext);
        _clock.InvalidateArrivals();

        var state = await _decisionEngine.GetDashboardStateAsync();
        await _hubContext.Clients.All.SendAsync("ReceiveStateUpdate", state);

        return Ok(new { success = true, message = $"{order.Worker.FullName} ana tesisine döndü.", order });
    }
}

/// <summary>Request body of the direct dispatch endpoint.</summary>
public class DirectWorkerDispatchDto
{
    public int WorkerId { get; set; }
    public int ToPlantId { get; set; }
    public int DurationDays { get; set; } = 7;
    public string? Reason { get; set; }
}
