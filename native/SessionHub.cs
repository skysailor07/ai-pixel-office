using System.ComponentModel;
using System.IO;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Data;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Threading;

namespace PixelOffice;

/// <summary>One conversation in any AI tool, as shown in the session list.</summary>
public sealed class SessionView(SessionInfo info) : INotifyPropertyChanged
{
    public event PropertyChangedEventHandler? PropertyChanged;
    public SessionInfo Info { get; private set; } = info;
    public string Key => Info.Tool + ":" + Info.Id;
    public string Title => Info.Title;
    public string AppName => Info.Tool switch { "antigravity" => "Antigravity", "claude" => "Claude", "codex" => "Codex", _ => "opencode" } + (Info.Where == "terminal" ? "（終端機）" : "");
    public Brush AppColor => PixelArt.Palette[Info.Tool switch { "antigravity" => 'B', "claude" => 'O', "codex" => 'G', _ => 'W' }];
    public string Folder => Path.GetFileName(Info.Cwd.TrimEnd('\\'));
    public string Group => Info.Status == "idle" ? "最近 24 小時" : "執行中";
    public string StatusText => Info.Status switch { "running" => "執行中", "waiting" => "等你回覆", _ => Ago };
    public Brush StatusColor => PixelArt.Palette[Info.Status switch { "running" => 'G', "waiting" => 'Y', _ => 'L' }];
    public string Details => string.Join(" · ", new[] { AppName, Info.Cwd, "最後活動 " + Ago }.Where(s => s != ""));
    string Ago
    {
        get
        {
            var ago = DateTimeOffset.UtcNow - DateTimeOffset.FromUnixTimeMilliseconds((long)Info.Updated);
            return ago.TotalMinutes < 1 ? "剛剛" : ago.TotalHours < 1 ? $"{(int)ago.TotalMinutes} 分鐘前" : $"{(int)ago.TotalHours} 小時前";
        }
    }

    public void Update(SessionInfo value) { Info = value; PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(null)); }
}

public sealed class SessionLine(SessionMessage message)
{
    public string Text => message.Role == "tool" ? "使用工具：" + message.Text : message.Text;
    public string Name => message.Role == "user" ? "你" : "AI";
    public string Time => message.Time <= 0 ? "" : DateTimeOffset.FromUnixTimeMilliseconds((long)message.Time).ToLocalTime().ToString("MM/dd HH:mm");
    public bool IsMine => message.Role == "user";
    public Visibility BubbleVisibility => message.Role == "tool" ? Visibility.Collapsed : Visibility.Visible;
    public Visibility ToolVisibility => message.Role == "tool" ? Visibility.Visible : Visibility.Collapsed;
}

public partial class MainWindow
{
    [DllImport("user32.dll")] static extern bool AllowSetForegroundWindow(int processId);

    readonly DispatcherTimer sessionTimer = new();
    List<SessionInfo> sessions = [];
    List<SessionView> sessionViews = [];
    SessionView? shownSession;
    string sessionTool = "", linesShown = "";
    bool loadingSessions, sessionsAtBottom = true;

    void StartSessionHub()
    {
        foreach (var (tool, name) in new[] { ("", "全部"), ("antigravity", "Antigravity"), ("claude", "Claude"), ("codex", "Codex"), ("opencode", "opencode") })
        {
            var pick = new RadioButton { GroupName = "SessionTool", Content = name, FontSize = 12.5, Padding = new Thickness(7, 3, 7, 3), IsChecked = tool == "" };
            pick.Checked += (_, _) => { sessionTool = tool; ShowSessions(); };
            SessionFilter.Children.Add(pick);
        }
        sessionTimer.Interval = TimeSpan.FromSeconds(1);
        sessionTimer.Tick += async (_, _) => await RefreshSessionsAsync();
        sessionTimer.Start();
        Closed += (_, _) => sessionTimer.Stop();
    }

    bool HubOpen => SessionHub.Visibility == Visibility.Visible;

    async Task RefreshSessionsAsync()
    {
        if (loadingSessions) return;
        loadingSessions = true;
        // The count on the button may lag a little; an open list should feel live.
        sessionTimer.Interval = TimeSpan.FromSeconds(HubOpen ? 3 : 15);
        try
        {
            var result = await client.GetSessionsAsync();
            sessions = result.Sessions;
            SessionEmpty.Text = "最近 24 小時沒有對話";
            var running = sessions.Count(s => s.Status != "idle");
            SessionCount.Text = running == 0 ? "" : $"{running} 個執行中";
            SessionError.Text = string.Join("\n", result.Errors);
            if (!HubOpen) return;
            ShowSessions();
            await LoadLinesAsync();
        }
        catch (Exception e) when (e is HttpRequestException or TaskCanceledException)
        {
            SessionCount.Text = "";
            if (sessions.Count == 0) SessionEmpty.Text = "";
            SessionError.Text = e is HttpRequestException { StatusCode: System.Net.HttpStatusCode.NotFound } ? "伺服器是舊版，重新啟動後才能看到 session。" : "讀不到 session，請確認伺服器有在執行。";
        }
        finally { loadingSessions = false; }
    }

    void ShowSessions()
    {
        var wanted = sessions.Where(s => sessionTool == "" || s.Tool == sessionTool).ToList();
        SessionEmpty.Visibility = wanted.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
        // Rebuild only when the order changes, so reading and clicking are not disturbed by every refresh.
        if (wanted.Select(s => (s.Tool, s.Id, s.Status == "idle")).SequenceEqual(sessionViews.Select(v => (v.Info.Tool, v.Info.Id, v.Info.Status == "idle"))))
        {
            for (var i = 0; i < wanted.Count; i++) sessionViews[i].Update(wanted[i]);
        }
        else
        {
            var scroll = FindScroll(SessionList);
            var offset = scroll?.VerticalOffset ?? 0;
            sessionViews = [.. wanted.Select(s => new SessionView(s))];
            var view = new ListCollectionView(sessionViews);
            view.GroupDescriptions.Add(new PropertyGroupDescription(nameof(SessionView.Group)));
            updating = true;
            SessionList.ItemsSource = view;
            SessionList.SelectedItem = sessionViews.FirstOrDefault(v => v.Key == shownSession?.Key);
            updating = false;
            scroll?.ScrollToVerticalOffset(offset);
        }
        if (sessionViews.FirstOrDefault(v => v.Key == shownSession?.Key) is { } current) shownSession = current;
        ShowSessionHeader();
    }

    static ScrollViewer? FindScroll(DependencyObject root)
    {
        for (var i = 0; i < VisualTreeHelper.GetChildrenCount(root); i++)
        {
            var child = VisualTreeHelper.GetChild(root, i);
            if ((child as ScrollViewer ?? FindScroll(child)) is { } found) return found;
        }
        return null;
    }

    void ShowSessionHeader()
    {
        SessionTitle.Text = shownSession?.Title ?? "選一個對話";
        SessionDetails.Text = shownSession?.Details ?? "按一下看內容，按兩下直接開到那個 App";
        SessionOpen.Visibility = shownSession == null ? Visibility.Collapsed : Visibility.Visible;
        SessionOpenText.Text = "開啟 " + shownSession?.AppName;
    }

    async Task LoadLinesAsync()
    {
        if (shownSession is not { } target) return;
        List<SessionMessage> lines;
        try { lines = await client.GetSessionMessagesAsync(target.Info.Tool, target.Info.Id); }
        catch (Exception e) when (e is HttpRequestException or TaskCanceledException) { SessionError.Text = "讀不到這個對話的內容。"; return; }
        if (shownSession?.Key != target.Key) return; // another one was picked meanwhile
        var key = $"{target.Key}|{lines.Count}|{lines.LastOrDefault()?.Time}|{lines.LastOrDefault()?.Text}";
        if (key == linesShown) return;
        linesShown = key;
        SessionLines.ItemsSource = lines.Select(l => new SessionLine(l)).ToList();
        SessionNoLines.Visibility = lines.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
        if (sessionsAtBottom) _ = Dispatcher.BeginInvoke(SessionScroll.ScrollToEnd, DispatcherPriority.Loaded);
    }

    async void SessionHubClick(object sender, RoutedEventArgs e)
    {
        SessionHub.Visibility = Visibility.Visible;
        ShowSessions();
        SessionClose.Focus();
        await RefreshSessionsAsync();
        sessionTimer.Interval = TimeSpan.FromSeconds(3);
    }

    void CloseSessionHub() { SessionHub.Visibility = Visibility.Collapsed; Map.Focus(); }
    void SessionCloseClick(object sender, RoutedEventArgs e) => CloseSessionHub();

    async void SessionHubKeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Escape) { e.Handled = true; CloseSessionHub(); }
        else if (e.Key == Key.Enter && e.OriginalSource is ListBoxItem) { e.Handled = true; await OpenSessionAsync(); }
    }

    async void SessionSelected(object sender, SelectionChangedEventArgs e)
    {
        if (updating || SessionList.SelectedItem is not SessionView picked || picked.Key == shownSession?.Key) return;
        shownSession = picked;
        sessionsAtBottom = true;
        SessionLines.ItemsSource = null;
        SessionNoLines.Visibility = Visibility.Collapsed;
        ShowSessionHeader();
        await LoadLinesAsync();
    }

    void SessionScrolled(object sender, ScrollChangedEventArgs e)
    {
        if (e.ExtentHeightChange != 0 || e.ViewportHeightChange != 0) { if (sessionsAtBottom) SessionScroll.ScrollToEnd(); }
        else sessionsAtBottom = SessionScroll.VerticalOffset >= SessionScroll.ScrollableHeight - 24;
    }

    async void SessionDoubleClick(object sender, MouseButtonEventArgs e)
    {
        if (ItemsControl.ContainerFromElement(SessionList, (DependencyObject)e.OriginalSource) is ListBoxItem) await OpenSessionAsync();
    }

    async void SessionOpenClick(object sender, RoutedEventArgs e) => await OpenSessionAsync();

    async Task OpenSessionAsync()
    {
        if (shownSession is not { } target || !SessionOpen.IsEnabled) return;
        SessionOpen.IsEnabled = false;
        SessionOpenText.Text = "開啟中…";
        SessionOpenError.Text = "";
        try
        {
            AllowSetForegroundWindow(-1); // Windows only lets the app in front hand the screen to another one
            SessionOpenError.Text = await client.OpenSessionAsync(target.Info.Tool, target.Info.Id) ?? "";
        }
        catch (Exception e) when (e is HttpRequestException or TaskCanceledException) { SessionOpenError.Text = "沒有開成，請確認伺服器有在執行。"; }
        finally
        {
            SessionOpen.IsEnabled = true;
            ShowSessionHeader();
        }
    }
}
