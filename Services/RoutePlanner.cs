using ERPES.ControlTower.Core.Entities;

namespace ERPES.ControlTower.Services;

/// <summary>A point on a route and the direction of travel there.</summary>
public record RoutePoint(double Latitude, double Longitude, double Heading);

/// <summary>Hand-written corridors and the geometry shared by travel times and map positions.</summary>
public static class RoutePlanner
{
    public const double TruckKmh = 70;
    public const double VanKmh = 85;
    private const double EarthRadiusKm = 6371;

    private static readonly double[][] IzmirToKocaeli =
    [
        [38.5020, 27.0250], [38.6500, 27.3800], [39.1200, 27.7200], [39.6484, 27.8826], [40.0200, 28.2200],
        [40.1800, 28.6000], [40.2500, 29.0600], [40.4800, 29.2500], [40.6800, 29.4600], [40.8028, 29.4307]
    ];

    private static readonly double[][] IzmirToBursa =
    [
        [38.5020, 27.0250], [38.6500, 27.3800], [39.1200, 27.7200], [39.6484, 27.8826], [40.0200, 28.2200],
        [40.1800, 28.6000], [40.2110, 28.9320]
    ];

    private static readonly double[][] BursaToKocaeli =
    [
        [40.2110, 28.9320], [40.4300, 29.1500], [40.6800, 29.4600], [40.8028, 29.4307]
    ];

    private static readonly Dictionary<(string From, string To), double[][]> Corridors = new()
    {
        [("PLANT-C", "PLANT-A")] = IzmirToKocaeli,
        [("PLANT-C", "PLANT-B")] = IzmirToBursa,
        [("PLANT-B", "PLANT-A")] = BursaToKocaeli
    };

    public static double[][] Between(Plant from, Plant to)
    {
        if (Corridors.TryGetValue((from.Code, to.Code), out var path)) return path;
        if (Corridors.TryGetValue((to.Code, from.Code), out var reverse)) return reverse.Reverse().ToArray();
        return [[from.Latitude, from.Longitude], [to.Latitude, to.Longitude]];
    }

    public static TimeSpan TravelTime(double[][] path, double kmh) => TimeSpan.FromHours(LengthKm(path) / kmh);

    /// <summary>Position after travelling the given share (0..1) of the path length.</summary>
    public static RoutePoint At(double[][] path, double share)
    {
        var remaining = LengthKm(path) * Math.Clamp(share, 0, 1);
        for (var i = 1; i < path.Length; i++)
        {
            var from = path[i - 1];
            var to = path[i];
            var segment = DistanceKm(from, to);
            if (remaining > segment && i < path.Length - 1)
            {
                remaining -= segment;
                continue;
            }
            var t = segment > 0 ? Math.Min(1, remaining / segment) : 0;
            var east = (to[1] - from[1]) * Math.Cos(from[0] * Math.PI / 180);
            var heading = (Math.Atan2(east, to[0] - from[0]) * 180 / Math.PI + 360) % 360;
            return new RoutePoint(from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t, Math.Round(heading));
        }
        return new RoutePoint(path[0][0], path[0][1], 0);
    }

    private static double LengthKm(double[][] path) => path.Zip(path.Skip(1), DistanceKm).Sum();

    private static double DistanceKm(double[] a, double[] b)
    {
        static double Radians(double degrees) => degrees * Math.PI / 180;
        var latitude = Math.Sin(Radians(b[0] - a[0]) / 2);
        var longitude = Math.Sin(Radians(b[1] - a[1]) / 2);
        var h = latitude * latitude + Math.Cos(Radians(a[0])) * Math.Cos(Radians(b[0])) * longitude * longitude;
        return 2 * EarthRadiusKm * Math.Asin(Math.Sqrt(h));
    }
}
