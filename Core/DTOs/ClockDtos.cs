using ERPES.ControlTower.Services;

namespace ERPES.ControlTower.Core.DTOs;

/// <summary>Simulated "now" and how many simulated seconds pass per real second (0 = paused).</summary>
public record ClockDto(DateTime SimNow, int Speed, bool AutoEvents)
{
    public static ClockDto From(ClockReading reading) => new(reading.At(DateTime.UtcNow), reading.Speed, reading.AutoEvents);
}

/// <summary>Clock change request; only the fields that are set are applied.</summary>
public class ClockChangeDto
{
    public int? Speed { get; set; }
    public int? AdvanceMinutes { get; set; }
    public DateTime? JumpTo { get; set; }
    public bool ResetToNow { get; set; }
    public bool? AutoEvents { get; set; }
}
