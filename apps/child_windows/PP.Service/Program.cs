using PP.Service;

// CLI (run elevated):  PPService.exe pair <server> <code>   |   PPService.exe status
if (args is ["pair", var server, var code])
{
    var store = new StateStore();
    var r = await Pairing.ClaimAsync(store, server, code, Environment.MachineName);
    Console.WriteLine(r.ok ? $"Vinculado ao perfil '{r.childName}'." : $"Falha: {r.error}");
    return r.ok ? 0 : 1;
}
if (args is ["status"])
{
    var s = new StateStore().Load();
    Console.WriteLine(s.DeviceId is null ? "Não vinculado" : $"Vinculado: device={s.DeviceId} perfil={s.ChildName} servidor={s.Server} regras v{s.Policy?.Version}");
    return 0;
}

var builder = Host.CreateApplicationBuilder(args);
builder.Services.AddWindowsService(o => o.ServiceName = "ParentalPlatformAgent");
builder.Services.AddSingleton<StateStore>();
builder.Services.AddSingleton<Enforcer>();
builder.Services.AddSingleton<PipeServer>();
builder.Services.AddHostedService(sp => sp.GetRequiredService<PipeServer>());
builder.Services.AddHostedService<CloudWorker>();
builder.Services.AddHostedService<EnforcementWorker>();
builder.Services.AddHostedService<AgentLauncher>();
await builder.Build().RunAsync();
return 0;
