using System.Drawing;
using PP.Core;

namespace PP.Agent;

/// <summary>Always-visible supervision indicator in the notification area + enforcement UI.</summary>
public sealed class TrayContext : ApplicationContext
{
    private readonly NotifyIcon _icon;
    private readonly ServiceLink _link = new();
    private readonly SynchronizationContext _ui;
    private readonly System.Windows.Forms.Timer _timer = new() { Interval = 5000 };
    private StateInfo? _state;
    private BlockForm? _block;
    private DateTime _lastTick = DateTime.UtcNow;
    private readonly ToolStripMenuItem _status = new("Conectando ao serviço…") { Enabled = false };
    private readonly ToolStripMenuItem _pair = new("Vincular este computador…");

    public TrayContext()
    {
        _ui = SynchronizationContext.Current ?? new WindowsFormsSynchronizationContext();
        var menu = new ContextMenuStrip();
        menu.Items.Add(_status);
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("Pedir mais 30 minutos", null, (_, _) => _link.Send(new IpcMessage { Type = "time_request", Minutes = 30 }));
        menu.Items.Add("SOS — pedir ajuda", null, (_, _) => _link.Send(new IpcMessage { Type = "sos" }));
        menu.Items.Add(_pair);
        menu.Items.Add("Sobre a supervisão", null, (_, _) => MessageBox.Show(About, "parental-platform"));
        _pair.Click += (_, _) => Pair();
        _icon = new NotifyIcon { Icon = SystemIcons.Shield, Visible = true, Text = "Computador supervisionado", ContextMenuStrip = menu };
        _icon.DoubleClick += (_, _) => MessageBox.Show(StatusText(), "parental-platform");
        _link.Received += m => _ui.Post(_ => OnMessage(m), null);
        _link.Start();
        _timer.Tick += (_, _) => Tick();
        _timer.Start();
    }

    private const string About =
        "Este computador é supervisionado pelos responsáveis da família.\n\n" +
        "Coletado: tempo de uso por programa e status do computador.\n" +
        "Aplicado: bloqueios de programas e sites, horários e limites definidos pelos responsáveis.\n" +
        "NÃO coletado: conteúdo de telas, mensagens, senhas, teclas digitadas, câmera ou microfone.";

    /// <summary>Counts foreground time (only when the user is active) and reports it to the service.</summary>
    private void Tick()
    {
        var now = DateTime.UtcNow;
        var elapsed = (long)Math.Clamp((now - _lastTick).TotalSeconds, 0, 60);
        _lastTick = now;
        if (Foreground.Idle() > TimeSpan.FromMinutes(5)) return;
        var fg = Foreground.Current();
        if (fg is null || elapsed == 0) return;
        _link.Send(new IpcMessage { Type = "usage", App = fg.Value.exe, AppLabel = fg.Value.label, Seconds = elapsed });
    }

    private void OnMessage(IpcMessage m)
    {
        switch (m.Type)
        {
            case "state":
                _state = m.State;
                _status.Text = StatusText().Split('\n')[0];
                _icon.Text = Truncate(StatusText().Replace('\n', ' '), 120);
                _pair.Visible = _state?.Paired != true;
                if (_state?.Locked != true && _block?.Global == true && _state?.ActiveSchedule is null && _state?.RemainingMinutes is not 0) CloseBlock();
                break;
            case "block":
                var global = m.App is null;
                if (global) ShowBlock(m.Reason, m.Text, null, true);
                else _icon.ShowBalloonTip(5000, "Programa bloqueado", Describe(m.Reason, m.Text, m.App), ToolTipIcon.Warning);
                break;
            case "unblock": CloseBlock(); break;
            case "message": _icon.ShowBalloonTip(10000, "Mensagem dos responsáveis", m.Text ?? "", ToolTipIcon.Info); break;
            case "notice": _icon.ShowBalloonTip(5000, "parental-platform", m.Text ?? "", ToolTipIcon.Info); break;
            case "disconnected": _status.Text = "Serviço de supervisão indisponível"; break;
        }
    }

    private void ShowBlock(string? reason, string? detail, string? app, bool global)
    {
        if (_block is { IsDisposed: false }) { _block.Update(Describe(reason, detail, app)); return; }
        _block = new BlockForm(Describe(reason, detail, app), global, reason is "DailyLimit" or "AppLimit",
            minutes => _link.Send(new IpcMessage { Type = "time_request", Minutes = minutes }));
        _block.Show();
    }

    private void CloseBlock() { if (_block is { IsDisposed: false }) _block.ForceClose(); _block = null; }

    private static string Describe(string? reason, string? detail, string? app) => reason switch
    {
        "Locked" => "O computador foi pausado pelos responsáveis.",
        "Schedule" => $"Agora é horário de {detail ?? "pausa"}.",
        "DailyLimit" => "O tempo de uso de hoje terminou.",
        "AppLimit" => $"O limite diário de {app} terminou.",
        "AppBlocked" => $"{app} foi bloqueado pelos responsáveis.",
        _ => "Uso não permitido agora.",
    };

    private string StatusText()
    {
        var s = _state;
        if (s is null) return "Conectando ao serviço de supervisão…";
        if (!s.Paired) return "Não vinculado — clique com o botão direito em \"Vincular\"";
        return $"Supervisionado ({s.ChildName}) · {(s.Online ? "online" : "offline")}\n" +
               $"Uso hoje: {s.UsedMinutesToday} min" + (s.RemainingMinutes is long r ? $" · restam {r} min" : "") +
               (s.ActiveSchedule is not null ? $"\nHorário ativo: {s.ActiveSchedule}" : "") + (s.Locked ? "\nPAUSADO pelos responsáveis" : "");
    }

    private void Pair()
    {
        using var f = new PairForm();
        if (f.ShowDialog() == DialogResult.OK) _link.Send(new IpcMessage { Type = "pair", Server = f.Server, Code = f.Code });
    }

    private static string Truncate(string s, int n) => s.Length <= n ? s : s[..n];
}
