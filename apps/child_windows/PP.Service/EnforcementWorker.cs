using PP.Core;

namespace PP.Service;

/// <summary>Every 2 s: terminate individually blocked apps; push global-block state to the tray agents; fallback session lock.</summary>
public sealed class EnforcementWorker(StateStore store, Enforcer enforcer, PipeServer pipe, ILogger<EnforcementWorker> log) : BackgroundService
{
    private DateTime _globalBlockSince = DateTime.MaxValue;

    protected override async Task ExecuteAsync(CancellationToken stop)
    {
        enforcer.ApplyWebFilter(store.Load().Policy?.Rules ?? new Rules());
        while (!stop.IsCancellationRequested)
        {
            try
            {
                enforcer.KillBlockedApps();
                var global = enforcer.DecideNow("__any_app__.exe");
                var isGlobal = global.Reason is BlockReason.Locked or BlockReason.Schedule or BlockReason.DailyLimit;
                if (isGlobal)
                {
                    pipe.Broadcast(new IpcMessage { Type = "block", Reason = global.Reason.ToString(), Text = global.Detail });
                    if (_globalBlockSince == DateTime.MaxValue) _globalBlockSince = DateTime.UtcNow;
                    // If no tray agent is alive to show the block screen (killed/not yet started), lock the session.
                    if (pipe.ConnectedAgents == 0 && DateTime.UtcNow - _globalBlockSince > TimeSpan.FromSeconds(20))
                    {
                        Native.DisconnectActiveSessions();
                        _globalBlockSince = DateTime.UtcNow;
                    }
                }
                else if (_globalBlockSince != DateTime.MaxValue)
                {
                    _globalBlockSince = DateTime.MaxValue;
                    pipe.Broadcast(new IpcMessage { Type = "unblock" });
                }
            }
            catch (Exception e) { log.LogWarning("enforcement: {msg}", e.Message); }
            await Task.Delay(2000, stop);
        }
    }
}
