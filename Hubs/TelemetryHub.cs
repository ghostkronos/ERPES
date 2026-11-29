using ERPES.ControlTower.Infrastructure.Security;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.SignalR;

namespace ERPES.ControlTower.Hubs;

[Authorize]
public class TelemetryHub : Hub
{
    private readonly ILogger<TelemetryHub> _logger;

    private readonly HubSessionRegistry _sessions;

    public TelemetryHub(ILogger<TelemetryHub> logger, HubSessionRegistry sessions)
    {
        _logger = logger;
        _sessions = sessions;
    }

    public override async Task OnConnectedAsync()
    {
        _sessions.Add(Context);
        _logger.LogInformation("TelemetryHub client connected: {ConnectionId}", Context.ConnectionId);
        await Clients.Caller.SendAsync("ConnectedConfirmation", new
        {
            ConnectionId = Context.ConnectionId,
            ServerTime = DateTime.UtcNow,
            Message = "ERPES Operasyon Kulesi Gerçek Zamanlı Telemetri Akışına Bağlandı."
        });
        await base.OnConnectedAsync();
    }

    public override async Task OnDisconnectedAsync(Exception? exception)
    {
        _sessions.Remove(Context.ConnectionId);
        _logger.LogInformation("TelemetryHub client disconnected: {ConnectionId}", Context.ConnectionId);
        await base.OnDisconnectedAsync(exception);
    }
}
