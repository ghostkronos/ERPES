using ERPES.ControlTower.Core.Entities;
using ERPES.ControlTower.Infrastructure.Data;
using Microsoft.EntityFrameworkCore;

namespace ERPES.ControlTower.Services;

/// <summary>One stock row and what may leave it.</summary>
/// <param name="Promised">Quantity in open outbound proposals.</param>
/// <param name="Incoming">Quantity on its way to the plant.</param>
/// <param name="IsShort">The plant has an open risk for the material or waits for a shipment, so it lends none.</param>
public sealed record StockPosition(InventoryItem Item, double Promised, double Incoming, bool IsShort)
{
    /// <summary>Whole units above the safety stock that are not promised yet; 0 for a plant short itself.</summary>
    public double Sendable => IsShort
        ? 0
        : Math.Max(0, Math.Floor(Item.Quantity - Item.SafetyStockThreshold - Promised));
}

/// <summary>A possible shipment from one donor.</summary>
public sealed record ShipmentPlan(InventoryItem Donor, double Quantity, decimal Cost, decimal Saving)
{
    public decimal Net => Saving - Cost;
}

/// <summary>The one rule set for which plant may send which material; used by the engine and the stock API.</summary>
public static class StockSelection
{
    /// <summary>Stock rows with their plant, for one material or for all.</summary>
    public static async Task<List<StockPosition>> LoadAsync(
        ApplicationDbContext db, string? materialCode = null, CancellationToken cancellationToken = default)
    {
        var items = await db.InventoryItems.Include(i => i.Plant)
            .Where(i => materialCode == null || i.MaterialCode == materialCode)
            .OrderBy(i => i.MaterialCode).ThenBy(i => i.PlantId)
            .ToListAsync(cancellationToken);
        var orders = await db.MaterialTransferOrders
            .Where(o => (o.Status == "Proposed" || o.Status == "InTransit") &&
                (materialCode == null || o.MaterialCode == materialCode))
            .Select(o => new { o.MaterialCode, o.FromPlantId, o.ToPlantId, o.Quantity, o.Status })
            .ToListAsync(cancellationToken);
        // An alert the plant's own buffer covers carries no risk and does not count.
        var risks = (await db.ExternalTelemetryAlerts
                .Where(a => !a.IsResolved && a.MaterialCode != null && a.TargetPlantId != null &&
                    (materialCode == null || a.MaterialCode == materialCode))
                .Select(a => new { a.MaterialCode, PlantId = a.TargetPlantId!.Value, a.RiskPenaltyAmount })
                .ToListAsync(cancellationToken))
            .Where(a => a.RiskPenaltyAmount > 0) // in memory: SQLite cannot compare decimals reliably
            .Select(a => (a.MaterialCode, a.PlantId))
            .ToHashSet();

        return items.Select(i =>
        {
            var inbound = orders.Where(o => o.MaterialCode == i.MaterialCode && o.ToPlantId == i.PlantId).ToList();
            return new StockPosition(i,
                orders.Where(o => o.Status == "Proposed" && o.MaterialCode == i.MaterialCode && o.FromPlantId == i.PlantId)
                    .Sum(o => o.Quantity),
                inbound.Where(o => o.Status == "InTransit").Sum(o => o.Quantity),
                inbound.Count > 0 || risks.Contains((i.MaterialCode, i.PlantId)));
        }).ToList();
    }

    /// <summary>Units missing once the delay is over, at least 1; 0 when the buffer above the safety stock covers it.</summary>
    public static double Shortfall(InventoryItem? target, double dailyConsumption, int delayHours)
    {
        double consumed = delayHours / 24.0 * dailyConsumption;
        if (target == null) return Math.Max(1, Math.Ceiling(consumed));

        // Stock left after the delay; the buffer above safety stock may already cover it.
        double projectedRemaining = target.Quantity - consumed;
        if (projectedRemaining >= target.SafetyStockThreshold) return 0;

        double lineDeficit = consumed - target.Quantity;
        double safetyGap = target.SafetyStockThreshold - Math.Max(0, projectedRemaining);
        return Math.Max(1, Math.Ceiling(Math.Max(lineDeficit, safetyGap)));
    }

    /// <summary>Daily use at the target; a target without a stock row is sized with the donor's rate.</summary>
    public static double DailyUse(InventoryItem? target, InventoryItem? donor) =>
        target?.DailyConsumptionRate ?? (donor is { DailyConsumptionRate: > 0 } ? donor.DailyConsumptionRate : 75);

    /// <summary>
    /// The shipment with the highest net gain, or null when no plant can lend. The caller checks that the
    /// gain is positive. <paramref name="positions"/> are the rows of one material.
    /// </summary>
    public static ShipmentPlan? BestPlan(IEnumerable<StockPosition> positions, InventoryItem? targetItem, Plant target,
        string transportMode, int delayHours) =>
        positions
            .Where(p => p.Item.PlantId != target.Id && p.Item.Plant != null && p.Sendable >= 1)
            .Select(p =>
            {
                var daily = DailyUse(targetItem, p.Item);
                var quantity = Math.Min(Shortfall(targetItem, daily, delayHours), p.Sendable);
                return new ShipmentPlan(p.Item, quantity,
                    CostModel.FreightCost(p.Item.Plant!, target, transportMode),
                    CostModel.MaterialDelayPenalty(p.Item.MaterialCode, quantity, daily, delayHours));
            })
            .OrderByDescending(p => p.Net).ThenByDescending(p => p.Quantity).ThenBy(p => p.Donor.PlantId)
            .FirstOrDefault();

    /// <summary>The shortest delay a profitable shipment answers, or null when none does within the limit.</summary>
    public static int? ShortestProfitableDelay(IReadOnlyCollection<StockPosition> positions, InventoryItem? targetItem,
        Plant target, string transportMode, int maxHours)
    {
        for (var hours = 1; hours <= maxHours; hours++)
        {
            if (BestPlan(positions, targetItem, target, transportMode, hours) is { Net: > 0 }) return hours;
        }
        return null;
    }
}
