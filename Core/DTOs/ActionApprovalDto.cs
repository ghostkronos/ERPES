using System.Text.Json.Serialization;

namespace ERPES.ControlTower.Core.DTOs;

/// <summary>Request body for rejecting a proposed action, with the operator's reason.</summary>
public class ActionRejectionDto
{
    [JsonPropertyName("actionType")]
    public string ActionType { get; set; } = string.Empty;

    [JsonPropertyName("orderId")]
    public int? OrderId { get; set; }

    [JsonPropertyName("reason")]
    public string Reason { get; set; } = string.Empty;
}

/// <summary>Request body for approving a proposed action (alert, material or worker order).</summary>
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
