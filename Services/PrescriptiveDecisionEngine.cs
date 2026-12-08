using ERPES.ControlTower.Core.DTOs;
using ERPES.ControlTower.Core.Entities;
using ERPES.ControlTower.Hubs;
using ERPES.ControlTower.Infrastructure.Channels;
using ERPES.ControlTower.Infrastructure.Data;
using Microsoft.AspNetCore.SignalR;
using Microsoft.EntityFrameworkCore;

namespace ERPES.ControlTower.Services;

public class PrescriptiveDecisionEngine : IPrescriptiveDecisionEngine
{
    private readonly ApplicationDbContext _dbContext;
    private readonly IHubContext<TelemetryHub> _hubContext;
    private readonly IngestionChannel _ingestionChannel;
    private readonly ILogger<PrescriptiveDecisionEngine> _logger;
    private readonly SimClock _clock;
    // Set once the event being processed has its hold on an alert.
    private bool _holdStored;

    public PrescriptiveDecisionEngine(
        ApplicationDbContext dbContext,
        IHubContext<TelemetryHub> hubContext,
        IngestionChannel ingestionChannel,
        ILogger<PrescriptiveDecisionEngine> logger,
        SimClock clock)
    {
        _clock = clock;
        _dbContext = dbContext;
        _hubContext = hubContext;
        _ingestionChannel = ingestionChannel;
        _logger = logger;
    }

    public async Task ProcessTelemetryAsync(TelemetryDto telemetry, CancellationToken cancellationToken = default)
    {
        var eventType = telemetry.EventType ?? string.Empty;
        _logger.LogInformation("Processing incoming telemetry: Source={Source}, Event={Event}, Code={Code}",
            telemetry.SourceType, eventType, telemetry.TransportCode ?? telemetry.MaterialCode);

        _holdStored = false;
        // A place without a plant is a pure hold: no proposal and no plant status change.
        if (telemetry.LocationCode != null && telemetry.TargetPlantId == null)
        {
            await HandleHoldAsync(telemetry, cancellationToken);
        }
        else if (telemetry.SourceType == "MarineLogistics" || eventType.Contains("Port") || eventType.Contains("Customs"))
        {
            await HandleLogisticsDelayAsync(telemetry, cancellationToken);
        }
        else if (telemetry.SourceType == "AirCargo" || eventType.Contains("Flight") || eventType.Contains("Slot") || eventType.Contains("Technical"))
        {
            await HandleAirCargoDelayAsync(telemetry, cancellationToken);
        }
        else if (telemetry.SourceType == "Workforce" || eventType.Contains("Worker") || eventType.Contains("Welding") || eventType.Contains("Quality") || eventType.Contains("Plc"))
        {
            await HandleWorkforceBottleneckAsync(telemetry, cancellationToken);
        }
        else if (telemetry.LocationCode == null)
        {
            await HandleGenericTelemetryAsync(telemetry, cancellationToken);
        }

        // A handler that stores no alert of its own (staff event, unknown plant, no stock) must not lose the hold.
        if (telemetry.LocationCode != null && !_holdStored)
        {
            await HandleHoldAsync(telemetry, cancellationToken);
        }

        var updatedState = await GetDashboardStateAsync();
        await _hubContext.Clients.All.SendAsync("ReceiveStateUpdate", updatedState, cancellationToken);
    }

    private void ApplyHold(ExternalTelemetryAlert alert, TelemetryDto telemetry)
    {
        if (telemetry.LocationCode == null) return;
        var hours = telemetry.HoldHours
            ?? (telemetry.DelayHours > 0 ? Math.Min(telemetry.DelayHours, TelemetryDto.MaxHoldHours) : 24);
        alert.LocationCode = telemetry.LocationCode;
        alert.HoldFrom = _clock.Now;
        alert.HoldUntil = alert.HoldFrom.Value.AddHours(hours);
        _holdStored = true;
    }

    private async Task HandleHoldAsync(TelemetryDto telemetry, CancellationToken cancellationToken)
    {
        // Ingest checks the code; anything else queued with an unknown one is dropped.
        var location = FleetCatalog.Location(telemetry.LocationCode);
        if (location == null) return;

        var alert = new ExternalTelemetryAlert
        {
            SourceType = telemetry.SourceType,
            EventType = telemetry.EventType,
            TransportCode = telemetry.TransportCode,
            Severity = telemetry.Severity,
            Title = $"{EventCatalog.TitleFor(telemetry.EventType)}: {location.Name}",
            Description = telemetry.Description ?? $"{location.Name} noktasından geçen birimler bekleyecek.",
            ActionSuggestion = "Birimler bekleme bitince yola devam eder; transfer önerisi yoktur.",
            CreatedAt = DateTime.UtcNow
        };
        ApplyHold(alert, telemetry);
        alert.DelayHours = (int)(alert.HoldUntil!.Value - alert.HoldFrom!.Value).TotalHours;

        _dbContext.ExternalTelemetryAlerts.Add(alert);
        await KpiCalculator.SaveWithKpisAsync(_dbContext, cancellationToken);
        // The arrival service closes the alert once the hold is over.
        _clock.InvalidateArrivals();
        await _hubContext.Clients.All.SendAsync("ReceiveTelemetryAlert", alert, cancellationToken);
    }

    private async Task<Plant?> ResolveTargetPlantAsync(int? requestedId, CancellationToken cancellationToken)
    {
        if (requestedId.HasValue)
        {
            return await _dbContext.Plants
                .Include(p => p.InventoryItems)
                .FirstOrDefaultAsync(p => p.Id == requestedId.Value, cancellationToken);
        }

        return await _dbContext.Plants
            .Include(p => p.InventoryItems)
            .OrderBy(p => p.Id)
            .FirstOrDefaultAsync(cancellationToken);
    }

    private async Task RecomputePlantStatusAsync(Plant? plant, CancellationToken cancellationToken = default)
    {
        if (plant == null) return;

        var openSeverities = await _dbContext.ExternalTelemetryAlerts
            .Where(a => !a.IsResolved && a.TargetPlantId == plant.Id)
            .Select(a => a.Severity)
            .ToListAsync(cancellationToken);

        if (openSeverities.Any(s => string.Equals(s, "Critical", StringComparison.OrdinalIgnoreCase)))
        {
            plant.Status = "Critical";
        }
        else if (openSeverities.Count > 0)
        {
            plant.Status = "Warning";
        }
        else
        {
            plant.Status = "Normal";
        }
    }

    private static double ComputeMaterialShortfall(InventoryItem? targetInventory, double dailyConsumption, int delayHours)
    {
        double delayDays = delayHours / 24.0;
        if (targetInventory == null)
            return Math.Max(1, Math.Ceiling(delayDays * dailyConsumption));

        double projectedRemaining = targetInventory.Quantity - (delayDays * dailyConsumption);
        if (projectedRemaining >= targetInventory.SafetyStockThreshold)
            return 0;

        double lineDeficit = (delayDays * dailyConsumption) - targetInventory.Quantity;
        double safetyGap = targetInventory.SafetyStockThreshold - Math.Max(0, projectedRemaining);
        return Math.Max(1, Math.Ceiling(Math.Max(lineDeficit, safetyGap)));
    }

    private async Task<InventoryItem?> FindBestDonorAsync(
        string materialCode, int excludePlantId, CancellationToken cancellationToken)
    {
        var candidates = await _dbContext.InventoryItems
            .Include(i => i.Plant)
            .Where(i => i.MaterialCode == materialCode && i.PlantId != excludePlantId && i.Quantity > i.SafetyStockThreshold)
            .ToListAsync(cancellationToken);

        return candidates
            .OrderByDescending(i => i.Quantity - i.SafetyStockThreshold)
            .ThenBy(i => i.PlantId)
            .FirstOrDefault();
    }

    private async Task HandleLogisticsDelayAsync(TelemetryDto telemetry, CancellationToken cancellationToken)
    {
        var targetPlant = await ResolveTargetPlantAsync(telemetry.TargetPlantId, cancellationToken);

        if (targetPlant == null) return;

        var materialCode = telemetry.MaterialCode ?? "CHIP-MCU-AUTO";
        // Rows without consumption only hold delivered stock; a delay cannot starve the plant of them.
        var consumed = targetPlant.InventoryItems.Where(i => i.DailyConsumptionRate > 0).ToList();
        var targetInventory = consumed.FirstOrDefault(i => i.MaterialCode == materialCode)
            ?? consumed.FirstOrDefault();

        if (targetInventory == null) return;

        double ttsDays = targetInventory.TimeToSurviveDays;
        int delayHours = telemetry.DelayHours > 0 ? telemetry.DelayHours : 120;
        double shortfall = ComputeMaterialShortfall(targetInventory, targetInventory.DailyConsumptionRate, delayHours);

        if (shortfall <= 0)
        {
            var infoAlert = new ExternalTelemetryAlert
            {
                SourceType = telemetry.SourceType,
                EventType = telemetry.EventType,
                TransportCode = telemetry.TransportCode ?? "MSC-ROTTERDAM-991",
                Origin = "Uluslararası Deniz Hattı",
                Destination = targetPlant.Name,
                TargetPlantId = targetPlant.Id,
                MaterialCode = targetInventory.MaterialCode,
                DelayHours = delayHours,
                Severity = "Warning",
                Title = $"Deniz lojistik gecikmesi: {telemetry.TransportCode} (+{delayHours} saat)",
                Description = telemetry.Description ?? $"{targetPlant.Name} tesisine gelen deniz sevkiyatı {delayHours} saat gecikti. Mevcut stok yetme süresi {ttsDays:F1} gün.",
                ActionSuggestion = $"Tesisin emniyet stoğu üzerindeki tamponu {delayHours} saatlik gecikmeyi karşılıyor; acil transfer gerekmiyor.",
                RiskPenaltyAmount = 0,
                IsResolved = false,
                CreatedAt = DateTime.UtcNow
            };
            ApplyHold(infoAlert, telemetry);
            await using var infoTx = await _dbContext.Database.BeginTransactionAsync(cancellationToken);
            _dbContext.ExternalTelemetryAlerts.Add(infoAlert);
            await _dbContext.SaveChangesAsync(cancellationToken);
            await RecomputePlantStatusAsync(targetPlant, cancellationToken);
            await KpiCalculator.SaveWithKpisAsync(_dbContext, cancellationToken);
            await infoTx.CommitAsync(cancellationToken);
            await _hubContext.Clients.All.SendAsync("ReceiveTelemetryAlert", infoAlert, cancellationToken);
            return;
        }

        var donorInventory = await FindBestDonorAsync(targetInventory.MaterialCode, targetPlant.Id, cancellationToken);
        double donorSurplus = donorInventory != null
            ? Math.Floor(donorInventory.Quantity - donorInventory.SafetyStockThreshold)
            : 0;

        if (donorInventory?.Plant == null || donorSurplus < 1)
        {
            decimal uncoveredPenalty = CostModel.MaterialDelayPenalty(
                targetInventory.MaterialCode, shortfall, targetInventory.DailyConsumptionRate, delayHours);
            var noDonorAlert = new ExternalTelemetryAlert
            {
                SourceType = telemetry.SourceType,
                EventType = telemetry.EventType,
                TransportCode = telemetry.TransportCode ?? "MSC-ROTTERDAM-991",
                Origin = "Uluslararası Deniz Hattı",
                Destination = targetPlant.Name,
                TargetPlantId = targetPlant.Id,
                MaterialCode = targetInventory.MaterialCode,
                DelayHours = delayHours,
                Severity = "Critical",
                Title = $"Deniz lojistik aksaması: {telemetry.TransportCode} (+{delayHours} saat gecikme)",
                Description = telemetry.Description ?? $"{targetPlant.Name} tesisine gelen deniz sevkiyatı gecikti. Stok yetme süresi {ttsDays:F1} güne düştü.",
                ActionSuggestion = $"Emniyet stoğu fazlası olan bağışçı tesis bulunamadı ({shortfall:N0} {targetInventory.Unit} açık); dış tedarik veya üretim planı revizyonu gerekiyor.",
                RiskPenaltyAmount = uncoveredPenalty,
                IsResolved = false,
                CreatedAt = DateTime.UtcNow
            };
            targetPlant.Status = "Critical";
            ApplyHold(noDonorAlert, telemetry);
            await using var noDonorTx = await _dbContext.Database.BeginTransactionAsync(cancellationToken);
            _dbContext.ExternalTelemetryAlerts.Add(noDonorAlert);
            await KpiCalculator.SaveWithKpisAsync(_dbContext, cancellationToken);
            await noDonorTx.CommitAsync(cancellationToken);
            await _hubContext.Clients.All.SendAsync("ReceiveTelemetryAlert", noDonorAlert, cancellationToken);
            return;
        }

        var donorPlant = donorInventory.Plant;
        double transferQty = Math.Min(shortfall, donorSurplus);
        decimal estimatedFreightCost = CostModel.FreightCost(donorPlant, targetPlant, "ExpressTruck");
        decimal slaPenalty = CostModel.MaterialDelayPenalty(
            targetInventory.MaterialCode, transferQty, targetInventory.DailyConsumptionRate, delayHours);

        var transferOrder = new MaterialTransferOrder
        {
            MaterialCode = targetInventory.MaterialCode,
            MaterialName = targetInventory.MaterialName,
            Quantity = transferQty,
            Unit = targetInventory.Unit,
            FromPlantId = donorPlant.Id,
            ToPlantId = targetPlant.Id,
            TransportMode = "ExpressTruck",
            EstimatedCost = estimatedFreightCost,
            PreventedPenaltyAmount = slaPenalty,
            Status = "Proposed",
            CreatedAt = DateTime.UtcNow
        };

        await using var transaction = await _dbContext.Database.BeginTransactionAsync(cancellationToken);
        _dbContext.MaterialTransferOrders.Add(transferOrder);
        await _dbContext.SaveChangesAsync(cancellationToken);

        var alert = new ExternalTelemetryAlert
        {
            SourceType = telemetry.SourceType,
            EventType = telemetry.EventType,
            TransportCode = telemetry.TransportCode ?? "MSC-ROTTERDAM-991",
            Origin = "Uluslararası Deniz Hattı",
            Destination = targetPlant.Name,
            TargetPlantId = targetPlant.Id,
            MaterialCode = targetInventory.MaterialCode,
            DelayHours = delayHours,
            Severity = "Critical",
            Title = $"Deniz lojistik aksaması: {telemetry.TransportCode} (+{delayHours} saat gecikme)",
            Description = telemetry.Description ?? $"{targetPlant.Name} tesisine gelen deniz sevkiyatı gecikti. Stok yetme süresi {ttsDays:F1} güne düştü.",
            ActionSuggestion = $"{donorPlant.Name} emniyet stoğu fazlasından {transferQty:N0} {targetInventory.Unit} {targetInventory.MaterialName} ekspres tır ile sevk edilmesi önerildi. Maliyet: €{estimatedFreightCost:N0} | Önlenen Ceza: €{slaPenalty:N0}.",
            RiskPenaltyAmount = slaPenalty,
            AssociatedMaterialTransferOrderId = transferOrder.Id,
            IsResolved = false,
            CreatedAt = DateTime.UtcNow
        };

        targetPlant.Status = "Critical";
        ApplyHold(alert, telemetry);
        _dbContext.ExternalTelemetryAlerts.Add(alert);
        await KpiCalculator.SaveWithKpisAsync(_dbContext, cancellationToken);
        await transaction.CommitAsync(cancellationToken);

        await _hubContext.Clients.All.SendAsync("ReceiveTelemetryAlert", alert, cancellationToken);
    }

    private async Task HandleAirCargoDelayAsync(TelemetryDto telemetry, CancellationToken cancellationToken)
    {
        var targetPlant = await ResolveTargetPlantAsync(telemetry.TargetPlantId, cancellationToken);

        if (targetPlant == null) return;

        string materialCode = telemetry.MaterialCode ?? "SENSOR-LIDAR-F2";
        int delayHours = telemetry.DelayHours > 0 ? telemetry.DelayHours : 36;
        var targetInventory = targetPlant.InventoryItems
            .FirstOrDefault(i => i.MaterialCode == materialCode && i.DailyConsumptionRate > 0);

        var donorInventory = await FindBestDonorAsync(materialCode, targetPlant.Id, cancellationToken);
        double dailyConsumption = targetInventory?.DailyConsumptionRate
            ?? (donorInventory is { DailyConsumptionRate: > 0 } ? donorInventory.DailyConsumptionRate : 75);
        double shortfall = ComputeMaterialShortfall(targetInventory, dailyConsumption, delayHours);

        if (shortfall <= 0)
        {
            var infoAlert = new ExternalTelemetryAlert
            {
                SourceType = "AirCargo",
                EventType = telemetry.EventType,
                TransportCode = telemetry.TransportCode ?? "TK-CARGO-704",
                Origin = "Avrupa Hava Kargo Hub",
                Destination = targetPlant.Name,
                TargetPlantId = targetPlant.Id,
                MaterialCode = materialCode,
                DelayHours = delayHours,
                Severity = "Warning",
                Title = $"Hava kargo rötarı: {telemetry.TransportCode} (+{delayHours} saat)",
                Description = telemetry.Description ?? $"Hava kargo sevkiyatında +{delayHours} saat rötar oluştu.",
                ActionSuggestion = $"Tesisin emniyet stoğu üzerindeki tamponu {delayHours} saatlik rötarı karşılıyor; acil transfer gerekmiyor.",
                RiskPenaltyAmount = 0,
                IsResolved = false,
                CreatedAt = DateTime.UtcNow
            };
            ApplyHold(infoAlert, telemetry);
            await using var infoTx = await _dbContext.Database.BeginTransactionAsync(cancellationToken);
            _dbContext.ExternalTelemetryAlerts.Add(infoAlert);
            await _dbContext.SaveChangesAsync(cancellationToken);
            await RecomputePlantStatusAsync(targetPlant, cancellationToken);
            await KpiCalculator.SaveWithKpisAsync(_dbContext, cancellationToken);
            await infoTx.CommitAsync(cancellationToken);
            await _hubContext.Clients.All.SendAsync("ReceiveTelemetryAlert", infoAlert, cancellationToken);
            return;
        }

        double donorSurplus = donorInventory != null
            ? Math.Floor(donorInventory.Quantity - donorInventory.SafetyStockThreshold)
            : 0;

        if (donorInventory?.Plant == null || donorSurplus < 1)
        {
            decimal uncoveredPenalty = CostModel.MaterialDelayPenalty(materialCode, shortfall, dailyConsumption, delayHours);
            var noDonorAlert = new ExternalTelemetryAlert
            {
                SourceType = "AirCargo",
                EventType = telemetry.EventType,
                TransportCode = telemetry.TransportCode ?? "TK-CARGO-704",
                Origin = "Avrupa Hava Kargo Hub",
                Destination = targetPlant.Name,
                TargetPlantId = targetPlant.Id,
                MaterialCode = materialCode,
                DelayHours = delayHours,
                Severity = "High",
                Title = $"Hava kargo rötarı: {telemetry.TransportCode} (+{delayHours} saat)",
                Description = telemetry.Description ?? $"Hava kargo sevkiyatında +{delayHours} saat rötar oluştu.",
                ActionSuggestion = $"Emniyet stoğu fazlası olan bağışçı tesis bulunamadı ({shortfall:N0} adet açık); alternatif tedarik gerekiyor.",
                RiskPenaltyAmount = uncoveredPenalty,
                IsResolved = false,
                CreatedAt = DateTime.UtcNow
            };
            ApplyHold(noDonorAlert, telemetry);
            await using var noDonorTx = await _dbContext.Database.BeginTransactionAsync(cancellationToken);
            _dbContext.ExternalTelemetryAlerts.Add(noDonorAlert);
            await _dbContext.SaveChangesAsync(cancellationToken);
            await RecomputePlantStatusAsync(targetPlant, cancellationToken);
            await KpiCalculator.SaveWithKpisAsync(_dbContext, cancellationToken);
            await noDonorTx.CommitAsync(cancellationToken);
            await _hubContext.Clients.All.SendAsync("ReceiveTelemetryAlert", noDonorAlert, cancellationToken);
            return;
        }

        var donorPlant = donorInventory.Plant;
        double transferQty = Math.Min(shortfall, donorSurplus);
        string materialName = targetInventory?.MaterialName ?? donorInventory.MaterialName;
        string unit = targetInventory?.Unit ?? donorInventory.Unit;
        decimal slaPenalty = CostModel.MaterialDelayPenalty(materialCode, transferQty, dailyConsumption, delayHours);
        decimal expressCost = CostModel.FreightCost(donorPlant, targetPlant, "ExpressVan");

        var transferOrder = new MaterialTransferOrder
        {
            MaterialCode = materialCode,
            MaterialName = materialName,
            Quantity = transferQty,
            Unit = unit,
            FromPlantId = donorPlant.Id,
            ToPlantId = targetPlant.Id,
            TransportMode = "ExpressVan",
            EstimatedCost = expressCost,
            PreventedPenaltyAmount = slaPenalty,
            Status = "Proposed",
            CreatedAt = DateTime.UtcNow
        };

        await using var transaction = await _dbContext.Database.BeginTransactionAsync(cancellationToken);
        _dbContext.MaterialTransferOrders.Add(transferOrder);
        await _dbContext.SaveChangesAsync(cancellationToken);

        var alert = new ExternalTelemetryAlert
        {
            SourceType = "AirCargo",
            EventType = telemetry.EventType,
            TransportCode = telemetry.TransportCode ?? "TK-CARGO-704",
            Origin = "Avrupa Hava Kargo Hub",
            Destination = targetPlant.Name,
            TargetPlantId = targetPlant.Id,
            MaterialCode = materialCode,
            DelayHours = delayHours,
            Severity = "High",
            Title = $"Hava kargo rötarı: {telemetry.TransportCode} (+{delayHours} saat)",
            Description = telemetry.Description ?? $"Hava kargo sevkiyatında +{delayHours} saat rötar oluştu.",
            ActionSuggestion = $"{donorPlant.Name} ({donorPlant.City}) emniyet stoğu fazlasından {transferQty:N0} {unit} {materialName} ürününün ekspres araçla {targetPlant.City} tesisine sevk edilmesi önerildi (Maliyet: €{expressCost:N0}, Önlenen Ceza: €{slaPenalty:N0}).",
            RiskPenaltyAmount = slaPenalty,
            AssociatedMaterialTransferOrderId = transferOrder.Id,
            IsResolved = false,
            CreatedAt = DateTime.UtcNow
        };

        targetPlant.Status = "Warning";
        ApplyHold(alert, telemetry);
        _dbContext.ExternalTelemetryAlerts.Add(alert);
        await KpiCalculator.SaveWithKpisAsync(_dbContext, cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        await _hubContext.Clients.All.SendAsync("ReceiveTelemetryAlert", alert, cancellationToken);
    }

    private async Task HandleWorkforceBottleneckAsync(TelemetryDto telemetry, CancellationToken cancellationToken)
    {
        var targetPlant = await ResolveTargetPlantAsync(telemetry.TargetPlantId, cancellationToken);

        if (targetPlant == null) return;

        string requiredSkill = !string.IsNullOrWhiteSpace(telemetry.TransportCode)
            ? telemetry.TransportCode
            : "CNC Operatörü";

        int neededCount = telemetry.Value.HasValue ? Math.Max(1, (int)telemetry.Value.Value) : 2;

        // Exclude workers already proposed in an open WorkerTransferOrder
        var pendingProposedWorkerIds = await _dbContext.WorkerTransferOrders
            .Where(o => o.Status == "Proposed")
            .Select(o => o.WorkerId)
            .Distinct()
            .ToListAsync(cancellationToken);

        // Eligibility, ranking and donor surplus live in WorkforceSelection.
        var history = await WorkforceSelection.LoadHistoryAsync(_dbContext, cancellationToken);
        var pool = await _dbContext.Workers
            .Include(w => w.CurrentPlant)
            .Where(w => w.CurrentPlantId != targetPlant.Id)
            .Where(w => !pendingProposedWorkerIds.Contains(w.Id))
            .Where(w => w.IsMobilityAccepted == true && w.Status == "Active")
            .ToListAsync(cancellationToken);

        var simNow = _clock.Now;
        var candidateWorkers = WorkforceSelection.Pick(
            pool.Where(w => w.RoleOrSkill.Contains(requiredSkill)), neededCount, simNow, history);

        // Fallback if the specific role is exhausted: any role, same rules.
        if (!candidateWorkers.Any())
        {
            candidateWorkers = WorkforceSelection.Pick(pool, neededCount, simNow, history);
        }

        if (!candidateWorkers.Any())
        {
            // Nothing to approve, so nothing is stored; the dashboard is still told why.
            await _hubContext.Clients.All.SendAsync("ReceiveTelemetryAlert", new ExternalTelemetryAlert
            {
                SourceType = "Workforce",
                EventType = telemetry.EventType,
                TargetPlantId = targetPlant.Id,
                Severity = "High",
                Title = $"Personel darboğazı: {targetPlant.City} — uygun aday yok",
                Description = "Kadro fazlası olan tesislerde rotasyona uygun personel kalmadı veya hepsi açık bir öneride bekliyor.",
                CreatedAt = DateTime.UtcNow
            }, cancellationToken);
            return;
        }

        decimal totalTransferCost = candidateWorkers.Sum(w => (w.MobilityAllowanceRate * 7) + 200m);
        decimal slaRisk = CostModel.WorkerShortagePenalty(candidateWorkers.Count, 7);

        await using var transaction = await _dbContext.Database.BeginTransactionAsync(cancellationToken);
        var transferOrders = new List<WorkerTransferOrder>();
        foreach (var worker in candidateWorkers)
        {
            var order = new WorkerTransferOrder
            {
                WorkerId = worker.Id,
                FromPlantId = worker.CurrentPlantId,
                ToPlantId = targetPlant.Id,
                Reason = $"{targetPlant.City} {requiredSkill} hattı kapasite dengeleme için 7 günlük geçici görevlendirme.",
                StartDate = DateTime.UtcNow,
                EndDate = DateTime.UtcNow.AddDays(7),
                EstimatedCost = (worker.MobilityAllowanceRate * 7) + 200m,
                PreventedPenaltyAmount = Math.Round(slaRisk / candidateWorkers.Count, 0),
                Status = "Proposed",
                CreatedAt = DateTime.UtcNow
            };
            _dbContext.WorkerTransferOrders.Add(order);
            transferOrders.Add(order);
        }

        await _dbContext.SaveChangesAsync(cancellationToken);

        string workerNames = string.Join(", ", candidateWorkers.Select(w => $"{w.FullName} ({w.CurrentPlant?.City})"));
        var alert = new ExternalTelemetryAlert
        {
            SourceType = "Workforce",
            EventType = telemetry.EventType,
            TargetPlantId = targetPlant.Id,
            Severity = "High",
            Title = $"Personel darboğazı: {targetPlant.City} — {candidateWorkers.Count} {requiredSkill} talebi",
            Description = telemetry.Description ?? $"{targetPlant.Name} üretim hattında iş yükü artışı nedeniyle uzman personel ihtiyacı doğdu.",
            ActionSuggestion = $"Rotasyona uygun ({workerNames}) personellerinin {targetPlant.City} tesisine geçici görevlendirilmesi önerildi. Maliyet: €{totalTransferCost:N0} | Önlenen Ceza: €{slaRisk:N0}.",
            RiskPenaltyAmount = slaRisk,
            AssociatedWorkerTransferOrderId = transferOrders.FirstOrDefault()?.Id,
            IsResolved = false,
            CreatedAt = DateTime.UtcNow
        };

        targetPlant.Status = "Warning";
        targetPlant.ActiveCapacityPercent = Math.Round(Math.Min(124.0, targetPlant.ActiveCapacityPercent + 11.5), 1);
        _dbContext.ExternalTelemetryAlerts.Add(alert);
        await KpiCalculator.SaveWithKpisAsync(_dbContext, cancellationToken);
        await transaction.CommitAsync(cancellationToken);

        await _hubContext.Clients.All.SendAsync("ReceiveTelemetryAlert", alert, cancellationToken);
    }

    private async Task HandleGenericTelemetryAsync(TelemetryDto telemetry, CancellationToken cancellationToken)
    {
        var alert = new ExternalTelemetryAlert
        {
            SourceType = telemetry.SourceType,
            EventType = telemetry.EventType,
            TargetPlantId = telemetry.TargetPlantId,
            Severity = telemetry.Severity,
            Title = $"Operasyon bildirimi: {telemetry.EventType}",
            Description = telemetry.Description ?? "Saha verisi işlendi.",
            ActionSuggestion = "Operasyon parametreleri dengede.",
            IsResolved = true,
            CreatedAt = DateTime.UtcNow
        };

        _dbContext.ExternalTelemetryAlerts.Add(alert);
        await _dbContext.SaveChangesAsync(cancellationToken);
        await _hubContext.Clients.All.SendAsync("ReceiveTelemetryAlert", alert, cancellationToken);
    }

    public Task<MaterialTransferOrder?> ApproveMaterialTransferAsync(int orderId, Actor actor) =>
        _ingestionChannel.RunExclusiveAsync(() => ApplyMaterialApprovalAsync(orderId, actor));

    private async Task<MaterialTransferOrder?> ApplyMaterialApprovalAsync(int orderId, Actor actor)
    {
        var order = await _dbContext.MaterialTransferOrders
            .Include(o => o.FromPlant)
            .Include(o => o.ToPlant)
            .FirstOrDefaultAsync(o => o.Id == orderId);

        if (order == null || order.Status != "Proposed")
            return order;

        var donorStock = await _dbContext.InventoryItems
            .FirstOrDefaultAsync(i => i.PlantId == order.FromPlantId && i.MaterialCode == order.MaterialCode);

        // Transfer only available donor stock so phantom inventory is never created
        double actualQty = donorStock != null
            ? Math.Min(donorStock.Quantity, order.Quantity)
            : order.Quantity;
        // Nothing left to move: the order stays proposed so it can be rejected or retried.
        if (actualQty <= 0) return order;

        await using var transaction = await _dbContext.Database.BeginTransactionAsync();
        if (actualQty < order.Quantity)
        {
            order.PreventedPenaltyAmount = CostModel.PartialDeliverySaving(
                order.MaterialCode, order.PreventedPenaltyAmount, actualQty);
        }
        order.Quantity = actualQty;
        order.Status = "InTransit";

        // The stock leaves now; the destination is credited on arrival (ArrivalService).
        if (donorStock != null)
        {
            donorStock.Quantity = Math.Max(0, donorStock.Quantity - actualQty);
        }
        order.DepartedAt = _clock.Now;
        order.ArrivesAt = TrafficModel.ArrivalAt(order.DepartedAt.Value, RoutePlanner.TravelTime(
            RoutePlanner.Between(order.FromPlant!, order.ToPlant!),
            order.TransportMode == "ExpressVan" ? RoutePlanner.VanKmh : RoutePlanner.TruckKmh));

        var alerts = await _dbContext.ExternalTelemetryAlerts
            .Where(a => a.AssociatedMaterialTransferOrderId == order.Id)
            .ToListAsync();

        foreach (var a in alerts)
        {
            a.IsResolved = true;
        }

        await _dbContext.SaveChangesAsync();

        var targetPlant = await _dbContext.Plants.FindAsync(order.ToPlantId);
        if (targetPlant != null)
        {
            targetPlant.ActiveCapacityPercent = Math.Round(Math.Max(65.0, targetPlant.ActiveCapacityPercent - 4.0), 1);
            await RecomputePlantStatusAsync(targetPlant);
        }

        AddOrderAudit(actor, AuditActions.MaterialApproved, "Material", order.Id, DescribeMaterial(order));
        await KpiCalculator.SaveWithKpisAsync(_dbContext);
        await transaction.CommitAsync();
        _clock.InvalidateArrivals();

        await _hubContext.Clients.All.SendAsync("ReceiveActionApproved", new
        {
            ActionType = "MaterialTransfer",
            OrderId = order.Id,
            FromPlantId = order.FromPlantId,
            ToPlantId = order.ToPlantId,
            Status = "InTransit",
            Message = $"Sevkiyat onaylandı: {order.FromPlant?.City} ➔ {order.ToPlant?.City} arası {order.Quantity:N0} {order.Unit} {order.MaterialName} yola çıktı!",
            ApprovedBy = actor.Name
        });

        await BroadcastStateAsync();
        return order;
    }

    public Task<WorkerTransferOrder?> ApproveWorkerTransferAsync(int orderId, Actor actor) =>
        _ingestionChannel.RunExclusiveAsync(() => ApplyWorkerApprovalAsync(orderId, actor));

    private async Task<WorkerTransferOrder?> ApplyWorkerApprovalAsync(int orderId, Actor actor)
    {
        var clickedOrder = await _dbContext.WorkerTransferOrders
            .Include(o => o.Worker)
            .Include(o => o.FromPlant)
            .Include(o => o.ToPlant)
            .FirstOrDefaultAsync(o => o.Id == orderId);

        if (clickedOrder == null) return null;
        if (clickedOrder.Status != "Proposed") return clickedOrder;

        var proposedOrders = await _dbContext.WorkerTransferOrders
            .Include(o => o.Worker)
            .Include(o => o.FromPlant)
            .Include(o => o.ToPlant)
            .Where(o => o.Status == "Proposed" && o.ToPlantId == clickedOrder.ToPlantId)
            .ToListAsync();

        var primaryOrder = proposedOrders.FirstOrDefault(o => o.Id == orderId) ?? clickedOrder;
        await using var transaction = await _dbContext.Database.BeginTransactionAsync();

        int transferredCount = 0;
        var workerNames = new List<string>();
        var activatedOrders = new List<WorkerTransferOrder>();
        var history = await WorkforceSelection.LoadHistoryAsync(_dbContext);
        var simNow = _clock.Now;

        foreach (var order in proposedOrders)
        {
            if (order.Worker == null ||
                !WorkforceSelection.CanMove(order.Worker, simNow) ||
                order.Worker.CurrentPlantId != order.FromPlantId)
            {
                order.Status = "Cancelled";
                continue;
            }

            var donorPlant = await _dbContext.Plants.FindAsync(order.FromPlantId);
            var targetPlant = await _dbContext.Plants.FindAsync(order.ToPlantId);
            if (donorPlant == null || targetPlant == null || WorkforceSelection.Surplus(donorPlant, history) <= 0)
            {
                order.Status = "Cancelled";
                continue;
            }

            var duration = TimeSpan.FromDays(Math.Max(1, Math.Round((order.EndDate - order.StartDate).TotalDays)));
            WorkforceMovement.Depart(order, order.Worker, donorPlant, targetPlant, simNow, duration);
            transferredCount++;
            activatedOrders.Add(order);
            workerNames.Add(order.Worker.FullName);
        }

        var unresolvedWorkforceAlerts = await _dbContext.ExternalTelemetryAlerts
            .Where(a => !a.IsResolved && a.SourceType == "Workforce" && a.TargetPlantId == clickedOrder.ToPlantId)
            .ToListAsync();

        foreach (var a in unresolvedWorkforceAlerts)
        {
            a.IsResolved = true;
        }

        await _dbContext.SaveChangesAsync();

        var resolvedTargetPlant = await _dbContext.Plants.FindAsync(clickedOrder.ToPlantId);
        await RecomputePlantStatusAsync(resolvedTargetPlant);

        if (transferredCount > 0)
        {
            AddOrderAudit(actor, AuditActions.WorkerApproved, "Worker", primaryOrder.Id,
                $"{string.Join(", ", workerNames)} → {primaryOrder.ToPlant?.City}");
        }
        else
        {
            AddOrderAudit(actor, AuditActions.WorkerCancelled, "Worker", primaryOrder.Id,
                $"{string.Join(", ", proposedOrders.Select(o => o.Worker?.FullName))} → {primaryOrder.ToPlant?.City}",
                "Personel veya donör tesisin kadro fazlası artık uygun değil");
        }
        await KpiCalculator.SaveWithKpisAsync(_dbContext);
        await transaction.CommitAsync();
        _clock.InvalidateArrivals();

        if (transferredCount > 0)
        {
            string sourceCities = string.Join("/", activatedOrders.Select(o => o.FromPlant?.City ?? "Diğer tesis").Distinct());
            string targetCity = primaryOrder.ToPlant?.City ?? "Hedef tesis";

            await _hubContext.Clients.All.SendAsync("ReceiveActionApproved", new
            {
                ActionType = "WorkerTransfer",
                OrderId = primaryOrder.Id,
                Status = "InTransit",
                Message = $"Personel görevlendirmesi onaylandı: {string.Join(", ", workerNames)} ({sourceCities} ➔ {targetCity}) hattında sevk edildi!",
                ApprovedBy = actor.Name
            });
        }

        await BroadcastStateAsync();
        return primaryOrder;
    }

    public Task<MaterialTransferOrder?> RejectMaterialTransferAsync(int orderId, string reason, Actor actor) =>
        _ingestionChannel.RunExclusiveAsync(() => ApplyMaterialRejectionAsync(orderId, reason, actor));

    private async Task<MaterialTransferOrder?> ApplyMaterialRejectionAsync(int orderId, string reason, Actor actor)
    {
        var order = await _dbContext.MaterialTransferOrders
            .Include(o => o.FromPlant)
            .Include(o => o.ToPlant)
            .FirstOrDefaultAsync(o => o.Id == orderId);

        // Anything already decided is returned unchanged; the caller reports it.
        if (order == null || order.Status != "Proposed") return order;

        await using var transaction = await _dbContext.Database.BeginTransactionAsync();
        order.Status = "Rejected";
        var alerts = await _dbContext.ExternalTelemetryAlerts
            .Where(a => !a.IsResolved && a.AssociatedMaterialTransferOrderId == order.Id)
            .ToListAsync();
        alerts.ForEach(a => a.IsResolved = true);
        await _dbContext.SaveChangesAsync();

        await RecomputePlantStatusAsync(await _dbContext.Plants.FindAsync(order.ToPlantId));
        AddOrderAudit(actor, AuditActions.MaterialRejected, "Material", order.Id, DescribeMaterial(order), reason);
        await KpiCalculator.SaveWithKpisAsync(_dbContext);
        await transaction.CommitAsync();

        await BroadcastRejectionAsync($"Sevkiyat önerisi reddedildi: {DescribeMaterial(order)}");
        return order;
    }

    public Task<WorkerTransferOrder?> RejectWorkerTransferAsync(int orderId, string reason, Actor actor) =>
        _ingestionChannel.RunExclusiveAsync(() => ApplyWorkerRejectionAsync(orderId, reason, actor));

    private async Task<WorkerTransferOrder?> ApplyWorkerRejectionAsync(int orderId, string reason, Actor actor)
    {
        var clickedOrder = await _dbContext.WorkerTransferOrders
            .Include(o => o.ToPlant)
            .FirstOrDefaultAsync(o => o.Id == orderId);

        if (clickedOrder == null || clickedOrder.Status != "Proposed") return clickedOrder;

        // Mirrors approval: the decision covers every open proposal for the same plant.
        var proposed = await _dbContext.WorkerTransferOrders
            .Include(o => o.Worker)
            .Where(o => o.Status == "Proposed" && o.ToPlantId == clickedOrder.ToPlantId)
            .ToListAsync();
        await using var transaction = await _dbContext.Database.BeginTransactionAsync();
        proposed.ForEach(o => o.Status = "Rejected");

        var alerts = await _dbContext.ExternalTelemetryAlerts
            .Where(a => !a.IsResolved && a.SourceType == "Workforce" && a.TargetPlantId == clickedOrder.ToPlantId)
            .ToListAsync();
        alerts.ForEach(a => a.IsResolved = true);
        await _dbContext.SaveChangesAsync();

        await RecomputePlantStatusAsync(await _dbContext.Plants.FindAsync(clickedOrder.ToPlantId));
        var summary = $"{string.Join(", ", proposed.Select(o => o.Worker?.FullName))} → {clickedOrder.ToPlant?.City}";
        AddOrderAudit(actor, AuditActions.WorkerRejected, "Worker", clickedOrder.Id, summary, reason);
        await KpiCalculator.SaveWithKpisAsync(_dbContext);
        await transaction.CommitAsync();

        await BroadcastRejectionAsync($"Personel önerisi reddedildi: {summary}");
        return clickedOrder;
    }

    private static string DescribeMaterial(MaterialTransferOrder order) =>
        $"{order.Quantity:0.##} {order.Unit} {order.MaterialName}, {order.FromPlant?.City} → {order.ToPlant?.City}";

    private void AddOrderAudit(Actor actor, string action, string orderType, int orderId, string summary, string? reason = null)
    {
        var entry = AuditEntry.By(actor, action, summary);
        entry.OrderType = orderType;
        entry.OrderId = orderId;
        entry.Reason = reason;
        _dbContext.AuditEntries.Add(entry);
    }

    private async Task BroadcastRejectionAsync(string message)
    {
        await _hubContext.Clients.All.SendAsync("ReceiveActionRejected", new { Message = message });
        await BroadcastStateAsync();
    }

    private async Task BroadcastStateAsync()
    {
        var state = await GetDashboardStateAsync();
        await _hubContext.Clients.All.SendAsync("ReceiveStateUpdate", state);
    }

    /// <summary>
    /// Read-only snapshot with as few round trips as possible. Related records are attached as flat
    /// references, so the payload stays small however many orders and workers point at each other.
    /// </summary>
    public async Task<DashboardStateDto> GetDashboardStateAsync()
    {
        var kpis = await _dbContext.OperationalKpis.AsNoTracking().FirstOrDefaultAsync() ?? new OperationalKpi();
        var plants = await _dbContext.Plants.AsNoTracking()
            .Include(p => p.InventoryItems)
            .OrderBy(p => p.Id)
            .ToListAsync();
        var workers = await _dbContext.Workers.AsNoTracking()
            .OrderByDescending(w => w.IsMobilityAccepted)
            .ThenByDescending(w => w.SkillScore)
            .ToListAsync();

        var alerts = await _dbContext.ExternalTelemetryAlerts.AsNoTracking()
            .OrderByDescending(a => a.CreatedAt)
            .Take(15)
            .ToListAsync();
        var disruptionAlerts = await _dbContext.ExternalTelemetryAlerts.AsNoTracking()
            .Where(a => a.AssociatedMaterialTransferOrderId != null || a.AssociatedWorkerTransferOrderId != null)
            .ToListAsync();

        // Read in full once: the delivery KPI needs every order anyway.
        var materialOrders = await _dbContext.MaterialTransferOrders.AsNoTracking()
            .OrderByDescending(m => m.CreatedAt)
            .ToListAsync();
        var workerOrders = await _dbContext.WorkerTransferOrders.AsNoTracking()
            .OrderByDescending(w => w.CreatedAt)
            .ToListAsync();
        var coverage = KpiCalculator.Coverage(disruptionAlerts, materialOrders, workerOrders);

        var plantRefs = plants.ToDictionary(p => p.Id, ReferenceTo);
        foreach (var worker in workers)
        {
            worker.CurrentPlant = plantRefs.GetValueOrDefault(worker.CurrentPlantId);
            worker.HomePlant = plantRefs.GetValueOrDefault(worker.HomePlantId);
        }

        // Every order still awaiting a decision, plus the most recent decided ones.
        var materialTransfers = LatestWithOpen(materialOrders, m => m.Status is "Proposed" or "InTransit", 10);
        foreach (var order in materialTransfers)
        {
            order.FromPlant = plantRefs.GetValueOrDefault(order.FromPlantId);
            order.ToPlant = plantRefs.GetValueOrDefault(order.ToPlantId);
        }

        var workersById = workers.ToDictionary(w => w.Id);
        var workerTransfers = LatestWithOpen(workerOrders, w => w.Status is "Proposed" or "InTransit" or "OnSite", 15);
        foreach (var order in workerTransfers)
        {
            order.Worker = workersById.GetValueOrDefault(order.WorkerId);
            order.FromPlant = plantRefs.GetValueOrDefault(order.FromPlantId);
            order.ToPlant = plantRefs.GetValueOrDefault(order.ToPlantId);
        }

        return new DashboardStateDto
        {
            Kpis = kpis,
            DisruptionCount = coverage.Total,
            CoveredDisruptionCount = coverage.Covered,
            Plants = plants,
            ActiveAlerts = alerts,
            MaterialTransfers = materialTransfers,
            WorkerTransfers = workerTransfers,
            MobileWorkers = workers
        };
    }

    // A plant without its stock and staff lists.
    private static Plant ReferenceTo(Plant plant) => new()
    {
        Id = plant.Id,
        Name = plant.Name,
        Code = plant.Code,
        City = plant.City,
        Latitude = plant.Latitude,
        Longitude = plant.Longitude,
        ActiveCapacityPercent = plant.ActiveCapacityPercent,
        RequiredWorkerCount = plant.RequiredWorkerCount,
        CurrentWorkerCount = plant.CurrentWorkerCount,
        Status = plant.Status
    };

    private static List<T> LatestWithOpen<T>(List<T> newestFirst, Func<T, bool> isOpen, int recent) =>
        newestFirst.Where((order, index) => index < recent || isOpen(order)).ToList();

    public async Task ResetStateAsync(Actor actor)
    {
        await _ingestionChannel.ProcessingLock.WaitAsync();
        try
        {
            _ingestionChannel.DrainPending();
            var clock = ClockReading.StartingNow();
            DbInitializer.ResetToBaseline(_dbContext, AuditEntry.By(actor, AuditActions.SystemReset,
                "Tesisler, stoklar, kadrolar ve emirler başlangıç durumuna döndürüldü."), clock.ToRow());
            _clock.Publish(clock);
            _ingestionChannel.StartNewEpoch();
        }
        finally
        {
            _ingestionChannel.ProcessingLock.Release();
        }

        var state = await GetDashboardStateAsync();
        await _hubContext.Clients.All.SendAsync("ReceiveStateUpdate", state);
    }
}
