namespace PP.Agent;

/// <summary>Pairing dialog with explicit consent (only offered while the computer is not paired).</summary>
public sealed class PairForm : Form
{
    private readonly TextBox _server = new() { Width = 380, Text = "https://" };
    private readonly TextBox _code = new() { Width = 200, CharacterCasing = CharacterCasing.Upper };
    private readonly CheckBox _consent = new() { Text = "Entendi e concordo com a supervisão deste computador", AutoSize = true };
    public string Server => _server.Text.Trim();
    public string Code => _code.Text.Trim();

    public PairForm()
    {
        Text = "Vincular computador — parental-platform";
        AutoSize = true; AutoSizeMode = AutoSizeMode.GrowAndShrink; StartPosition = FormStartPosition.CenterScreen; Padding = new Padding(16);
        var f = new FlowLayoutPanel { FlowDirection = FlowDirection.TopDown, AutoSize = true, Dock = DockStyle.Fill };
        f.Controls.Add(new Label { Text = "Servidor", AutoSize = true }); f.Controls.Add(_server);
        f.Controls.Add(new Label { Text = "Código de vinculação (gerado no app dos responsáveis)", AutoSize = true }); f.Controls.Add(_code);
        f.Controls.Add(new Label { AutoSize = true, MaximumSize = new Size(420, 0), Text =
            "Ao vincular, os responsáveis passam a ver o tempo de uso por programa e o status deste computador e podem bloquear programas, " +
            "sites e definir horários. Um ícone na área de notificação mostra sempre que a supervisão está ativa. " +
            "Não são coletados conteúdo de telas, mensagens, senhas, teclas digitadas, câmera ou microfone." });
        f.Controls.Add(_consent);
        var ok = new Button { Text = "Vincular", AutoSize = true };
        ok.Click += (_, _) =>
        {
            if (!_consent.Checked) { MessageBox.Show("Confirme o consentimento."); return; }
            if (Code.Length < 6) { MessageBox.Show("Informe o código."); return; }
            DialogResult = DialogResult.OK;
        };
        f.Controls.Add(ok);
        Controls.Add(f);
        AcceptButton = ok;
    }
}
