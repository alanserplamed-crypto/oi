using System.Text.Json;
using PP.Core;

namespace PP.Core.Tests;

public class PolicyEngineTests
{
    private readonly PolicyEngine _e = new(["explorer.exe", "ppagent.exe"]);
    private static DateTimeOffset At(int h, int m, int day = 25) => new(2026, 11, day, h, m, 0, TimeSpan.FromHours(-3)); // 25 = Wednesday
    private static readonly Dictionary<string, long> None = new();

    [Fact]
    public void ExemptBlockedLocked()
    {
        var r = new Rules { BlockedApps = ["Roblox.exe"] };
        Assert.True(_e.Decide(r, "explorer.exe", At(12, 0), None).Allowed);
        Assert.Equal(BlockReason.AppBlocked, _e.Decide(r, "ROBLOX.EXE", At(12, 0), None).Reason);
        Assert.Equal(BlockReason.Locked, _e.Decide(r with { Locked = true }, "notepad.exe", At(12, 0), None).Reason);
        Assert.Equal(BlockReason.Locked, _e.Decide(r, "notepad.exe", At(12, 0), None, localLock: true).Reason);
    }

    [Fact]
    public void OvernightSchedule()
    {
        var s = new Schedule { Id = "s", Name = "Sono", Days = [3], Start = "21:30", End = "07:00", AllowedApps = ["calc.exe"] };
        var r = new Rules { Schedules = [s] };
        Assert.Equal(new Decision(BlockReason.Schedule, "Sono"), _e.Decide(r, "game.exe", At(22, 0), None));
        Assert.Equal(BlockReason.Schedule, _e.Decide(r, "game.exe", At(6, 59, 26), None).Reason);
        Assert.True(_e.Decide(r, "game.exe", At(7, 0, 26), None).Allowed);
        Assert.True(_e.Decide(r, "game.exe", At(6, 0, 25), None).Allowed);
        Assert.True(_e.Decide(r, "calc.exe", At(23, 0), None).Allowed);
    }

    [Fact]
    public void LimitsAndGrants()
    {
        var r = new Rules { DailyLimitMinutes = 60, AppLimits = [new AppLimit { AppId = "minecraft.exe", MinutesPerDay = 30 }] };
        var usage = new Dictionary<string, long> { ["minecraft.exe"] = 1800, ["chrome.exe"] = 1200, ["explorer.exe"] = 99999 };
        Assert.Equal(BlockReason.AppLimit, _e.Decide(r, "minecraft.exe", At(12, 0), usage).Reason);
        Assert.True(_e.Decide(r, "chrome.exe", At(12, 0), usage).Allowed);
        Assert.Equal(10, _e.RemainingMinutes(r, At(12, 0), usage));
        usage["chrome.exe"] = 1860;
        Assert.Equal(BlockReason.DailyLimit, _e.Decide(r, "chrome.exe", At(12, 0), usage).Reason);
        var g = r with { Grants = [new Grant { Date = "2026-11-25", Minutes = 15 }] };
        Assert.True(_e.Decide(g, "chrome.exe", At(12, 0), usage).Allowed);
    }

    [Fact]
    public void ParsesBackendContract()
    {
        var path = Path.Combine(AppContext.BaseDirectory, "../../../../../../docs/contract/policy-examples.json");
        using var doc = JsonDocument.Parse(File.ReadAllText(path));
        var def = doc.RootElement.GetProperty("default").Deserialize<Rules>(Json.Options)!;
        Assert.Null(def.DailyLimitMinutes);
        Assert.True(def.Web.SafeSearch);
        var full = doc.RootElement.GetProperty("full").Deserialize<Rules>(Json.Options)!;
        Assert.Equal(90, full.DailyLimitMinutes);
        Assert.Contains("roblox.exe", full.BlockedApps);
        Assert.Equal("21:30", full.Schedules[0].Start);
        Assert.Equal(["example.com"], full.Web.BlockedDomains);
        Assert.Null(full.Grants[0].AppId);
        Assert.True(full.Location.Enabled);
    }

    [Fact]
    public void UsageTrackerResetsDaily()
    {
        var t = new UsageTracker();
        t.Add("Game.exe", 30, "2026-11-25");
        t.Add("game.exe", 30, "2026-11-25");
        Assert.Equal(60, t.Snapshot("2026-11-25")["game.exe"]);
        Assert.Empty(t.Snapshot("2026-11-26"));
    }

    [Fact]
    public void HttpOnlyForLan()
    {
        Assert.True(ApiClient.IsLocalDev("http://192.168.0.10:8080"));
        Assert.True(ApiClient.IsLocalDev("http://localhost:8080"));
        Assert.False(ApiClient.IsLocalDev("http://example.com"));
        Assert.Throws<ArgumentException>(() => new ApiClient("http://example.com", null));
    }
}

public class HostsFileTests
{
    private const string UserHosts = "# Copyright (c) Microsoft\r\n127.0.0.1 localhost\r\n10.0.0.5 nas.local\r\n";

    [Fact]
    public void AddsReplacesAndRemovesOnlyManagedBlock()
    {
        var a = HostsFile.Render(UserHosts, HostsFile.BlockEntries(["Example.com", "www.bad.net"]));
        Assert.StartsWith(UserHosts.TrimEnd(), a);
        Assert.Contains("0.0.0.0 example.com", a);
        Assert.Contains("0.0.0.0 www.example.com", a);
        Assert.DoesNotContain("www.www.bad.net", a);
        var b = HostsFile.Render(a, HostsFile.BlockEntries(["other.org"]));
        Assert.DoesNotContain("example.com", b);
        Assert.Single(System.Text.RegularExpressions.Regex.Matches(b, "BEGIN parental-platform"));
        var c = HostsFile.Render(b, []);
        Assert.Equal(UserHosts.TrimEnd() + "\r\n", c);
        Assert.Equal(c, HostsFile.Render(c, [])); // idempotent
    }

    [Fact]
    public void RejectsInjection()
    {
        var e = HostsFile.BlockEntries(["evil.com\r\n1.2.3.4 bank.com", "ok.com", "a b.com"]).ToList();
        Assert.Equal(["0.0.0.0 ok.com", "0.0.0.0 www.ok.com"], e);
    }
}
