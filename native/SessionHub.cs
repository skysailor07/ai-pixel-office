using System.Collections.ObjectModel;
using System.ComponentModel;
using System.IO;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Data;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Imaging;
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
    public string Group => GroupOf(Info);
    public static string GroupOf(SessionInfo s) => s.Status switch { "idle" => "最近 24 小時", "standby" => "背景待命", _ => "執行中" };
    public string StatusText => Info.Status switch { "running" => "執行中", "waiting" => "等你回覆", "standby" => "背景待命", _ => Ago };
    public Brush StatusColor => PixelArt.Palette[Info.Status switch { "running" => 'G', "waiting" => 'Y', "standby" => 'B', _ => 'L' }];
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

/// <summary>A picture inside a conversation. The small version is loaded once and kept.</summary>
public sealed class SessionPicture(string tool, string id, string key, string name) : INotifyPropertyChanged
{
    public event PropertyChangedEventHandler? PropertyChanged;
    public string Tool => tool;
    public string Id => id;
    public string Key => key;
    public string Name => name;
    public BitmapSource? Picture { get; private set; }
    public string Note { get; private set; } = "讀取圖片中…";
    public Visibility PictureVisibility => Picture == null ? Visibility.Collapsed : Visibility.Visible;
    public Visibility NoteVisibility => Picture == null ? Visibility.Visible : Visibility.Collapsed;
    public void Show(BitmapSource? picture)
    {
        Picture = picture;
        if (picture == null) Note = "圖片無法顯示，原檔可能已經不在";
        PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(null));
    }
}

public sealed class SessionLine(SessionMessage message, List<SessionPicture> pictures)
{
    public List<SessionPicture> Pictures => pictures;
    public Visibility TextVisibility => message.Text == "" ? Visibility.Collapsed : Visibility.Visible;
    public string Text => message.Role != "tool" ? message.Text : message.Text == "" ? "工具的圖片" : "使用工具：" + message.Text;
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
    string? moveSure; // the conversation whose move was asked for once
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

    /// <summary>Unsent words and pictures of one conversation, the number of the attempt, and how the last one went.</summary>
    sealed class SessionDraft { public string Text = "", RequestId = "", Told = "", Error = ""; public bool Sending; public readonly ObservableCollection<Attachment> Files = []; }
    readonly Dictionary<string, SessionDraft> sessionDrafts = [];
    bool fillingSessionText;

    SessionDraft DraftOf(string key) => sessionDrafts.TryGetValue(key, out var draft) ? draft : sessionDrafts[key] = new();

    const int MaxSessionPictures = 6;
    static readonly string[] SendableTypes = [".png", ".jpg", ".jpeg", ".gif", ".webp"];

    bool SessionTakesPictures => shownSession is { Info.Send: { Images: true } } target && !DraftOf(target.Key).Sending;

    /// <summary>Adds pictures to the unsent message of one conversation, which may no longer be the one on screen.</summary>
    void AttachToSession(string key, IEnumerable<string> paths)
    {
        var draft = DraftOf(key);
        if (draft.Sending) return;
        var problem = "";
        foreach (var path in paths)
        {
            if (draft.Files.Any(f => f.Path.Equals(path, StringComparison.OrdinalIgnoreCase))) continue;
            if (Attachment.From(path) is not { IsFolder: false } file || !SendableTypes.Contains(Path.GetExtension(path).ToLowerInvariant())) problem = "這裡只能附 PNG、JPEG、GIF、WebP 圖片。";
            else if (new FileInfo(path).Length > 20 * 1024 * 1024) problem = $"「{file.Name}」超過 20 MB，沒有加入。";
            else if (draft.Files.Count >= MaxSessionPictures) problem = $"一次最多 {MaxSessionPictures} 張圖片。";
            else
            {
                draft.Files.Add(file);
                draft.RequestId = draft.Told = ""; // other pictures make another message
            }
        }
        draft.Error = problem;
        ShowSessionComposer();
        if (shownSession?.Key == key) SessionText.Focus();
    }

    async void SessionAttachClick(object sender, RoutedEventArgs e)
    {
        if (!SessionTakesPictures) return;
        var key = shownSession!.Key;
        await OpenPickerAsync(false, "選擇要傳的圖片", "", paths => AttachToSession(key, paths));
    }

    void SessionRemovePictureClick(object sender, RoutedEventArgs e)
    {
        if (shownSession is not { } target || DraftOf(target.Key) is not { Sending: false } draft) return;
        draft.Files.Remove((Attachment)((FrameworkElement)sender).DataContext);
        draft.RequestId = draft.Told = draft.Error = "";
        ShowSessionComposer();
    }

    readonly Dictionary<string, SessionPicture> sessionPictures = [];
    readonly SemaphoreSlim pictureTurns = new(4);

    SessionPicture PictureOf(SessionInfo info, string key, int number)
    {
        var name = $"{info.Tool}:{info.Id}:{key}";
        if (sessionPictures.TryGetValue(name, out var known)) return known;
        if (sessionPictures.Count > 400) sessionPictures.Clear();
        var picture = sessionPictures[name] = new(info.Tool, info.Id, key, $"圖片 {number}");
        _ = LoadPictureAsync(picture);
        return picture;
    }

    async Task<BitmapSource?> FetchPictureAsync(SessionPicture picture, int maxWidth)
    {
        try
        {
            var bytes = await client.GetSessionImageAsync(picture.Tool, picture.Id, picture.Key);
            return await Task.Run(() => Attachment.Decode(bytes, maxWidth));
        }
        catch (Exception e) when (e is HttpRequestException or TaskCanceledException) { return null; }
    }

    async Task LoadPictureAsync(SessionPicture picture)
    {
        await pictureTurns.WaitAsync();
        try { picture.Show(await FetchPictureAsync(picture, 560)); }
        finally { pictureTurns.Release(); }
    }

    async void SessionPictureClick(object sender, RoutedEventArgs e)
    {
        var item = (SessionPicture)((FrameworkElement)sender).DataContext;
        var picture = await FetchPictureAsync(item, 3840) ?? item.Picture;
        if (picture == null || !HubOpen) return;
        ViewerReveal.Visibility = Visibility.Collapsed;
        ShowViewer(picture, item.Name);
    }

    void ShowSessionComposer()
    {
        SessionPictures.ItemsSource = shownSession == null ? null : DraftOf(shownSession.Key).Files;
        if (shownSession is not { } target)
        {
            SessionComposer.Visibility = Visibility.Collapsed;
            SessionNote.Text = SessionSendError.Text = "";
            return;
        }
        var draft = DraftOf(target.Key);
        var rule = target.Info.Send;
        var blocked = !string.IsNullOrEmpty(rule?.Blocked);
        if (SessionText.Text != draft.Text)
        {
            fillingSessionText = true;
            SessionText.Text = draft.Text;
            SessionText.CaretIndex = draft.Text.Length;
            fillingSessionText = false;
        }
        // An older server has no rule and cannot send. Never hide words that are being written.
        SessionComposer.Visibility = rule == null || (blocked && !draft.Sending && draft.Text == "" && draft.Files.Count == 0 && !SessionText.IsKeyboardFocused) ? Visibility.Collapsed : Visibility.Visible;
        SessionText.IsReadOnly = draft.Sending;
        SessionPictures.IsEnabled = !draft.Sending;
        SessionAttach.Visibility = rule?.Images == true ? Visibility.Visible : Visibility.Collapsed;
        SessionAttach.IsEnabled = !draft.Sending;
        SessionSend.IsEnabled = !draft.Sending && !blocked && (draft.Text.Trim() != "" || draft.Files.Count > 0);
        SessionNote.Text = draft.Sending ? "傳送中…" : draft.Told != "" ? draft.Told : (blocked ? rule!.Blocked : rule?.Hint) ?? "";
        SessionNote.Foreground = draft.Sending ? PixelArt.Palette['Y'] : draft.Told != "" ? PixelArt.Palette['G'] : (Brush)FindResource("Muted");
        SessionSendError.Text = draft.Error;
    }

    void SessionTextChanged(object sender, TextChangedEventArgs e)
    {
        if (fillingSessionText || shownSession is not { } target) return;
        var draft = DraftOf(target.Key);
        draft.Text = SessionText.Text;
        draft.RequestId = draft.Told = ""; // changed words are a new message
        ShowSessionComposer();
    }

    async void SessionTextKeyDown(object sender, KeyEventArgs e)
    {
        // While an IME is composing, the key arrives as ImeProcessed, so Enter still picks characters.
        if (e.Key != Key.Enter || Keyboard.Modifiers.HasFlag(ModifierKeys.Shift)) return;
        e.Handled = true;
        await SendToSessionAsync();
    }

    async void SessionSendClick(object sender, RoutedEventArgs e) => await SendToSessionAsync();

    async Task SendToSessionAsync()
    {
        if (shownSession is not { } target || !SessionSend.IsEnabled) return;
        var draft = DraftOf(target.Key);
        // The same number again means the same message, so trying once more after a lost answer cannot send it twice.
        if (draft.RequestId == "") draft.RequestId = Guid.NewGuid().ToString("N");
        draft.Sending = true;
        draft.Told = draft.Error = "";
        ShowSessionComposer();
        try
        {
            AllowSetForegroundWindow(-1); // some conversations are shown in their own app to send
            var result = await client.SendToSessionAsync(target.Info.Tool, target.Info.Id, draft.Text, [.. draft.Files.Select(f => f.Path)], draft.RequestId);
            draft.RequestId = "";
            if (result.Ok) { draft.Text = ""; draft.Files.Clear(); draft.Told = result.Text; sessionsAtBottom |= shownSession?.Key == target.Key; }
            else draft.Error = result.Text + (result.Unsure ? "請先看對話裡有沒有這則，再決定要不要重傳。" : "");
        }
        catch (Exception e) when (e is HttpRequestException or TaskCanceledException or System.Text.Json.JsonException or KeyNotFoundException or InvalidOperationException)
        {
            draft.Error = "連不上伺服器，不確定有沒有送出。文字和圖片還在，再按一次會先確認結果，不會重複送出。";
        }
        finally { draft.Sending = false; }
        ShowSessionComposer();
        if (shownSession?.Key == target.Key) await LoadLinesAsync();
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
            var running = sessions.Count(s => SessionView.GroupOf(s) == "執行中");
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
        if (wanted.Select(s => (s.Tool, s.Id, SessionView.GroupOf(s))).SequenceEqual(sessionViews.Select(v => (v.Info.Tool, v.Info.Id, v.Group))))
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
        SessionMove.Visibility = shownSession?.Info.Move == true ? Visibility.Visible : Visibility.Collapsed;
        if (SessionMove.IsEnabled) SessionMoveText.Text = shownSession != null && moveSure == shownSession.Key ? "確定搬移" : "搬到桌面 App";
        ShowSessionComposer();
    }

    async Task LoadLinesAsync()
    {
        if (shownSession is not { } target) return;
        List<SessionMessage> lines;
        try { lines = await client.GetSessionMessagesAsync(target.Info.Tool, target.Info.Id); }
        catch (Exception e) when (e is HttpRequestException or TaskCanceledException) { SessionError.Text = "讀不到這個對話的內容。"; return; }
        if (shownSession?.Key != target.Key) return; // another one was picked meanwhile
        var key = $"{target.Key}|{lines.Count}|{lines.LastOrDefault()?.Time}|{lines.LastOrDefault()?.Text}|{lines.Sum(l => l.Images.Count)}";
        if (key == linesShown) return;
        linesShown = key;
        SessionLines.ItemsSource = lines.Select(l => new SessionLine(l, [.. l.Images.Select((key, i) => PictureOf(target.Info, key, i + 1))])).ToList();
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
        moveSure = null;
        sessionsAtBottom = true;
        SessionLines.ItemsSource = null;
        SessionNoLines.Visibility = Visibility.Collapsed;
        SessionOpenNote.Text = SessionOpenError.Text = "";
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

    // Asked twice: after the move, nothing can be sent to it from here any more.
    async void SessionMoveClick(object sender, RoutedEventArgs e)
    {
        if (shownSession is not { } target) return;
        SessionOpenError.Text = SessionOpenNote.Text = "";
        if (moveSure != target.Key)
        {
            moveSure = target.Key;
            SessionOpenNote.Text = "搬過去後，就不能再從這裡傳文字和圖片，要到 Claude App 輸入。確定的話再按一次。";
            ShowSessionHeader();
            return;
        }
        moveSure = null;
        SessionMove.IsEnabled = false;
        SessionMoveText.Text = "搬移中…";
        var (ok, text) = (false, "無法確認有沒有搬成，請確認伺服器有在執行。");
        try
        {
            AllowSetForegroundWindow(-1);
            (ok, text) = await client.MoveSessionAsync(target.Info.Tool, target.Info.Id);
        }
        catch (Exception problem) when (problem is HttpRequestException or TaskCanceledException) { }
        SessionMove.IsEnabled = true;
        ShowSessionHeader();
        if (shownSession?.Key == target.Key) (ok ? SessionOpenNote : SessionOpenError).Text = text;
    }

    async Task OpenSessionAsync()
    {
        if (shownSession is not { } target || !SessionOpen.IsEnabled) return;
        SessionOpen.IsEnabled = false;
        SessionOpenText.Text = "開啟中…";
        SessionOpenError.Text = SessionOpenNote.Text = "";
        try
        {
            AllowSetForegroundWindow(-1); // Windows only lets the app in front hand the screen to another one
            var (ok, text) = await client.OpenSessionAsync(target.Info.Tool, target.Info.Id);
            (ok ? SessionOpenNote : SessionOpenError).Text = text;
        }
        catch (Exception e) when (e is HttpRequestException or TaskCanceledException) { SessionOpenError.Text = "沒有開成，請確認伺服器有在執行。"; }
        finally
        {
            SessionOpen.IsEnabled = true;
            ShowSessionHeader();
        }
    }
}
