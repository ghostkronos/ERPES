namespace ERPES.ControlTower.Core.DTOs;

/// <summary>Radar snapshot: fleet units, active holds and live-traffic overlays.</summary>
public class LogisticsRadarDto
{
    public DateTime Timestamp { get; set; } = DateTime.UtcNow;
    public ClockDto? Clock { get; set; }
    public string FlightDataSource { get; set; } = "Hava Kargo Gözetim Radarı";
    public string MarineDataSource { get; set; } = "Deniz Lojistik Gözetim Radarı";
    public List<AircraftPositionDto> Aircraft { get; set; } = new();
    public List<VesselPositionDto> Vessels { get; set; } = new();
    public List<LandVehiclePositionDto> LandVehicles { get; set; } = new();
    /// <summary>Holds that have not ended yet.</summary>
    public List<RadarEventDto> Events { get; set; } = new();
    /// <summary>Real cargo vessels from AIS, for display only; never part of Vessels.</summary>
    public List<LiveVesselDto> LiveVessels { get; set; } = new();
    public string LiveVesselStatus { get; set; } = string.Empty;
}

/// <summary>Real AIS cargo vessel shown for context only.</summary>
public class LiveVesselDto
{
    public string Mmsi { get; set; } = string.Empty;
    public string VesselName { get; set; } = string.Empty;
    public string Flag { get; set; } = string.Empty;
    public double Latitude { get; set; }
    public double Longitude { get; set; }
    public double SpeedKnots { get; set; }
    public double Course { get; set; }
    public string Destination { get; set; } = string.Empty;
    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.Never)]
    public double? LengthMeters { get; set; }
    public DateTime SeenAt { get; set; }
}

/// <summary>A hold at a place and the fleet units it affects.</summary>
public record RadarEventDto(int AlertId, string LocationCode, string LocationName, double Latitude, double Longitude,
    string EventType, string Title, string Severity, DateTime HoldFrom, DateTime HoldUntil, List<string> AffectedUnitCodes);

/// <summary>
/// A unit on a known route. The client moves it between the two demo-clock times; without times it stands still.
/// </summary>
public abstract class RoutedUnitDto
{
    /// <summary>Latitude/longitude pairs; null for live traffic.</summary>
    public double[][]? Path { get; set; }
    public DateTime? DepartedAt { get; set; }
    public DateTime? ArrivesAt { get; set; }

    /// <summary>Where on the path (share of its length) the unit stands between HeldFrom and HeldUntil.</summary>
    public double? HoldShare { get; set; }
    public DateTime? HeldFrom { get; set; }
    public DateTime? HeldUntil { get; set; }
    /// <summary>Held now, or going to be on this trip.</summary>
    public bool IsAffected { get; set; }
}

/// <summary>Cargo or surrounding flight on the radar.</summary>
public class AircraftPositionDto : RoutedUnitDto
{
    public string Icao24 { get; set; } = string.Empty;
    public string Callsign { get; set; } = string.Empty;
    public string OriginCountry { get; set; } = string.Empty;
    public double Latitude { get; set; }
    public double Longitude { get; set; }
    public double AltitudeMeters { get; set; }
    public double VelocityKnots { get; set; }
    public double Heading { get; set; }
    public string CargoType { get; set; } = "Hava Kargo / Komponent";
    public string Route { get; set; } = "Avrupa - Marmara Koridoru";
    public string OriginAirport { get; set; } = "Frankfurt (FRA)";
    public string DestinationAirport { get; set; } = "Sabiha Gökçen (SAW)";
    public string TargetPlantCode { get; set; } = string.Empty;
    public string TargetPlantName { get; set; } = string.Empty;
    public string PilotOrOperator { get; set; } = "Kargo Uçuş Ekibi";
    public string Eta { get; set; } = "Zamanında (1s 45dk)";
    public string Status { get; set; } = "OnTime";
    public bool IsLiveAdsb { get; set; } = true;

    /// <summary>Cargo flight booked for a plant. False means surrounding traffic with no cargo data.</summary>
    public bool IsCompanyFleet { get; set; }

    /// <summary>Freight airline recognised from a live callsign; empty for simulated flights.</summary>
    public string OperatorName { get; set; } = string.Empty;
    public string AircraftType { get; set; } = string.Empty;
    public string Registration { get; set; } = string.Empty;
}

/// <summary>Cargo vessel on a catalog sea route.</summary>
public class VesselPositionDto : RoutedUnitDto
{
    public string Mmsi { get; set; } = string.Empty;
    public string VesselName { get; set; } = string.Empty;
    public string Flag { get; set; } = string.Empty;
    public double Latitude { get; set; }
    public double Longitude { get; set; }
    public double SpeedKnots { get; set; }
    public double Course { get; set; }
    public string OriginPort { get; set; } = string.Empty;
    public string DestinationPort { get; set; } = string.Empty;
    public string TargetPlantCode { get; set; } = string.Empty;
    public string TargetPlantName { get; set; } = string.Empty;
    public string CaptainOrAgency { get; set; } = "Deniz Acentesi";
    public string CargoManifest { get; set; } = string.Empty;
    public string Eta { get; set; } = string.Empty;
    public string Status { get; set; } = "Normal";
    public int DelayHours { get; set; } = 0;
}

/// <summary>Truck on a road route, from the fixed fleet or from a transfer order.</summary>
public class LandVehiclePositionDto : RoutedUnitDto
{
    public string VehicleCode { get; set; } = string.Empty;
    public string PlateNumber { get; set; } = string.Empty;
    public string VehicleType { get; set; } = "Ekspres Tır";
    public string DriverName { get; set; } = string.Empty;
    public string DriverPhone { get; set; } = string.Empty;
    public string OriginLocation { get; set; } = string.Empty;
    public string DestinationLocation { get; set; } = string.Empty;
    public string TargetPlantCode { get; set; } = string.Empty;
    public string SourcePlantCode { get; set; } = string.Empty;
    /// <summary>Simulated traffic note for an order vehicle; null for the fixed fleet.</summary>
    public string? Traffic { get; set; }
    public string CargoDescription { get; set; } = string.Empty;
    public string QuantityText { get; set; } = string.Empty;
    public double Latitude { get; set; }
    public double Longitude { get; set; }
    public int SpeedKmh { get; set; } = 85;
    public string Eta { get; set; } = string.Empty;
    public string Status { get; set; } = "Normal";
}
