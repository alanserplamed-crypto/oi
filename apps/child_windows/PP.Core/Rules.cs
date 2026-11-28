using System.Text.Json;
using System.Text.Json.Serialization;

namespace PP.Core;

/// <summary>Mirror of backend/src/policy.ts. Windows app ids are lowercase executable names (game.exe).</summary>
public sealed record Schedule
{
    public string Id { get; init; } = "";
    public string Name { get; init; } = "";
    public string Kind { get; init; } = "custom";
    public int[] Days { get; init; } = [];
    public string Start { get; init; } = "00:00";
    public string End { get; init; } = "00:00";
    public string[] AllowedApps { get; init; } = [];
    public bool Enabled { get; init; } = true;
}

public sealed record AppLimit { public string AppId { get; init; } = ""; public int MinutesPerDay { get; init; } }
public sealed record Grant { public string Date { get; init; } = ""; public int Minutes { get; init; } public string? AppId { get; init; } }
public sealed record WebRules
{
    public string[] BlockedDomains { get; init; } = [];
    public string[] BlockedCategories { get; init; } = [];
    public bool SafeSearch { get; init; } = true;
}
public sealed record LocationRules { public bool Enabled { get; init; } public int IntervalMinutes { get; init; } = 15; }

public sealed record Rules
{
    public string Timezone { get; init; } = "America/Sao_Paulo";
    public int? DailyLimitMinutes { get; init; }
    public string[] BlockedApps { get; init; } = [];
    public string[] AlwaysAllowedApps { get; init; } = [];
    public AppLimit[] AppLimits { get; init; } = [];
    public Schedule[] Schedules { get; init; } = [];
    public Grant[] Grants { get; init; } = [];
    public WebRules Web { get; init; } = new();
    public LocationRules Location { get; init; } = new();
    public bool Locked { get; init; }
}

public sealed record Policy { public int Version { get; init; } public Rules Rules { get; init; } = new(); }

public static class Json
{
    public static readonly JsonSerializerOptions Options = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };
}
