using System.Globalization;
using System.Text.Json;
using ERPES.ControlTower.Core.DTOs;

namespace ERPES.ControlTower.Services;

/// <summary>
/// Cached live cargo vessels from the Open Waters AIS service. Requests are answered from the cache while a
/// single background refresh runs, so a slow or failing service never delays the dashboard.
/// </summary>
public sealed class LiveVesselFeed
{
    public const string ClientName = "vessel-feed";

    private const string ServiceUrl = "https://ais.openwaters.io/v1/vessels?bbox=35.5,24.5,43.5,35.5&type=70-79";
    // Vessels outside this box are ignored.
    private const double MinLat = 35.5, MaxLat = 43.5, MinLon = 24.5, MaxLon = 35.5;
    private const int MaxVessels = 80;

    private static readonly TimeSpan RefreshInterval = TimeSpan.FromSeconds(60);
    private static readonly TimeSpan FailureCooldown = TimeSpan.FromMinutes(2);
    private static readonly TimeSpan StaleAfter = TimeSpan.FromMinutes(5);
    private static readonly TimeSpan SeenWithin = TimeSpan.FromMinutes(15);
    private static readonly TimeSpan EmptyCacheWait = TimeSpan.FromSeconds(2);

    private sealed record Snapshot(IReadOnlyList<LiveVesselDto> Vessels, DateTime FetchedAt);

    private readonly IHttpClientFactory _clients;
    private readonly ILogger<LiveVesselFeed> _logger;
    private readonly bool _enabled;
    private readonly bool _configured;
    private readonly string _url;
    private readonly string _userAgent;
    private readonly object _gate = new();

    private Task _refresh = Task.CompletedTask;
    private DateTime _nextAttempt = DateTime.MinValue;
    private volatile Snapshot? _snapshot;

    /// <summary>Reads the service address and contact from configuration.</summary>
    public LiveVesselFeed(IHttpClientFactory clients, IConfiguration configuration, ILogger<LiveVesselFeed> logger)
    {
        _clients = clients;
        _logger = logger;
        // Set Radar:LiveVessels=false to run without calling the AIS service.
        _enabled = configuration.GetValue("Radar:LiveVessels", true);
        var url = configuration["Radar:AisUrl"];
        var contact = configuration["Radar:AisContact"]?.Trim();
        // Only printable ASCII goes into a header; anything else counts as no contact.
        if (contact != null && contact.Any(c => c is < ' ' or > '~')) contact = null;
        _url = string.IsNullOrWhiteSpace(url) ? ServiceUrl : url;
        // The real service requires a contact in the User-Agent; without one it is never called,
        // not even through an overridden address.
        _configured = !string.IsNullOrEmpty(contact)
            || (Uri.TryCreate(_url, UriKind.Absolute, out var target)
                && !target.Host.Equals(new Uri(ServiceUrl).Host, StringComparison.OrdinalIgnoreCase));
        _userAgent = string.IsNullOrEmpty(contact)
            ? "ERPES-ControlTower/1.0"
            : $"ERPES-ControlTower/1.0 ({contact})";
    }

    /// <summary>Cached vessels and a Turkish status line; starts a background refresh when one is due.</summary>
    public async Task<(IReadOnlyList<LiveVesselDto> Vessels, string Status)> GetAsync()
    {
        if (!_enabled) return ([], "Canlı gemi verisi kapalı");
        if (!_configured) return ([], "Canlı gemi verisi için iletişim bilgisi tanımlı değil");

        Task refresh;
        lock (_gate)
        {
            // Start at most one refresh per interval.
            if (_refresh.IsCompleted && DateTime.UtcNow >= _nextAttempt)
            {
                _nextAttempt = DateTime.UtcNow + RefreshInterval;
                _refresh = Task.Run(RefreshAsync);
            }
            refresh = _refresh;
        }

        // A request waits, briefly, only when there is nothing usable: the first load or after an idle spell.
        if (!IsUsable(_snapshot)) await Task.WhenAny(refresh, Task.Delay(EmptyCacheWait));

        var snapshot = _snapshot;
        if (!IsUsable(snapshot))
            return ([], "Canlı gemi verisi şu an alınamıyor");
        // A cached position can pass the age limit between two refreshes.
        var vessels = snapshot!.Vessels.Where(v => DateTime.UtcNow - v.SeenAt <= SeenWithin).ToList();
        return (vessels, vessels.Count == 0
            ? "Şu an bölgede canlı yük gemisi görünmüyor (kaynak: Open Waters AIS)"
            : "Canlı yük gemileri: Open Waters AIS");
    }

    /// <summary>Whether the cached snapshot is recent enough to serve.</summary>
    private static bool IsUsable(Snapshot? snapshot) =>
        snapshot != null && DateTime.UtcNow - snapshot.FetchedAt <= StaleAfter;

    /// <summary>Fetches and caches the vessel list; a failure delays the next attempt.</summary>
    private async Task RefreshAsync()
    {
        try
        {
            using var client = _clients.CreateClient(ClientName);
            using var request = new HttpRequestMessage(HttpMethod.Get, _url);
            request.Headers.TryAddWithoutValidation("User-Agent", _userAgent);
            using var response = await client.SendAsync(request);
            response.EnsureSuccessStatusCode();
            await using var body = await response.Content.ReadAsStreamAsync();
            using var document = await JsonDocument.ParseAsync(body);

            // An empty list is a valid answer: no cargo vessel is in the area right now.
            _snapshot = new Snapshot(Read(document.RootElement), DateTime.UtcNow);
        }
        catch (Exception ex)
        {
            lock (_gate) _nextAttempt = DateTime.UtcNow + FailureCooldown;
            _logger.LogWarning("Vessel feed failed: {Message}", ex.Message);
        }
    }

    /// <summary>Parses the feature list into the newest position per vessel, capped at the maximum.</summary>
    private static List<LiveVesselDto> Read(JsonElement root)
    {
        // The list sits at root.features or one level deeper, at root.features.features.
        if (!root.TryGetProperty("features", out var list)
            || (list.ValueKind == JsonValueKind.Object && !list.TryGetProperty("features", out list))
            || list.ValueKind != JsonValueKind.Array)
            throw new JsonException("Missing vessel list.");

        return list.EnumerateArray()
            .Select(ToCargoVessel)
            .OfType<LiveVesselDto>()
            .OrderByDescending(v => v.SeenAt)
            .DistinctBy(v => v.Mmsi)
            .Take(MaxVessels)
            .ToList();
    }

    /// <summary>Maps one feature to a cargo vessel, or null when it is malformed, not allowed, stale or outside the area.</summary>
    private static LiveVesselDto? ToCargoVessel(JsonElement feature)
    {
        if (feature.ValueKind != JsonValueKind.Object
            || !feature.TryGetProperty("properties", out var properties) || properties.ValueKind != JsonValueKind.Object
            || !feature.TryGetProperty("geometry", out var geometry) || geometry.ValueKind != JsonValueKind.Object
            || !geometry.TryGetProperty("coordinates", out var at) || at.ValueKind != JsonValueKind.Array
            || at.GetArrayLength() < 2
            || at[0].ValueKind != JsonValueKind.Number || at[1].ValueKind != JsonValueKind.Number)
            return null;

        // Licensing: only these sources may be re-served. Never widen this list without checking the terms.
        var source = Text(properties, "source");
        if (!source.StartsWith("station:", StringComparison.Ordinal) && !source.StartsWith("udp:", StringComparison.Ordinal))
            return null;

        // Cargo vessels only (AIS type 70-79) with an MMSI.
        var type = Number(properties, "type");
        var mmsi = Number(properties, "mmsi");
        if (Text(properties, "kind") != "vessel" || type is not (>= 70 and <= 79) || mmsi == null) return null;

        if (!DateTime.TryParse(Text(properties, "seen"), CultureInfo.InvariantCulture,
                DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var seen)
            || DateTime.UtcNow - seen > SeenWithin)
            return null;

        // GeoJSON order is [longitude, latitude].
        double longitude = at[0].GetDouble(), latitude = at[1].GetDouble();
        if (latitude < MinLat || latitude > MaxLat || longitude < MinLon || longitude > MaxLon) return null;

        var length = Number(properties, "length");
        return new LiveVesselDto
        {
            Mmsi = mmsi.Value.ToString("0", CultureInfo.InvariantCulture),
            VesselName = Text(properties, "name"),
            Flag = Text(properties, "flag"),
            Latitude = latitude,
            Longitude = longitude,
            SpeedKnots = Number(properties, "sog") ?? 0,
            Course = Number(properties, "cog") ?? 0,
            Destination = Text(properties, "destination"),
            LengthMeters = length > 0 ? length : null,
            SeenAt = seen
        };
    }

    // An out-of-range number parses as infinity, which cannot be sent back as JSON.
    /// <summary>Finite numeric property or null.</summary>
    private static double? Number(JsonElement element, string name) =>
        element.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.Number
            && value.GetDouble() is var number && double.IsFinite(number)
            ? number
            : null;

    /// <summary>Trimmed string property or empty.</summary>
    private static string Text(JsonElement element, string name)
    {
        if (!element.TryGetProperty(name, out var value) || value.ValueKind != JsonValueKind.String)
            return string.Empty;
        try
        {
            return value.GetString()!.Trim();
        }
        catch (InvalidOperationException) // broken escape in third-party text: drop the field, not the batch
        {
            return string.Empty;
        }
    }
}
