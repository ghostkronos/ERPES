using System.Threading.RateLimiting;

namespace ERPES.ControlTower.Infrastructure.Security;

/// <summary>
/// Limits password guesses per account and client address, so other people's failed attempts on a shared
/// network do not lock an account's owner out. In-process only.
/// </summary>
public sealed class SignInLimiter(IConfiguration configuration) : IDisposable
{
    private readonly PartitionedRateLimiter<string> _limiter = PartitionedRateLimiter.Create<string, string>(key =>
        RateLimitPartition.GetFixedWindowLimiter(key, _ => new FixedWindowRateLimiterOptions
        {
            PermitLimit = configuration.GetValue("Auth:AccountAttemptsPerMinute", 10),
            Window = TimeSpan.FromMinutes(1),
            QueueLimit = 0
        }));

    /// <summary>Counts one attempt; false when the account has used up its attempts from this address.</summary>
    public bool TryAttempt(string? address, string normalizedEmail)
    {
        using var lease = _limiter.AttemptAcquire($"{address}|{normalizedEmail}");
        return lease.IsAcquired;
    }

    public void Dispose() => _limiter.Dispose();
}
