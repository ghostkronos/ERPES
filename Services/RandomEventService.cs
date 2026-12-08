using ERPES.ControlTower.Infrastructure.Channels;
using ERPES.ControlTower.Infrastructure.Data;
using Microsoft.EntityFrameworkCore;

namespace ERPES.ControlTower.Services;

/// <summary>
/// While automatic events are on, queues one every few demo hours. The schedule lives in memory only, so
/// nothing is caught up after a restart, and a jump forward yields at most one event.
/// </summary>
public sealed class RandomEventService : BackgroundService
{
    private const int MaxActiveEvents = 4;
    private static readonly TimeSpan Tick = TimeSpan.FromSeconds(1);

    private readonly SimClock _clock;
    private readonly IngestionChannel _channel;
    private readonly IServiceScopeFactory _scopes;
    private readonly ILogger<RandomEventService> _logger;
    private readonly TimeSpan _minRealGap;

    public RandomEventService(SimClock clock, IngestionChannel channel, IServiceScopeFactory scopes,
        IConfiguration configuration, ILogger<RandomEventService> logger)
    {
        _clock = clock;
        _channel = channel;
        _scopes = scopes;
        _logger = logger;
        _minRealGap = TimeSpan.FromSeconds(configuration.GetValue("Events:MinRealSeconds", 30));
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        DateTime? nextAt = null;
        var lastSim = DateTime.MinValue;
        var lastEmitted = DateTime.MinValue;
        using var timer = new PeriodicTimer(Tick);
        while (await timer.WaitForNextTickAsync(stoppingToken))
        {
            var reading = _clock.Current;
            if (!reading.AutoEvents)
            {
                nextAt = null;
                continue;
            }

            var simNow = reading.At(DateTime.UtcNow);
            // Newly switched on, or the clock was moved back: start over from here.
            if (nextAt == null || simNow < lastSim) nextAt = simNow + Gap();
            lastSim = simNow;
            if (reading.Speed == 0 || simNow < nextAt || DateTime.UtcNow - lastEmitted < _minRealGap) continue;

            try
            {
                // Under the mutation lock, so a reset cannot run between the check and the write.
                if (await _channel.RunExclusiveAsync(TryEmitAsync)) lastEmitted = DateTime.UtcNow;
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "A random event could not be queued.");
            }
            nextAt = simNow + Gap();
        }
    }

    // 2 to 10 demo hours, 6 on average.
    private static TimeSpan Gap() => TimeSpan.FromHours(2 + Random.Shared.NextDouble() * 8);

    private async Task<bool> TryEmitAsync()
    {
        if (!_clock.Current.AutoEvents) return false;
        using var scope = _scopes.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<ApplicationDbContext>();
        var simNow = _clock.Now;
        var alerts = await db.ExternalTelemetryAlerts
            .Where(a => !a.IsResolved || a.HoldUntil > simNow)
            .ToListAsync();
        if (alerts.Count >= MaxActiveEvents) return false;
        var activeHolds = alerts.Where(a => a.HoldUntil > simNow).ToList();
        var inventory = await db.InventoryItems.AsNoTracking().ToListAsync();
        return _channel.Writer.TryWrite(EventCatalog.RandomEvent(simNow, activeHolds, inventory));
    }
}
