using ERPES.ControlTower.Core.Entities;

namespace ERPES.ControlTower.Infrastructure.Data;

/// <summary>
/// Plants 4-8 with their stock and staff. Surpluses stay below those of the first three plants, so
/// the lowest time to survive and the usual material donors are unchanged.
/// </summary>
internal static class ExpansionSeed
{
    /// <summary>Inserts plants 4-8 first (explicit ids), then their stock and staff.</summary>
    public static void Add(ApplicationDbContext context)
    {
        var tekirdag = Site(4, "PLANT-D", "Tesis D — Tekirdağ Kablo & Şasi", "Tekirdağ (Çorlu)", 41.1592, 27.8000, 82.0, required: 6, current: 7);
        var ankara = Site(5, "PLANT-E", "Tesis E — Ankara Güç Elektroniği", "Ankara (Sincan)", 39.9400, 32.5400, 88.0, required: 8, current: 8);
        var eskisehir = Site(6, "PLANT-F", "Tesis F — Eskişehir Döküm & İşleme", "Eskişehir (OSB)", 39.7660, 30.6400, 79.0, required: 5, current: 6);
        var adana = Site(7, "PLANT-G", "Tesis G — Adana Pres & Gövde", "Adana (Sarıçam)", 37.0000, 35.6000, 91.0, required: 6, current: 6);
        var gaziantep = Site(8, "PLANT-H", "Tesis H — Gaziantep Plastik & Trim", "Gaziantep (Başpınar)", 37.1500, 37.3000, 73.0, required: 5, current: 5);

        // Plants are saved first so stock and workers can reference their ids.
        context.Plants.AddRange(tekirdag, ankara, eskisehir, adana, gaziantep);
        context.SaveChanges();

        // Per-plant stock: quantity, safety threshold, daily consumption.
        context.InventoryItems.AddRange(
            Chips(tekirdag, 520, 200, 40), Steel(tekirdag, 1900, 800, 150),
            Chips(ankara, 640, 300, 70), Lidar(ankara, 420, 200, 40),
            Steel(eskisehir, 2100, 900, 190), Gearbox(eskisehir, 260, 100, 25),
            Steel(adana, 2300, 900, 210), Chips(adana, 450, 200, 35),
            Chips(gaziantep, 380, 150, 30), Gearbox(gaziantep, 170, 80, 15));

        // Staff per plant: name, role, skill score, daily mobility allowance.
        context.Workers.AddRange(
            Staff(tekirdag, "TEK",
                ("Hande Er", Cnc, 90, 120), ("Okan Bulut", Weld, 88, 115), ("İrem Duman", Quality, 93, 130),
                ("Yasin Ateş", Logistics, 86, 105), ("Ceren Ok", Plc, 91, 135), ("Levent Işık", Assembly, 84, 0),
                ("Aslı Peker", Smd, 87, 118))
            .Concat(Staff(ankara, "ANK",
                ("Furkan Ünlü", Smd, 95, 128), ("Nazlı Ergin", Plc, 94, 135), ("Kerem Alkan", Smd, 89, 0),
                ("Şule Barut", Quality, 92, 122), ("Mert Özkök", Cnc, 88, 115), ("Elif Tan", Plc, 90, 0),
                ("Anıl Sönmez", Weld, 87, 112), ("Gizem Ural", Logistics, 85, 108)))
            .Concat(Staff(eskisehir, "ESK",
                ("Berk Yaman", Cnc, 94, 118), ("Sevgi Altın", Quality, 90, 120), ("Tarık Duru", Cnc, 87, 0),
                ("Melis Kara", Weld, 89, 114), ("Umut Soylu", Plc, 92, 132), ("Derviş Acar", Assembly, 91, 110)))
            .Concat(Staff(adana, "ADA",
                ("Hüseyin Boz", Weld, 93, 125), ("Songül Ay", Quality, 88, 118), ("Rıza Demirtaş", Assembly, 90, 0),
                ("Ferhat Güneş", Weld, 86, 112), ("Dilan Kaçar", Logistics, 89, 106), ("Cem Erkan", Cnc, 91, 0)))
            .Concat(Staff(gaziantep, "GAZ",
                ("Mahmut Çınar", Assembly, 92, 0), ("Esra Doğru", Quality, 89, 121), ("Halil Sezgin", Cnc, 85, 116),
                ("Büşra Nar", Logistics, 88, 109), ("İbrahim Kul", Plc, 90, 0))));
    }

    // Role names shared by the seed rows.
    private const string Cnc = "CNC Operatörü";
    private const string Weld = "Robotik Kaynak Teknisyeni";
    private const string Quality = "Kalite Güvence Uzmanı";
    private const string Plc = "PLC & Otomasyon Uzmanı";
    private const string Smd = "Elektronik SMD Teknisyeni";
    private const string Logistics = "Lojistik & Depo Operatörü";
    private const string Assembly = "Montaj Başteknisyeni";

    // Builds a plant with a Normal status.
    private static Plant Site(int id, string code, string name, string city, double latitude, double longitude,
        double capacity, int required, int current) => new()
        {
            Id = id,
            Code = code,
            Name = name,
            City = city,
            Latitude = latitude,
            Longitude = longitude,
            ActiveCapacityPercent = capacity,
            RequiredWorkerCount = required,
            CurrentWorkerCount = current,
            Status = "Normal"
        };

    // Material shortcuts over Item().
    private static InventoryItem Chips(Plant plant, double quantity, double safety, double daily) =>
        Item(plant, "CHIP-MCU-AUTO", "Otomotiv Mikrodenetleyici Çip (32-Bit)", "Adet", quantity, safety, daily);

    private static InventoryItem Steel(Plant plant, double quantity, double safety, double daily) =>
        Item(plant, "STEEL-COIL-S2", "Yüksek Dayanımlı Rulo Sac (Gövde)", "Kg", quantity, safety, daily);

    private static InventoryItem Lidar(Plant plant, double quantity, double safety, double daily) =>
        Item(plant, "SENSOR-LIDAR-F2", "ADAS Ön LiDAR & Radar Kiti", "Adet", quantity, safety, daily);

    private static InventoryItem Gearbox(Plant plant, double quantity, double safety, double daily) =>
        Item(plant, "GEAR-BOX-EV", "Elektrikli Araç Şanzıman Modülü", "Adet", quantity, safety, daily);

    // Builds one stock row.
    private static InventoryItem Item(Plant plant, string code, string name, string unit,
        double quantity, double safety, double daily) => new()
        {
            PlantId = plant.Id,
            MaterialCode = code,
            MaterialName = name,
            Unit = unit,
            Quantity = quantity,
            SafetyStockThreshold = safety,
            DailyConsumptionRate = daily
        };

    // A zero allowance marks a worker who has not accepted mobility.
    private static IEnumerable<Worker> Staff(Plant plant, string prefix,
        params (string Name, string Role, int Skill, int Allowance)[] people) =>
        people.Select((p, i) => new Worker
        {
            FullName = p.Name,
            EmployeeCode = $"EMP-{prefix}-{plant.Id * 100 + i + 1}",
            HomePlantId = plant.Id,
            CurrentPlantId = plant.Id,
            RoleOrSkill = p.Role,
            SkillScore = p.Skill,
            IsMobilityAccepted = p.Allowance > 0,
            MobilityAllowanceRate = p.Allowance,
            Status = "Active"
        });
}
