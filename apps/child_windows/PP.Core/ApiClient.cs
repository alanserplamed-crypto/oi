using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;

namespace PP.Core;

public sealed class ApiException(int status, string error) : Exception($"HTTP {status}: {error}")
{
    public int Status { get; } = status;
    public string Error { get; } = error;
}

public sealed class ApiClient
{
    private readonly HttpClient _http;
    public string Server { get; }

    public ApiClient(string server, string? deviceToken)
    {
        Server = server.TrimEnd('/');
        if (!Server.StartsWith("https://", StringComparison.OrdinalIgnoreCase) && !IsLocalDev(Server))
            throw new ArgumentException("Server must use https:// (http allowed only for localhost/LAN development)");
        _http = new HttpClient { BaseAddress = new Uri(Server + "/"), Timeout = TimeSpan.FromSeconds(30) };
        _http.DefaultRequestHeaders.UserAgent.ParseAdd("parental-platform-child-windows/0.1.0");
        if (deviceToken is not null) _http.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", deviceToken);
    }

    /// <summary>Plain http only for loopback and RFC1918 addresses (testing on a LAN).</summary>
    public static bool IsLocalDev(string server)
    {
        if (!Uri.TryCreate(server, UriKind.Absolute, out var u) || u.Scheme != "http") return false;
        if (u.IsLoopback) return true;
        return System.Net.IPAddress.TryParse(u.Host, out var ip) && ip.GetAddressBytes() is [var a, var b, ..] &&
               (a == 10 || (a == 172 && b >= 16 && b <= 31) || (a == 192 && b == 168));
    }

    public Task<JsonElement> GetAsync(string path, CancellationToken ct = default) => SendAsync(HttpMethod.Get, path, null, ct);
    public Task<JsonElement> PostAsync(string path, object body, CancellationToken ct = default) => SendAsync(HttpMethod.Post, path, body, ct);
    public Task<JsonElement> PutAsync(string path, object body, CancellationToken ct = default) => SendAsync(HttpMethod.Put, path, body, ct);

    private async Task<JsonElement> SendAsync(HttpMethod m, string path, object? body, CancellationToken ct)
    {
        using var req = new HttpRequestMessage(m, path.TrimStart('/'));
        if (body is not null) req.Content = JsonContent.Create(body, options: Json.Options);
        using var res = await _http.SendAsync(req, ct);
        var text = await res.Content.ReadAsStringAsync(ct);
        if (!res.IsSuccessStatusCode)
        {
            string err = text.Length > 100 ? text[..100] : text;
            try { err = JsonDocument.Parse(text).RootElement.GetProperty("error").GetString() ?? err; } catch { }
            throw new ApiException((int)res.StatusCode, err);
        }
        return string.IsNullOrWhiteSpace(text) ? default : JsonDocument.Parse(text).RootElement.Clone();
    }

    public Uri WebSocketUri => new(Server.Replace("https://", "wss://").Replace("http://", "ws://") + "/v1/ws");
}
