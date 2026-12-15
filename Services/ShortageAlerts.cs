using ERPES.ControlTower.Infrastructure.Data;
using Microsoft.EntityFrameworkCore;

namespace ERPES.ControlTower.Services;

/// <summary>Housekeeping for staff-shortage alerts.</summary>
public static class ShortageAlerts
{
    /// <summary>
    /// Closes staff-shortage alerts of plants that have no proposal left to decide, and refreshes their status.
    /// Save pending order changes first; the caller saves the result.
    /// </summary>
    public static async Task CloseWithoutProposalsAsync(ApplicationDbContext db, IEnumerable<int> plantIds)
    {
        // Per plant: skip while a worker proposal is still pending.
        foreach (var plantId in plantIds.Distinct())
        {
            if (await db.WorkerTransferOrders.AnyAsync(o => o.Status == "Proposed" && o.ToPlantId == plantId))
                continue;

            var open = await db.ExternalTelemetryAlerts
                .Where(a => !a.IsResolved && a.TargetPlantId == plantId)
                .ToListAsync();
            foreach (var alert in open.Where(a => a.SourceType == "Workforce"))
                alert.IsResolved = true;

            // Plant status follows the worst remaining open alert.
            var plant = await db.Plants.FindAsync(plantId);
            if (plant == null) continue;
            var remaining = open.Where(a => !a.IsResolved).Select(a => a.Severity).ToList();
            plant.Status = remaining.Any(s => string.Equals(s, "Critical", StringComparison.OrdinalIgnoreCase))
                ? "Critical"
                : remaining.Count > 0 ? "Warning" : "Normal";
        }
    }
}
