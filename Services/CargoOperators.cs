namespace ERPES.ControlTower.Services;

/// <summary>
/// Recognises cargo flights from the ICAO callsign. Public feeds carry no "cargo" flag, so only
/// dedicated freight airlines and the freighter number ranges of mixed airlines are accepted.
/// </summary>
public static class CargoOperators
{
    // ICAO airline designator to freight operator name.
    private static readonly Dictionary<string, string> DedicatedFreight = new(StringComparer.Ordinal)
    {
        ["ABR"] = "ASL Airlines Ireland",
        ["ATN"] = "Air Transport International",
        ["AZG"] = "Silk Way West Airlines",
        ["AZQ"] = "Silk Way Airlines",
        ["BCS"] = "DHL (European Air Transport)",
        ["BOX"] = "AeroLogic",
        ["CAO"] = "Air China Cargo",
        ["CJT"] = "Cargojet",
        ["CKK"] = "China Cargo Airlines",
        ["CKS"] = "Kalitta Air",
        ["CLX"] = "Cargolux",
        ["CSS"] = "SF Airlines",
        ["DHK"] = "DHL Air UK",
        ["DHX"] = "DHL Aviation",
        ["FDX"] = "FedEx Express",
        ["GEC"] = "Lufthansa Cargo",
        ["GTI"] = "Atlas Air",
        ["ICV"] = "Cargolux Italia",
        ["KZU"] = "ULS Airlines Cargo",
        ["MNB"] = "MNG Airlines",
        ["MPH"] = "Martinair Cargo",
        ["MSX"] = "EgyptAir Cargo",
        ["NCA"] = "Nippon Cargo Airlines",
        ["NPT"] = "West Atlantic",
        ["PAC"] = "Polar Air Cargo",
        ["RUN"] = "ACT Airlines",
        ["SQC"] = "Singapore Airlines Cargo",
        ["SWN"] = "West Air Sweden",
        ["TAY"] = "ASL Airlines Belgium",
        ["UPS"] = "UPS Airlines",
        ["VDA"] = "Volga-Dnepr",
    };

    // Airlines that also carry passengers: only their four-digit freighter flight numbers count.
    private static readonly Dictionary<string, (char FirstDigit, string Name)> FreightRanges = new(StringComparer.Ordinal)
    {
        ["THY"] = ('6', "Turkish Cargo"),
        ["QTR"] = ('8', "Qatar Airways Cargo"),
        ["UAE"] = ('9', "Emirates SkyCargo"),
    };

    /// <summary>Freight operator of a callsign such as "THY6445", or null for any other flight.</summary>
    public static string? NameFor(string callsign)
    {
        // Normalise the callsign before parsing.
        var code = callsign.Trim().ToUpperInvariant();
        // An airline callsign is a three-letter designator followed by a flight number.
        if (code.Length < 4 || !char.IsAsciiDigit(code[3])) return null;

        // Dedicated freighter airlines match on the prefix alone.
        var prefix = code[..3];
        if (DedicatedFreight.TryGetValue(prefix, out var name)) return name;

        // Mixed airlines match only on their freighter number range.
        var number = code[3..];
        return FreightRanges.TryGetValue(prefix, out var range) &&
               number.Length == 4 && number[0] == range.FirstDigit && number.All(char.IsAsciiDigit)
            ? range.Name
            : null;
    }
}
