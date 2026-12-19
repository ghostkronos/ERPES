namespace ERPES.ControlTower.Core.DTOs;

/// <summary>One stock row with what may leave the plant and what is on its way to it.</summary>
public record StockRowDto(
    int PlantId, string PlantCode, string City, string MaterialCode, string MaterialName, string Unit,
    double Quantity, double SafetyStock, double DailyConsumption, double DaysLeft,
    double Sendable, double Incoming, bool IsShort);

/// <summary>A manual shipment; also read from the query string for a quote.</summary>
public class StockShipmentDto
{
    public int FromPlantId { get; set; }
    public int ToPlantId { get; set; }
    public string MaterialCode { get; set; } = string.Empty;
    public double Quantity { get; set; }
    public string TransportMode { get; set; } = "ExpressTruck";
    public string? Reason { get; set; }
}

/// <summary>
/// What a manual shipment would do. <c>BenefitEur</c> is an estimate: the target's missing safety stock
/// that the shipment fills, at the unit penalty. It never counts as a saving.
/// </summary>
public record StockQuoteDto(
    decimal CostEur, decimal BenefitEur, decimal NetEur, DateTime ArrivesAt,
    double SourceAfter, double SourceSafetyStock, double TargetAfter, double? TargetDaysAfter);
