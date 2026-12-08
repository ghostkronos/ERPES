using ERPES.ControlTower.Core.Entities;
using ERPES.ControlTower.Infrastructure.Data;
using Microsoft.EntityFrameworkCore;

namespace ERPES.ControlTower.Services;

/// <summary>Supply disruptions recorded so far and how many an approved transfer covered.</summary>
public record DisruptionCoverage(int Total, int Covered)
{
    /// <summary>The delivery KPI: share of disruptions covered; 100 when none are recorded.</summary>
    public double Percent => Total == 0 ? 100 : Math.Round(100.0 * Covered / Total, 1);
}

/// <summary>Every KPI is derived from stored records; nothing is incremented or hard-coded.</summary>
public static class KpiCalculator
{
    private static bool IsExecuted(string status) => status is "InTransit" or "Delivered" or "Completed";

    /// <summary>What one order counts as saved: nothing unless it was carried out.</summary>
    public static decimal Saved(string status, decimal preventedPenalty) => IsExecuted(status) ? preventedPenalty : 0;

    /// <summary>What was saved against one alert; null when no order of it can count.</summary>
    public static decimal? AlertSaved(
        ExternalTelemetryAlert alert,
        IReadOnlyDictionary<int, MaterialTransferOrder> materials,
        IReadOnlyCollection<WorkerTransferOrder> workers)
    {
        if (alert.AssociatedMaterialTransferOrderId is int materialId)
            return materials.TryGetValue(materialId, out var order) && IsExecuted(order.Status)
                ? order.PreventedPenaltyAmount
                : null;

        var first = workers.FirstOrDefault(o => o.Id == alert.AssociatedWorkerTransferOrderId);
        if (first == null) return null;
        // Orders proposed together answer the same shortage; their savings add up.
        return workers
            .Where(o => o.ToPlantId == first.ToPlantId &&
                (o.CreatedAt - first.CreatedAt).Duration() < TimeSpan.FromSeconds(5))
            .Sum(o => Saved(o.Status, o.PreventedPenaltyAmount));
    }

    /// <summary>
    /// Saves pending changes and the KPIs derived from them in one transaction, so readers never
    /// see one without the other.
    /// </summary>
    public static async Task SaveWithKpisAsync(ApplicationDbContext db, CancellationToken cancellationToken = default)
    {
        // Joins the caller's transaction when one is open; the caller then commits.
        await using var transaction = db.Database.CurrentTransaction == null
            ? await db.Database.BeginTransactionAsync(cancellationToken)
            : null;
        await db.SaveChangesAsync(cancellationToken);
        await RefreshAsync(db, cancellationToken);
        await db.SaveChangesAsync(cancellationToken);
        if (transaction != null) await transaction.CommitAsync(cancellationToken);
    }

    /// <summary>Recomputes the KPI row from saved records; the caller saves the result.</summary>
    private static async Task RefreshAsync(ApplicationDbContext db, CancellationToken cancellationToken = default)
    {
        var kpi = await db.OperationalKpis.FirstOrDefaultAsync(cancellationToken);
        if (kpi == null) return;

        // One round trip for plants and stock: the database may be far from the app.
        var plants = await db.Plants.Include(p => p.InventoryItems).ToListAsync(cancellationToken);
        if (plants.Count > 0)
        {
            kpi.MultiPlantWorkloadVariance = Math.Round(
                plants.Max(p => p.ActiveCapacityPercent) - plants.Min(p => p.ActiveCapacityPercent), 1);
        }

        var inventory = plants.SelectMany(p => p.InventoryItems).ToList();
        if (inventory.Count > 0)
        {
            kpi.AverageTimeToSurviveDays = Math.Round(inventory.Min(i => i.TimeToSurviveDays), 1);
        }

        // Summed in memory: SQLite cannot aggregate decimal columns.
        var materials = await db.MaterialTransferOrders.ToListAsync(cancellationToken);
        var workers = await db.WorkerTransferOrders.ToListAsync(cancellationToken);
        var executedMaterials = materials.Where(o => IsExecuted(o.Status)).ToList();
        var executedWorkers = workers.Where(o => IsExecuted(o.Status)).ToList();

        kpi.TotalAvoidedPenaltyEur = executedMaterials.Sum(o => o.PreventedPenaltyAmount)
            + executedWorkers.Sum(o => o.PreventedPenaltyAmount);
        kpi.TotalEmergencyLogisticsCostEur = executedMaterials.Sum(o => o.EstimatedCost)
            + executedWorkers.Sum(o => o.EstimatedCost);
        kpi.MobileWorkersDeployed = workers.Count(o => o.Status == "InTransit");
        var alerts = await db.ExternalTelemetryAlerts
            .Where(a => !a.IsResolved ||
                a.AssociatedMaterialTransferOrderId != null || a.AssociatedWorkerTransferOrderId != null)
            .ToListAsync(cancellationToken);
        kpi.ActiveCrisisCount = alerts.Count(a => !a.IsResolved);
        kpi.OtifPercent = Coverage(alerts, materials, workers).Percent;
        kpi.UpdatedAt = DateTime.UtcNow;
    }

    /// <summary>
    /// A disruption is an alert that came with a recommendation. It is covered once closed with a
    /// transfer carried out in full; rejected, partial or abandoned recommendations do not count.
    /// </summary>
    public static DisruptionCoverage Coverage(
        IEnumerable<ExternalTelemetryAlert> alerts,
        IEnumerable<MaterialTransferOrder> materialOrders,
        IReadOnlyCollection<WorkerTransferOrder> workers)
    {
        var disruptions = alerts
            .Where(a => a.AssociatedMaterialTransferOrderId != null || a.AssociatedWorkerTransferOrderId != null)
            .ToList();
        var materials = materialOrders.ToDictionary(o => o.Id);

        // Covered in full: what was carried out saves the whole amount at risk. A partial shipment,
        // a rejected or cancelled proposal or a shorter assignment all fall short.
        bool IsCovered(ExternalTelemetryAlert alert) =>
            alert.IsResolved && AlertSaved(alert, materials, workers) >= alert.RiskPenaltyAmount;

        return new DisruptionCoverage(disruptions.Count, disruptions.Count(IsCovered));
    }
}
