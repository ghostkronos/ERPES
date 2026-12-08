using ERPES.ControlTower.Core.Entities;
using ERPES.ControlTower.Infrastructure.Data;
using Microsoft.EntityFrameworkCore;

namespace ERPES.ControlTower.Services;

/// <summary>An immutable clock setting, so readers never see a half-changed one.</summary>
public sealed record ClockReading(DateTime AnchorRealUtc, DateTime AnchorSimUtc, int Speed, bool AutoEvents = false)
{
    public DateTime At(DateTime realUtc) => AnchorSimUtc + (realUtc - AnchorRealUtc) * Speed;

    public static ClockReading StartingNow(int speed = SimClock.DefaultSpeed)
    {
        var now = DateTime.UtcNow;
        return new ClockReading(now, now, speed);
    }

    public SimulationState ToRow() => new()
    {
        AnchorRealUtc = AnchorRealUtc,
        AnchorSimUtc = AnchorSimUtc,
        Speed = Speed,
        AutoEvents = AutoEvents
    };
}

/// <summary>
/// Shared demo clock held in memory. Changes are saved first (under the mutation lock) and then published
/// here. Simulated times are only for movement and arrivals: records keep real UTC timestamps.
/// </summary>
public sealed class SimClock
{
    public const int DefaultSpeed = 30;
    public static readonly int[] Speeds = [0, 1, 10, 30, 120, 600];

    // A clock left running for long would drift far from today; startup brings it back.
    private static readonly TimeSpan MaxDrift = TimeSpan.FromDays(7);

    private volatile ClockReading _current = ClockReading.StartingNow();
    private int _arrivalsChanged = 1;

    public ClockReading Current => _current;
    public DateTime Now => _current.At(DateTime.UtcNow);

    public void Publish(ClockReading reading)
    {
        _current = reading;
        InvalidateArrivals();
    }

    /// <summary>Tells the arrival service to look at the orders again.</summary>
    public void InvalidateArrivals() => Interlocked.Exchange(ref _arrivalsChanged, 1);

    public bool TakeArrivalsChanged() => Interlocked.Exchange(ref _arrivalsChanged, 0) == 1;

    public async Task LoadAsync(ApplicationDbContext db)
    {
        var row = await db.SimulationStates.OrderBy(s => s.Id).FirstOrDefaultAsync();
        if (row == null)
        {
            var fresh = ClockReading.StartingNow();
            db.SimulationStates.Add(fresh.ToRow());
            await db.SaveChangesAsync();
            Publish(fresh);
            return;
        }

        var reading = new ClockReading(row.AnchorRealUtc, row.AnchorSimUtc, row.Speed, row.AutoEvents);
        var drift = reading.At(DateTime.UtcNow) - DateTime.UtcNow;
        if (drift > MaxDrift)
        {
            reading = ClockReading.StartingNow(row.Speed) with { AutoEvents = row.AutoEvents };
            await ShiftTravellingOrdersAsync(db, -drift);
            row.AnchorRealUtc = reading.AnchorRealUtc;
            row.AnchorSimUtc = reading.AnchorSimUtc;
            await db.SaveChangesAsync();
        }
        Publish(reading);
    }

    /// <summary>
    /// Moves open orders, rest periods and hold windows along with the clock, so progress and remaining waits
    /// stay the same (expired windows too, or going back would revive them). Caller saves.
    /// </summary>
    public static async Task ShiftTravellingOrdersAsync(ApplicationDbContext db, TimeSpan shift)
    {
        foreach (var order in await db.MaterialTransferOrders.Where(o => o.Status == "InTransit").ToListAsync())
        {
            order.DepartedAt += shift;
            order.ArrivesAt += shift;
        }
        foreach (var order in await db.WorkerTransferOrders
                     .Where(o => o.Status == "InTransit" || o.Status == "OnSite").ToListAsync())
        {
            order.DepartedAt += shift;
            order.ArrivesAt += shift;
            order.StartDate += shift;
            order.EndDate += shift;
        }
        foreach (var worker in await db.Workers.Where(w => w.RestUntil != null).ToListAsync())
        {
            worker.RestUntil += shift;
        }
        foreach (var alert in await db.ExternalTelemetryAlerts.Where(a => a.HoldUntil != null).ToListAsync())
        {
            alert.HoldFrom += shift;
            alert.HoldUntil += shift;
        }
    }
}
