using ERPES.ControlTower.Services;

namespace ERPES.ControlTower.Core.DTOs;

/// <summary>Simulated "now" and how many simulated seconds pass per real second (0 = paused).</summary>
public record ClockDto(DateTime SimNow, int Speed)
{
    public static ClockDto From(ClockReading reading) => new(reading.At(DateTime.UtcNow), reading.Speed);
}

public class ClockChangeDto
{
    public int? Speed { get; set; }
    public int? AdvanceMinutes { get; set; }
    public DateTime? JumpTo { get; set; }
    public bool ResetToNow { get; set; }
}
