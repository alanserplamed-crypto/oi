namespace PP.Core;

/// <summary>Accumulates foreground seconds per app for the current local day; resets at midnight.</summary>
public sealed class UsageTracker
{
    private readonly Dictionary<string, long> _seconds = new();
    private readonly object _lock = new();
    public string Day { get; private set; } = "";

    public void Add(string app, long seconds, string today)
    {
        lock (_lock)
        {
            if (today != Day) { _seconds.Clear(); Day = today; }
            app = PolicyEngine.Norm(app);
            _seconds[app] = _seconds.GetValueOrDefault(app) + Math.Max(0, seconds);
        }
    }

    public IReadOnlyDictionary<string, long> Snapshot(string today)
    {
        lock (_lock)
        {
            if (today != Day) { _seconds.Clear(); Day = today; }
            return new Dictionary<string, long>(_seconds);
        }
    }

    /// <summary>Restores persisted totals (e.g. after a service restart on the same day).</summary>
    public void Restore(string day, IReadOnlyDictionary<string, long> totals)
    {
        lock (_lock) { _seconds.Clear(); Day = day; foreach (var kv in totals) _seconds[PolicyEngine.Norm(kv.Key)] = kv.Value; }
    }
}
