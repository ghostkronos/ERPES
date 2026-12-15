using System.Collections.Concurrent;
using Microsoft.AspNetCore.SignalR;

namespace ERPES.ControlTower.Infrastructure.Security;

/// <summary>
/// Tracks live hub connections per account. A SignalR connection is authenticated only when it opens,
/// so revoking a session must also close its connections. In-process only.
/// </summary>
public class HubSessionRegistry
{
    private readonly ConcurrentDictionary<string, (int UserId, HubCallerContext Context)> _connections = new();

    /// <summary>Remembers an authenticated connection under its account id.</summary>
    public void Add(HubCallerContext context)
    {
        if (context.User?.GetUserId() is int userId)
            _connections[context.ConnectionId] = (userId, context);
    }

    /// <summary>Forgets a closed connection.</summary>
    public void Remove(string connectionId) => _connections.TryRemove(connectionId, out _);

    /// <summary>Closes every connection of the account; clients with a valid session reconnect.</summary>
    public void Disconnect(int userId)
    {
        foreach (var connection in _connections.Values.Where(c => c.UserId == userId))
            connection.Context.Abort();
    }
}
