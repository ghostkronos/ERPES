using ERPES.ControlTower.Core.Entities;

namespace ERPES.ControlTower.Core.DTOs;

/// <summary>Full dashboard snapshot returned by the state endpoint.</summary>
public class DashboardStateDto
{
    public OperationalKpi Kpis { get; set; } = new();
    public int DisruptionCount { get; set; }
    public int CoveredDisruptionCount { get; set; }
    public List<Plant> Plants { get; set; } = new();
    public List<ExternalTelemetryAlert> ActiveAlerts { get; set; } = new();
    public List<MaterialTransferOrder> MaterialTransfers { get; set; } = new();
    public List<WorkerTransferOrder> WorkerTransfers { get; set; } = new();
    public List<Worker> MobileWorkers { get; set; } = new();
}
