using ERPES.ControlTower.Core.DTOs;
using ERPES.ControlTower.Core.Entities;

namespace ERPES.ControlTower.Services;

public interface IPrescriptiveDecisionEngine
{
    Task ProcessTelemetryAsync(TelemetryDto telemetry, CancellationToken cancellationToken = default);
    Task<MaterialTransferOrder?> ApproveMaterialTransferAsync(int orderId, Actor actor);
    Task<WorkerTransferOrder?> ApproveWorkerTransferAsync(int orderId, Actor actor);

    /// <summary>Returns the order unchanged when it no longer awaits a decision.</summary>
    Task<MaterialTransferOrder?> RejectMaterialTransferAsync(int orderId, string reason, Actor actor);
    Task<WorkerTransferOrder?> RejectWorkerTransferAsync(int orderId, string reason, Actor actor);
    Task<DashboardStateDto> GetDashboardStateAsync();
    Task ResetStateAsync(Actor actor);
}
