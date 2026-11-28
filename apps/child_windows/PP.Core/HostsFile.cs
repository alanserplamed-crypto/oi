namespace PP.Core;

/// <summary>Pure manipulation of the managed block inside the Windows hosts file (user entries are preserved).</summary>
public static class HostsFile
{
    public const string Begin = "# BEGIN parental-platform (managed, do not edit)";
    public const string End = "# END parental-platform";

    public static string Strip(string hosts)
    {
        var start = hosts.IndexOf(Begin, StringComparison.Ordinal);
        if (start < 0) return hosts;
        var end = hosts.IndexOf(End, start, StringComparison.Ordinal);
        return end < 0 ? hosts[..start] : hosts[..start] + hosts[(end + End.Length)..].TrimStart('\r', '\n');
    }

    /// <summary>Returns the new hosts content with exactly one managed block (or none if there are no entries).</summary>
    public static string Render(string current, IEnumerable<string> entries, string nl = "\r\n")
    {
        var lines = entries.Where(e => !string.IsNullOrWhiteSpace(e) && !e.Contains('\n') && !e.Contains('\r')).ToList();
        var baseText = Strip(current).TrimEnd();
        if (lines.Count == 0) return baseText + nl;
        return baseText + nl + Begin + nl + string.Join(nl, lines) + nl + End + nl;
    }

    /// <summary>Blocked domain → sink entries for the domain and its www. variant. Rejects anything that isn't a hostname.</summary>
    public static IEnumerable<string> BlockEntries(IEnumerable<string> domains)
    {
        foreach (var raw in domains)
        {
            var d = raw.Trim().ToLowerInvariant();
            if (d.Length is 0 or > 253 || !d.All(c => char.IsAsciiLetterOrDigit(c) || c is '.' or '-')) continue;
            yield return $"0.0.0.0 {d}";
            if (!d.StartsWith("www.")) yield return $"0.0.0.0 www.{d}";
        }
    }
}
