using System.Text.Json;
using PP.Core;

namespace PP.Service;

public static class Pairing
{
    public static async Task<(bool ok, string? childName, string? error)> ClaimAsync(StateStore store, string server, string code, string name)
    {
        if (store.Load().DeviceId is not null) return (false, null, "already_paired");
        try
        {
            var api = new ApiClient(server, null);
            var r = await api.PostAsync("/v1/pair/claim", new
            {
                code, platform = "windows", name = name.Length > 80 ? name[..80] : name,
                model = Environment.MachineName, osVersion = Environment.OSVersion.VersionString, appVersion = "0.1.0",
            });
            var token = r.GetProperty("deviceToken").GetString()!;
            var policy = r.GetProperty("policy").Deserialize<Policy>(Json.Options);
            string? family = null;
            try { family = (await new ApiClient(server, token).GetAsync("/v1/device/me")).GetProperty("familyName").GetString(); } catch { }
            store.Save(s =>
            {
                s.Server = api.Server; s.DeviceId = r.GetProperty("deviceId").GetString();
                s.TokenProtected = StateStore.Protect(token); s.ChildName = r.GetProperty("childName").GetString();
                s.FamilyName = family; s.Policy = policy;
            });
            return (true, store.Load().ChildName, null);
        }
        catch (ApiException e) { return (false, null, e.Error == "invalid_or_expired_code" ? "Código inválido ou expirado" : e.Error); }
        catch (Exception e) { return (false, null, e.Message); }
    }
}
