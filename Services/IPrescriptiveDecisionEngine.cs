using ERPES.ControlTower.Core.DTOs;
using ERPES.ControlTower.Core.Entities;

namespace ERPES.ControlTower.Services;

/// <summary>Crisis handling, order approvals and dashboard state.</summary>
public interface IPrescriptiveDecisionEngine
{
    /// <summary>Turns one telemetry event into alerts and proposed orders.</summary>
    Task ProcessTelemetryAsync(TelemetryDto telemetry, CancellationToken cancellationToken = default);
    /// <summary>Approves a proposed material order and sets it in motion.</summary>
    Task<MaterialTransferOrder?> ApproveMaterialTransferAsync(int orderId, Actor actor);
    /// <summary>Approves a proposed worker transfer.</summary>
    Task<WorkerTransferOrder?> ApproveWorkerTransferAsync(int orderId, Actor actor);

    /// <summary>Returns the order unchanged when it no longer awaits a decision.</summary>
    Task<MaterialTransferOrder?> RejectMaterialTransferAsync(int orderId, string reason, Actor actor);
    /// <summary>Rejects a proposed worker transfer with a reason.</summary>
    Task<WorkerTransferOrder?> RejectWorkerTransferAsync(int orderId, string reason, Actor actor);
    /// <summary>Builds the full dashboard snapshot.</summary>
    Task<DashboardStateDto> GetDashboardStateAsync();
    /// <summary>Restores seed data; the audit trail is kept.</summary>
    Task ResetStateAsync(Actor actor);
}
