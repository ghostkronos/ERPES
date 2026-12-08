using ERPES.ControlTower.Core.Entities;
using ERPES.ControlTower.Hubs;
using ERPES.ControlTower.Infrastructure.Channels;
using ERPES.ControlTower.Infrastructure.Data;
using Microsoft.AspNetCore.SignalR;
using Microsoft.EntityFrameworkCore;

namespace ERPES.ControlTower.Services;

/// <summary>
/// Credits material shipments to their destination once the demo clock reaches their arrival time, and
/// closes hold alerts whose window has passed. The database is read only when an order, a hold or the
/// clock changed, or the next arrival or hold end is due.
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

    public ArrivalService(SimClock clock, IngestionChannel channel, IServiceScopeFactory scopes,
        IHubContext<TelemetryHub> hub, ILogger<ArrivalService> logger)
    {
        _clock = clock;
        _channel = channel;
        _scopes = scopes;
        _hub = hub;
        _logger = logger;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        DateTime? nextDue = null;
        using var timer = new PeriodicTimer(Tick);
        while (await timer.WaitForNextTickAsync(stoppingToken))
        {
            if (!_clock.TakeArrivalsChanged() && !(nextDue <= _clock.Now)) continue;
            try
            {
                nextDue = await _channel.RunExclusiveAsync(ProcessDueAsync);
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Arrivals could not be processed.");
                _clock.InvalidateArrivals();
                await Task.Delay(RetryDelay, stoppingToken);
            }
        }
    }

    private async Task<DateTime?> ProcessDueAsync()
    {
        var arrival = await DeliverDueAsync();
        var holdEnd = await CloseExpiredHoldsAsync();
        return holdEnd == null || arrival < holdEnd ? arrival : holdEnd;
    }

    /// <summary>Closes hold alerts that have no proposal to decide, and returns the next hold end.</summary>
    private async Task<DateTime?> CloseExpiredHoldsAsync()
    {
        using var scope = _scopes.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<ApplicationDbContext>();

        var open = await db.ExternalTelemetryAlerts
            .Where(a => !a.IsResolved && a.HoldUntil != null &&
                a.AssociatedMaterialTransferOrderId == null && a.AssociatedWorkerTransferOrderId == null)
            .ToListAsync();
        var now = _clock.Now;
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
        var travelling = await db.MaterialTransferOrders
            .Include(o => o.FromPlant)
            .Include(o => o.ToPlant)
            .Where(o => o.Status == "InTransit" && o.ArrivesAt != null)
            .ToListAsync();
        var now = _clock.Now;
        var due = travelling.Where(o => o.ArrivesAt <= now).ToList();
        if (due.Count == 0) return travelling.Min(o => o.ArrivesAt);

        var messages = new List<string>();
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
                stock.Quantity += order.Quantity;
                order.Status = "Delivered";

                var summary = $"{order.Quantity:0.##} {order.Unit} {order.MaterialName}, {order.FromPlant?.City} → {order.ToPlant?.City}";
                var entry = AuditEntry.By(System, AuditActions.MaterialDelivered, summary);
                entry.OrderType = "Material";
                entry.OrderId = order.Id;
                db.AuditEntries.Add(entry);
                messages.Add($"Sevkiyat teslim edildi: {summary}");
            }
            await KpiCalculator.SaveWithKpisAsync(db);
            await transaction.CommitAsync();
        }

        foreach (var message in messages)
        {
            await _hub.Clients.All.SendAsync("ReceiveDelivery", new { Message = message });
        }
        var engine = scope.ServiceProvider.GetRequiredService<IPrescriptiveDecisionEngine>();
        await _hub.Clients.All.SendAsync("ReceiveStateUpdate", await engine.GetDashboardStateAsync());

        return travelling.Except(due).Min(o => o.ArrivesAt);
    }
}
