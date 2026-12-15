using ERPES.ControlTower.Core.DTOs;
using ERPES.ControlTower.Core.Entities;
using ERPES.ControlTower.Infrastructure.Data;
using Microsoft.EntityFrameworkCore;

namespace ERPES.ControlTower.Services;

/// <summary>Builds the radar snapshot: simulated company fleet, order vehicles and live traffic overlays.</summary>
public class LogisticsRadarService
{
    private readonly LiveCargoFeed _cargoFeed;
    private readonly LiveVesselFeed _vesselFeed;
    private readonly IServiceScopeFactory _scopeFactory;

    private readonly SimClock _clock;

    public LogisticsRadarService(LiveCargoFeed cargoFeed, LiveVesselFeed vesselFeed,
        IServiceScopeFactory scopeFactory, SimClock clock)
    {
        _clock = clock;
        _vesselFeed = vesselFeed;
        _cargoFeed = cargoFeed;
        _scopeFactory = scopeFactory;
    }

    /// <summary>Assembles one radar snapshot at the current demo-clock time.</summary>
    public async Task<LogisticsRadarDto> GetLiveRadarSnapshotAsync()
    {
        using var scope = _scopeFactory.CreateScope();
        var dbContext = scope.ServiceProvider.GetRequiredService<ApplicationDbContext>();

        var clock = _clock.Current;
        var simNow = clock.At(DateTime.UtcNow);

        // Holds that can still shape a trip, and the open orders that need a vehicle.
        var holds = await HoldSchedule.LoadAsync(dbContext, simNow);

        var activeMaterialOrders = await dbContext.MaterialTransferOrders
            .Include(m => m.FromPlant)
            .Include(m => m.ToPlant)
            .Where(m => m.Status == "InTransit" || m.Status == "Proposed")
            .ToListAsync();

        var activeWorkerOrders = await dbContext.WorkerTransferOrders
            .Include(w => w.Worker)
            .Include(w => w.FromPlant)
            .Include(w => w.ToPlant)
            .Where(w => w.Status == "InTransit" || w.Status == "Proposed")
            .ToListAsync();

        // Holds still in force become radar events; affected unit codes are filled in while units move.
        var events = holds
            .Where(a => a.HoldFrom != null && a.HoldUntil > simNow && FleetCatalog.Location(a.LocationCode) != null)
            .OrderBy(a => a.HoldUntil)
            .Select(a =>
            {
                var location = FleetCatalog.Location(a.LocationCode)!;
                return new RadarEventDto(a.Id, location.Code, location.Name, location.At[0], location.At[1],
                    a.EventType, a.Title, a.Severity, a.HoldFrom!.Value, a.HoldUntil!.Value, []);
            })
            .ToList();

        // Both feeds start together, so a first load waits for the slower one only.
        // Both feeds start together, so a first load waits for the slower one only.
        var vesselTask = _vesselFeed.GetAsync();
        var (liveFlights, flightSourceStatus) = await _cargoFeed.GetAsync();
        var (liveVessels, liveVesselStatus) = await vesselTask;
        // Company fleet first, then live flights.
        var aircraft = FleetCatalog.Aircraft.Select(spec => Flight(spec, holds, simNow, events)).ToList();
        aircraft.AddRange(liveFlights);
        var vessels = FleetCatalog.Ships.Select(spec => Vessel(spec, holds, simNow, events)).ToList();

        // Order vehicles ride their own schedule; fixed trucks follow holds.
        var landVehicles = GetLandVehicles(activeMaterialOrders, activeWorkerOrders, simNow);
        foreach (var vehicle in landVehicles) PlaceOrderVehicle(vehicle, simNow);
        landVehicles.AddRange(FleetCatalog.Trucks.Select(spec => Truck(spec, holds, simNow, events)));

        return new LogisticsRadarDto
        {
            Timestamp = DateTime.UtcNow,
            Clock = ClockDto.From(clock),
            FlightDataSource = flightSourceStatus,
            MarineDataSource = "Deniz filosu (simülasyon)",
            Aircraft = aircraft,
            Vessels = vessels,
            LandVehicles = landVehicles,
            Events = events,
            LiveVessels = liveVessels.ToList(),
            LiveVesselStatus = liveVesselStatus
        };
    }

    /// <summary>Creates a vehicle for each proposed or travelling material order and each worker shuttle.</summary>
    private List<LandVehiclePositionDto> GetLandVehicles(
        List<MaterialTransferOrder> activeMaterialOrders,
        List<WorkerTransferOrder> activeWorkerOrders,
        DateTime simNow)
    {
        var list = new List<LandVehiclePositionDto>();

        // Add any active emergency MaterialTransferOrders dynamically to the Land Fleet
        // Skip orders with a missing plant or that already arrived.
        foreach (var order in activeMaterialOrders)
        {
            if (order.FromPlant == null || order.ToPlant == null) continue;
            bool isProposed = order.Status != "InTransit";
            // Orders approved before travel was simulated carry no arrival time and have already arrived.
            if (!isProposed && !(order.ArrivesAt > simNow)) continue;

            string fromCode = order.FromPlant.Code;
            bool isVan = order.TransportMode == "ExpressVan";

            list.Insert(0, new LandVehiclePositionDto
            {
                VehicleCode = $"ACİL-SEVKIYAT-{order.Id}",
                PlateNumber = $"{PlateProvince(order.FromPlant.Code)} ACL {100 + order.Id % 900}",
                VehicleType = isVan ? "Ekspres Sensör Panelvanı" : "Acil Müdahale Ekspres Tırı",
                DriverName = isVan ? "Cemil Soylu (Ekspres Ekip)" : "Kadir Özkan (Acil Lojistik)",
                DriverPhone = isVan ? "+90 532 704 35 41" : "+90 532 991 16 41",
                OriginLocation = order.FromPlant.Name,
                DestinationLocation = order.ToPlant.Name,
                SourcePlantCode = fromCode,
                TargetPlantCode = order.ToPlant.Code,
                CargoDescription = $"{order.MaterialName} ({order.MaterialCode})",
                QuantityText = $"{order.Quantity} {order.Unit}",
                Path = RoutePlanner.Between(order.FromPlant, order.ToPlant),
                DepartedAt = isProposed ? null : order.DepartedAt,
                ArrivesAt = isProposed ? null : order.ArrivesAt,
                SpeedKmh = isProposed ? 0 : TrafficSpeed(isVan ? RoutePlanner.VanKmh : RoutePlanner.TruckKmh, simNow),
                Traffic = TrafficNote(isProposed, order.FromPlant, order.ToPlant,
                    isVan ? RoutePlanner.VanKmh : RoutePlanner.TruckKmh, simNow),
                Eta = isProposed ? "Onay Bekliyor" : string.Empty,
                Status = isProposed ? "Proposed" : "EmergencyActive"
            });
        }

        // One shuttle per departure: workers sent together travel together.
        // Group by route, status and departure hour.
        var shuttles = activeWorkerOrders
            .Where(w => w.FromPlant != null && w.ToPlant != null && (w.Status == "Proposed" || w.ArrivesAt > simNow))
            .GroupBy(w => (w.FromPlantId, w.ToPlantId, w.Status, w.DepartedAt?.Ticks / TimeSpan.TicksPerHour));

        // One shuttle vehicle per group.
        foreach (var grp in shuttles)
        {
            var first = grp.First();
            bool isProposed = first.Status == "Proposed";
            string fromCode = first.FromPlant!.Code;
            string names = string.Join(", ", grp.Select(w => w.Worker?.FullName ?? "Uzman Operatör"));

            list.Insert(0, new LandVehiclePositionDto
            {
                VehicleCode = $"SERVIS-IK-{first.Id}",
                PlateNumber = $"{PlateProvince(fromCode)} SRV {100 + first.Id % 900}",
                VehicleType = "Personel Transfer & Mobil Görev Aracı",
                DriverName = "Sinan Aktaş (Kurumsal Ulaşım)",
                DriverPhone = "+90 530 444 16 41",
                OriginLocation = first.FromPlant.Name,
                DestinationLocation = first.ToPlant!.Name,
                SourcePlantCode = fromCode,
                TargetPlantCode = first.ToPlant.Code,
                CargoDescription = $"Görevlendirilen Uzman Ekip: {names}",
                QuantityText = $"{grp.Count()} Uzman Personel",
                Path = RoutePlanner.Between(first.FromPlant, first.ToPlant),
                DepartedAt = isProposed ? null : first.DepartedAt,
                ArrivesAt = isProposed ? null : first.ArrivesAt,
                SpeedKmh = isProposed ? 0 : TrafficSpeed(RoutePlanner.VanKmh, simNow),
                Traffic = TrafficNote(isProposed, first.FromPlant, first.ToPlant, RoutePlanner.VanKmh, simNow),
                Eta = isProposed ? "Onay Bekliyor" : string.Empty,
                Status = isProposed ? "WorkerProposed" : "WorkerShuttle"
            });
        }

        return list;
    }

    /// <summary>Speed in km/h after applying simulated traffic.</summary>
    private static int TrafficSpeed(double kmh, DateTime simNow) => (int)Math.Round(kmh * TrafficModel.SpeedShare(simNow));

    // A proposal also tells how long the road would take if it left now.
    private static string TrafficNote(bool isProposed, Plant from, Plant to, double kmh, DateTime simNow)
    {
        var note = $"Trafik (simülasyon): {TrafficModel.Level(simNow)}";
        if (!isProposed) return note;
        var trip = TrafficModel.ArrivalAt(simNow, RoutePlanner.TravelTime(RoutePlanner.Between(from, to), kmh)) - simNow;
        return $"{note} · tahmini yol {(int)trip.TotalHours} sa {trip.Minutes} dk";
    }

    /// <summary>License-plate province code of a plant's city; 34 as fallback.</summary>
    private static string PlateProvince(string plantCode) => plantCode switch
    {
        "PLANT-A" => "41", "PLANT-B" => "16", "PLANT-C" => "35", "PLANT-D" => "59",
        "PLANT-E" => "06", "PLANT-F" => "26", "PLANT-G" => "01", "PLANT-H" => "27",
        _ => "34"
    };

    // Order vehicles follow the order's own times; holds do not delay them.
    /// <summary>Sets the vehicle's position from the share of its trip elapsed.</summary>
    private static void PlaceOrderVehicle(LandVehiclePositionDto vehicle, DateTime simNow)
    {
        var share = vehicle.DepartedAt is DateTime departed && vehicle.ArrivesAt is DateTime arrives
            ? (simNow - departed) / (arrives - departed)
            : 0;
        var point = RoutePlanner.At(vehicle.Path!, share);
        vehicle.Latitude = point.Latitude;
        vehicle.Longitude = point.Longitude;
        if (vehicle.ArrivesAt != null) vehicle.Eta = $"Yolda ({Remaining(vehicle.ArrivesAt, simNow)})";
    }

    /// <summary>Where a looping company unit is and what its ETA says.</summary>
    private record Motion(RoutePoint Point, string Eta, bool Standing, RouteWait? Hold);

    /// <summary>Computes timing, position and ETA text for a looping unit and flags it on the events it is held by.</summary>
    private static Motion Move(RoutedUnitDto unit, FleetUnit spec, List<ExternalTelemetryAlert> holds,
        DateTime simNow, List<RadarEventDto> events)
    {
        // Current trip with its waits.
        var trip = HoldSchedule.At(simNow, spec.Travel, spec.Phase, HoldSchedule.On(spec, holds));

        // One hold is reported: the current one, else the next, else the last of this trip.
        var hold = trip.Waits.FirstOrDefault(w => w.Until > simNow) ?? trip.Waits.LastOrDefault();
        var earlier = trip.Waits.TakeWhile(w => w != hold).Aggregate(TimeSpan.Zero, (sum, w) => sum + w.Length);
        var length = hold?.Length ?? TimeSpan.Zero;
        var departed = trip.Departed + earlier;
        var waiting = hold != null && hold.From <= simNow && simNow < hold.Until;
        // Progress along the path: before the hold, standing at it, or after it.
        var share = hold == null || simNow < hold.From ? (simNow - departed) / trip.Travel
            : waiting ? hold.Share
            : (simNow - departed - length) / trip.Travel;

        // Timing and hold fields the client uses to animate the unit.
        unit.Path = spec.Track.Path;
        unit.DepartedAt = departed;
        unit.ArrivesAt = departed + trip.Travel + length;
        unit.HoldShare = hold?.Share;
        unit.HeldFrom = hold?.From;
        unit.HeldUntil = hold?.Until;
        unit.IsAffected = hold != null && hold.Until > simNow;

        // Register this unit on every active event that holds it.
        foreach (var id in trip.Waits.Where(w => w.Until > simNow).SelectMany(w => w.AlertIds))
        {
            var affected = events.FirstOrDefault(e => e.AlertId == id)?.AffectedUnitCodes;
            if (affected != null && !affected.Contains(spec.Id)) affected.Add(spec.Id);
        }

        // ETA text: held, already arrived, or on the way (late if any wait).
        var arrived = trip.Arrives <= simNow;
        string eta;
        if (unit.IsAffected)
        {
            var cause = holds.First(a => a.Id == hold!.AlertIds[^1]);
            var title = EventCatalog.TitleFor(cause.EventType);
            var place = FleetCatalog.Location(cause.LocationCode)!.Name;
            eta = waiting
                ? $"Bekliyor: {title}, {place} ({Remaining(hold!.Until, simNow)})"
                : $"{place} noktasında bekleyecek: {title}";
        }
        else if (arrived) eta = "Varış noktasında";
        else eta = $"{(trip.Waits.Count > 0 ? "Gecikmeli" : "Zamanında")} ({Remaining(trip.Arrives, simNow)})";

        return new Motion(RoutePlanner.At(spec.Track.Path, share), eta, waiting || arrived,
            unit.IsAffected ? hold : null);
    }

    /// <summary>Radar entry for a company flight.</summary>
    private static AircraftPositionDto Flight(AircraftSpec spec, List<ExternalTelemetryAlert> holds,
        DateTime simNow, List<RadarEventDto> events)
    {
        var plant = FleetCatalog.Plant(spec.Plant);
        var origin = FleetCatalog.Location(spec.Track.Stops[0].Code)!;
        var destination = FleetCatalog.Location(spec.Track.Stops[^1].Code)!;
        var flight = new AircraftPositionDto
        {
            Icao24 = spec.Icao24,
            Callsign = spec.Callsign,
            OriginCountry = spec.Country,
            CargoType = spec.Cargo,
            Route = $"{origin.Name} ({origin.Code}) ➔ {destination.Name} ({destination.Code})",
            OriginAirport = $"{origin.Name} ({origin.Code})",
            DestinationAirport = $"{destination.Name} ({destination.Code})",
            TargetPlantCode = plant.Code,
            TargetPlantName = plant.Name,
            PilotOrOperator = spec.Operator,
            IsLiveAdsb = false,
            IsCompanyFleet = true
        };
        var motion = Move(flight, spec, holds, simNow, events);
        flight.Latitude = motion.Point.Latitude;
        flight.Longitude = motion.Point.Longitude;
        flight.Heading = motion.Point.Heading;
        flight.AltitudeMeters = motion.Standing ? 0 : spec.Altitude;
        flight.VelocityKnots = motion.Standing ? 0 : spec.Knots;
        flight.Eta = motion.Eta;
        flight.Status = flight.IsAffected ? "Critical" : "OnTime";
        return flight;
    }

    /// <summary>Radar entry for a company ship.</summary>
    private static VesselPositionDto Vessel(ShipSpec spec, List<ExternalTelemetryAlert> holds,
        DateTime simNow, List<RadarEventDto> events)
    {
        var plant = FleetCatalog.Plant(spec.Plant);
        var vessel = new VesselPositionDto
        {
            Mmsi = spec.Mmsi,
            VesselName = spec.Name,
            Flag = spec.Flag,
            OriginPort = FleetCatalog.Location(spec.From)!.Name,
            DestinationPort = FleetCatalog.Location(spec.To)!.Name,
            TargetPlantCode = plant.Code,
            TargetPlantName = plant.Name,
            CaptainOrAgency = spec.Agency,
            CargoManifest = spec.Cargo
        };
        var motion = Move(vessel, spec, holds, simNow, events);
        vessel.Latitude = motion.Point.Latitude;
        vessel.Longitude = motion.Point.Longitude;
        vessel.Course = motion.Point.Heading;
        vessel.SpeedKnots = motion.Standing ? 0 : spec.Knots;
        vessel.Eta = motion.Eta;
        vessel.Status = vessel.IsAffected ? "StrikeAlert" : "Normal";
        vessel.DelayHours = motion.Hold is { } hold ? (int)Math.Ceiling(hold.Length.TotalHours) : 0;
        return vessel;
    }

    /// <summary>Radar entry for a company truck.</summary>
    private static LandVehiclePositionDto Truck(TruckSpec spec, List<ExternalTelemetryAlert> holds,
        DateTime simNow, List<RadarEventDto> events)
    {
        var plant = FleetCatalog.Plant(spec.Plant);
        var vehicle = new LandVehiclePositionDto
        {
            VehicleCode = spec.Code,
            PlateNumber = spec.Plate,
            VehicleType = spec.Type,
            DriverName = spec.Driver,
            DriverPhone = spec.Phone,
            OriginLocation = spec.Origin ?? FleetCatalog.Plant(spec.Source).Name,
            DestinationLocation = plant.Name,
            SourcePlantCode = spec.Source,
            TargetPlantCode = plant.Code,
            CargoDescription = spec.Cargo,
            QuantityText = spec.Quantity
        };
        var motion = Move(vehicle, spec, holds, simNow, events);
        vehicle.Latitude = motion.Point.Latitude;
        vehicle.Longitude = motion.Point.Longitude;
        vehicle.SpeedKmh = motion.Standing ? 0 : (int)spec.Kmh;
        vehicle.Eta = motion.Eta;
        vehicle.Status = vehicle.IsAffected ? "Delayed" : "Normal";
        return vehicle;
    }

    /// <summary>Turkish "time left" text in days, hours or minutes.</summary>
    private static string Remaining(DateTime? arrivesAt, DateTime simNow)
    {
        var left = arrivesAt - simNow ?? TimeSpan.Zero;
        if (left.TotalDays >= 1) return $"{(int)left.TotalDays} gün {left.Hours} sa kaldı";
        if (left.TotalHours >= 1) return $"{left.Hours} sa {left.Minutes} dk kaldı";
        return $"{Math.Max(1, left.Minutes)} dk kaldı";
    }
}
