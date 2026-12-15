using System.ComponentModel.DataAnnotations;
using System.Text.Json.Serialization;

namespace ERPES.ControlTower.Core.DTOs;

/// <summary>Inbound telemetry event; hold fields are optional.</summary>
public class TelemetryDto
{
    public const int MaxHoldHours = 240;

    [JsonPropertyName("sourceType")]
    public string SourceType { get; set; } = string.Empty;

    [JsonPropertyName("eventType")]
    public string EventType { get; set; } = string.Empty;

    [JsonPropertyName("transportCode")]
    public string? TransportCode { get; set; }

    [JsonPropertyName("materialCode")]
    public string? MaterialCode { get; set; }

    [JsonPropertyName("targetPlantId")]
    public int? TargetPlantId { get; set; }

    [JsonPropertyName("delayHours")]
    public int DelayHours { get; set; }

    /// <summary>A place from the fleet catalog; units reaching it wait.</summary>
    [JsonPropertyName("locationCode")]
    public string? LocationCode { get; set; }

    [JsonPropertyName("holdHours")]
    [Range(1, MaxHoldHours, ErrorMessage = "Bekleme süresi 1-240 saat olmalıdır.")]
    public int? HoldHours { get; set; }

    [JsonPropertyName("value")]
    public double? Value { get; set; }

    [JsonPropertyName("description")]
    public string? Description { get; set; }

    [JsonPropertyName("severity")]
    public string Severity { get; set; } = "High";

    [JsonPropertyName("timestamp")]
    public DateTime Timestamp { get; set; } = DateTime.UtcNow;

    [JsonPropertyName("metadata")]
    public Dictionary<string, object>? Metadata { get; set; }
}
