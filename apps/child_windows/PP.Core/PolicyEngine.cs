namespace PP.Core;

public enum BlockReason { None, Locked, AppBlocked, Schedule, AppLimit, DailyLimit }
public readonly record struct Decision(BlockReason Reason, string? Detail = null)
{
    public bool Allowed => Reason == BlockReason.None;
    public static readonly Decision Allow = new(BlockReason.None);
}

/// <summary>Pure, offline decision logic. Same semantics as the Android PolicyEngine.kt.</summary>
public sealed class PolicyEngine(IEnumerable<string> exempt)
{
    private readonly HashSet<string> _exempt = new(exempt.Select(Norm));

    public static string Norm(string app) => app.Trim().ToLowerInvariant();

    public Decision Decide(Rules r, string app, DateTimeOffset localNow, IReadOnlyDictionary<string, long> usageSeconds, bool localLock = false)
    {
        app = Norm(app);
        if (_exempt.Contains(app) || r.AlwaysAllowedApps.Any(a => Norm(a) == app)) return Decision.Allow;
        if (r.Locked || localLock) return new(BlockReason.Locked);
        if (r.BlockedApps.Any(a => Norm(a) == app)) return new(BlockReason.AppBlocked);
        var s = ActiveSchedule(r, localNow);
        if (s is not null && !s.AllowedApps.Any(a => Norm(a) == app)) return new(BlockReason.Schedule, s.Name);

        var today = localNow.ToString("yyyy-MM-dd");
        var limit = r.AppLimits.FirstOrDefault(l => Norm(l.AppId) == app);
        if (limit is not null)
        {
            var bonus = r.Grants.Where(g => g.Date == today && g.AppId is not null && Norm(g.AppId) == app).Sum(g => g.Minutes);
            if (usageSeconds.GetValueOrDefault(app) >= (limit.MinutesPerDay + bonus) * 60L) return new(BlockReason.AppLimit);
        }
        if (r.DailyLimitMinutes is int daily && UsedSeconds(r, usageSeconds) >= (daily + GeneralBonus(r, today)) * 60L)
            return new(BlockReason.DailyLimit);
        return Decision.Allow;
    }

    public long? RemainingMinutes(Rules r, DateTimeOffset localNow, IReadOnlyDictionary<string, long> usage)
    {
        if (r.DailyLimitMinutes is not int daily) return null;
        var total = (daily + GeneralBonus(r, localNow.ToString("yyyy-MM-dd"))) * 60L;
        return Math.Max(0, total - UsedSeconds(r, usage)) / 60;
    }

    public Schedule? ActiveSchedule(Rules r, DateTimeOffset now)
    {
        var minute = now.Hour * 60 + now.Minute;
        var dow = (int)now.DayOfWeek; // 0 = Sunday, same as backend
        var yesterday = (dow + 6) % 7;
        foreach (var s in r.Schedules)
        {
            if (!s.Enabled) continue;
            int start = Hhmm(s.Start), end = Hhmm(s.End);
            bool active = start < end
                ? s.Days.Contains(dow) && minute >= start && minute < end
                : (s.Days.Contains(dow) && minute >= start) || (s.Days.Contains(yesterday) && minute < end);
            if (active) return s;
        }
        return null;
    }

    private long UsedSeconds(Rules r, IReadOnlyDictionary<string, long> usage) =>
        usage.Where(kv => !_exempt.Contains(Norm(kv.Key)) && !r.AlwaysAllowedApps.Any(a => Norm(a) == Norm(kv.Key))).Sum(kv => kv.Value);
    private static int GeneralBonus(Rules r, string today) => r.Grants.Where(g => g.Date == today && g.AppId is null).Sum(g => g.Minutes);
    private static int Hhmm(string s) => int.Parse(s[..2]) * 60 + int.Parse(s[3..5]);

    /// <summary>Converts UTC now into the policy's timezone (IANA ids are supported on Windows with ICU, .NET 6+).</summary>
    public static DateTimeOffset LocalNow(Rules r)
    {
        try { return TimeZoneInfo.ConvertTime(DateTimeOffset.UtcNow, TimeZoneInfo.FindSystemTimeZoneById(r.Timezone)); }
        catch { return DateTimeOffset.Now; }
    }
}
