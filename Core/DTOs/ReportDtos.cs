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

/// <summary>Current stock of one material at one plant, with what moved in the period.</summary>
public record StockReportDto(
    string PlantCode, string PlantName, string MaterialCode, string MaterialName, string Unit, double Quantity,
    double SafetyStock, double DailyConsumption, double DaysLeft, double Received, double Sent);

/// <summary>
/// One plant over the period. Cost and savings belong to the plant that was helped. Load, crew and open
/// posts are current values.
/// </summary>
public record PlantReportDto(
    string PlantCode, string PlantName, double LoadPercent, int Workers, int RequiredWorkers, int OpenPosts,
    int LowStockItems, int Disruptions, decimal RiskEur, int ShipmentsIn, int ShipmentsOut, int StaffIn, int StaffOut,
    decimal CostEur, decimal SavedEur);

/// <summary>Totals of the period. Decisions count recommendations, not single orders.</summary>
public record ReportSummaryDto(
    int Disruptions, decimal RiskEur, decimal SavedEur, decimal CostEur, int Approved, int Rejected, int Pending);

/// <summary>Summary and plant rows of one filter.</summary>
public record ReportOverviewDto(ReportSummaryDto Summary, List<PlantReportDto> Plants);
