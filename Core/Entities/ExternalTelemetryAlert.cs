namespace ERPES.ControlTower.Core.Entities;

/// <summary>Crisis alert raised from external telemetry or random events, with cost and optional hold window.</summary>
public class ExternalTelemetryAlert
{
    public int Id { get; set; }
    public string SourceType { get; set; } = string.Empty;
    public string EventType { get; set; } = string.Empty;
    public string? TransportCode { get; set; }
    public string? Origin { get; set; }
    public string? Destination { get; set; }

    public int? TargetPlantId { get; set; }
    public Plant? TargetPlant { get; set; }

    public string? MaterialCode { get; set; }
    public int DelayHours { get; set; }
    public string Severity { get; set; } = "High";

    public string Title { get; set; } = string.Empty;
    public string Description { get; set; } = string.Empty;
    public string ActionSuggestion { get; set; } = string.Empty;
    public decimal RiskPenaltyAmount { get; set; }

    public int? AssociatedMaterialTransferOrderId { get; set; }
    public int? AssociatedWorkerTransferOrderId { get; set; }

    /// <summary>Fleet catalog place where units wait between the two demo-clock times.</summary>
    public string? LocationCode { get; set; }
    public DateTime? HoldFrom { get; set; }
    public DateTime? HoldUntil { get; set; }

    public bool IsResolved { get; set; } = false;
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}
