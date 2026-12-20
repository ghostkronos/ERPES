namespace ERPES.ControlTower.Core.Entities;

/// <summary>
/// Who changed what, and why. Append-only: reset keeps it, so the text must stay meaningful
/// after the referenced order is gone.
/// </summary>
public class AuditEntry
{
    public int Id { get; set; }
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
    public int? UserId { get; set; }
    public string UserName { get; set; } = string.Empty;
    public string Action { get; set; } = string.Empty;

    /// <summary>"Material" or "Worker" when the entry refers to an order.</summary>
    public string? OrderType { get; set; }
    public int? OrderId { get; set; }

    public string Summary { get; set; } = string.Empty;
    public string? Reason { get; set; }

    public static AuditEntry By(Actor actor, string action, string summary) =>
        new() { UserId = actor.UserId, UserName = actor.Name, Action = action, Summary = summary };
}

/// <summary>The signed-in user performing a change.</summary>
public record Actor(int? UserId, string Name);

/// <summary>Action codes written to AuditEntry.Action.</summary>
public static class AuditActions
{
    public const string MaterialApproved = "MaterialApproved";
    public const string MaterialRejected = "MaterialRejected";
    public const string MaterialDispatched = "MaterialDispatched";
    public const string MaterialDelivered = "MaterialDelivered";
    public const string ClockChanged = "ClockChanged";
    public const string WorkerApproved = "WorkerApproved";
    public const string WorkerRejected = "WorkerRejected";
    public const string WorkerCancelled = "WorkerCancelled";
    public const string WorkerDispatched = "WorkerDispatched";
    public const string WorkerRecalled = "WorkerRecalled";
    public const string WorkerArrived = "WorkerArrived";
    public const string WorkerReturned = "WorkerReturned";
    public const string SystemReset = "SystemReset";
    public const string RoleChanged = "RoleChanged";
}
