using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using PP.Core;

namespace PP.Service;

/// <summary>Realtime channel + periodic status/usage reporting. Rules keep being enforced while offline.</summary>
public sealed class CloudWorker(StateStore store, Enforcer enforcer, PipeServer pipe, ILogger<CloudWorker> log) : BackgroundService
{
    public static volatile bool Online;
    private DateTime _lastUsage = DateTime.MinValue, _lastStatus = DateTime.MinValue;

    protected override async Task ExecuteAsync(CancellationToken stop)
    {
        var backoff = TimeSpan.FromSeconds(2);
        while (!stop.IsCancellationRequested)
        {
            var s = store.Load();
            var token = store.Token;
            if (s.Server is null || token is null) { await Task.Delay(5000, stop); continue; }
            try
            {
                using var ws = new ClientWebSocket();
                ws.Options.SetRequestHeader("Authorization", "Bearer " + token);
                ws.Options.KeepAliveInterval = TimeSpan.FromSeconds(25);
                var api = new ApiClient(s.Server, token);
                await ws.ConnectAsync(api.WebSocketUri, stop);
                Online = true; backoff = TimeSpan.FromSeconds(2);
                log.LogInformation("connected");
                pipe.BroadcastState();
                using var cts = CancellationTokenSource.CreateLinkedTokenSource(stop);
                var reporter = ReportLoop(api, ws, cts.Token);
                await ReceiveLoop(api, ws, stop);
                cts.Cancel();
                try { await reporter; } catch (OperationCanceledException) { }
            }
            catch (OperationCanceledException) when (stop.IsCancellationRequested) { break; }
            catch (WebSocketException e) when (e.Message.Contains("401")) { Revoked(); }
            catch (Exception e) { log.LogWarning("ws error: {msg}", e.Message); }
            Online = false;
            pipe.BroadcastState();
            await Task.Delay(backoff, stop);
            backoff = TimeSpan.FromSeconds(Math.Min(backoff.TotalSeconds * 2, 300));
        }
    }

    private async Task ReceiveLoop(ApiClient api, ClientWebSocket ws, CancellationToken stop)
    {
        var buf = new byte[64 * 1024];
        while (ws.State == WebSocketState.Open && !stop.IsCancellationRequested)
        {
            using var ms = new MemoryStream();
            WebSocketReceiveResult r;
            do { r = await ws.ReceiveAsync(buf, stop); ms.Write(buf, 0, r.Count); } while (!r.EndOfMessage);
            if (r.MessageType == WebSocketMessageType.Close)
            {
                if ((int?)ws.CloseStatus == 4001) Revoked();
                return;
            }
            using var doc = JsonDocument.Parse(ms.ToArray());
            var m = doc.RootElement;
            switch (m.GetProperty("type").GetString())
            {
                case "hello" or "policy":
                    if (m.TryGetProperty("policy", out var p)) ApplyPolicy(p.Deserialize<Policy>(Json.Options)!, api);
                    break;
                case "command":
                    await RunCommand(api, ws, m.GetProperty("command"), stop);
                    break;
                case "time_request_decision":
                    pipe.Broadcast(new IpcMessage { Type = "message", Text = m.GetProperty("approved").GetBoolean() ? $"Pedido aprovado: +{m.GetProperty("minutes").GetInt32()} min" : "Pedido de mais tempo recusado" });
                    break;
                case "revoked":
                    Revoked();
                    return;
            }
        }
    }

    private void ApplyPolicy(Policy p, ApiClient api)
    {
        store.Save(s => s.Policy = p);
        enforcer.ApplyWebFilter(p.Rules);
        pipe.BroadcastState();
        _ = SafeAsync(() => ReportStatus(api));
    }

    private async Task RunCommand(ApiClient api, ClientWebSocket ws, JsonElement c, CancellationToken stop)
    {
        var id = c.GetProperty("id").GetString()!;
        await SendAsync(ws, new { type = "ack", commandId = id }, stop);
        object result = new { };
        var ok = true;
        switch (c.GetProperty("type").GetString())
        {
            case "ping": result = new { pong = true }; break;
            case "message":
                var text = c.GetProperty("payload").TryGetProperty("text", out var t) ? t.GetString() : null;
                pipe.Broadcast(new IpcMessage { Type = "message", Text = text?.Length > 500 ? text[..500] : text });
                break;
            case "lock_now": store.Save(s => s.LocalLock = true); pipe.BroadcastState(); break;
            case "unlock": store.Save(s => s.LocalLock = false); pipe.BroadcastState(); break;
            case "sync_policy": ApplyPolicy((await api.GetAsync("/v1/device/policy", stop)).Deserialize<Policy>(Json.Options)!, api); break;
            case "locate": ok = false; result = new { error = "location_not_supported_on_windows" }; break;
            default: ok = false; result = new { error = "unsupported" }; break;
        }
        await SafeAsync(() => api.PostAsync($"/v1/device/commands/{id}/result", new { status = ok ? "done" : "failed", result }, stop));
    }

    private async Task ReportLoop(ApiClient api, ClientWebSocket ws, CancellationToken stop)
    {
        while (!stop.IsCancellationRequested)
        {
            if (DateTime.UtcNow - _lastStatus > TimeSpan.FromMinutes(5)) { await SafeAsync(() => ReportStatus(api)); }
            if (DateTime.UtcNow - _lastUsage > TimeSpan.FromMinutes(5)) { await SafeAsync(() => ReportUsage(api)); }
            await SendAsync(ws, new { type = "ping" }, stop);
            await Task.Delay(TimeSpan.FromSeconds(30), stop);
        }
    }

    private async Task ReportStatus(ApiClient api)
    {
        _lastStatus = DateTime.UtcNow;
        var bat = Native.Battery();
        await api.PostAsync("/v1/device/status", new
        {
            batteryLevel = bat.level, charging = bat.charging, network = "unknown",
            permissions = new Dictionary<string, bool> { ["service"] = true, ["agentRunning"] = pipe.ConnectedAgents > 0, ["webFilter"] = enforcer.WebFilterHealthy },
            policyVersion = store.Load().Policy?.Version ?? 0, appVersion = "0.1.0", osVersion = Environment.OSVersion.VersionString,
        });
    }

    private async Task ReportUsage(ApiClient api)
    {
        _lastUsage = DateTime.UtcNow;
        var s = store.Load();
        var apps = s.Usage.Where(kv => kv.Value > 0).OrderByDescending(kv => kv.Value).Take(300)
            .Select(kv => new { appId = kv.Key, label = s.Labels.GetValueOrDefault(kv.Key), seconds = Math.Min(kv.Value, 86400) }).ToArray();
        if (apps.Length > 0 && s.UsageDay != "") await api.PostAsync("/v1/device/usage", new { day = s.UsageDay, apps });
    }

    /// <summary>Called by the pipe server when the child asks for more time or presses SOS.</summary>
    public static async Task<bool> SendAlert(StateStore store, string type, object payload)
    {
        var s = store.Load();
        if (s.Server is null || store.Token is null) return false;
        try { await new ApiClient(s.Server, store.Token).PostAsync("/v1/device/alerts", new { type, payload }); return true; } catch { return false; }
    }

    private void Revoked()
    {
        log.LogWarning("device revoked by guardian");
        store.Clear();
        enforcer.ApplyWebFilter(new Rules());
        pipe.Broadcast(new IpcMessage { Type = "message", Text = "Supervisão encerrada: este computador foi desvinculado pelos responsáveis." });
        pipe.BroadcastState();
    }

    private static Task SendAsync(ClientWebSocket ws, object m, CancellationToken ct) =>
        ws.SendAsync(Encoding.UTF8.GetBytes(JsonSerializer.Serialize(m, Json.Options)), WebSocketMessageType.Text, true, ct);

    private async Task SafeAsync(Func<Task> f)
    {
        try { await f(); }
        catch (ApiException e) when (e.Status == 401) { Revoked(); }
        catch (Exception e) { log.LogWarning("request failed: {msg}", e.Message); }
    }
}
