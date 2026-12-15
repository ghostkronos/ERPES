using ERPES.ControlTower.Core.Entities;
using ERPES.ControlTower.Hubs;
using ERPES.ControlTower.Infrastructure.Channels;
using ERPES.ControlTower.Infrastructure.Data;
using Microsoft.AspNetCore.SignalR;
using Microsoft.EntityFrameworkCore;

namespace ERPES.ControlTower.Services;

/// <summary>
/// Credits material shipments to their destination once the demo clock reaches their arrival time, moves
/// staff on arrival and at the end of their assignment, and closes hold alerts whose window has passed.
/// The database is read only when an order, a hold or the clock changed, or the next such time is due.
/// </summary>
public sealed class ArrivalService : BackgroundService
{
    private static readonly TimeSpan Tick = TimeSpan.FromSeconds(1);
    private static readonly TimeSpan RetryDelay = TimeSpan.FromSeconds(10);
    private static readonly Actor System = new(null, "Sistem");

    private readonly SimClock _clock;
    private readonly IngestionChannel _channel;
    private readonly IServiceScopeFactory _scopes;
    private readonly IHubContext<TelemetryHub> _hub;
    private readonly ILogger<ArrivalService> _logger;

    /// <summary>Wires the clock, ingestion channel, scope factory and hub used by the arrival loop.</summary>
    public ArrivalService(SimClock clock, IngestionChannel channel, IServiceScopeFactory scopes,
        IHubContext<TelemetryHub> hub, ILogger<ArrivalService> logger)
    {
        _clock = clock;
        _channel = channel;
        _scopes = scopes;
        _hub = hub;
        _logger = logger;
    }

    /// <summary>Ticks every second and processes arrivals only when something changed or is due.</summary>
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        // Next time any order or hold needs attention; null means nothing is pending.
        DateTime? nextDue = null;
        using var timer = new PeriodicTimer(Tick);
        while (await timer.WaitForNextTickAsync(stoppingToken))
        {
            // Skip the database read unless the clock or orders changed, or the next due time passed.
            if (!_clock.TakeArrivalsChanged() && !(nextDue <= _clock.Now)) continue;
            try
            {
                // Run on the single consumer lane so it never overlaps telemetry processing.
                nextDue = await _channel.RunExclusiveAsync(ProcessDueAsync);
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Arrivals could not be processed.");
                // Force a re-check on the next tick after the retry delay.
                _clock.InvalidateArrivals();
                await Task.Delay(RetryDelay, stoppingToken);
            }
        }
    }

    /// <summary>Runs all due work and returns the earliest next due time.</summary>
    private async Task<DateTime?> ProcessDueAsync()
    {
        var arrival = await DeliverDueAsync();
        var staffMove = await MoveDueStaffAsync();
        var holdEnd = await CloseExpiredHoldsAsync();
        return new[] { arrival, staffMove, holdEnd }.Min();
    }

    /// <summary>
    /// Books due staff arrivals and returns (both at once after a big jump) and returns the next such time.
    /// </summary>
    private async Task<DateTime?> MoveDueStaffAsync()
    {
        using var scope = _scopes.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<ApplicationDbContext>();

        // Load worker orders that are travelling or on site.
        var open = await db.WorkerTransferOrders
            .Include(o => o.Worker)
            .Include(o => o.FromPlant)
            .Include(o => o.ToPlant)
            .Where(o => (o.Status == "InTransit" && o.ArrivesAt != null) || o.Status == "OnSite")
            .ToListAsync();
        var now = _clock.Now;
        // Delivery notices, sent after the transaction commits.
        var messages = new List<string>();

        // Adds an audit entry and a user message for one staff movement.
        void Record(WorkerTransferOrder order, string action, string summary, string message)
        {
            var entry = AuditEntry.By(System, action, summary);
            entry.OrderType = "Worker";
            entry.OrderId = order.Id;
            db.AuditEntries.Add(entry);
            messages.Add($"{message}: {summary}");
        }

        // Move each order forward: arrival first, then return once the assignment has ended.
        foreach (var order in open)
        {
            var worker = order.Worker!;
            if (order.Status == "InTransit" && order.ArrivesAt <= now)
            {
                WorkforceMovement.Arrive(order, worker, order.ToPlant!);
                Record(order, AuditActions.WorkerArrived,
                    $"{worker.FullName}: {order.FromPlant!.City} → {order.ToPlant!.City}", "Personel tesise ulaştı");
            }
            if (order.Status == "OnSite" && order.EndDate <= now)
            {
                var home = (await db.Plants.FindAsync(worker.HomePlantId))!;
                WorkforceMovement.Return(order, worker, order.ToPlant!, home, order.EndDate);
                Record(order, AuditActions.WorkerReturned,
                    $"{worker.FullName}: {order.ToPlant!.City} → {home.City}", "Görev süresi doldu, personel döndü");
            }
        }

        if (messages.Count > 0)
        {
            // One save: state, KPIs and audit entries commit together.
            await KpiCalculator.SaveWithKpisAsync(db);
            // Broadcast delivery notices.
            foreach (var message in messages)
            {
                await _hub.Clients.All.SendAsync("ReceiveDelivery", new { Message = message });
            }
            var engine = scope.ServiceProvider.GetRequiredService<IPrescriptiveDecisionEngine>();
            await _hub.Clients.All.SendAsync("ReceiveStateUpdate", await engine.GetDashboardStateAsync());
        }

        // Next staff event: arrival time for travelling orders, end date for those on site.
        return open.Min(o => o.Status switch
        {
            "InTransit" => o.ArrivesAt,
            "OnSite" => o.EndDate,
            _ => (DateTime?)null
        });
    }

    /// <summary>Closes hold alerts that have no proposal to decide, and returns the next hold end.</summary>
    private async Task<DateTime?> CloseExpiredHoldsAsync()
    {
        using var scope = _scopes.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<ApplicationDbContext>();

        // Open hold alerts that have no pending proposal to decide.
        var open = await db.ExternalTelemetryAlerts
            .Where(a => !a.IsResolved && a.HoldUntil != null &&
                a.AssociatedMaterialTransferOrderId == null && a.AssociatedWorkerTransferOrderId == null)
            .ToListAsync();
        var now = _clock.Now;
        // Resolve holds whose window has passed and notify clients.
        var expired = open.Where(a => a.HoldUntil <= now).ToList();
        if (expired.Count > 0)
        {
            expired.ForEach(a => a.IsResolved = true);
            await KpiCalculator.SaveWithKpisAsync(db);
            var engine = scope.ServiceProvider.GetRequiredService<IPrescriptiveDecisionEngine>();
            await _hub.Clients.All.SendAsync("ReceiveStateUpdate", await engine.GetDashboardStateAsync());
        }
        return open.Except(expired).Min(a => a.HoldUntil);
    }

    /// <summary>Delivers every due shipment and returns the next arrival time, if any.</summary>
    private async Task<DateTime?> DeliverDueAsync()
    {
        using var scope = _scopes.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<ApplicationDbContext>();

        // Orders without an arrival time moved their stock before travel was simulated.
        // Load in-transit shipments that have an arrival time.
        var travelling = await db.MaterialTransferOrders
            .Include(o => o.FromPlant)
            .Include(o => o.ToPlant)
            .Where(o => o.Status == "InTransit" && o.ArrivesAt != null)
            .ToListAsync();
        var now = _clock.Now;
        var due = travelling.Where(o => o.ArrivesAt <= now).ToList();
        if (due.Count == 0) return travelling.Min(o => o.ArrivesAt);

        var messages = new List<string>();
        // Stock credit, status change and audit commit atomically.
        await using (var transaction = await db.Database.BeginTransactionAsync())
        {
            foreach (var order in due)
            {
                // Local first: a row added for an earlier order of this batch is not in the database yet.
                var stock = db.InventoryItems.Local
                        .FirstOrDefault(i => i.PlantId == order.ToPlantId && i.MaterialCode == order.MaterialCode)
                    ?? await db.InventoryItems
                        .FirstOrDefaultAsync(i => i.PlantId == order.ToPlantId && i.MaterialCode == order.MaterialCode);
                if (stock == null)
                {
                    // The plant did not hold this material: no consumption or safety stock is known.
                    stock = new InventoryItem
                    {
                        PlantId = order.ToPlantId,
                        MaterialCode = order.MaterialCode,
                        MaterialName = order.MaterialName,
                        Unit = order.Unit
                    };
                    db.InventoryItems.Add(stock);
                }
                // Credit the shipment to the destination plant and mark the order delivered.
                stock.Quantity += order.Quantity;
                order.Status = "Delivered";

                var summary = $"{order.Quantity:0.##} {order.Unit} {order.MaterialName}, {order.FromPlant?.City} → {order.ToPlant?.City}";
                // Record the delivery in the audit trail.
                var entry = AuditEntry.By(System, AuditActions.MaterialDelivered, summary);
                entry.OrderType = "Material";
                entry.OrderId = order.Id;
                db.AuditEntries.Add(entry);
                messages.Add($"Sevkiyat teslim edildi: {summary}");
            }
            await KpiCalculator.SaveWithKpisAsync(db);
            await transaction.CommitAsync();
        }

        // Broadcast delivery notices.
        foreach (var message in messages)
        {
            await _hub.Clients.All.SendAsync("ReceiveDelivery", new { Message = message });
        }
        var engine = scope.ServiceProvider.GetRequiredService<IPrescriptiveDecisionEngine>();
        await _hub.Clients.All.SendAsync("ReceiveStateUpdate", await engine.GetDashboardStateAsync());

        return travelling.Except(due).Min(o => o.ArrivesAt);
    }
}
