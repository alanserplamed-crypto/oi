using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.Json;
using PP.Core;

namespace PP.Service;

public sealed class State
{
    public string? Server { get; set; }
    public string? DeviceId { get; set; }
    public string? TokenProtected { get; set; } // DPAPI (LocalMachine) + folder ACL SYSTEM/Administrators only
    public string? ChildName { get; set; }
    public string? FamilyName { get; set; }
    public Policy? Policy { get; set; }
    public bool LocalLock { get; set; }
    public string UsageDay { get; set; } = "";
    public Dictionary<string, long> Usage { get; set; } = new();
    public Dictionary<string, string> Labels { get; set; } = new();
}

/// <summary>Persists agent state in %ProgramData%\ParentalPlatform (not readable by standard users).</summary>
public sealed class StateStore
{
    private static readonly string Dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "ParentalPlatform");
    private static readonly string FilePath = Path.Combine(Dir, "state.json");
    private static readonly byte[] Entropy = Encoding.UTF8.GetBytes("parental-platform/device-token/v1");
    private readonly object _lock = new();
    private State? _cache;

    public State Load()
    {
        lock (_lock)
        {
            if (_cache is not null) return _cache;
            EnsureDir();
            _cache = File.Exists(FilePath) ? JsonSerializer.Deserialize<State>(File.ReadAllText(FilePath), Json.Options) ?? new() : new();
            return _cache;
        }
    }

    public void Save(Action<State> mutate)
    {
        lock (_lock)
        {
            var s = Load();
            mutate(s);
            var tmp = FilePath + ".tmp";
            File.WriteAllText(tmp, JsonSerializer.Serialize(s, Json.Options));
            File.Move(tmp, FilePath, overwrite: true);
        }
    }

    public string? Token
    {
        get
        {
            var p = Load().TokenProtected;
            if (p is null) return null;
            try { return Encoding.UTF8.GetString(ProtectedData.Unprotect(Convert.FromBase64String(p), Entropy, DataProtectionScope.LocalMachine)); }
            catch { return null; }
        }
    }

    public static string Protect(string token) =>
        Convert.ToBase64String(ProtectedData.Protect(Encoding.UTF8.GetBytes(token), Entropy, DataProtectionScope.LocalMachine));

    public void Clear() => Save(s => { s.Server = null; s.DeviceId = null; s.TokenProtected = null; s.Policy = null; s.ChildName = null; s.FamilyName = null; s.LocalLock = false; });

    private static void EnsureDir()
    {
        var di = Directory.CreateDirectory(Dir);
        var sec = new DirectorySecurity();
        sec.SetAccessRuleProtection(isProtected: true, preserveInheritance: false);
        foreach (var sid in new[] { WellKnownSidType.LocalSystemSid, WellKnownSidType.BuiltinAdministratorsSid })
            sec.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(sid, null), FileSystemRights.FullControl,
                InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
        try { di.SetAccessControl(sec); } catch { /* not elevated (e.g. dev run) */ }
    }
}
