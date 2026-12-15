using System.Text.Json;

namespace ERPES.ControlTower.Services;

/// <summary>Plant identity as used by the fleet catalog.</summary>
public sealed record CatalogPlant(string Code, int Id, string Name, string City);

/// <summary>A named place (port, airport, checkpoint...) with its [latitude, longitude].</summary>
public sealed record FleetLocation(string Code, string Name, string Kind, double[] At);

/// <summary>A location a route passes and how far along (share of the path length) it lies.</summary>
public sealed record RouteStop(string Code, double Share);

/// <summary>A route polyline and the places it passes.</summary>
public sealed record FleetTrack(double[][] Path, RouteStop[] Stops);

/// <summary>Common base of ships, aircraft and trucks in the catalog.</summary>
public abstract class FleetUnit
{
    public string Plant { get; init; } = string.Empty;
    public string Cargo { get; init; } = string.Empty;
    public FleetTrack Track { get; set; } = null!;
    /// <summary>Callsign, MMSI or vehicle code.</summary>
    public abstract string Id { get; }
    public abstract double Kmh { get; set; }
    public TimeSpan Travel => RoutePlanner.TravelTime(Track.Path, Kmh);
    // A stable offset per unit, so they are not all at the same stage of their trips.
    public double Phase => (Id.Aggregate(0, (sum, c) => sum * 31 + c) & 0x7fffffff) % 997 / 997.0;
}

/// <summary>A catalog cargo ship, routed over the sea lanes.</summary>
public sealed class ShipSpec : FleetUnit
{
    public string Mmsi { get; init; } = string.Empty;
    public string Name { get; init; } = string.Empty;
    public string Flag { get; init; } = string.Empty;
    public string From { get; init; } = string.Empty;
    public string To { get; init; } = string.Empty;
    public string Material { get; init; } = string.Empty;
    public string Agency { get; init; } = string.Empty;
    public double Knots { get; init; }
    public override string Id => Mmsi;
    public override double Kmh { get => Knots * 1.852; set { } }
}

/// <summary>A catalog cargo flight following a fixed list of waypoints.</summary>
public sealed class AircraftSpec : FleetUnit
{
    public string Callsign { get; init; } = string.Empty;
    public string Icao24 { get; init; } = string.Empty;
    public string Country { get; init; } = string.Empty;
    /// <summary>Location codes and [latitude, longitude] pairs.</summary>
    public JsonElement[] Path { get; init; } = [];
    public string Material { get; init; } = string.Empty;
    public string Operator { get; init; } = string.Empty;
    public double Altitude { get; init; }
    public double Knots { get; init; }
    public override string Id => Callsign;
    public override double Kmh { get => Knots * 1.852; set { } }
}

/// <summary>A catalog truck on a stored road or an explicit path.</summary>
public sealed class TruckSpec : FleetUnit
{
    public string Code { get; init; } = string.Empty;
    public string Plate { get; init; } = string.Empty;
    public string Type { get; init; } = string.Empty;
    public string Driver { get; init; } = string.Empty;
    public string Phone { get; init; } = string.Empty;
    public string? Origin { get; init; }
    public string Source { get; init; } = string.Empty;
    public string Quantity { get; init; } = string.Empty;
    /// <summary>Two plant codes: the unit drives the stored road between them.</summary>
    public string[]? Between { get; init; }
    public JsonElement[]? Path { get; init; }
    public override string Id => Code;
    public override double Kmh { get; set; }
}

/// <summary>
/// The simulated company fleet and the named places it passes (fleet-catalog.json). Static data: no unit
/// here is stored in the database, and nothing is real traffic.
/// </summary>
public static class FleetCatalog
{
    // A road passes a checkpoint when it comes this close to it.
    private const double RoadCheckpointKm = 8;

    private sealed record Data(
        CatalogPlant[] Plants,
        FleetLocation[] Locations,
        Dictionary<string, double[]> Points,
        string[][] SeaLanes,
        ShipSpec[] Ships,
        AircraftSpec[] Aircraft,
        TruckSpec[] Road);

    // Loaded once at startup from the embedded JSON.
    private static readonly Data Catalog = Load();
    private static readonly Dictionary<string, FleetLocation> ByCode = Catalog.Locations.ToDictionary(l => l.Code);

    static FleetCatalog() => BuildTracks();

    public static IReadOnlyList<CatalogPlant> Plants => Catalog.Plants;
    public static IReadOnlyList<ShipSpec> Ships => Catalog.Ships;
    public static IReadOnlyList<AircraftSpec> Aircraft => Catalog.Aircraft;
    public static IReadOnlyList<TruckSpec> Trucks => Catalog.Road;
    public static IEnumerable<FleetUnit> Units => Ships.Cast<FleetUnit>().Concat(Aircraft).Concat(Trucks);

    /// <summary>Plant by code; throws if unknown.</summary>
    public static CatalogPlant Plant(string code) => Catalog.Plants.First(p => p.Code == code);

    /// <summary>Place by code, or null.</summary>
    public static FleetLocation? Location(string? code) => code != null ? ByCode.GetValueOrDefault(code) : null;

    /// <summary>Reads the embedded fleet-catalog.json resource.</summary>
    private static Data Load()
    {
        using var stream = typeof(FleetCatalog).Assembly.GetManifestResourceStream("fleet-catalog.json")
            ?? throw new InvalidOperationException("The embedded fleet catalog is missing.");
        return JsonSerializer.Deserialize<Data>(stream, new JsonSerializerOptions { PropertyNameCaseInsensitive = true })!;
    }

    /// <summary>Computes every unit's route and stops once at startup.</summary>
    private static void BuildTracks()
    {
        // Build an undirected sea-lane graph.
        var lanes = new Dictionary<string, HashSet<string>>();
        foreach (var lane in Catalog.SeaLanes)
        {
            for (var i = 1; i < lane.Length; i++)
            {
                Link(lane[i - 1], lane[i]);
                Link(lane[i], lane[i - 1]);
            }
        }
        void Link(string from, string to)
        {
            if (!lanes.TryGetValue(from, out var next)) lanes[from] = next = [];
            next.Add(to);
        }

        // Ships follow the shortest lane path; aircraft and trucks use their own waypoints.
        foreach (var ship in Catalog.Ships)
        {
            var nodes = Shortest(lanes, ship.From, ship.To);
            ship.Track = Track(nodes.Select(n => (Point(n), ByCode.ContainsKey(n) ? n : null)).ToList());
        }
        foreach (var plane in Catalog.Aircraft) plane.Track = Track(plane.Path.Select(Entry).ToList());
        foreach (var truck in Catalog.Road)
        {
            var path = truck.Between is [var from, var to]
                ? RoutePlanner.Road(from, to) ?? throw new InvalidOperationException($"No stored road for {truck.Code}.")
                : truck.Path!.Select(e => Entry(e).Point).ToArray();
            truck.Track = new FleetTrack(path, Checkpoints(path));
        }
    }

    /// <summary>Coordinates of a place code or an unnamed lane point.</summary>
    private static double[] Point(string node) =>
        ByCode.TryGetValue(node, out var location) ? location.At : Catalog.Points[node];

    /// <summary>Reads a path entry: a place code string or a raw [lat, lon] pair.</summary>
    private static (double[] Point, string? Code) Entry(JsonElement entry) =>
        entry.ValueKind == JsonValueKind.String
            ? (Point(entry.GetString()!), entry.GetString())
            : ([entry[0].GetDouble(), entry[1].GetDouble()], null);

    /// <summary>Builds a track and records each named node as a stop at its share of the path length.</summary>
    private static FleetTrack Track(List<(double[] Point, string? Code)> nodes)
    {
        var path = nodes.Select(n => n.Point).ToArray();
        var length = RoutePlanner.LengthKm(path);
        var stops = new List<RouteStop>();
        var travelled = 0.0;
        for (var i = 0; i < nodes.Count; i++)
        {
            if (i > 0) travelled += RoutePlanner.DistanceKm(path[i - 1], path[i]);
            if (nodes[i].Code is string code) stops.Add(new RouteStop(code, Math.Min(1, travelled / length)));
        }
        return new FleetTrack(path, stops.ToArray());
    }

    /// <summary>Finds road and customs places close enough to a road path to count as stops.</summary>
    private static RouteStop[] Checkpoints(double[][] path)
    {
        var length = RoutePlanner.LengthKm(path);
        var stops = new List<RouteStop>();
        // For each checkpoint, find the closest point along the path.
        foreach (var location in Catalog.Locations.Where(l => l.Kind is "road" or "customs"))
        {
            var best = double.MaxValue;
            var bestShare = 0.0;
            var travelled = 0.0;
            for (var i = 1; i < path.Length; i++)
            {
                var from = path[i - 1];
                var to = path[i];
                var segment = RoutePlanner.DistanceKm(from, to);
                // Nearest point of the segment, on a locally flat map.
                var shrink = Math.Cos(from[0] * Math.PI / 180);
                var (dx, dy) = ((to[1] - from[1]) * shrink, to[0] - from[0]);
                var squared = dx * dx + dy * dy;
                var t = squared > 0
                    ? Math.Clamp(((location.At[1] - from[1]) * shrink * dx + (location.At[0] - from[0]) * dy) / squared, 0, 1)
                    : 0;
                var distance = RoutePlanner.DistanceKm(
                    [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t], location.At);
                if (distance < best)
                {
                    best = distance;
                    bestShare = (travelled + segment * t) / length;
                }
                travelled += segment;
            }
            if (best <= RoadCheckpointKm) stops.Add(new RouteStop(location.Code, Math.Min(1, bestShare)));
        }
        return stops.OrderBy(s => s.Share).ToArray();
    }

    // Dijkstra over the sea lanes. A port is never sailed through, only from or to.
    private static List<string> Shortest(Dictionary<string, HashSet<string>> lanes, string from, string to)
    {
        var distance = new Dictionary<string, double> { [from] = 0 };
        var previous = new Dictionary<string, string>();
        // Shortest-path search over lanes.
        var queue = new PriorityQueue<string, double>();
        queue.Enqueue(from, 0);
        while (queue.TryDequeue(out var node, out var reached))
        {
            if (node == to) break;
            if (reached > distance[node]) continue;
            if (node != from && ByCode.TryGetValue(node, out var passed) && passed.Kind == "port") continue;
            foreach (var next in lanes[node])
            {
                var total = reached + RoutePlanner.DistanceKm(Point(node), Point(next));
                if (distance.TryGetValue(next, out var known) && known <= total) continue;
                distance[next] = total;
                previous[next] = node;
                queue.Enqueue(next, total);
            }
        }
        // Walk back from the destination to rebuild the route.
        var route = new List<string> { to };
        while (route[0] != from)
        {
            route.Insert(0, previous.TryGetValue(route[0], out var step)
                ? step
                : throw new InvalidOperationException($"No sea lane from {from} to {to}."));
        }
        return route;
    }
}
