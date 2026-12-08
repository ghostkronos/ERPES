using ERPES.ControlTower.Core.DTOs;
using ERPES.ControlTower.Core.Entities;

namespace ERPES.ControlTower.Services;

/// <summary>A kind of hold event and the places it can happen.</summary>
public sealed record HoldKind(string EventType, string Title, string SourceType, string[] LocationKinds,
    int MinHours, int MaxHours, string Severity);

/// <summary>
/// Every simulated disruption: holds bound to a place, and plant events handled by the decision engine.
/// </summary>
public static class EventCatalog
{
    private const string AircraftFault = "AircraftFault";

    private static readonly HoldKind[] Holds =
    [
        new("StraitCongestion", "Boğaz/kanal yoğunluğu", "MarineLogistics", ["strait", "canal"], 6, 36, "High"),
        new("PortStrike", "Liman grevi", "MarineLogistics", ["port"], 24, 96, "Critical"),
        new("SeaStorm", "Deniz fırtınası", "MarineLogistics", ["sea"], 12, 48, "High"),
        new("AirportClosure", "Havalimanı kapanışı", "AirCargo", ["airport"], 4, 24, "Critical"),
        new(AircraftFault, "Uçak teknik arızası", "AirCargo", ["airport"], 6, 48, "High"),
        new("CustomsHold", "Gümrük beklemesi", "RoadLogistics", ["customs"], 12, 72, "High"),
        new("RoadClosure", "Yol kapanması", "RoadLogistics", ["road"], 4, 24, "High")
    ];

    private static readonly string[] Roles =
        ["CNC Operatörü", "Robotik Kaynak Teknisyeni", "Kalite Güvence Uzmanı", "PLC & Otomasyon Uzmanı"];

    public static string TitleFor(string eventType) =>
        Holds.FirstOrDefault(k => k.EventType == eventType)?.Title ?? "Geçiş beklemesi";

    /// <summary>A fault grounds only the aircraft named by the transport code; other holds stop everyone.</summary>
    public static bool Applies(string eventType, string? transportCode, string unitId) =>
        eventType != AircraftFault || transportCode == unitId;

    /// <summary>False for a fault that names no flight calling at the place: it would stop nobody.</summary>
    public static bool HoldsSomeone(TelemetryDto telemetry) =>
        telemetry.EventType != AircraftFault || FleetCatalog.Aircraft.Any(a =>
            a.Callsign == telemetry.TransportCode && a.Track.Stops.Any(s => s.Code == telemetry.LocationCode));

    /// <summary>
    /// An unprompted event: half are supply disruptions that delay a stock-carrying ship or flight and
    /// propose a material transfer; the rest split between plant staff events and general route holds.
    /// </summary>
    public static TelemetryDto RandomEvent(DateTime simNow, IReadOnlyCollection<ExternalTelemetryAlert> holds,
        IReadOnlyCollection<InventoryItem>? inventory = null)
    {
        return Random.Shared.Next(4) switch
        {
            0 => SupplyDisruption("MarineLogistics", simNow, holds, inventory),
            1 => SupplyDisruption("AirCargo", simNow, holds, inventory),
            2 => PlantEvent(),
            _ => RouteHold()
        };
    }

    private static TelemetryDto RouteHold()
    {
        var kind = Pick(Holds);
        var unit = Pick(FleetCatalog.Units
            .Where(u => u.Track.Stops.Any(s => IsAt(kind, s.Code)))
            .ToList());
        var stop = Pick(unit.Track.Stops.Where(s => IsAt(kind, s.Code)).ToList());
        var location = FleetCatalog.Location(stop.Code)!;
        var hours = Random.Shared.Next(kind.MinHours, kind.MaxHours + 1);
        return new TelemetryDto
        {
            SourceType = kind.SourceType,
            EventType = kind.EventType,
            TransportCode = kind.EventType == AircraftFault ? unit.Id : null,
            LocationCode = location.Code,
            HoldHours = hours,
            DelayHours = hours,
            Severity = kind.Severity,
            Description = $"{location.Name}: {kind.Title.ToLower(Turkish)}. Geçen birimler {hours} saat bekliyor."
        };
    }

    /// <summary>A staff gap or demand surge at one plant; the engine proposes worker transfers.</summary>
    public static TelemetryDto PlantEvent()
    {
        var plant = Pick(FleetCatalog.Plants);
        var role = Pick(Roles);
        var count = Random.Shared.Next(2, 4);
        var surge = Random.Shared.Next(2) == 0;
        return new TelemetryDto
        {
            SourceType = "Workforce",
            EventType = surge ? "DemandSurge" : "StaffAbsence",
            TransportCode = role,
            TargetPlantId = plant.Id,
            Value = count,
            Severity = surge ? "Critical" : "High",
            Description = surge
                ? $"{plant.Name}: sipariş artışı nedeniyle {count} {role} takviyesi gerekiyor."
                : $"{plant.Name}: vardiya devamsızlığı nedeniyle {count} {role} açığı oluştu."
        };
    }

    /// <summary>
    /// A hold that catches one ship or flight before the next place on its route, delaying the plant it
    /// supplies; the engine proposes a material transfer. When <paramref name="inventory"/> is provided,
    /// picks a unit whose delay actually breaches the target plant's safety buffer and has a donor with surplus.
    /// </summary>
    public static TelemetryDto SupplyDisruption(string sourceType, DateTime simNow,
        IReadOnlyCollection<ExternalTelemetryAlert> holds, IReadOnlyCollection<InventoryItem>? inventory = null)
    {
        var units = sourceType == "AirCargo"
            ? FleetCatalog.Aircraft.Select(a => (Unit: (FleetUnit)a, a.Material, Label: a.Callsign))
            : FleetCatalog.Ships.Select(s => (Unit: (FleetUnit)s, s.Material, Label: s.Name));

        foreach (var (unit, material, label) in units.OrderBy(_ => Random.Shared.Next()).ToList())
        {
            var plant = FleetCatalog.Plant(unit.Plant);
            int minCrisisHours = 0;
            if (inventory != null)
            {
                var targetInv = inventory.FirstOrDefault(
                    i => i.PlantId == plant.Id && i.MaterialCode == material && i.DailyConsumptionRate > 0);
                if (sourceType != "AirCargo")
                {
                    targetInv ??= inventory.FirstOrDefault(i => i.PlantId == plant.Id && i.DailyConsumptionRate > 0);
                    if (targetInv == null) continue;
                }

                string effectiveMaterial = targetInv?.MaterialCode ?? material;
                bool hasDonor = inventory.Any(
                    i => i.MaterialCode == effectiveMaterial && i.PlantId != plant.Id && i.Quantity - i.SafetyStockThreshold >= 1);
                if (!hasDonor) continue;

                if (targetInv != null)
                {
                    double bufferHours = Math.Max(0,
                        (targetInv.Quantity - targetInv.SafetyStockThreshold) / targetInv.DailyConsumptionRate * 24.0);
                    minCrisisHours = (int)Math.Floor(bufferHours) + 6;
                }
            }

            // The trip as it is really sailed, with the waits earlier holds already cause.
            var trip = HoldSchedule.At(simNow, unit.Travel, unit.Phase, HoldSchedule.On(unit, holds));
            DateTime ReachedAt(RouteStop s) => trip.Waits.Where(w => w.Share < s.Share)
                .Aggregate(trip.Departed + trip.Travel * s.Share, (time, w) => time + w.Length);
            var stop = unit.Track.Stops.FirstOrDefault(s => ReachedAt(s) > simNow);
            if (stop == null) continue;
            var location = FleetCatalog.Location(stop.Code)!;
            var kind = Pick(Holds.Where(k => k.SourceType == sourceType && IsAt(k, stop.Code)).ToList());
            // Long enough to still be in force when the unit gets there, outlast any existing wait, and breach safety stock.
            var free = trip.Waits.FirstOrDefault(w => w.Share == stop.Share)?.Until ?? ReachedAt(stop);
            var needed = (int)Math.Ceiling((free - simNow).TotalHours) + 2;
            var hours = Math.Max(Math.Max(needed, minCrisisHours), Random.Shared.Next(kind.MinHours, kind.MaxHours + 1));
            if (hours > TelemetryDto.MaxHoldHours) continue;

            return new TelemetryDto
            {
                SourceType = sourceType,
                EventType = kind.EventType,
                TransportCode = label,
                MaterialCode = material,
                TargetPlantId = plant.Id,
                LocationCode = location.Code,
                HoldHours = hours,
                DelayHours = hours,
                Severity = kind.Severity,
                Description = $"{location.Name}: {kind.Title.ToLower(Turkish)}. {label} {hours} saate kadar bekleyecek; " +
                    $"{plant.Name} sevkiyatı gecikiyor."
            };
        }

        // No unit has a place ahead within the longest hold; a plant event still exercises the flow.
        return PlantEvent();
    }

    private static readonly System.Globalization.CultureInfo Turkish = new("tr-TR");

    private static bool IsAt(HoldKind kind, string locationCode) =>
        kind.LocationKinds.Contains(FleetCatalog.Location(locationCode)!.Kind);

    private static T Pick<T>(IReadOnlyList<T> items) => items[Random.Shared.Next(items.Count)];
}
