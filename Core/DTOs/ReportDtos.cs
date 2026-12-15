namespace ERPES.ControlTower.Core.DTOs;

/// <summary>An alert; the plant fields are null for a hold that only concerns a place.</summary>
public record DisruptionReportDto(
    int Id, DateTime CreatedAt, string SourceType, string EventType, string Title, string Severity,
    string? PlantCode, string? PlantName, int DelayHours, decimal RiskEur, decimal SavedEur, bool IsResolved);

/// <summary>One material transfer row in the report.</summary>
public record TransferReportDto(
    int Id, DateTime CreatedAt, string Status, string MaterialCode, string MaterialName, double Quantity, string Unit,
    string FromPlantCode, string ToPlantCode, string TransportMode, decimal CostEur, decimal SavedEur,
    DateTime? DepartedAt, DateTime? ArrivesAt);

/// <summary>One worker transfer row in the report.</summary>
public record MobilityReportDto(
    int Id, DateTime CreatedAt, string Status, string WorkerName, string Role, string FromPlantCode, string ToPlantCode,
    DateTime StartDate, DateTime EndDate, decimal CostEur, decimal SavedEur);
