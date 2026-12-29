using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

class Office : Form {
    const string Url = "http://127.0.0.1:3456/";
    static readonly string Root = Directory.GetParent(Application.StartupPath).FullName;
    readonly WebView2 view = new WebView2 { Dock = DockStyle.Fill };
    readonly bool check;

    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr handle);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr handle, int mode);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr handle);
    [STAThread]
    static int Main(string[] args) {
        bool test = Array.IndexOf(args, "--check") >= 0;
        bool first;
        using (var guard = new Mutex(false, @"Local\PixelOffice3456", out first)) {
            if (!first) {
                if (test) return 2;
                foreach (var p in Process.GetProcessesByName("PixelOffice")) {
                    if (p.Id == Process.GetCurrentProcess().Id || p.MainWindowHandle == IntPtr.Zero) continue;
                    if (IsIconic(p.MainWindowHandle)) ShowWindow(p.MainWindowHandle, 9);
                    SetForegroundWindow(p.MainWindowHandle);
                    break;
                }
                return 0;
            }
            Application.EnableVisualStyles();
            Application.Run(new Office(test));
            return Environment.ExitCode;
        }
    }

    Office(bool test) {
        check = test;
        Text = "AI Pixel Office";
        StartPosition = FormStartPosition.CenterScreen;
        ClientSize = new Size(1400, 860);
        WindowState = FormWindowState.Maximized;
        BackColor = Color.FromArgb(17, 24, 39);
        Controls.Add(view);
        if (check) { Opacity = 0; ShowInTaskbar = false; Environment.ExitCode = 1; }
        Shown += Start;
    }

    static async Task<bool> Ready(HttpClient http) {
        string json;
        try { json = await http.GetStringAsync(Url + "api/health"); }
        catch (HttpRequestException e) {
            var socket = e.GetBaseException() as System.Net.Sockets.SocketException;
            if (socket != null && socket.SocketErrorCode == System.Net.Sockets.SocketError.ConnectionRefused) return false;
            throw;
        }
        var health = new JavaScriptSerializer().Deserialize<Health>(json);
        if (health == null || !health.ok || !String.Equals(health.projectRoot, Root, StringComparison.OrdinalIgnoreCase))
            throw new Exception("3456 連接埠由其他服務使用，請確認專案路徑。");
        return true;
    }
    public class Health { public bool ok { get; set; } public string projectRoot { get; set; } }

    static async Task Connect() {
        using (var http = new HttpClient(new HttpClientHandler { UseProxy = false })) {
            http.Timeout = TimeSpan.FromSeconds(4);
            if (await Ready(http)) return;
            var info = new ProcessStartInfo("node.exe", "src/server.mjs") {
                WorkingDirectory = Root, UseShellExecute = false, CreateNoWindow = true
            };
            info.EnvironmentVariables["HOST"] = "127.0.0.1";
            info.EnvironmentVariables["PORT"] = "3456";
            // The office stays available to MCP clients after the window closes.
            using (var node = Process.Start(info)) {
                for (int i = 0; i < 30; i++) {
                    await Task.Delay(300);
                    if (await Ready(http)) return;
                    if (node.HasExited) break;
                }
                throw new Exception("無法啟動辦公室，請在專案目錄執行 npm start 檢查錯誤。");
            }
        }
    }

    async void Start(object sender, EventArgs args) {
        try {
            Text = "AI Pixel Office — 正在連線";
            await Connect();
            if (IsDisposed) return;
            var folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "PixelOffice", "WebView2");
            var env = await CoreWebView2Environment.CreateAsync(null, folder);
            await view.EnsureCoreWebView2Async(env);
            var web = view.CoreWebView2;
            web.NavigationStarting += (s,e) => { e.Cancel = !e.Uri.StartsWith(Url, StringComparison.Ordinal); };
            web.NewWindowRequested += (s,e) => { e.Handled = true; };
            web.Navigate(Url);
            for (int i = 0; i < 60; i++) {
                await Task.Delay(250);
                if (IsDisposed) return;
                if (await web.ExecuteScriptAsync("typeof ws !== 'undefined' && ws?.readyState === WebSocket.OPEN && !!officeState") == "true") {
                    Text = "AI Pixel Office";
                    if (check) { Environment.ExitCode = 0; Close(); }
                    return;
                }
            }
            throw new Exception("聊天室未能建立即時連線，請檢查本機伺服器。");
        } catch (Exception error) {
            if (IsDisposed) return;
            if (!check) MessageBox.Show(this, error.Message, "AI Pixel Office");
            Close();
        }
    }
}
