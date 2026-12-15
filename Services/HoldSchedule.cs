using ERPES.ControlTower.Core.Entities;
using ERPES.ControlTower.Infrastructure.Data;
using Microsoft.EntityFrameworkCore;

namespace ERPES.ControlTower.Services;

/// <summary>A hold on one route: a unit reaching this share inside [From, Until) waits until Until.</summary>
public sealed record RouteHold(double Share, DateTime From, DateTime Until, int AlertId);

/// <summary>Time a unit stands at one point of one trip, and the holds that cause it.</summary>
public sealed record RouteWait(double Share, DateTime From, DateTime Until, int[] AlertIds)
{
    public TimeSpan Length => Until - From;
}

/// <summary>One trip of a looping unit.</summary>
// Delay is the sum of all waits; arrival is departure plus travel plus delay.
public sealed record Trip(DateTime Departed, TimeSpan Travel, IReadOnlyList<RouteWait> Waits)
{
    public TimeSpan Delay => Waits.Aggregate(TimeSpan.Zero, (sum, w) => sum + w.Length);
    public DateTime Arrives => Departed + Travel + Delay;
}

/// <summary>
/// Where a looping unit is in its timetable, as a pure function of the clock and the holds. Units leave on
/// a fixed grid (every trip duration); a delayed trip makes the unit wait at its destination for the next
/// grid departure after it arrives.
/// </summary>
public static class HoldSchedule
{
    // Long enough for the trips a hold delayed to finish (no trip exceeds two weeks).
    private static readonly TimeSpan Memory = TimeSpan.FromDays(30);

    /// <summary>Holds that can still shape a trip, resolved or not.</summary>
    public static Task<List<ExternalTelemetryAlert>> LoadAsync(ApplicationDbContext db, DateTime simNow)
    {
        var cutoff = simNow - Memory;
        return db.ExternalTelemetryAlerts.AsNoTracking()
            .Where(a => a.LocationCode != null && a.HoldUntil > cutoff)
            .ToListAsync();
    }

    /// <summary>The holds that apply to one unit's route.</summary>
    // Join alerts to the unit's stops by location code.
    public static List<RouteHold> On(FleetUnit unit, IEnumerable<ExternalTelemetryAlert> alerts) => (
        from alert in alerts
        where alert.HoldFrom != null && EventCatalog.Applies(alert.EventType, alert.TransportCode, unit.Id)
        from stop in unit.Track.Stops
        where stop.Code == alert.LocationCode
        select new RouteHold(stop.Share, alert.HoldFrom!.Value, alert.HoldUntil!.Value, alert.Id)).ToList();

    /// <summary>Replays the unit's trips from before the first hold and returns the trip in progress at <paramref name="now"/>.</summary>
    public static Trip At(DateTime now, TimeSpan travel, double phase, IReadOnlyCollection<RouteHold> holds)
    {
        // Departures sit on a grid of one trip duration, shifted by the unit's phase.
        var period = travel.Ticks;
        var offset = (long)(phase * period);
        long Index(DateTime time) => (time.Ticks + offset) / period;
        DateTime Departure(long index) => new(index * period - offset, DateTimeKind.Utc);

        var index = Index(now);
        // Trips that ended before the first hold began are undisturbed, so the replay starts there.
        if (holds.Count > 0) index = Math.Min(index, Index(holds.Min(h => h.From) - travel));
        // Holds in route order so accumulated delay is applied front to back.
        var ordered = holds.OrderBy(h => h.Share).ThenBy(h => h.From).ToList();

        while (true)
        {
            // Next departure is the first grid slot after this trip arrives.
            var trip = Run(Departure(index), travel, ordered);
            var next = Math.Max(index + 1, (trip.Arrives.Ticks + offset + period - 1) / period);
            if (Departure(next) > now) return trip;
            index = next;
        }
    }

    /// <summary>Simulates one trip and records where it waits.</summary>
    private static Trip Run(DateTime departed, TimeSpan travel, List<RouteHold> ordered)
    {
        var waits = new List<RouteWait>();
        var delay = TimeSpan.Zero;
        foreach (var hold in ordered)
        {
            // When the unit reaches the hold, including delay already collected.
            var reached = departed + travel * hold.Share + delay;
            // A hold that starts while the unit already stands there extends that wait.
            if (reached < hold.From || reached >= hold.Until) continue;
            delay += hold.Until - reached;
            if (waits.Count > 0 && waits[^1].Share == hold.Share)
                waits[^1] = waits[^1] with { Until = hold.Until, AlertIds = [.. waits[^1].AlertIds, hold.AlertId] };
            else
                waits.Add(new RouteWait(hold.Share, reached, hold.Until, [hold.AlertId]));
        }
        return new Trip(departed, travel, waits);
    }
}
