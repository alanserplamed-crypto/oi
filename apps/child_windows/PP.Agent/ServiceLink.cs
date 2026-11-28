using System.IO.Pipes;
using System.Text.Json;
using PP.Core;

namespace PP.Agent;

/// <summary>Connection to the SYSTEM service over the named pipe; reconnects forever.</summary>
public sealed class ServiceLink
{
    public event Action<IpcMessage>? Received;
    public bool Connected { get; private set; }
    private StreamWriter? _writer;

    public void Start() => Task.Run(Loop);

    private async Task Loop()
    {
        while (true)
        {
            try
            {
                using var pipe = new NamedPipeClientStream(".", Ipc.PipeName, PipeDirection.InOut, PipeOptions.Asynchronous);
                await pipe.ConnectAsync(5000);
                using var reader = new StreamReader(pipe);
                _writer = new StreamWriter(pipe) { AutoFlush = true };
                Connected = true;
                Send(new IpcMessage { Type = "get_state" });
                while (await reader.ReadLineAsync() is { } line)
                {
                    var m = JsonSerializer.Deserialize<IpcMessage>(line, Json.Options);
                    if (m is not null) Received?.Invoke(m);
                }
            }
            catch { }
            Connected = false;
            _writer = null;
            Received?.Invoke(new IpcMessage { Type = "disconnected" });
            await Task.Delay(3000);
        }
    }

    public void Send(IpcMessage m)
    {
        var w = _writer;
        if (w is null) return;
        try { lock (w) w.WriteLine(JsonSerializer.Serialize(m, Json.Options)); } catch { }
    }
}
