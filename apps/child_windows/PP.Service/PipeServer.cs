using System.Collections.Concurrent;
using System.IO.Pipes;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text.Json;
using PP.Core;

namespace PP.Service;

/// <summary>Named-pipe server for the per-session tray agents (JSON lines).</summary>
public sealed class PipeServer(StateStore store, Enforcer enforcer, ILogger<PipeServer> log) : BackgroundService
{
    private readonly ConcurrentDictionary<Guid, StreamWriter> _clients = new();
    public int ConnectedAgents => _clients.Count;

    protected override async Task ExecuteAsync(CancellationToken stop)
    {
        while (!stop.IsCancellationRequested)
        {
            var sec = new PipeSecurity();
            sec.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.AuthenticatedUserSid, null), PipeAccessRights.ReadWrite, AccessControlType.Allow));
            sec.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null), PipeAccessRights.FullControl, AccessControlType.Allow));
            var server = NamedPipeServerStreamAcl.Create(Ipc.PipeName, PipeDirection.InOut, NamedPipeServerStream.MaxAllowedServerInstances,
                PipeTransmissionMode.Byte, PipeOptions.Asynchronous, 4096, 4096, sec);
            try { await server.WaitForConnectionAsync(stop); }
            catch (OperationCanceledException) { await server.DisposeAsync(); break; }
            _ = Task.Run(() => Serve(server, stop), stop);
        }
    }

    private async Task Serve(NamedPipeServerStream pipe, CancellationToken stop)
    {
        var id = Guid.NewGuid();
        await using var pipeLease = pipe;
        using var reader = new StreamReader(pipe);
        var writer = new StreamWriter(pipe) { AutoFlush = true };
        _clients[id] = writer;
        try
        {
            Send(writer, StateMessage());
            while (!stop.IsCancellationRequested && pipe.IsConnected)
            {
                var line = await reader.ReadLineAsync(stop);
                if (line is null) break;
                if (line.Length > 8192) continue;
                IpcMessage? m;
                try { m = JsonSerializer.Deserialize<IpcMessage>(line, Json.Options); } catch { continue; }
                if (m is not null) await Handle(m, writer);
            }
        }
        catch (Exception e) when (e is IOException or OperationCanceledException) { }
        finally { _clients.TryRemove(id, out _); }
    }

    private async Task Handle(IpcMessage m, StreamWriter w)
    {
        switch (m.Type)
        {
            case "usage" when m.App is not null && m.Seconds is > 0 and <= 60:
                var app = PolicyEngine.Norm(m.App);
                store.Save(s =>
                {
                    var now = PolicyEngine.LocalNow(s.Policy?.Rules ?? new Rules()).ToString("yyyy-MM-dd");
                    if (s.UsageDay != now) { s.UsageDay = now; s.Usage.Clear(); }
                    if (Enforcer.Exempt.Contains(app)) return;
                    s.Usage[app] = s.Usage.GetValueOrDefault(app) + m.Seconds.Value;
                    if (m.AppLabel is { Length: > 0 and <= 120 }) s.Labels[app] = m.AppLabel;
                });
                var d = enforcer.DecideNow(app);
                if (!d.Allowed) Send(w, new IpcMessage { Type = "block", App = app, Reason = d.Reason.ToString(), Text = d.Detail });
                break;
            case "get_state":
                Send(w, StateMessage());
                break;
            case "time_request" when m.Minutes is >= 5 and <= 240:
                var today = PolicyEngine.LocalNow(store.Load().Policy?.Rules ?? new Rules()).ToString("yyyy-MM-dd");
                object payload = m.App is null ? new { minutes = m.Minutes, date = today } : new { minutes = m.Minutes, date = today, appId = m.App };
                var ok = await CloudWorker.SendAlert(store, "time_request", payload);
                Send(w, new IpcMessage { Type = "notice", Text = ok ? "Pedido enviado aos responsáveis" : "Sem conexão — tente novamente" });
                break;
            case "sos":
                var sent = await CloudWorker.SendAlert(store, "sos", new { source = "windows" });
                Send(w, new IpcMessage { Type = "notice", Text = sent ? "SOS enviado aos responsáveis" : "Falha ao enviar SOS (sem internet)" });
                break;
            case "pair" when m.Server is not null && m.Code is not null:
                // Only possible while unpaired; once paired, only the guardian can revoke.
                var r = await Pairing.ClaimAsync(store, m.Server, m.Code, Environment.MachineName);
                Send(w, new IpcMessage { Type = "notice", Text = r.ok ? $"Computador vinculado ao perfil {r.childName}" : $"Falha na vinculação: {r.error}" });
                if (r.ok) enforcer.ApplyWebFilter(store.Load().Policy?.Rules ?? new Rules());
                BroadcastState();
                break;
        }
    }

    public IpcMessage StateMessage()
    {
        var s = store.Load();
        var rules = s.Policy?.Rules ?? new Rules();
        var now = PolicyEngine.LocalNow(rules);
        var usage = Enforcer.UsageFor(s, now);
        return new IpcMessage
        {
            Type = "state",
            State = new StateInfo
            {
                Paired = s.DeviceId is not null, Online = CloudWorker.Online, ChildName = s.ChildName, FamilyName = s.FamilyName,
                RemainingMinutes = enforcer.Engine.RemainingMinutes(rules, now, usage), ActiveSchedule = enforcer.Engine.ActiveSchedule(rules, now)?.Name,
                PolicyVersion = s.Policy?.Version ?? 0, Locked = rules.Locked || s.LocalLock, UsedMinutesToday = usage.Values.Sum() / 60,
            },
        };
    }

    public void BroadcastState() => Broadcast(StateMessage());
    public void Broadcast(IpcMessage m) { foreach (var w in _clients.Values) Send(w, m); }

    private void Send(StreamWriter w, IpcMessage m)
    {
        try { lock (w) w.WriteLine(JsonSerializer.Serialize(m, Json.Options)); }
        catch (Exception e) { log.LogDebug("pipe send failed: {msg}", e.Message); }
    }
}
