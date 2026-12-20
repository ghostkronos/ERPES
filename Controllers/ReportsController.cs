using System.Globalization;
using ERPES.ControlTower.Core.DTOs;
using ERPES.ControlTower.Core.Entities;
using ERPES.ControlTower.Infrastructure.Data;
using ERPES.ControlTower.Services;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace ERPES.ControlTower.Controllers;

/// <summary>Read-only history for any signed-in user, newest first.</summary>
[ApiController]
[Route("api/v1/reports")]
public class ReportsController : ControllerBase
{
    private const int MaxRows = 1000;
    private readonly ApplicationDbContext _dbContext;

    public ReportsController(ApplicationDbContext dbContext) => _dbContext = dbContext;

    /// <summary>Created at or after <c>Start</c> and before <c>End</c>.</summary>
    private sealed record Filter(DateTime? Start, DateTime? End, int? PlantId);

    /// <summary>Disruption alerts with plant, penalty and executed savings.</summary>
    [HttpGet("disruptions")]
    public async Task<ActionResult<List<DisruptionReportDto>>> GetDisruptions(
        [FromQuery] string? from, [FromQuery] string? to, [FromQuery] string? plantId)
    {
        if (!TryParse(from, to, plantId, out var filter, out var error)) return BadRequest(new { error });

        // Optional date range and plant filters, newest first, capped at MaxRows.
        var query = _dbContext.ExternalTelemetryAlerts.AsNoTracking();
        if (filter.Start is DateTime start) query = query.Where(a => a.CreatedAt >= start);
        if (filter.End is DateTime end) query = query.Where(a => a.CreatedAt < end);
        if (filter.PlantId is int plant) query = query.Where(a => a.TargetPlantId == plant);

        var rows = await query
            .OrderByDescending(a => a.CreatedAt).ThenByDescending(a => a.Id)
            .Take(MaxRows)
            .Select(a => new
            {
                Alert = a,
                PlantCode = a.TargetPlant!.Code,
                PlantName = a.TargetPlant!.Name,
            })
            .ToListAsync();

        // The savings live on the orders behind each alert.
        // Savings are looked up from the orders linked to each alert.
        var materialIds = rows.Select(r => r.Alert.AssociatedMaterialTransferOrderId).OfType<int>().ToList();
        var materials = await _dbContext.MaterialTransferOrders.AsNoTracking()
            .Where(o => materialIds.Contains(o.Id))
            .ToDictionaryAsync(o => o.Id);
        var staffedPlants = rows.Where(r => r.Alert.AssociatedWorkerTransferOrderId != null)
            .Select(r => r.Alert.TargetPlantId).OfType<int>().Distinct().ToList();
        var workers = await _dbContext.WorkerTransferOrders.AsNoTracking()
            .Where(o => staffedPlants.Contains(o.ToPlantId))
            .ToListAsync();
        // Every shortage of those plants, also outside the filter, so each order counts for one alert only.
        var shortages = await _dbContext.ExternalTelemetryAlerts.AsNoTracking()
            .Where(a => a.AssociatedWorkerTransferOrderId != null && a.TargetPlantId != null &&
                staffedPlants.Contains(a.TargetPlantId.Value))
            .ToListAsync();
        var staffSavings = KpiCalculator.StaffSavings(shortages, workers);

        return Ok(rows.Select(r => new DisruptionReportDto(
            r.Alert.Id, r.Alert.CreatedAt, r.Alert.SourceType, r.Alert.EventType, r.Alert.Title, r.Alert.Severity,
            r.PlantCode, r.PlantName, r.Alert.DelayHours, r.Alert.RiskPenaltyAmount,
            KpiCalculator.AlertSaved(r.Alert, materials, staffSavings) ?? 0, r.Alert.IsResolved)).ToList());
    }

    /// <summary>Material transfer orders with cost and savings.</summary>
    [HttpGet("transfers")]
    public async Task<ActionResult<List<TransferReportDto>>> GetTransfers(
        [FromQuery] string? from, [FromQuery] string? to, [FromQuery] string? plantId)
    {
        if (!TryParse(from, to, plantId, out var filter, out var error)) return BadRequest(new { error });

        // Same filter shape; a plant matches as donor or target.
        var query = _dbContext.MaterialTransferOrders.AsNoTracking();
        if (filter.Start is DateTime start) query = query.Where(o => o.CreatedAt >= start);
        if (filter.End is DateTime end) query = query.Where(o => o.CreatedAt < end);
        if (filter.PlantId is int plant) query = query.Where(o => o.FromPlantId == plant || o.ToPlantId == plant);

        return Ok(await query
            .OrderByDescending(o => o.CreatedAt).ThenByDescending(o => o.Id)
            .Take(MaxRows)
            .Select(o => new TransferReportDto(
                o.Id, o.CreatedAt, o.Status, o.MaterialCode, o.MaterialName, o.Quantity, o.Unit,
                o.FromPlant!.Code, o.ToPlant!.Code, o.TransportMode, o.EstimatedCost,
                KpiCalculator.Saved(o.Status, o.PreventedPenaltyAmount), o.DepartedAt, o.ArrivesAt))
            .ToListAsync());
    }

    /// <summary>Staff transfer orders with cost and savings.</summary>
    [HttpGet("mobility")]
    public async Task<ActionResult<List<MobilityReportDto>>> GetMobility(
        [FromQuery] string? from, [FromQuery] string? to, [FromQuery] string? plantId)
    {
        if (!TryParse(from, to, plantId, out var filter, out var error)) return BadRequest(new { error });

        // Same filter shape; a plant matches as donor or target.
        var query = _dbContext.WorkerTransferOrders.AsNoTracking();
        if (filter.Start is DateTime start) query = query.Where(o => o.CreatedAt >= start);
        if (filter.End is DateTime end) query = query.Where(o => o.CreatedAt < end);
        if (filter.PlantId is int plant) query = query.Where(o => o.FromPlantId == plant || o.ToPlantId == plant);

        return Ok(await query
            .OrderByDescending(o => o.CreatedAt).ThenByDescending(o => o.Id)
            .Take(MaxRows)
            .Select(o => new MobilityReportDto(
                o.Id, o.CreatedAt, o.Status, o.Worker!.FullName, o.Worker!.RoleOrSkill,
                o.FromPlant!.Code, o.ToPlant!.Code, o.StartDate, o.EndDate, o.EstimatedCost,
                KpiCalculator.Saved(o.Status, o.PreventedPenaltyAmount)))
            .ToListAsync());
    }

    /// <summary>Current stock rows with the quantities received and sent in the period.</summary>
    [HttpGet("stock")]
    public async Task<ActionResult<List<StockReportDto>>> GetStock(
        [FromQuery] string? from, [FromQuery] string? to, [FromQuery] string? plantId)
    {
        if (!TryParse(from, to, plantId, out var filter, out var error)) return BadRequest(new { error });

        var items = await _dbContext.InventoryItems.AsNoTracking().Include(i => i.Plant)
            .Where(i => filter.PlantId == null || i.PlantId == filter.PlantId)
            .OrderBy(i => i.PlantId).ThenBy(i => i.MaterialCode)
            .ToListAsync();
        var orders = await InPeriod(_dbContext.MaterialTransferOrders.AsNoTracking(), filter)
            .Where(o => o.Status == "InTransit" || o.Status == "Delivered")
            .ToListAsync();

        return Ok(items.Select(i =>
        {
            var moved = orders.Where(o => o.MaterialCode == i.MaterialCode).ToList();
            return new StockReportDto(i.Plant!.Code, i.Plant.Name, i.MaterialCode, i.MaterialName, i.Unit, i.Quantity,
                i.SafetyStockThreshold, i.DailyConsumptionRate, i.TimeToSurviveDays,
                moved.Where(o => o.ToPlantId == i.PlantId && o.Status == "Delivered").Sum(o => o.Quantity),
                moved.Where(o => o.FromPlantId == i.PlantId).Sum(o => o.Quantity));
        }).ToList());
    }

    /// <summary>Totals and one row per plant for the period.</summary>
    [HttpGet("overview")]
    public async Task<ActionResult<ReportOverviewDto>> GetOverview(
        [FromQuery] string? from, [FromQuery] string? to, [FromQuery] string? plantId)
    {
        if (!TryParse(from, to, plantId, out var filter, out var error)) return BadRequest(new { error });

        var staffing = await Staffing.LoadAsync(_dbContext);
        var items = await _dbContext.InventoryItems.AsNoTracking().ToListAsync();
        var materials = await InPeriod(_dbContext.MaterialTransferOrders.AsNoTracking(), filter).ToListAsync();
        var staff = await InPeriod(_dbContext.WorkerTransferOrders.AsNoTracking(), filter).ToListAsync();
        var alerts = await InPeriod(_dbContext.ExternalTelemetryAlerts.AsNoTracking(), filter)
            .Where(a => filter.PlantId == null || a.TargetPlantId == filter.PlantId)
            .ToListAsync();

        var plants = staffing.Plants.Where(p => filter.PlantId == null || p.Id == filter.PlantId).Select(p =>
        {
            var shipmentsIn = materials.Where(o => o.ToPlantId == p.Id && KpiCalculator.IsExecuted(o.Status)).ToList();
            var staffIn = staff.Where(o => o.ToPlantId == p.Id && KpiCalculator.IsExecuted(o.Status)).ToList();
            var own = alerts.Where(a => a.TargetPlantId == p.Id).ToList();
            return new PlantReportDto(p.Code, p.Name, p.ActiveCapacityPercent, p.CurrentWorkerCount, p.RequiredWorkerCount,
                RoleRequirements.Roles.Sum(role => staffing.Need(p, role)),
                items.Count(i => i.PlantId == p.Id && i.Quantity < i.SafetyStockThreshold),
                own.Count, own.Sum(a => a.RiskPenaltyAmount),
                shipmentsIn.Count, materials.Count(o => o.FromPlantId == p.Id && KpiCalculator.IsExecuted(o.Status)),
                staffIn.Count, staff.Count(o => o.FromPlantId == p.Id && KpiCalculator.IsExecuted(o.Status)),
                shipmentsIn.Sum(o => o.EstimatedCost) + staffIn.Sum(o => o.EstimatedCost),
                shipmentsIn.Sum(o => o.PreventedPenaltyAmount) + staffIn.Sum(o => o.PreventedPenaltyAmount));
        }).ToList();

        // Every recommendation belongs to one alert; its orders say how it was decided.
        var materialIds = alerts.Select(a => a.AssociatedMaterialTransferOrderId).OfType<int>().ToList();
        var decisions = await _dbContext.MaterialTransferOrders.AsNoTracking()
            .Where(o => materialIds.Contains(o.Id)).Select(o => o.Status).ToListAsync();
        // Orders and shortages outside the period too, so every order finds its own alert.
        var shortages = await _dbContext.ExternalTelemetryAlerts.AsNoTracking()
            .Where(a => a.AssociatedWorkerTransferOrderId != null).ToListAsync();
        var crews = KpiCalculator.ShortageOrders(shortages,
            await _dbContext.WorkerTransferOrders.AsNoTracking().ToListAsync());
        // A crew is one decision: sending any of its workers accepts it.
        decisions.AddRange(alerts.Where(a => crews.ContainsKey(a.Id))
            .Select(a => crews[a.Id].Select(o => o.Status)
                .OrderBy(s => IsAccepted(s) ? 0 : s == "Proposed" ? 1 : s == "Rejected" ? 2 : 3).First()));

        return Ok(new ReportOverviewDto(
            new ReportSummaryDto(alerts.Count, alerts.Sum(a => a.RiskPenaltyAmount),
                plants.Sum(p => p.SavedEur), plants.Sum(p => p.CostEur),
                decisions.Count(IsAccepted),
                decisions.Count(s => s == "Rejected"),
                decisions.Count(s => s == "Proposed")),
            plants));
    }

    private static bool IsAccepted(string status) => KpiCalculator.IsExecuted(status) || status == "Recalled";

    private static IQueryable<MaterialTransferOrder> InPeriod(IQueryable<MaterialTransferOrder> query, Filter filter) => query
        .Where(o => (filter.Start == null || o.CreatedAt >= filter.Start) && (filter.End == null || o.CreatedAt < filter.End));

    private static IQueryable<WorkerTransferOrder> InPeriod(IQueryable<WorkerTransferOrder> query, Filter filter) => query
        .Where(o => (filter.Start == null || o.CreatedAt >= filter.Start) && (filter.End == null || o.CreatedAt < filter.End));

    private static IQueryable<ExternalTelemetryAlert> InPeriod(IQueryable<ExternalTelemetryAlert> query, Filter filter) => query
        .Where(a => (filter.Start == null || a.CreatedAt >= filter.Start) && (filter.End == null || a.CreatedAt < filter.End));

    // Parameters arrive as text so that every bad value gets the same Turkish error shape.
    private static bool TryParse(string? from, string? to, string? plantId, out Filter filter, out string error)
    {
        filter = new Filter(null, null, null);
        error = string.Empty;

        if (!TryParseDay(from, out var first) || !TryParseDay(to, out var last))
            error = "Tarih yyyy-AA-gg biçiminde olmalıdır.";
        else if (first > last)
            error = "Başlangıç tarihi bitiş tarihinden sonra olamaz.";
        else if (plantId != null && !(int.TryParse(plantId, NumberStyles.None, CultureInfo.InvariantCulture, out var id) && id > 0))
            error = "Geçersiz tesis numarası.";
        else
            filter = new Filter(
                // Days are Türkiye days (fixed UTC+3): local midnight converted to UTC.
                first is DateOnly firstDay && firstDay > DateOnly.MinValue.AddDays(1)
                    ? firstDay.ToDateTime(TimeOnly.MinValue, DateTimeKind.Utc) - TrafficModel.LocalOffset
                    : first?.ToDateTime(TimeOnly.MinValue, DateTimeKind.Utc),
                // "to" is inclusive; the last representable day needs no upper bound.
                last is DateOnly day && day < DateOnly.MaxValue
                    ? day.AddDays(1).ToDateTime(TimeOnly.MinValue, DateTimeKind.Utc) - TrafficModel.LocalOffset
                    : null,
                plantId == null ? null : int.Parse(plantId, CultureInfo.InvariantCulture));

        return error.Length == 0;
    }

    // Parses an optional yyyy-MM-dd day; null text is valid (no bound).
    private static bool TryParseDay(string? text, out DateOnly? day)
    {
        day = null;
        if (text == null) return true;
        if (!DateOnly.TryParseExact(text, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var parsed))
            return false;
        day = parsed;
        return true;
    }
}
