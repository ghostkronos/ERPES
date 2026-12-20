using ERPES.ControlTower.Core.DTOs;
using ERPES.ControlTower.Core.Entities;
using ERPES.ControlTower.Hubs;
using ERPES.ControlTower.Infrastructure.Channels;
using ERPES.ControlTower.Infrastructure.Data;
using ERPES.ControlTower.Infrastructure.Security;
using ERPES.ControlTower.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.SignalR;
using Microsoft.EntityFrameworkCore;

namespace ERPES.ControlTower.Controllers;

/// <summary>Stock of every plant and manual shipments between plants.</summary>
[ApiController]
[Route("api/v1/inventory")]
public class InventoryController(
    ApplicationDbContext dbContext,
    IPrescriptiveDecisionEngine decisionEngine,
    IHubContext<TelemetryHub> hubContext,
    IngestionChannel ingestionChannel,
    SimClock clock) : ControllerBase
{
    /// <summary>A checked shipment with the rows it touches; <c>Target</c> is null when the plant holds none.</summary>
    private sealed record Checked(StockPosition Source, StockPosition? Target, Plant To, decimal Cost, DateTime ArrivesAt);

    /// <summary>Stock rows by material, then plant.</summary>
    [HttpGet]
    public async Task<ActionResult<List<StockRowDto>>> GetStock() =>
        Ok((await StockSelection.LoadAsync(dbContext)).Select(p => new StockRowDto(
            p.Item.PlantId, p.Item.Plant!.Code, p.Item.Plant.City, p.Item.MaterialCode, p.Item.MaterialName, p.Item.Unit,
            p.Item.Quantity, p.Item.SafetyStockThreshold, p.Item.DailyConsumptionRate, p.Item.TimeToSurviveDays,
            p.Sendable, p.Incoming, p.IsShort)).ToList());

    /// <summary>Cost, arrival and effect of a shipment, without storing anything.</summary>
    [HttpGet("quote")]
    public async Task<IActionResult> GetQuote([FromQuery] StockShipmentDto dto)
    {
        var (shipment, problem) = await CheckAsync(dto);
        if (shipment == null) return problem!;

        var target = shipment.Target;
        var targetAfter = (target?.Item.Quantity ?? 0) + (target?.Incoming ?? 0) + dto.Quantity;
        // Units that fill missing safety stock are worth the penalty they guard against.
        var gap = target == null
            ? 0
            : Math.Max(0, target.Item.SafetyStockThreshold - target.Item.Quantity - target.Incoming);
        var benefit = Math.Round((decimal)Math.Min(dto.Quantity, gap) * CostModel.RateFor(dto.MaterialCode), 0);
        var daily = target?.Item.DailyConsumptionRate ?? 0;
        return Ok(new StockQuoteDto(shipment.Cost, benefit, benefit - shipment.Cost, shipment.ArrivesAt,
            shipment.Source.Item.Quantity - dto.Quantity, shipment.Source.Item.SafetyStockThreshold,
            targetAfter, daily > 0 ? Math.Round(targetAfter / daily, 1) : null));
    }

    /// <summary>Sends stock from one plant to another; the target is credited on arrival.</summary>
    [HttpPost("dispatch")]
    [Authorize(Policy = Policies.Operate)]
    public Task<IActionResult> Dispatch([FromBody] StockShipmentDto dto) =>
        ingestionChannel.RunExclusiveAsync(() => ApplyDispatchAsync(dto));

    // Runs under the mutation lock, so the checks hold until the stock has left.
    private async Task<IActionResult> ApplyDispatchAsync(StockShipmentDto dto)
    {
        var (shipment, problem) = await CheckAsync(dto);
        if (shipment == null) return problem!;

        // A proposal for the same need has a saving and an alert of its own: decide that one first.
        if (await dbContext.MaterialTransferOrders.AnyAsync(o =>
                o.Status == "Proposed" && o.ToPlantId == dto.ToPlantId && o.MaterialCode == dto.MaterialCode))
        {
            return Conflict(new
            {
                error = $"{shipment.To.City} için bu malzemede onay bekleyen bir öneri var. Önce Kriz Merkezi'nde karara bağlayın."
            });
        }

        var source = shipment.Source.Item;
        // Control characters are dropped: PostgreSQL rejects some of them.
        var reason = new string((dto.Reason ?? string.Empty).Where(c => !char.IsControl(c)).ToArray()).Trim();
        var order = new MaterialTransferOrder
        {
            MaterialCode = source.MaterialCode,
            MaterialName = source.MaterialName,
            Quantity = dto.Quantity,
            Unit = source.Unit,
            FromPlantId = source.PlantId,
            ToPlantId = dto.ToPlantId,
            TransportMode = dto.TransportMode,
            EstimatedCost = shipment.Cost,
            PreventedPenaltyAmount = 0, // it answers no recorded disruption
            Status = "InTransit",
            DepartedAt = clock.Now,
            ArrivesAt = shipment.ArrivesAt,
            CreatedAt = DateTime.UtcNow
        };

        // Stock, order, audit and KPIs commit together; broadcast only afterwards.
        await using var transaction = await dbContext.Database.BeginTransactionAsync();
        source.Quantity -= dto.Quantity;
        dbContext.MaterialTransferOrders.Add(order);
        await dbContext.SaveChangesAsync(); // assigns the order id used by the audit entry

        var summary = $"{order.Quantity:0.##} {order.Unit} {order.MaterialName}, {source.Plant!.City} → {shipment.To.City}";
        var entry = AuditEntry.By(User.GetActor(), AuditActions.MaterialDispatched, summary);
        entry.OrderType = "Material";
        entry.OrderId = order.Id;
        entry.Reason = reason.Length == 0 ? null : reason.Length > 300 ? reason[..300] : reason;
        dbContext.AuditEntries.Add(entry);
        await KpiCalculator.SaveWithKpisAsync(dbContext);
        await transaction.CommitAsync();
        clock.InvalidateArrivals();

        await hubContext.Clients.All.SendAsync("ReceiveActionApproved", new
        {
            ActionType = "MaterialTransfer",
            OrderId = order.Id,
            order.FromPlantId,
            order.ToPlantId,
            Status = "InTransit",
            Message = $"Stok gönderildi: {summary}"
        });
        await hubContext.Clients.All.SendAsync("ReceiveStateUpdate", await decisionEngine.GetDashboardStateAsync());

        return Ok(new { success = true, orderId = order.Id, arrivesAt = order.ArrivesAt });
    }

    /// <summary>The shared rules of quote and dispatch; the result is either a shipment or an error answer.</summary>
    private async Task<(Checked? Shipment, IActionResult? Problem)> CheckAsync(StockShipmentDto dto)
    {
        (Checked?, IActionResult?) Invalid(string error) => (null, BadRequest(new { error }));

        if (dto.TransportMode is not ("ExpressTruck" or "ExpressVan"))
            return Invalid("Taşıma türü geçersiz.");
        if (!double.IsFinite(dto.Quantity) || dto.Quantity < 1 || dto.Quantity != Math.Floor(dto.Quantity))
            return Invalid("Miktar 1 veya daha büyük bir tam sayı olmalıdır.");
        if (dto.FromPlantId == dto.ToPlantId)
            return Invalid("Kaynak ve hedef tesis farklı olmalıdır.");

        var to = await dbContext.Plants.FindAsync(dto.ToPlantId);
        if (to == null) return (null, NotFound(new { error = "Hedef tesis bulunamadı." }));

        var positions = string.IsNullOrWhiteSpace(dto.MaterialCode)
            ? []
            : await StockSelection.LoadAsync(dbContext, dto.MaterialCode);
        var source = positions.FirstOrDefault(p => p.Item.PlantId == dto.FromPlantId);
        if (source?.Item.Plant == null) return Invalid("Kaynak tesiste bu malzemeden stok yok.");
        if (source.IsShort)
            return Invalid($"{source.Item.Plant.City} bu malzemede açık riski taşıyor veya sevkiyat bekliyor; stok gönderemez.");
        if (dto.Quantity > source.Sendable)
        {
            return Invalid($"Emniyet stoğu korunmalı: {source.Item.Plant.City} en fazla {source.Sendable:0} {source.Item.Unit} gönderebilir.");
        }

        var arrivesAt = TrafficModel.ArrivalAt(clock.Now, RoutePlanner.TravelTime(
            RoutePlanner.Between(source.Item.Plant, to),
            dto.TransportMode == "ExpressVan" ? RoutePlanner.VanKmh : RoutePlanner.TruckKmh));
        return (new Checked(source, positions.FirstOrDefault(p => p.Item.PlantId == to.Id), to,
            CostModel.FreightCost(source.Item.Plant, to, dto.TransportMode), arrivesAt), null);
    }
}
