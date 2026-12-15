using System.Threading.Channels;
using ERPES.ControlTower.Core.DTOs;
using ERPES.ControlTower.Services;

namespace ERPES.ControlTower.Infrastructure.Channels;

/// <summary>Single consumer of the ingestion channel; one DI scope per telemetry item.</summary>
public class BackgroundQueueService : BackgroundService
{
    private readonly IngestionChannel _ingestionChannel;
    private readonly IServiceScopeFactory _scopeFactory;
    private readonly ILogger<BackgroundQueueService> _logger;

    public BackgroundQueueService(
        IngestionChannel ingestionChannel,
        IServiceScopeFactory scopeFactory,
        ILogger<BackgroundQueueService> logger)
    {
        _ingestionChannel = ingestionChannel;
        _scopeFactory = scopeFactory;
        _logger = logger;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        _logger.LogInformation("BackgroundQueueService initialized. Listening on ChannelReader<TelemetryDto>...");

        try
        {
            await foreach (var telemetry in _ingestionChannel.Reader.ReadAllAsync(stoppingToken))
            {
                // Take the shared lock per item so processing never overlaps approvals or reset.
                var epoch = _ingestionChannel.Epoch;
                await _ingestionChannel.ProcessingLock.WaitAsync(stoppingToken);
                try
                {
                    // A reset ran while this event waited for the lock.
                    if (epoch != _ingestionChannel.Epoch) continue;

                    // Scoped services (DbContext, engine) are resolved per item, never held by this singleton.
                    using var scope = _scopeFactory.CreateScope();
                    var decisionEngine = scope.ServiceProvider.GetRequiredService<IPrescriptiveDecisionEngine>();
                    await decisionEngine.ProcessTelemetryAsync(telemetry, stoppingToken);
                }
                catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
                {
                    throw;
                }
                // A failing item is logged and skipped so the consumer keeps running.
                catch (Exception ex)
                {
                    _logger.LogError(ex, "Error processing telemetry item from IngestionChannel.");
                }
                finally
                {
                    _ingestionChannel.ProcessingLock.Release();
                }
            }
        }
        catch (OperationCanceledException)
        {
            _logger.LogInformation("BackgroundQueueService stopping gracefully.");
        }
    }
}
