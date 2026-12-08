using ERPES.ControlTower.Core.DTOs;
using ERPES.ControlTower.Core.Entities;
using ERPES.ControlTower.Infrastructure.Data;
using Microsoft.EntityFrameworkCore;

namespace ERPES.ControlTower.Services;

public class LogisticsRadarService
{
    private readonly LiveCargoFeed _cargoFeed;
    private readonly IServiceScopeFactory _scopeFactory;

    private readonly SimClock _clock;

    public LogisticsRadarService(LiveCargoFeed cargoFeed, IServiceScopeFactory scopeFactory, SimClock clock)
    {
        _clock = clock;
        _cargoFeed = cargoFeed;
        _scopeFactory = scopeFactory;
    }

    public async Task<LogisticsRadarDto> GetLiveRadarSnapshotAsync()
    {
        using var scope = _scopeFactory.CreateScope();
        var dbContext = scope.ServiceProvider.GetRequiredService<ApplicationDbContext>();

        var activeAlerts = await dbContext.ExternalTelemetryAlerts
            .Where(a => !a.IsResolved)
            .ToListAsync();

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

        var rotterdamAlert = activeAlerts.FirstOrDefault(a =>
            a.SourceType == "MarineLogistics" && (a.TransportCode?.Contains("ROTTERDAM") == true || (a.TargetPlantId == 1 && a.MaterialCode == "CHIP-MCU-AUTO")));

        var cmaCgmAlert = activeAlerts.FirstOrDefault(a =>
            a.SourceType == "MarineLogistics" && (a.TransportCode?.Contains("CMA-CGM") == true || (a.TargetPlantId == 1 && a.MaterialCode == "STEEL-COIL-S2")));

        var arkasAlert = activeAlerts.FirstOrDefault(a =>
            a.SourceType == "MarineLogistics" && (a.TransportCode?.Contains("ARKAS") == true || a.TargetPlantId == 2));

        var tkCargoAlert = activeAlerts.FirstOrDefault(a =>
            a.SourceType == "AirCargo" && a.TransportCode?.Contains("TK-CARGO") == true);

        var dhlCargoAlert = activeAlerts.FirstOrDefault(a =>
            a.SourceType == "AirCargo" && a.TransportCode?.Contains("DHL") == true);

        var mngCargoAlert = activeAlerts.FirstOrDefault(a =>
            a.SourceType == "AirCargo" && a.TransportCode?.Contains("MNG") == true);

        var (aircraft, flightSourceStatus) = await GetAircraftPositionsAsync(tkCargoAlert, dhlCargoAlert, mngCargoAlert);
        var vessels = GetMaritimeVessels(rotterdamAlert, cmaCgmAlert, arkasAlert);
        var landVehicles = GetLandVehicles(activeMaterialOrders, activeWorkerOrders);

        var clock = _clock.Current;
        var simNow = clock.At(DateTime.UtcNow);
        foreach (var flight in aircraft.Where(a => a.IsCompanyFleet)) Place(flight, simNow);
        foreach (var vessel in vessels) Place(vessel, simNow);
        foreach (var vehicle in landVehicles) Place(vehicle, simNow);

        return new LogisticsRadarDto
        {
            Timestamp = DateTime.UtcNow,
            Clock = ClockDto.From(clock),
            FlightDataSource = flightSourceStatus,
            MarineDataSource = "Canlı Deniz Lojistik Radarı Aktif",
            Aircraft = aircraft,
            Vessels = vessels,
            LandVehicles = landVehicles
        };
    }

    private async Task<(List<AircraftPositionDto> Aircraft, string SourceStatus)> GetAircraftPositionsAsync(
        ExternalTelemetryAlert? tkCargoAlert,
        ExternalTelemetryAlert? dhlCargoAlert,
        ExternalTelemetryAlert? mngCargoAlert)
    {
        var (liveFlights, sourceStatus) = await _cargoFeed.GetAsync();

        bool hasTkCargoCrisis = tkCargoAlert != null;
        bool hasDhlCargoCrisis = dhlCargoAlert != null;
        bool hasMngCargoCrisis = mngCargoAlert != null;
        int tkDelay = tkCargoAlert?.DelayHours > 0 ? tkCargoAlert.DelayHours : 36;
        int dhlDelay = dhlCargoAlert?.DelayHours > 0 ? dhlCargoAlert.DelayHours : 48;
        int mngDelay = mngCargoAlert?.DelayHours > 0 ? mngCargoAlert.DelayHours : 42;

        var result = new List<AircraftPositionDto>();

        // 1. Dedicated Cargo Flight for Plant A (Kocaeli) — moving NE toward Sabiha Gökçen
        result.Add(new AircraftPositionDto
        {
            Icao24 = "4bb104",
            Callsign = "TK-CARGO-704",
            OriginCountry = "Türkiye",
            Path = [[50.03, 8.57], [48.11, 16.57], [44.82, 20.31], [42.70, 23.41], [40.90, 29.31]],
            AltitudeMeters = 6400,
            VelocityKnots = hasTkCargoCrisis ? 310 : 445,
            CargoType = "ADAS Ön LiDAR & Radar Sensör Kiti (400 Adet)",
            Route = "Frankfurt (FRA) ➔ Sabiha Gökçen / Kocaeli (Tesis A)",
            OriginAirport = "Frankfurt Kargo Hub (FRA)",
            DestinationAirport = "Sabiha Gökçen Hava Kargo (SAW)",
            TargetPlantCode = "PLANT-A",
            TargetPlantName = "Tesis A — Kocaeli Otomotiv Montaj",
            PilotOrOperator = "Turkish Cargo — Kpt. S. Karahan",
            Eta = hasTkCargoCrisis ? $"+{tkDelay} Saat Rötarlı (Hava Muhalefeti)" : "Zamanında (1 Saat 20 Dk)",
            Status = hasTkCargoCrisis ? "Critical" : "OnTime",
            IsLiveAdsb = false,
            IsCompanyFleet = true
        });

        // 2. Dedicated Cargo Flight for Plant B (Bursa) / Plant C (İzmir) — moving SE toward Bursa
        result.Add(new AircraftPositionDto
        {
            Icao24 = "ac3857",
            Callsign = "DHL-EURO-412",
            OriginCountry = "Almanya",
            Path = [[48.35, 11.79], [45.74, 16.07], [42.70, 23.41], [41.30, 27.00], [40.25, 29.56]],
            AltitudeMeters = 4120,
            VelocityKnots = hasDhlCargoCrisis ? 295 : 390,
            CargoType = "Otomotiv Mikrodenetleyici & Tork Sensör Modülleri (350 Set)",
            Route = "Münih (MUC) ➔ Yenişehir Hava Kargo (Bursa - Tesis B)",
            OriginAirport = "Münih Lojistik Hub (MUC)",
            DestinationAirport = "Bursa Yenişehir Kargo Terminali (YEI)",
            TargetPlantCode = "PLANT-B",
            TargetPlantName = "Tesis B — Bursa Güç Aktarma & Bileşen",
            PilotOrOperator = "European Air Transport — Kpt. M. Weber",
            Eta = hasDhlCargoCrisis ? $"+{dhlDelay} Saat Rötarlı (Slot Kısıtı)" : "Zamanında (45 Dk Kaldı)",
            Status = hasDhlCargoCrisis ? "Critical" : "OnTime",
            IsLiveAdsb = false,
            IsCompanyFleet = true
        });

        // 3. Dedicated Cargo Flight for Plant A (Kocaeli) via Sabiha Gökçen — aligned with simulation payload
        result.Add(new AircraftPositionDto
        {
            Icao24 = "4ba992",
            Callsign = "MNG-CARGO-308",
            OriginCountry = "Türkiye",
            Path = [[52.31, 4.76], [50.03, 8.57], [47.44, 19.26], [43.80, 25.50], [40.90, 29.31]],
            AltitudeMeters = 3250,
            VelocityKnots = hasMngCargoCrisis ? 280 : 365,
            CargoType = "ADAS Ön LiDAR & Radar Sensör Paketleri (600 Adet)",
            Route = "Amsterdam (AMS) ➔ Sabiha Gökçen / Kocaeli (Tesis A)",
            OriginAirport = "Amsterdam Schiphol Kargo (AMS)",
            DestinationAirport = "Sabiha Gökçen Hava Kargo (SAW)",
            TargetPlantCode = "PLANT-A",
            TargetPlantName = "Tesis A — Kocaeli Otomotiv Montaj",
            PilotOrOperator = "MNG Hava Kargo — Kpt. E. Aydın",
            Eta = hasMngCargoCrisis ? $"+{mngDelay} Saat Rötarlı (Teknik Bakım)" : "Zamanında (30 Dk Kaldı)",
            Status = hasMngCargoCrisis ? "Critical" : "OnTime",
            IsLiveAdsb = false,
            IsCompanyFleet = true
        });

        result.AddRange(liveFlights);
        return (result, sourceStatus);
    }

    private List<VesselPositionDto> GetMaritimeVessels(
        ExternalTelemetryAlert? rotterdamAlert,
        ExternalTelemetryAlert? cmaCgmAlert,
        ExternalTelemetryAlert? arkasAlert)
    {
        bool hasRotterdamCrisis = rotterdamAlert != null;
        bool hasCmaCgmCrisis = cmaCgmAlert != null;
        bool hasArkasCrisis = arkasAlert != null;
        int rotterdamDelay = rotterdamAlert?.DelayHours > 0 ? rotterdamAlert.DelayHours : 144;
        int cmaDelay = cmaCgmAlert?.DelayHours > 0 ? cmaCgmAlert.DelayHours : 96;
        int arkasDelay = arkasAlert?.DelayHours > 0 ? arkasAlert.DelayHours : 72;

        // Aegean, Dardanelles and Marmara legs into the Turkish ports.
        double[][] dardanelles = [[39.95, 25.90], [40.02, 26.18], [40.15, 26.40], [40.41, 26.69], [40.65, 27.30]];

        return new List<VesselPositionDto>
        {
            new VesselPositionDto
            {
                Mmsi = "244890991",
                VesselName = "MSC ROTTERDAM-991",
                Flag = "Hollanda",
                Path = [[37.40, 25.20], [38.20, 25.60], [39.30, 25.70], .. dardanelles, [40.75, 28.40], [40.75, 29.10], [40.74, 29.45], [40.75, 29.80]],
                SpeedKnots = hasRotterdamCrisis ? 0.0 : 16.4,
                OriginPort = "Rotterdam Limanı (NL)",
                DestinationPort = "Derince / Kocaeli Limanı (Tesis A)",
                TargetPlantCode = "PLANT-A",
                TargetPlantName = "Tesis A — Kocaeli Otomotiv Montaj",
                CaptainOrAgency = "MSC Deniz Acentesi — Kpt. H. Van Der Berg",
                CargoManifest = "1.200 Adet CHIP-MCU-AUTO (32-Bit Otomotiv Mikroçip)",
                Eta = hasRotterdamCrisis ? $"+{rotterdamDelay} Saat Gecikmeli (Liman Grevi)" : "Zamanında (6 Saat Kaldı)",
                Status = hasRotterdamCrisis ? "StrikeAlert" : "Normal",
                DelayHours = hasRotterdamCrisis ? rotterdamDelay : 0
            },
            new VesselPositionDto
            {
                Mmsi = "228339100",
                VesselName = "CMA CGM BOSPHORUS",
                Flag = "Fransa",
                Path = [[37.90, 23.60], [37.58, 24.05], [37.98, 24.58], [38.80, 25.40], [39.50, 25.70], .. dardanelles, [40.75, 28.60], [40.72, 29.10], [40.74, 29.53]],
                SpeedKnots = hasCmaCgmCrisis ? 0.0 : 15.1,
                OriginPort = "Pire Limanı (GR)",
                DestinationPort = "Dilovası / Kocaeli Limanı (Tesis A)",
                TargetPlantCode = "PLANT-A",
                TargetPlantName = "Tesis A — Kocaeli Otomotiv Montaj",
                CaptainOrAgency = "CMA CGM Türkiye — Kpt. L. Moreau",
                CargoManifest = "2.400 Kg Yüksek Dayanımlı Rulo Sac (STEEL-COIL-S2)",
                Eta = hasCmaCgmCrisis ? $"+{cmaDelay} Saat Gecikmeli (Boğaz Yoğunluğu)" : "Zamanında (3 Saat Kaldı)",
                Status = hasCmaCgmCrisis ? "StrikeAlert" : "Normal",
                DelayHours = hasCmaCgmCrisis ? cmaDelay : 0
            },
            new VesselPositionDto
            {
                Mmsi = "271044210",
                VesselName = "ARKAS MARMARA EXPRESS",
                Flag = "Türkiye",
                Path = [[38.10, 25.40], [39.30, 25.70], .. dardanelles, [40.65, 28.30], [40.52, 28.75], [40.43, 29.11]],
                SpeedKnots = hasArkasCrisis ? 0.0 : 14.2,
                OriginPort = "Trieste Limanı (IT)",
                DestinationPort = "Gemlik Limanı (Bursa - Tesis B)",
                TargetPlantCode = "PLANT-B",
                TargetPlantName = "Tesis B — Bursa Güç Aktarma & Bileşen",
                CaptainOrAgency = "Arkas Denizcilik — Kpt. T. Çelik",
                CargoManifest = "1.000 Adet 32-Bit Otomotiv Mikroçip (CHIP-MCU-AUTO)",
                Eta = hasArkasCrisis ? $"+{arkasDelay} Saat Gecikmeli (Gümrük / Fırtına)" : "Zamanında (2 Saat Kaldı)",
                Status = hasArkasCrisis ? "StrikeAlert" : "Normal",
                DelayHours = hasArkasCrisis ? arkasDelay : 0
            },
            new VesselPositionDto
            {
                Mmsi = "219018442",
                VesselName = "MAERSK AEGEAN STAR",
                Flag = "Danimarka",
                Path = [[36.90, 25.60], [38.00, 25.80], [38.76, 26.30], [38.70, 26.70], [38.48, 26.84], [38.45, 27.11]],
                SpeedKnots = 17.8,
                OriginPort = "Valencia Limanı (ES)",
                DestinationPort = "Alsancak Limanı (İzmir - Tesis C)",
                TargetPlantCode = "PLANT-C",
                TargetPlantName = "Tesis C — İzmir Sensör & Elektronik",
                CaptainOrAgency = "Maersk Ege Lojistik — Kpt. C. Lindqvist",
                CargoManifest = "550 Adet Optik Sensör & PCB Devre Kartı",
                Eta = "Zamanında (4 Saat Kaldı)",
                Status = "Normal",
                DelayHours = 0
            }
        };
    }

    private List<LandVehiclePositionDto> GetLandVehicles(
        List<MaterialTransferOrder> activeMaterialOrders,
        List<WorkerTransferOrder> activeWorkerOrders)
    {
        var list = new List<LandVehiclePositionDto>
        {
            new LandVehiclePositionDto
            {
                VehicleCode = "TRK-KOC-101",
                PlateNumber = "41 ERP 401",
                VehicleType = "Ağır Tonaj Rulo Sac Tırı",
                DriverName = "Mustafa Demirci",
                DriverPhone = "+90 532 410 19 20",
                OriginLocation = "Ereğli Demir Çelik Tesisi",
                DestinationLocation = "Tesis A — Kocaeli Otomotiv Montaj",
                SourcePlantCode = "EXTERNAL",
                TargetPlantCode = "PLANT-A",
                CargoDescription = "Yüksek Dayanımlı Gövde Rulo Sac (STEEL-COIL-S2)",
                QuantityText = "1.400 Kg",
                Path = [[41.28, 31.42], [40.84, 31.16], [40.77, 30.40], [40.77, 29.92], [40.80, 29.43]],
                SpeedKmh = 82,
                Eta = "Zamanında (35 Dk)",
                Status = "Normal"
            },
            new LandVehiclePositionDto
            {
                VehicleCode = "TRK-BUR-204",
                PlateNumber = "16 ERP 882",
                VehicleType = "Kontrollü Atmosfer Lojistik Tırı",
                DriverName = "Hüseyin Karadağ",
                DriverPhone = "+90 533 612 88 14",
                OriginLocation = "Gemlik Serbest Bölge Deposu",
                DestinationLocation = "Tesis B — Bursa Güç Aktarma & Bileşen",
                SourcePlantCode = "PLANT-B",
                TargetPlantCode = "PLANT-B",
                CargoDescription = "Otomotiv Mikrodenetleyici Çip & Aktarma Kitleri",
                QuantityText = "600 Adet",
                Path = [[40.42, 29.12], [40.30, 29.07], [40.211, 28.932]],
                SpeedKmh = 78,
                Eta = "Zamanında (25 Dk)",
                Status = "Normal"
            },
            new LandVehiclePositionDto
            {
                VehicleCode = "VAN-IZM-309",
                PlateNumber = "35 ERP 309",
                VehicleType = "Antistatik Ekspres Panelvan",
                DriverName = "Onur Kılıç",
                DriverPhone = "+90 542 309 77 45",
                OriginLocation = "İzmir Adnan Menderes Kargo Terminali",
                DestinationLocation = "Tesis C — İzmir Sensör & Elektronik",
                SourcePlantCode = "PLANT-C",
                TargetPlantCode = "PLANT-C",
                CargoDescription = "ADAS Ön LiDAR & Radar Sensör Komponentleri",
                QuantityText = "350 Adet",
                Path = [[38.29, 27.15], [38.40, 27.16], [38.502, 27.025]],
                SpeedKmh = 88,
                Eta = "Zamanında (20 Dk)",
                Status = "Normal"
            }
        };

        // Add any active emergency MaterialTransferOrders dynamically to the Land Fleet
        var simNow = _clock.Now;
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
        var shuttles = activeWorkerOrders
            .Where(w => w.FromPlant != null && w.ToPlant != null && (w.Status == "Proposed" || w.ArrivesAt > simNow))
            .GroupBy(w => (w.FromPlantId, w.ToPlantId, w.Status, w.DepartedAt?.Ticks / TimeSpan.TicksPerHour));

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

    private static int TrafficSpeed(double kmh, DateTime simNow) => (int)Math.Round(kmh * TrafficModel.SpeedShare(simNow));

    // A proposal also tells how long the road would take if it left now.
    private static string TrafficNote(bool isProposed, Plant from, Plant to, double kmh, DateTime simNow)
    {
        var note = $"Trafik (simülasyon): {TrafficModel.Level(simNow)}";
        if (!isProposed) return note;
        var trip = TrafficModel.ArrivalAt(simNow, RoutePlanner.TravelTime(RoutePlanner.Between(from, to), kmh)) - simNow;
        return $"{note} · tahmini yol {(int)trip.TotalHours} sa {trip.Minutes} dk";
    }

    private static string PlateProvince(string plantCode) => plantCode switch
    {
        "PLANT-A" => "41", "PLANT-B" => "16", "PLANT-C" => "35", "PLANT-D" => "59",
        "PLANT-E" => "06", "PLANT-F" => "26", "PLANT-G" => "01", "PLANT-H" => "27",
        _ => "34"
    };

    // Simulated positions. Fixed company units loop along their corridor; one held by a crisis
    // stands at a point on it; an order's vehicle follows the order's own times.
    private static void Place(AircraftPositionDto flight, DateTime simNow)
    {
        var held = flight.Status == "Critical";
        var point = MoveAlong(flight, flight.VelocityKnots * 1.852, flight.Callsign, held, simNow);
        flight.Latitude = point.Latitude;
        flight.Longitude = point.Longitude;
        flight.Heading = point.Heading;
        if (!held) flight.Eta = $"Zamanında ({Remaining(flight.ArrivesAt, simNow)})";
    }

    private static void Place(VesselPositionDto vessel, DateTime simNow)
    {
        var held = vessel.Status == "StrikeAlert";
        var point = MoveAlong(vessel, vessel.SpeedKnots * 1.852, vessel.Mmsi, held, simNow);
        vessel.Latitude = point.Latitude;
        vessel.Longitude = point.Longitude;
        vessel.Course = point.Heading;
        if (!held) vessel.Eta = $"Zamanında ({Remaining(vessel.ArrivesAt, simNow)})";
    }

    private static void Place(LandVehiclePositionDto vehicle, DateTime simNow)
    {
        var fromOrder = vehicle.VehicleCode.StartsWith("ACİL-") || vehicle.VehicleCode.StartsWith("SERVIS-");
        RoutePoint point;
        if (!fromOrder)
        {
            point = MoveAlong(vehicle, vehicle.SpeedKmh, vehicle.VehicleCode, false, simNow);
        }
        else if (vehicle.DepartedAt is DateTime departed && vehicle.ArrivesAt is DateTime arrives)
        {
            point = RoutePlanner.At(vehicle.Path!, (simNow - departed) / (arrives - departed));
        }
        else
        {
            point = RoutePlanner.At(vehicle.Path!, 0);
        }
        vehicle.Latitude = point.Latitude;
        vehicle.Longitude = point.Longitude;
        if (vehicle.ArrivesAt != null)
            vehicle.Eta = $"{(fromOrder ? "Yolda" : "Zamanında")} ({Remaining(vehicle.ArrivesAt, simNow)})";
    }

    private static RoutePoint MoveAlong(RoutedUnitDto unit, double kmh, string code, bool held, DateTime simNow)
    {
        var path = unit.Path!;
        if (held || kmh <= 0) return RoutePlanner.At(path, 0.6);

        var trip = RoutePlanner.TravelTime(path, kmh);
        // A stable offset per unit, so they are not all at the same stage of their trips.
        var offset = code.Aggregate(0, (sum, c) => sum * 31 + c) & 0x7fffffff;
        var share = (simNow.Ticks / (double)trip.Ticks + offset % 997 / 997.0) % 1;
        unit.DepartedAt = simNow - trip * share;
        unit.ArrivesAt = unit.DepartedAt + trip;
        return RoutePlanner.At(path, share);
    }

    private static string Remaining(DateTime? arrivesAt, DateTime simNow)
    {
        var left = arrivesAt - simNow ?? TimeSpan.Zero;
        if (left.TotalDays >= 1) return $"{(int)left.TotalDays} gün {left.Hours} sa kaldı";
        if (left.TotalHours >= 1) return $"{left.Hours} sa {left.Minutes} dk kaldı";
        return $"{Math.Max(1, left.Minutes)} dk kaldı";
    }
}
