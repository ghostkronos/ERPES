using System.Text.Json;
using ERPES.ControlTower.Core.DTOs;

namespace ERPES.ControlTower.Services;

/// <summary>
/// Cached live cargo flights from public ADS-B feeds. Requests are answered from the cache while a
/// single background refresh runs, so a slow or blocked provider never delays the dashboard.
/// </summary>
public sealed class LiveCargoFeed
{
    public const string ClientName = "flight-feed";

    // Western and central Turkey, the Aegean and the nearby approaches.
    // Flights outside this box are ignored.
    private const double MinLat = 35.5, MaxLat = 43.5, MinLon = 24.5, MaxLon = 35.5;
    private const int MaxFlights = 60;

    private static readonly TimeSpan RefreshInterval = TimeSpan.FromSeconds(30);
    private static readonly TimeSpan ProviderCooldown = TimeSpan.FromMinutes(2);
    private static readonly TimeSpan StaleAfter = TimeSpan.FromMinutes(3);
    private static readonly TimeSpan EmptyCacheWait = TimeSpan.FromSeconds(2);

    private sealed record Provider(string Name, string Url, bool IsOpenSky);
    private sealed record Snapshot(IReadOnlyList<AircraftPositionDto> Flights, string Source, DateTime FetchedAt);

    private readonly IHttpClientFactory _clients;
    private readonly ILogger<LiveCargoFeed> _logger;
    private readonly bool _enabled;
    private readonly Provider[] _providers;
    private readonly Dictionary<string, DateTime> _retryAfter = new(); // touched only by the running refresh
    private readonly object _gate = new();

    private Task _refresh = Task.CompletedTask;
    private DateTime _lastAttempt = DateTime.MinValue;
    private volatile Snapshot? _snapshot;

    /// <summary>Reads provider URLs and the enable switch from configuration.</summary>
    public LiveCargoFeed(IHttpClientFactory clients, IConfiguration configuration, ILogger<LiveCargoFeed> logger)
    {
        _clients = clients;
        _logger = logger;
        // Set Radar:LiveAircraft=false to run without calling public flight feeds.
        _enabled = configuration.GetValue("Radar:LiveAircraft", true);
        // Providers in priority order; the first that answers wins.
        _providers =
        [
            new("adsb.fi", configuration["Radar:AdsbFiUrl"]
                ?? "https://opendata.adsb.fi/api/v3/lat/39.5/lon/30.0/dist/250", false),
            new("adsb.lol", configuration["Radar:AdsbUrl"]
                ?? "https://api.adsb.lol/v2/point/39.5/30.0/250", false),
            new("OpenSky", configuration["Radar:OpenSkyUrl"]
                ?? "https://opensky-network.org/api/states/all?lamin=35.5&lomin=24.5&lamax=43.5&lomax=35.5", true),
        ];
    }

    /// <summary>Cached flights and a Turkish status line; starts a background refresh when one is due.</summary>
    public async Task<(IReadOnlyList<AircraftPositionDto> Flights, string Status)> GetAsync()
    {
        if (!_enabled) return ([], "Canlı uçuş verisi kapalı");

        Task refresh;
        lock (_gate)
        {
            // Start at most one refresh per interval.
            if (_refresh.IsCompleted && DateTime.UtcNow - _lastAttempt >= RefreshInterval)
            {
                _lastAttempt = DateTime.UtcNow;
                _refresh = Task.Run(RefreshAsync);
            }
            refresh = _refresh;
        }

        // A request waits, briefly, only when there is nothing usable: the first load or after an idle spell.
        if (!IsUsable(_snapshot)) await Task.WhenAny(refresh, Task.Delay(EmptyCacheWait));

        var snapshot = _snapshot;
        if (!IsUsable(snapshot))
            return ([], "Canlı uçuş verisi şu an alınamıyor");
        return (snapshot!.Flights, snapshot.Flights.Count == 0
            ? $"Şu an bölgede kargo uçuşu görünmüyor (kaynak: {snapshot.Source})"
            : $"Canlı kargo uçuşları: {snapshot.Source}");
    }

    /// <summary>Whether the cached snapshot is recent enough to serve.</summary>
    private static bool IsUsable(Snapshot? snapshot) =>
        snapshot != null && DateTime.UtcNow - snapshot.FetchedAt <= StaleAfter;

    /// <summary>Tries each provider in turn and caches the first valid answer; failing providers cool down.</summary>
    private async Task RefreshAsync()
    {
        foreach (var provider in _providers)
        {
            if (_retryAfter.TryGetValue(provider.Name, out var until) && DateTime.UtcNow < until) continue;
            try
            {
                using var client = _clients.CreateClient(ClientName);
                using var response = await client.GetAsync(provider.Url);
                response.EnsureSuccessStatusCode();
                await using var body = await response.Content.ReadAsStreamAsync();
                using var document = await JsonDocument.ParseAsync(body);

                var flights = provider.IsOpenSky ? ReadOpenSky(document.RootElement) : ReadAdsb(document.RootElement);
                // An empty list is a valid answer: no cargo flight is in the area right now.
                _snapshot = new Snapshot(
                    flights.Take(MaxFlights).ToList(), provider.Name, DateTime.UtcNow);
                return;
            }
            catch (Exception ex)
            {
                _retryAfter[provider.Name] = DateTime.UtcNow + ProviderCooldown;
                _logger.LogWarning("Flight feed {Provider} failed: {Message}", provider.Name, ex.Message);
            }
        }
    }

    /// <summary>Parses the adsb.fi / adsb.lol format and keeps cargo flights.</summary>
    private static IEnumerable<AircraftPositionDto> ReadAdsb(JsonElement root)
    {
        if (!root.TryGetProperty("ac", out var list) || list.ValueKind != JsonValueKind.Array)
            throw new JsonException("Missing aircraft list.");

        var flights = new List<AircraftPositionDto>();
        foreach (var ac in list.EnumerateArray())
        {
            var latitude = Number(ac, "lat");
            var longitude = Number(ac, "lon");
            if (latitude == null || longitude == null) continue;

            // These feeds report no country of registration. alt_baro is "ground" for taxiing aircraft.
            var flight = ToCargoFlight(Text(ac, "hex"), Text(ac, "flight"), string.Empty, latitude.Value, longitude.Value,
                (Number(ac, "alt_baro") ?? 0) * 0.3048, Number(ac, "gs") ?? 0, Number(ac, "track") ?? 0);
            if (flight == null) continue;
            flight.AircraftType = Text(ac, "t");
            flight.Registration = Text(ac, "r");
            flights.Add(flight);
        }
        return flights;
    }

    /// <summary>Parses OpenSky state vectors (fixed array positions) and keeps cargo flights.</summary>
    private static IEnumerable<AircraftPositionDto> ReadOpenSky(JsonElement root)
    {
        if (!root.TryGetProperty("states", out var states))
            throw new JsonException("Missing state list.");
        // OpenSky sends null instead of an empty list.
        if (states.ValueKind != JsonValueKind.Array) return [];

        var flights = new List<AircraftPositionDto>();
        foreach (var state in states.EnumerateArray())
        {
            if (state[5].ValueKind != JsonValueKind.Number || state[6].ValueKind != JsonValueKind.Number) continue;

            double At(int index) => state[index].ValueKind == JsonValueKind.Number ? state[index].GetDouble() : 0;
            var flight = ToCargoFlight(state[0].GetString() ?? string.Empty, state[1].GetString() ?? string.Empty,
                state[2].GetString() ?? string.Empty, At(6), At(5), At(7), At(9) * 1.94384, At(10));
            if (flight != null) flights.Add(flight);
        }
        return flights;
    }

    /// <summary>Maps a raw flight to a DTO, or null when it is not a cargo operator inside the area.</summary>
    private static AircraftPositionDto? ToCargoFlight(
        string icao, string callsign, string country, double lat, double lon,
        double altitudeMeters, double velocityKnots, double heading)
    {
        callsign = callsign.Trim();
        var operatorName = CargoOperators.NameFor(callsign);
        if (operatorName == null || lat < MinLat || lat > MaxLat || lon < MinLon || lon > MaxLon) return null;

        // Public ADS-B data carries no cargo, plant or crew information: never invent it.
        return new AircraftPositionDto
        {
            Icao24 = icao,
            Callsign = callsign,
            OperatorName = operatorName,
            OriginCountry = country,
            Latitude = lat,
            Longitude = lon,
            AltitudeMeters = Math.Round(altitudeMeters, 0),
            VelocityKnots = Math.Round(velocityKnots, 0),
            Heading = Math.Round(heading, 0),
            CargoType = string.Empty,
            Route = string.Empty,
            OriginAirport = string.Empty,
            DestinationAirport = string.Empty,
            TargetPlantCode = string.Empty,
            TargetPlantName = string.Empty,
            PilotOrOperator = string.Empty,
            Eta = "Uçuşta",
            Status = "OnTime",
            IsLiveAdsb = true,
            IsCompanyFleet = false
        };
    }

    /// <summary>Numeric property or null.</summary>
    private static double? Number(JsonElement element, string name) =>
        element.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.Number
            ? value.GetDouble()
            : null;

    /// <summary>Trimmed string property or empty.</summary>
    private static string Text(JsonElement element, string name) =>
        element.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String
            ? value.GetString()!.Trim()
            : string.Empty;
}
