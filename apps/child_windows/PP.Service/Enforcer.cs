using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using PP.Core;

namespace PP.Service;

/// <summary>Applies rules: per-app process termination, global blocks (via agent overlay / session lock) and hosts-file web filter.</summary>
public sealed class Enforcer(StateStore store, ILogger<Enforcer> log)
{
    // Never terminated or counted: shell, system processes, our own components.
    public static readonly string[] Exempt =
    [
        "explorer.exe", "ppagent.exe", "ppservice.exe", "dwm.exe", "csrss.exe", "winlogon.exe", "sihost.exe", "ctfmon.exe",
        "taskmgr.exe", "searchhost.exe", "startmenuexperiencehost.exe", "shellexperiencehost.exe", "lockapp.exe",
        "applicationframehost.exe", "systemsettings.exe", "textinputhost.exe", "runtimebroker.exe", "svchost.exe", "conhost.exe",
        "logonui.exe", "consent.exe", "smartscreen.exe", "securityhealthsystray.exe",
    ];
    public readonly PolicyEngine Engine = new(Exempt);
    public bool WebFilterHealthy { get; private set; } = true;

    public Decision DecideNow(string exe)
    {
        var s = store.Load();
        var rules = s.Policy?.Rules ?? new Rules();
        var now = PolicyEngine.LocalNow(rules);
        return Engine.Decide(rules, exe, now, UsageFor(s, now), s.LocalLock);
    }

    public static IReadOnlyDictionary<string, long> UsageFor(State s, DateTimeOffset now) =>
        s.UsageDay == now.ToString("yyyy-MM-dd") ? s.Usage : new Dictionary<string, long>();

    /// <summary>Kills processes of apps that are blocked individually (blocked list / per-app limit) in user sessions.</summary>
    public void KillBlockedApps()
    {
        if (store.Load().DeviceId is null) return;
        foreach (var p in Process.GetProcesses())
        {
            try
            {
                if (p.SessionId == 0) continue;
                var exe = p.ProcessName.ToLowerInvariant() + ".exe";
                var d = DecideNow(exe);
                if (d.Reason is BlockReason.AppBlocked or BlockReason.AppLimit)
                {
                    log.LogInformation("terminating {exe} ({reason})", exe, d.Reason);
                    p.Kill(entireProcessTree: true);
                }
            }
            catch { /* access denied / exited */ }
            finally { p.Dispose(); }
        }
    }

    private static readonly string HostsPath = Path.Combine(Environment.SystemDirectory, "drivers", "etc", "hosts");

    /// <summary>
    /// DNS-level filter through the hosts file: blocked domains → 0.0.0.0; SafeSearch via the providers' official
    /// "force safe search" hostnames. Limitation: browsers using DNS-over-HTTPS may bypass it (see FEATURE_MATRIX.md).
    /// </summary>
    public void ApplyWebFilter(Rules r)
    {
        try
        {
            var entries = new List<string>(HostsFile.BlockEntries(r.Web.BlockedDomains));
            if (r.Web.SafeSearch)
            {
                Map(entries, "forcesafesearch.google.com", ["www.google.com", "www.google.com.br", "google.com", "google.com.br"]);
                Map(entries, "strict.bing.com", ["www.bing.com", "bing.com"]);
                Map(entries, "safe.duckduckgo.com", ["duckduckgo.com", "www.duckduckgo.com"]);
                Map(entries, "restrictmoderate.youtube.com", ["www.youtube.com", "m.youtube.com", "youtubei.googleapis.com", "youtube.googleapis.com", "www.youtube-nocookie.com"]);
            }
            var current = File.Exists(HostsPath) ? File.ReadAllText(HostsPath) : "";
            var next = HostsFile.Render(current, entries);
            if (next != current)
            {
                File.Copy(HostsPath, HostsPath + ".pp-backup", overwrite: true);
                File.WriteAllText(HostsPath, next);
                Native.FlushDns();
            }
            WebFilterHealthy = true;
        }
        catch (Exception e) { WebFilterHealthy = false; log.LogError("web filter failed: {msg}", e.Message); }
    }

    private static void Map(List<string> entries, string safeHost, string[] hosts)
    {
        try
        {
            var ip = Dns.GetHostAddresses(safeHost).FirstOrDefault(a => a.AddressFamily == AddressFamily.InterNetwork);
            if (ip is null) return;
            foreach (var h in hosts) entries.Add($"{ip} {h}");
        }
        catch { /* offline: skip SafeSearch mapping this round */ }
    }
}
