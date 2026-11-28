namespace PP.Agent;

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        using var single = new Mutex(true, @"Local\parental-platform-agent", out var first);
        if (!first) return; // one tray agent per session
        ApplicationConfiguration.Initialize();
        Application.Run(new TrayContext());
    }
}
