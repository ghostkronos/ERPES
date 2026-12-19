namespace ERPES.ControlTower.Infrastructure.Data;

/// <summary>
/// Reports database reachability for /healthz without adding load: at most one short check per minute.
/// The regular check also keeps an idle hosted database active.
/// </summary>
public sealed class DatabaseProbe(IServiceScopeFactory scopes)
{
    private static readonly TimeSpan Interval = TimeSpan.FromMinutes(1);
    private static readonly TimeSpan Timeout = TimeSpan.FromSeconds(3);

    private readonly object _gate = new();
    private DateTime _checkedAt = DateTime.MinValue;
    private Task<bool> _check = Task.FromResult(false);

    /// <summary>The latest result; parallel callers share one check.</summary>
    public Task<bool> IsReachableAsync()
    {
        lock (_gate)
        {
            if (_check.IsCompleted && DateTime.UtcNow - _checkedAt >= Interval)
            {
                _checkedAt = DateTime.UtcNow;
                _check = Task.Run(CheckAsync);
            }
            return _check;
        }
    }

    private async Task<bool> CheckAsync()
    {
        try
        {
            using var timeout = new CancellationTokenSource(Timeout);
            using var scope = scopes.CreateScope();
            return await scope.ServiceProvider.GetRequiredService<ApplicationDbContext>()
                .Database.CanConnectAsync(timeout.Token);
        }
        catch (Exception)
        {
            return false;
        }
    }
}
