namespace ERPES.ControlTower.Core.Entities;

/// <summary>The one row behind the shared demo clock: simulated time at a real instant, and its pace.</summary>
public class SimulationState
{
    public int Id { get; set; }
    public DateTime AnchorRealUtc { get; set; }
    public DateTime AnchorSimUtc { get; set; }
    public int Speed { get; set; }
    /// <summary>Whether random events are generated.</summary>
    public bool AutoEvents { get; set; }
}
