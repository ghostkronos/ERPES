using ERPES.ControlTower.Core.Entities;
using ERPES.ControlTower.Infrastructure.Data;
using Microsoft.EntityFrameworkCore;

namespace ERPES.ControlTower.Services;

/// <summary>A staff order that is still only a proposal.</summary>
public sealed record ProposedMove(int WorkerId, string Role, int FromPlantId, int ToPlantId);

/// <summary>
/// Who is where, what each plant needs per role and what is already promised. Counts are taken from the
/// loaded workers on every call, so they follow moves made in the same unit of work.
/// </summary>
public sealed class Staffing
{
    // People asked for by shortages still open, on top of the normal requirement.
    private readonly Dictionary<(int PlantId, string Role), int> _demand = new();

    private Staffing(List<Plant> plants, List<Worker> workers)
    {
        Plants = plants;
        Workers = workers;
    }

    public IReadOnlyList<Plant> Plants { get; }
    public IReadOnlyList<Worker> Workers { get; }

    /// <summary>Carried-out assignments per worker since the last reset.</summary>
    public IReadOnlyDictionary<int, int> Assignments { get; private set; } = new Dictionary<int, int>();

    public IReadOnlyList<ProposedMove> Proposed { get; private set; } = [];

    /// <summary>Loads plants, workers, orders and open shortages with the given context.</summary>
    public static async Task<Staffing> LoadAsync(ApplicationDbContext db, CancellationToken cancellationToken = default)
    {
        var plants = await db.Plants.OrderBy(p => p.Id).ToListAsync(cancellationToken);
        var workers = await db.Workers.OrderBy(w => w.Id).ToListAsync(cancellationToken);
        var orders = await db.WorkerTransferOrders
            .Where(o => o.Status == "Proposed" || o.Status == "InTransit" || o.Status == "OnSite" || o.Status == "Completed")
            .Select(o => new { o.Id, o.WorkerId, o.FromPlantId, o.ToPlantId, o.Status })
            .ToListAsync(cancellationToken);
        var shortages = await db.ExternalTelemetryAlerts
            .Where(a => !a.IsResolved && a.SourceType == "Workforce" && a.TargetPlantId != null &&
                a.AssociatedWorkerTransferOrderId != null)
            .ToListAsync(cancellationToken);

        var roleByWorker = workers.ToDictionary(w => w.Id, w => w.RoleOrSkill);
        var staffing = new Staffing(plants, workers)
        {
            Assignments = orders.Where(o => o.Status != "Proposed")
                .GroupBy(o => o.WorkerId).ToDictionary(g => g.Key, g => g.Count()),
            Proposed = orders.Where(o => o.Status == "Proposed" && roleByWorker.ContainsKey(o.WorkerId))
                .Select(o => new ProposedMove(o.WorkerId, roleByWorker[o.WorkerId], o.FromPlantId, o.ToPlantId))
                .ToList()
        };
        foreach (var alert in shortages)
        {
            // Shortages of an earlier release carry no role: take it from the worker proposed for them.
            var role = RoleRequirements.Resolve(alert.TransportCode) ?? orders
                .Where(o => o.Id == alert.AssociatedWorkerTransferOrderId)
                .Select(o => roleByWorker.GetValueOrDefault(o.WorkerId))
                .FirstOrDefault();
            if (role == null) continue;
            var key = (alert.TargetPlantId!.Value, role);
            staffing._demand[key] = staffing._demand.GetValueOrDefault(key)
                + CostModel.WorkersShort(alert.RiskPenaltyAmount, WorkforceSelection.ProposalDays);
        }
        return staffing;
    }

    /// <summary>The normal requirement plus what open shortages ask for.</summary>
    public int Required(Plant plant, string role) =>
        RoleRequirements.For(plant, role) + _demand.GetValueOrDefault((plant.Id, role));

    /// <summary>People of the role on site, visitors included; travelling workers are nowhere.</summary>
    public int Present(Plant plant, string role) =>
        Workers.Count(w => w.CurrentPlantId == plant.Id && w.RoleOrSkill == role && w.Status != "InTransit");

    /// <summary>People of the role on their way to the plant.</summary>
    public int Incoming(Plant plant, string role) =>
        Workers.Count(w => w.CurrentPlantId == plant.Id && w.RoleOrSkill == role && w.Status == "InTransit");

    /// <summary>People of the role the plant still lacks once everyone on the way has arrived.</summary>
    public int Need(Plant plant, string role) =>
        Math.Max(0, Required(plant, role) - Present(plant, role) - Incoming(plant, role));

    /// <summary>Workers of other plants on site.</summary>
    public int Visitors(Plant plant) => Workers.Count(w =>
        w.CurrentPlantId == plant.Id && w.HomePlantId != plant.Id && w.Status == "OnAssignment");

    /// <summary>Own staff a plant can spare in total: visitors help the host but are never passed on as surplus.</summary>
    public int Surplus(Plant plant) => plant.CurrentWorkerCount - plant.RequiredWorkerCount - Visitors(plant);

    /// <summary>Own staff of one role above what the plant needs of that role.</summary>
    public int RoleSurplus(Plant plant, string role) => Workers.Count(w =>
        w.CurrentPlantId == plant.Id && w.HomePlantId == plant.Id && w.RoleOrSkill == role && w.Status != "InTransit")
        - Required(plant, role);

    public Plant? PlantOf(Worker worker) => Plants.FirstOrDefault(p => p.Id == worker.CurrentPlantId);
}

/// <summary>A profitable move that closes a role gap; nothing is stored until it is carried out.</summary>
public sealed record RotationSuggestion(
    int WorkerId, string WorkerName, int SkillScore, string Role, int FromPlantId, string FromCity,
    int ToPlantId, string ToCity, int Need, int DurationDays, decimal CostEur, decimal SavedEur, decimal NetEur);

/// <summary>The one rule set for who may be sent where; used by the engine and the workforce API.</summary>
public static class WorkforceSelection
{
    /// <summary>Length of a proposed assignment.</summary>
    public const int ProposalDays = 7;

    /// <summary>Whether the worker is still in the post-assignment rest.</summary>
    public static bool IsResting(Worker worker, DateTime simNow) => worker.RestUntil > simNow;

    /// <summary>Whether the worker agreed to mobility, is at work and is not resting.</summary>
    public static bool CanMove(Worker worker, DateTime simNow) =>
        worker.IsMobilityAccepted && worker.Status == "Active" && !IsResting(worker, simNow);

    /// <summary>Whether the plant keeps its total and its role requirement without one worker of the role.</summary>
    public static bool CanSpare(Staffing staffing, Plant plant, string role) =>
        staffing.Surplus(plant) > 0 && staffing.RoleSurplus(plant, role) > 0;

    /// <summary>Whether the penalty an assignment prevents is higher than its cost.</summary>
    public static bool IsProfitable(Worker worker, int days) =>
        CostModel.WorkerShortagePenalty(1, days) > CostModel.StaffCost(worker.MobilityAllowanceRate, days);

    /// <summary>
    /// Picks up to <paramref name="needed"/> eligible workers: least often assigned first, then cheapest,
    /// then most skilled. No donor goes below its total or role requirement. <paramref name="taken"/> holds
    /// workers already promised per plant and role, and is updated with the ones picked.
    /// </summary>
    public static List<Worker> Pick(IEnumerable<Worker> candidates, int needed, DateTime simNow,
        Staffing staffing, Dictionary<(int PlantId, string Role), int>? taken = null)
    {
        taken ??= new();
        var selected = new List<Worker>();
        var ranked = candidates
            .Where(w => CanMove(w, simNow))
            .OrderBy(w => staffing.Assignments.GetValueOrDefault(w.Id))
            .ThenBy(w => w.MobilityAllowanceRate)
            .ThenByDescending(w => w.SkillScore)
            .ThenBy(w => w.Id);

        // Take workers in rank order while their plant can still spare one.
        foreach (var worker in ranked)
        {
            if (selected.Count >= needed) break;
            if (staffing.PlantOf(worker) is not Plant plant) continue;

            var key = (plant.Id, worker.RoleOrSkill);
            var takenHere = taken.Where(t => t.Key.PlantId == plant.Id).Sum(t => t.Value);
            if (staffing.Surplus(plant) - takenHere <= 0 ||
                staffing.RoleSurplus(plant, worker.RoleOrSkill) - taken.GetValueOrDefault(key) <= 0) continue;

            taken[key] = taken.GetValueOrDefault(key) + 1;
            selected.Add(worker);
        }

        return selected;
    }

    /// <summary>
    /// Picks workers of one role for a plant among those nobody has proposed yet, leaving out
    /// assignments that would cost more than they prevent.
    /// </summary>
    public static List<Worker> PickFor(Plant target, string role, int needed, DateTime simNow, Staffing staffing,
        Dictionary<(int PlantId, string Role), int> taken, IReadOnlySet<int>? excluded = null) =>
        Pick(staffing.Workers.Where(w => w.RoleOrSkill == role && w.CurrentPlantId != target.Id &&
                IsProfitable(w, ProposalDays) && excluded?.Contains(w.Id) != true &&
                staffing.Proposed.All(p => p.WorkerId != w.Id)),
            needed, simNow, staffing, taken);

    /// <summary>Workers already promised in open proposals, per donor plant and role.</summary>
    public static Dictionary<(int PlantId, string Role), int> Promised(Staffing staffing) =>
        staffing.Proposed.GroupBy(p => (p.FromPlantId, p.Role)).ToDictionary(g => g.Key, g => g.Count());

    /// <summary>Profitable moves for every role gap no open proposal already answers; the largest gaps first.</summary>
    public static List<RotationSuggestion> Suggest(Staffing staffing, DateTime simNow)
    {
        var taken = Promised(staffing);
        var used = new HashSet<int>();
        var gaps = staffing.Plants
            .SelectMany(p => RoleRequirements.Roles.Select(role => (Plant: p, Role: role,
                Missing: staffing.Need(p, role) - staffing.Proposed.Count(o => o.ToPlantId == p.Id && o.Role == role))))
            .Where(g => g.Missing > 0)
            .OrderByDescending(g => g.Missing).ThenBy(g => g.Plant.Id);

        var suggestions = new List<RotationSuggestion>();
        foreach (var (plant, role, missing) in gaps)
        {
            foreach (var worker in PickFor(plant, role, missing, simNow, staffing, taken, used))
            {
                used.Add(worker.Id);
                var cost = CostModel.StaffCost(worker.MobilityAllowanceRate, ProposalDays);
                var saved = CostModel.WorkerShortagePenalty(1, ProposalDays);
                suggestions.Add(new RotationSuggestion(worker.Id, worker.FullName, worker.SkillScore, role,
                    worker.CurrentPlantId, staffing.PlantOf(worker)!.City, plant.Id, plant.City,
                    missing, ProposalDays, cost, saved, saved - cost));
            }
        }
        return suggestions;
    }

    /// <summary>Shortages other plants could answer now, with the most workers each could get.</summary>
    public static List<ShortageOption> AnswerableShortages(Staffing staffing, DateTime simNow) => staffing.Plants
        .SelectMany(p => RoleRequirements.Roles.Select(role => new ShortageOption(p.Id, role,
            PickFor(p, role, int.MaxValue, simNow, staffing, Promised(staffing)).Count)))
        .Where(o => o.MaxWorkers > 0)
        .ToList();
}

/// <summary>A plant and role for which workers could be proposed.</summary>
public sealed record ShortageOption(int PlantId, string Role, int MaxWorkers);
