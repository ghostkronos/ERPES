using System.Threading.Channels;
using ERPES.ControlTower.Core.DTOs;

namespace ERPES.ControlTower.Infrastructure.Channels;

/// <summary>Bounded telemetry queue (single reader) plus the lock that serializes all state mutations.</summary>
public class IngestionChannel
{
    private readonly Channel<TelemetryDto> _channel;

    public IngestionChannel(int capacity = 5000)
    {
        // Writers wait when full (back-pressure); exactly one reader.
        var options = new BoundedChannelOptions(capacity)
        {
            FullMode = BoundedChannelFullMode.Wait,
            SingleWriter = false,
            SingleReader = true
        };
        _channel = Channel.CreateBounded<TelemetryDto>(options);
    }

    // Channel ends exposed for DI registration.
    public ChannelWriter<TelemetryDto> Writer => _channel.Writer;
    public ChannelReader<TelemetryDto> Reader => _channel.Reader;

    /// <summary>
    /// Serializes every state mutation: telemetry processing, baseline reset, approval, dispatch and recall.
    /// In-process only: it does not coordinate several app instances.
    /// </summary>
    public SemaphoreSlim ProcessingLock { get; } = new(1, 1);

    private int _epoch;

    /// <summary>Counts resets: an event taken from the queue before one ends is discarded.</summary>
    public int Epoch => Volatile.Read(ref _epoch);

    /// <summary>Call under <see cref="ProcessingLock"/> once a reset has committed.</summary>
    public void StartNewEpoch() => Interlocked.Increment(ref _epoch);

    /// <summary>
    /// Runs a mutation while holding <see cref="ProcessingLock"/>. The lock is not reentrant.
    /// </summary>
    public async Task<T> RunExclusiveAsync<T>(Func<Task<T>> mutation)
    {
        await ProcessingLock.WaitAsync();
        try
        {
            return await mutation();
        }
        finally
        {
            ProcessingLock.Release();
        }
    }

    /// <summary>
    /// Drains any pending items from the channel (used during baseline reset).
    /// </summary>
    public int DrainPending()
    {
        int count = 0;
        // Discard queued items without waiting.
        while (_channel.Reader.TryRead(out _))
        {
            count++;
        }
        return count;
    }
}
