using System.Text.Json;
using ERPES.ControlTower.Core.Entities;

namespace ERPES.ControlTower.Services;

/// <summary>A point on a route and the direction of travel there.</summary>
public record RoutePoint(double Latitude, double Longitude, double Heading);

/// <summary>Plant-to-plant roads and the geometry shared by travel times and map positions.</summary>
public static class RoutePlanner
{
    public const double TruckKmh = 70;
    public const double VanKmh = 85;
    private const double EarthRadiusKm = 6371;

    // Road geometry for every plant pair, generated once from OSRM (OpenStreetMap data).
    private static readonly Dictionary<string, double[][]> Roads = LoadRoads();

    /// <summary>Stored road between two plants, or a straight line when none is stored.</summary>
    public static double[][] Between(Plant from, Plant to) =>
        Road(from.Code, to.Code) ?? [[from.Latitude, from.Longitude], [to.Latitude, to.Longitude]];

    /// <summary>The stored road between two plant codes, or null.</summary>
    public static double[][]? Road(string from, string to)
    {
        if (Roads.TryGetValue($"{from}>{to}", out var path)) return path;
        return Roads.TryGetValue($"{to}>{from}", out var reverse) ? reverse.Reverse().ToArray() : null;
    }

    /// <summary>Reads the embedded road-routes.json resource.</summary>
    private static Dictionary<string, double[][]> LoadRoads()
    {
        using var stream = typeof(RoutePlanner).Assembly.GetManifestResourceStream("road-routes.json")
            ?? throw new InvalidOperationException("The embedded road routes are missing.");
        return JsonSerializer.Deserialize<Dictionary<string, double[][]>>(stream)!;
    }

    /// <summary>Driving time of a path at a constant speed.</summary>
    public static TimeSpan TravelTime(double[][] path, double kmh) => TimeSpan.FromHours(LengthKm(path) / kmh);

    /// <summary>Position after travelling the given share (0..1) of the path length.</summary>
    public static RoutePoint At(double[][] path, double share)
    {
        // Walk the segments until the remaining distance falls inside one.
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
            // Bearing of the segment in degrees, with longitude scaled by latitude.
            var east = (to[1] - from[1]) * Math.Cos(from[0] * Math.PI / 180);
            var heading = (Math.Atan2(east, to[0] - from[0]) * 180 / Math.PI + 360) % 360;
            return new RoutePoint(from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t, Math.Round(heading));
        }
        return new RoutePoint(path[0][0], path[0][1], 0);
    }

    /// <summary>Total path length in km.</summary>
    public static double LengthKm(double[][] path) => path.Zip(path.Skip(1), DistanceKm).Sum();

    /// <summary>Great-circle distance in km (haversine) between two [latitude, longitude] points.</summary>
    public static double DistanceKm(double[] a, double[] b)
    {
        static double Radians(double degrees) => degrees * Math.PI / 180;
        var latitude = Math.Sin(Radians(b[0] - a[0]) / 2);
        var longitude = Math.Sin(Radians(b[1] - a[1]) / 2);
        var h = latitude * latitude + Math.Cos(Radians(a[0])) * Math.Cos(Radians(b[0])) * longitude * longitude;
        return 2 * EarthRadiusKm * Math.Asin(Math.Sqrt(h));
    }
}
