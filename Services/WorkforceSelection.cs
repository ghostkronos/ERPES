using ERPES.ControlTower.Core.Entities;
using ERPES.ControlTower.Infrastructure.Data;
using Microsoft.EntityFrameworkCore;

namespace ERPES.ControlTower.Services;

/// <summary>What selection needs to know beyond the candidates themselves.</summary>
/// <param name="Visitors">Workers from other plants on site, per host plant.</param>
/// <param name="Assignments">Carried-out assignments per worker since the last reset.</param>
public sealed record WorkforceHistory(
    IReadOnlyDictionary<int, int> Visitors,
    IReadOnlyDictionary<int, int> Assignments);

/// <summary>The one rule set for who may be sent where; used by the engine and the workforce API.</summary>
public static class WorkforceSelection
{
    /// <summary>Counts visitors per host plant and carried-out assignments per worker.</summary>
    public static async Task<WorkforceHistory> LoadHistoryAsync(
        ApplicationDbContext db, CancellationToken cancellationToken = default)
    {
        var visitors = await db.Workers
            .Where(w => w.Status == "OnAssignment" && w.CurrentPlantId != w.HomePlantId)
            .Select(w => w.CurrentPlantId)
            .ToListAsync(cancellationToken);
        var assigned = await db.WorkerTransferOrders
            .Where(o => o.Status == "InTransit" || o.Status == "OnSite" || o.Status == "Completed")
            .Select(o => o.WorkerId)
            .ToListAsync(cancellationToken);
        return new WorkforceHistory(CountById(visitors), CountById(assigned));
    }

    /// <summary>Occurrences per id.</summary>
    private static Dictionary<int, int> CountById(IEnumerable<int> ids) =>
        ids.GroupBy(id => id).ToDictionary(g => g.Key, g => g.Count());

    /// <summary>Own staff a plant can spare: visitors help the host but are never passed on as surplus.</summary>
    public static int Surplus(Plant plant, WorkforceHistory history) =>
        plant.CurrentWorkerCount - plant.RequiredWorkerCount - history.Visitors.GetValueOrDefault(plant.Id);

    /// <summary>Whether the worker is still in the post-assignment rest.</summary>
    public static bool IsResting(Worker worker, DateTime simNow) => worker.RestUntil > simNow;

    /// <summary>Whether the worker agreed to mobility, is at work and is not resting.</summary>
    public static bool CanMove(Worker worker, DateTime simNow) =>
        worker.IsMobilityAccepted && worker.Status == "Active" && !IsResting(worker, simNow);

    /// <summary>
    /// Picks up to <paramref name="needed"/> eligible workers: least often assigned first, then cheapest,
    /// then most skilled. No donor goes below its requirement. Candidates need <c>CurrentPlant</c> loaded.
    /// </summary>
    public static List<Worker> Pick(
        IEnumerable<Worker> candidates, int needed, DateTime simNow, WorkforceHistory history)
    {
        var selected = new List<Worker>();
        // Spare head count left per donor plant while picking.
        var remainingSurplusByPlant = new Dictionary<int, int>();
        // Fair rotation first, then cost, then skill.
        var ranked = candidates
            .Where(w => CanMove(w, simNow))
            .OrderBy(w => history.Assignments.GetValueOrDefault(w.Id))
            .ThenBy(w => w.MobilityAllowanceRate)
            .ThenByDescending(w => w.SkillScore)
            .ThenBy(w => w.Id);

        // Take workers in rank order while their plant can still spare one.
        foreach (var worker in ranked)
        {
            if (selected.Count >= needed) break;
            if (worker.CurrentPlant == null) continue;

            if (!remainingSurplusByPlant.TryGetValue(worker.CurrentPlantId, out int surplus))
            {
                surplus = Surplus(worker.CurrentPlant, history);
            }
            if (surplus <= 0) continue;

            remainingSurplusByPlant[worker.CurrentPlantId] = surplus - 1;
            selected.Add(worker);
        }

        return selected;
    }
}
