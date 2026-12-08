using ERPES.ControlTower.Core.Entities;

namespace ERPES.ControlTower.Services;

/// <summary>
/// The only place where staff orders move head counts and capacity. A travelling worker is counted at no
/// plant: plant head counts plus workers in transit always equal all workers. The caller saves.
/// </summary>
public static class WorkforceMovement
{
    private static readonly TimeSpan Rest = TimeSpan.FromHours(72);

    /// <summary>Leaves the donor now; the assignment lasts <paramref name="duration"/> from arrival.</summary>
    public static void Depart(
        WorkerTransferOrder order, Worker worker, Plant from, Plant to, DateTime simNow, TimeSpan duration)
    {
        order.Status = "InTransit";
        order.DepartedAt = simNow;
        order.ArrivesAt = TrafficModel.ArrivalAt(simNow, RoutePlanner.TravelTime(
            RoutePlanner.Between(from, to), RoutePlanner.VanKmh));
        order.StartDate = order.ArrivesAt.Value;
        order.EndDate = order.StartDate + duration;

        worker.Status = "InTransit";
        worker.CurrentPlantId = to.Id;
        Leave(from);
    }

    public static void Arrive(WorkerTransferOrder order, Worker worker, Plant to)
    {
        order.Status = "OnSite";
        worker.Status = "OnAssignment";
        to.CurrentWorkerCount++;
        to.ActiveCapacityPercent = Math.Round(Math.Max(60.0, to.ActiveCapacityPercent - 6.5), 1);
    }

    /// <summary>
    /// Instant way home, at the end of the assignment or on recall. Only someone who reached the site
    /// has to rest afterwards; a recall on the way ends as "Recalled", which counts as never carried out.
    /// </summary>
    public static void Return(WorkerTransferOrder order, Worker worker, Plant host, Plant home, DateTime at)
    {
        bool reached = order.Status == "OnSite";
        if (reached)
        {
            host.CurrentWorkerCount = Math.Max(0, host.CurrentWorkerCount - 1);
            host.ActiveCapacityPercent = Math.Round(Math.Min(115.0, host.ActiveCapacityPercent + 6.5), 1);
            worker.RestUntil = at + Rest;
        }
        home.CurrentWorkerCount++;
        home.ActiveCapacityPercent = Math.Round(Math.Max(60.0, home.ActiveCapacityPercent - 5.5), 1);

        order.Status = reached ? "Completed" : "Recalled";
        // Recalled on the way: the assignment never started.
        if (order.StartDate > at) order.StartDate = at;
        order.EndDate = at;
        worker.Status = "Active";
        worker.CurrentPlantId = home.Id;
    }

    private static void Leave(Plant donor)
    {
        donor.CurrentWorkerCount = Math.Max(0, donor.CurrentWorkerCount - 1);
        donor.ActiveCapacityPercent = Math.Round(Math.Min(115.0, donor.ActiveCapacityPercent + 5.5), 1);
    }
}
