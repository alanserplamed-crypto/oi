namespace PP.Agent;

/// <summary>Full-screen, top-most block screen. Cannot be closed by the user while the block is active.</summary>
public sealed class BlockForm : Form
{
    private readonly Label _msg;
    private bool _allowClose;
    public bool Global { get; }

    public BlockForm(string message, bool global, bool canRequestTime, Action<int> requestTime)
    {
        Global = global;
        FormBorderStyle = FormBorderStyle.None;
        WindowState = FormWindowState.Maximized;
        TopMost = true; ShowInTaskbar = false;
        BackColor = Color.FromArgb(30, 30, 46); ForeColor = Color.White;
        var panel = new FlowLayoutPanel { FlowDirection = FlowDirection.TopDown, AutoSize = true, Anchor = AnchorStyles.None, WrapContents = false };
        panel.Controls.Add(new Label { Text = "⏸  Pausa", Font = new Font("Segoe UI", 36, FontStyle.Bold), AutoSize = true });
        _msg = new Label { Text = message, Font = new Font("Segoe UI", 18), AutoSize = true, MaximumSize = new Size(900, 0) };
        panel.Controls.Add(_msg);
        if (canRequestTime)
            foreach (var min in new[] { 15, 30 })
            {
                var b = new Button { Text = $"Pedir mais {min} minutos", AutoSize = true, Font = new Font("Segoe UI", 14), ForeColor = Color.Black, BackColor = Color.White };
                b.Click += (_, _) => { requestTime(min); b.Enabled = false; b.Text = "Pedido enviado"; };
                panel.Controls.Add(b);
            }
        var table = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 1 };
        table.Controls.Add(panel);
        Controls.Add(table);
        var keepOnTop = new System.Windows.Forms.Timer { Interval = 1000 };
        keepOnTop.Tick += (_, _) => { if (!_allowClose) { TopMost = true; Activate(); } };
        keepOnTop.Start();
        FormClosing += (_, e) => { if (!_allowClose && e.CloseReason == CloseReason.UserClosing) e.Cancel = true; };
    }

    public void Update(string message) => _msg.Text = message;
    public void ForceClose() { _allowClose = true; Close(); }
}
