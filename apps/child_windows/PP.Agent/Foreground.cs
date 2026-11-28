using System.Diagnostics;
using System.Runtime.InteropServices;

namespace PP.Agent;

/// <summary>Identifies the foreground program (exe name + friendly name) and user idle time. No content is read.</summary>
internal static partial class Foreground
{
    [LibraryImport("user32.dll")] private static partial IntPtr GetForegroundWindow();
    [LibraryImport("user32.dll")] private static partial uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [StructLayout(LayoutKind.Sequential)] private struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
    [LibraryImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)] private static partial bool GetLastInputInfo(ref LASTINPUTINFO plii);
    [LibraryImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)] public static partial bool LockWorkStation();

    public static (string exe, string? label)? Current()
    {
        var h = GetForegroundWindow();
        if (h == IntPtr.Zero) return null;
        GetWindowThreadProcessId(h, out var pid);
        try
        {
            using var p = Process.GetProcessById((int)pid);
            string? label = null;
            try { label = p.MainModule?.FileVersionInfo.FileDescription; } catch { }
            return (p.ProcessName.ToLowerInvariant() + ".exe", string.IsNullOrWhiteSpace(label) ? null : label);
        }
        catch { return null; }
    }

    public static TimeSpan Idle()
    {
        var i = new LASTINPUTINFO { cbSize = (uint)Marshal.SizeOf<LASTINPUTINFO>() };
        return GetLastInputInfo(ref i) ? TimeSpan.FromMilliseconds(unchecked((uint)Environment.TickCount - i.dwTime)) : TimeSpan.Zero;
    }
}
