using System.Diagnostics;

namespace PP.Service;

/// <summary>Watchdog: makes sure the visible tray agent runs in every active user session (relaunches it if closed).</summary>
public sealed class AgentLauncher(ILogger<AgentLauncher> log) : BackgroundService
{
    private static readonly string AgentPath = Path.Combine(AppContext.BaseDirectory, "PPAgent.exe");

    protected override async Task ExecuteAsync(CancellationToken stop)
    {
        while (!stop.IsCancellationRequested)
        {
            try
            {
                if (File.Exists(AgentPath))
                {
                    var running = Process.GetProcessesByName("PPAgent").Select(p => { using (p) return p.SessionId; }).ToHashSet();
                    foreach (var session in Native.ActiveSessions())
                        if (!running.Contains(session) && Native.LaunchInSession(session, AgentPath))
                            log.LogInformation("launched tray agent in session {s}", session);
                }
            }
            catch (Exception e) { log.LogWarning("launcher: {msg}", e.Message); }
            await Task.Delay(TimeSpan.FromSeconds(10), stop);
        }
    }
}
