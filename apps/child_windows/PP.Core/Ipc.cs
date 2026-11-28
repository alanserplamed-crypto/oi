namespace PP.Core;

/// <summary>
/// Service &lt;-&gt; tray agent protocol over the named pipe <see cref="PipeName"/>: one JSON object per line.
/// agent→service: usage, time_request, sos, pair, get_state
/// service→agent: state, block, message, notice
/// </summary>
public sealed record IpcMessage
{
    public string Type { get; init; } = "";
    public string? App { get; init; }
    public string? AppLabel { get; init; }
    public long? Seconds { get; init; }
    public int? Minutes { get; init; }
    public string? Text { get; init; }
    public string? Code { get; init; }
    public string? Server { get; init; }
    public string? Reason { get; init; }
    public StateInfo? State { get; init; }
}

public sealed record StateInfo
{
    public bool Paired { get; init; }
    public bool Online { get; init; }
    public string? ChildName { get; init; }
    public string? FamilyName { get; init; }
    public long? RemainingMinutes { get; init; }
    public string? ActiveSchedule { get; init; }
    public int PolicyVersion { get; init; }
    public bool Locked { get; init; }
    public long UsedMinutesToday { get; init; }
}

public static class Ipc
{
    public const string PipeName = "parental-platform-agent";
}
