using ERPES.ControlTower.Core.Entities;

namespace ERPES.ControlTower.Services;

/// <summary>
/// How many people of each role a plant needs (simulated data). The roles of a plant add up to its
/// <c>RequiredWorkerCount</c>; a plant can be complete in total and still lack one role.
/// </summary>
public static class RoleRequirements
{
    public const string Cnc = "CNC Operatörü";
    public const string Weld = "Robotik Kaynak Teknisyeni";
    public const string Quality = "Kalite Güvence Uzmanı";
    public const string Plc = "PLC & Otomasyon Uzmanı";
    public const string Smd = "Elektronik SMD Teknisyeni";
    public const string Logistics = "Lojistik & Depo Operatörü";
    public const string Assembly = "Montaj Başteknisyeni";

    public static readonly IReadOnlyList<string> Roles = [Cnc, Weld, Quality, Plc, Smd, Logistics, Assembly];

    // Head counts in the order of Roles. The seeded crews leave one gap at A (CNC), E (SMD) and G (PLC).
    private static readonly Dictionary<string, int[]> ByPlant = new()
    {
        ["PLANT-A"] = [3, 2, 2, 2, 1, 1, 1],
        ["PLANT-B"] = [2, 2, 2, 1, 1, 1, 0],
        ["PLANT-C"] = [2, 1, 1, 1, 2, 0, 0],
        ["PLANT-D"] = [1, 1, 1, 1, 0, 1, 1],
        ["PLANT-E"] = [1, 1, 1, 1, 3, 1, 0],
        ["PLANT-F"] = [1, 1, 1, 1, 0, 0, 1],
        ["PLANT-G"] = [1, 1, 1, 1, 0, 1, 1],
        ["PLANT-H"] = [1, 0, 1, 1, 0, 1, 1]
    };

    /// <summary>People of the role the plant needs; 0 for an unknown plant or role.</summary>
    public static int For(Plant plant, string role)
    {
        var index = Roles.ToList().IndexOf(role);
        return index >= 0 && ByPlant.TryGetValue(plant.Code, out var counts) ? counts[index] : 0;
    }

    /// <summary>The role a text names, in full or in part ("CNC"); null when it names none.</summary>
    public static string? Resolve(string? text) => string.IsNullOrWhiteSpace(text)
        ? null
        : Roles.FirstOrDefault(r => r == text.Trim())
            ?? Roles.FirstOrDefault(r => r.Contains(text.Trim(), StringComparison.OrdinalIgnoreCase));
}
