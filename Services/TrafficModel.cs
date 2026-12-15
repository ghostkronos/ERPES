namespace ERPES.ControlTower.Services;

/// <summary>
/// Simulated road traffic: a fixed share of free-flow speed by hour of day in Türkiye (UTC+3).
/// Not measured data, and the dashboard labels it as a simulation.
/// </summary>
public static class TrafficModel
{
    private static readonly TimeSpan LocalOffset = TimeSpan.FromHours(3);

    /// <summary>Share of free-flow speed at a UTC instant, by local hour (rush hours are slowest).</summary>
    public static double SpeedShare(DateTime utc) => (utc + LocalOffset).Hour switch
    {
        >= 7 and < 10 => 0.65,
        >= 16 and < 20 => 0.6,
        >= 10 and < 16 => 0.85,
        >= 20 and < 23 => 0.9,
        _ => 1.0
    };

    /// <summary>Turkish traffic label for the speed share.</summary>
    public static string Level(DateTime utc) => SpeedShare(utc) switch
    {
        < 0.7 => "yoğun",
        < 0.9 => "orta",
        _ => "akıcı"
    };

    /// <summary>Arrival time of a trip that needs <paramref name="freeFlow"/> on an empty road.</summary>
    public static DateTime ArrivalAt(DateTime departureUtc, TimeSpan freeFlow)
    {
        // Step hour by hour: each hour covers its speed share of free-flow time; finish inside the hour that reaches the end.
        var time = departureUtc;
        var remaining = freeFlow;
        while (true)
        {
            var share = SpeedShare(time);
            var intoHour = TimeSpan.FromTicks(time.Ticks % TimeSpan.TicksPerHour);
            var step = TimeSpan.FromHours(1) - intoHour;
            var covered = step * share;
            if (covered >= remaining) return time + remaining / share;
            remaining -= covered;
            time += step;
        }
    }
}
