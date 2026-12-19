using System.Data.Common;
using Microsoft.EntityFrameworkCore.Diagnostics;

namespace ERPES.ControlTower.Infrastructure.Data;

/// <summary>
/// Shares one read among all viewers: parallel callers await the same load, and the result is reused for
/// a moment. Every committed write invalidates it, so a change is visible at once. In-process only.
/// </summary>
public sealed class SnapshotCache
{
    private static readonly TimeSpan Lifetime = TimeSpan.FromSeconds(2);

    private sealed record Entry(long Version, object? Stamp, DateTime StartedAt, Task Load);

    private readonly Dictionary<string, Entry> _entries = new();
    private readonly object _gate = new();
    private long _version;

    /// <summary>Drops every snapshot, including one still loading with data read before the change.</summary>
    public void Invalidate() => Interlocked.Increment(ref _version);

    /// <summary>
    /// Returns the current snapshot or loads it. <paramref name="stamp"/> is in-memory state the result
    /// also depends on. The loader outlives its first caller, so it must use its own DI scope.
    /// </summary>
    public Task<T> GetAsync<T>(string key, object? stamp, Func<Task<T>> load)
    {
        lock (_gate)
        {
            var version = Interlocked.Read(ref _version);
            if (_entries.TryGetValue(key, out var entry) && entry.Version == version && Equals(entry.Stamp, stamp) &&
                (!entry.Load.IsCompleted ||
                 (entry.Load.IsCompletedSuccessfully && DateTime.UtcNow - entry.StartedAt < Lifetime)))
            {
                return (Task<T>)entry.Load;
            }

            var task = Task.Run(load);
            _entries[key] = new Entry(version, stamp, DateTime.UtcNow, task);
            return task;
        }
    }
}

/// <summary>Invalidates the snapshots after every save and every commit, so no writer has to remember it.</summary>
public sealed class SnapshotInvalidator(SnapshotCache cache) : SaveChangesInterceptor, IDbTransactionInterceptor
{
    public override int SavedChanges(SaveChangesCompletedEventData eventData, int result)
    {
        cache.Invalidate();
        return result;
    }

    public override ValueTask<int> SavedChangesAsync(
        SaveChangesCompletedEventData eventData, int result, CancellationToken cancellationToken = default)
    {
        cache.Invalidate();
        return ValueTask.FromResult(result);
    }

    public void TransactionCommitted(DbTransaction transaction, TransactionEndEventData eventData) => cache.Invalidate();

    public Task TransactionCommittedAsync(
        DbTransaction transaction, TransactionEndEventData eventData, CancellationToken cancellationToken = default)
    {
        cache.Invalidate();
        return Task.CompletedTask;
    }
}
