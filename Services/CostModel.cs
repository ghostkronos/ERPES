using ERPES.ControlTower.Core.Entities;

namespace ERPES.ControlTower.Services;

/// <summary>
/// Deterministic cost assumptions. The system has no contract or invoice data, so these rates are
/// the single documented place that turns plant, stock and delay figures into euros.
/// </summary>
public static class CostModel
{
    /// <summary>Late-delivery penalty per unit that cannot be supplied during the delay.</summary>
    private static readonly Dictionary<string, decimal> PenaltyPerUnit = new()
    {
        ["CHIP-MCU-AUTO"] = 90m,
        ["SENSOR-LIDAR-F2"] = 400m,
        ["STEEL-COIL-S2"] = 60m,
        ["GEAR-BOX-EV"] = 500m
    };

    private const decimal DefaultPenaltyPerUnit = 100m;

    /// <summary>Penalty per missing specialist per day.</summary>
    private const decimal ShortagePenaltyPerWorkerDay = 3_000m;

    /// <summary>Fixed travel cost of one staff assignment.</summary>
    public const decimal StaffTravelCost = 200m;

    private const double RoadFactor = 1.3; // road distance versus straight line
    private const double EarthRadiusKm = 6371;

    /// <summary>
    /// Units consumed during the delay (at most the transferred quantity) times the unit penalty.
    /// </summary>
    public static decimal MaterialDelayPenalty(string materialCode, double quantity, double dailyConsumption, int delayHours)
    {
        // Units the plant would consume during the delay, capped by what is being moved.
        var affected = Math.Min(quantity, dailyConsumption * delayHours / 24.0);
        return Math.Round((decimal)Math.Max(0, affected) * RateFor(materialCode), 0);
    }

    /// <summary>
    /// Saving when only part of the order moves: every delivered unit counts until the units
    /// affected by the delay (already priced into <paramref name="fullSaving"/>) are covered.
    /// </summary>
    public static decimal PartialDeliverySaving(string materialCode, decimal fullSaving, double movedQuantity) =>
        Math.Min(fullSaving, Math.Round((decimal)movedQuantity * RateFor(materialCode), 0));

    /// <summary>Penalty for one unit of the material that cannot be supplied.</summary>
    public static decimal RateFor(string materialCode) =>
        PenaltyPerUnit.GetValueOrDefault(materialCode, DefaultPenaltyPerUnit);

    /// <summary>Fixed handling fee plus a per-kilometre rate over the estimated road distance.</summary>
    public static decimal FreightCost(Plant from, Plant to, string transportMode)
    {
        // Van is cheaper than the default truck rate.
        var (handling, perKm) = transportMode == "ExpressVan" ? (500m, 6m) : (900m, 9m);
        var roadKm = (decimal)(DistanceKm(from, to) * RoadFactor);
        return Math.Round(handling + perKm * roadKm, 0);
    }

    /// <summary>Penalty for leaving a number of specialist posts empty for a number of days.</summary>
    public static decimal WorkerShortagePenalty(int workers, int days) => workers * days * ShortagePenaltyPerWorkerDay;

    /// <summary>The number of posts behind a shortage penalty, the inverse of <see cref="WorkerShortagePenalty"/>.</summary>
    public static int WorkersShort(decimal penalty, int days) =>
        (int)Math.Round(penalty / (days * ShortagePenaltyPerWorkerDay));

    /// <summary>Cost of one assignment: daily allowance plus the fixed travel cost.</summary>
    public static decimal StaffCost(decimal dailyAllowance, int days) => dailyAllowance * days + StaffTravelCost;

    /// <summary>Great-circle distance in km (haversine) between two plants.</summary>
    private static double DistanceKm(Plant a, Plant b)
    {
        static double Radians(double degrees) => degrees * Math.PI / 180;
        var latitude = Math.Sin(Radians(b.Latitude - a.Latitude) / 2);
        var longitude = Math.Sin(Radians(b.Longitude - a.Longitude) / 2);
        var h = latitude * latitude + Math.Cos(Radians(a.Latitude)) * Math.Cos(Radians(b.Latitude)) * longitude * longitude;
        return 2 * EarthRadiusKm * Math.Asin(Math.Sqrt(h));
    }
}
