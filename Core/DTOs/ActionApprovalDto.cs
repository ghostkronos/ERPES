using System.Text.Json.Serialization;

namespace ERPES.ControlTower.Core.DTOs;

public class ActionRejectionDto
{
    [JsonPropertyName("actionType")]
    public string ActionType { get; set; } = string.Empty;

    [JsonPropertyName("orderId")]
    public int? OrderId { get; set; }

    [JsonPropertyName("reason")]
    public string Reason { get; set; } = string.Empty;
}

public class ActionApprovalDto
{
    [JsonPropertyName("actionType")]
    public string ActionType { get; set; } = string.Empty;

    [JsonPropertyName("alertId")]
    public int? AlertId { get; set; }

    [JsonPropertyName("orderId")]
    public int? OrderId { get; set; }

    [JsonPropertyName("notes")]
    public string? Notes { get; set; }
}
