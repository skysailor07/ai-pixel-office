using System.Collections.ObjectModel;
using System.ComponentModel;
using System.IO;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;

namespace PixelOffice;

public partial class MainWindow : Window
{
    const int MaxMessages = 400, MaxAttachments = 20;
    const string Lobby = "lobby";
    static readonly string[] AgentOrder = ["you", "gemini", "gpt", "claude"];
    static readonly string[] TaskFlow = ["todo", "in_progress", "review", "done"];
    static readonly FontFamily PixelFont = new(new Uri("pack://application:,,,/"), "./Fonts/#Cubic 11");
    static readonly FontFamily ModernFont = new("Segoe UI Variable Text, Noto Sans TC, Microsoft JhengHei UI");
    static readonly FontFamily MonoFont = new("Cascadia Mono, Noto Sans TC, Consolas");
    static readonly string[] FontModes = ["hybrid", "pixel", "modern"];
    string fontMode = "hybrid";

    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);

    readonly OfficeClient client;
    readonly CancellationTokenSource closing = new();
    readonly ObservableCollection<AgentView> agents = [];
    readonly ObservableCollection<MessageView> messages = [];
    readonly Dictionary<string, int> seen = [];
    readonly Dictionary<string, (string Text, List<Attachment> Files)> drafts = [];
    readonly ObservableCollection<Attachment> attachments = [];
    readonly DispatcherTimer typingTimer = new() { Interval = TimeSpan.FromSeconds(4) };

    string? roomId;
    RoomInfo room = new();
    List<RoomInfo> rooms = [];
    string assignee = "you";
    int lastMessageId;
    int? replyTo;
    bool atBottom = true, sending, updating, boardDirty;
    enum RoomDialog { Create, Rename, Delete }
    RoomDialog dialog;
    string dialogRoomId = ""; // the open room can change while the dialog is up
    string boardText = "";
    long boardVersion;
    DateTime typingSentAt;

    public MainWindow(OfficeClient client)
    {
        this.client = client;
        InitializeComponent();
        AgentList.ItemsSource = agents;
        MessageList.ItemsSource = messages;
        AttachmentList.ItemsSource = attachments;
        attachments.CollectionChanged += (_, _) => UpdateInputState();
        BuildMapControls();
        BuildSessionPicks();
        StartSessionHub();
        LoadFontMode();
        UpdateInputState();
        UpdateBoardState();
        AddTaskButton.IsEnabled = false;
        RenameRoomButton.Visibility = DeleteRoomButton.Visibility = Visibility.Collapsed;

        // The client raises these from awaits started on the UI thread, so they arrive on it.
        client.StateReceived += Apply;
        client.ConnectionChanged += async connected =>
        {
            ConnectionText.Text = connected ? "已連線" : "已斷線，重新連線中…";
            if (connected && roomId != null) await client.SendAsync(new { type = "room", roomId });
        };
        Map.Walk += async (x, y, facing) => await client.SendAsync(new { type = "move", x, y, facing, roomId });
        Map.Use += UseThing;
        typingTimer.Tick += async (_, _) => await StopTypingAsync();
        SourceInitialized += (_, _) =>
        {
            var dark = 1;
            DwmSetWindowAttribute(new WindowInteropHelper(this).Handle, 20, ref dark, sizeof(int));
        };
        Loaded += async (_, _) => { Map.Focus(); await ConnectAsync(); };
        Closed += (_, _) => closing.Cancel();
        var clock = new DispatcherTimer { Interval = TimeSpan.FromSeconds(20) };
        clock.Tick += (_, _) => { foreach (var agent in agents) agent.Refresh(); };
        clock.Start();
    }

    // The AIs that can be started from here, in the order shown.
    static readonly (string Tool, string Name)[] SessionTools = [("claude", "Claude"), ("gpt", "GPT"), ("gemini", "Gemini"), ("opencode", "opencode")];

    void BuildSessionPicks()
    {
        foreach (var (tool, name) in SessionTools)
        {
            SessionPicks.Children.Add(new CheckBox { Content = name, Tag = tool, IsChecked = tool != "opencode", Margin = new Thickness(0, 0, 16, 4) });
            var item = new MenuItem { Header = $"開新的 {name} session" };
            item.Click += async (_, _) => await StartSessionsAsync(room, [tool]);
            var menu = InviteButton.ContextMenu.Items;
            menu.Insert(menu.IndexOf(HelperLine) - 1, item);
            var helper = new MenuItem { Header = $"開 {name} 的分身（多一個幫手）", Tag = tool };
            helper.Click += async (_, _) => await StartSessionsAsync(room, [], [tool]);
            menu.Insert(menu.IndexOf(CopyInviteItem), helper);
        }
    }

    async Task StartSessionsAsync(RoomInfo target, string[] tools, string[]? helpers = null)
    {
        InviteButton.IsEnabled = false;
        InviteText.Text = "開啟中…";
        try
        {
            var failed = (await client.StartSessionsAsync(target.Id, tools, helpers)).Where(r => !r.Ok).ToList();
            if (failed.Count > 0) ShowBanner(string.Join("\n", failed.Select(r => $"{SessionTools.First(t => t.Tool == r.Tool).Name}：{r.Note}")));
        }
        catch (Exception e) when (e is HttpRequestException or TaskCanceledException)
        {
            ShowBanner("沒有開成 session。伺服器如果是舊版，請重新啟動後再試。");
        }
        finally
        {
            InviteButton.IsEnabled = true;
            InviteText.Text = "邀請 AI";
        }
    }

    /// <summary>"claude" for "claude-2"; any other id is its own kind.</summary>
    static string KindOf(string id) => Regex.Replace(id, "^([a-z]+)-[2-9]$", "$1");

    void InviteMenuClick(object sender, RoutedEventArgs e)
    {
        foreach (var item in InviteButton.ContextMenu.Items.OfType<MenuItem>().Where(i => i != CopyInviteItem)) item.IsEnabled = room.ProjectPath != "";
        NoFolderItem.Visibility = room.ProjectPath == "" ? Visibility.Visible : Visibility.Collapsed;
        NoFolderItem.IsEnabled = false;
        // Only an AI that is already here can get a helper.
        var helpers = InviteButton.ContextMenu.Items.OfType<MenuItem>().Where(i => i.Tag is string).ToList();
        foreach (var item in helpers) item.Visibility = agents.Any(a => a.Data.Here && KindOf(a.Id) == (string)item.Tag) ? Visibility.Visible : Visibility.Collapsed;
        HelperLine.Visibility = helpers.Any(i => i.Visibility == Visibility.Visible) ? Visibility.Visible : Visibility.Collapsed;
        InviteButton.ContextMenu.PlacementTarget = InviteButton;
        InviteButton.ContextMenu.Placement = System.Windows.Controls.Primitives.PlacementMode.Bottom;
        InviteButton.ContextMenu.IsOpen = true;
    }

    static StackPanel IconLabel(string glyph, string text) => new()
    {
        Orientation = Orientation.Horizontal,
        Children = { new PixelIcon { Glyph = glyph, Width = 18, Height = 18, Margin = new Thickness(0, 0, 6, 0) }, new TextBlock { Text = text, FontSize = 13 } },
    };

    void BuildMapControls()
    {
        foreach (var (zone, glyph, text) in new[] { ("meeting", "table", "會議桌"), ("whiteboard", "board", "白板"), ("desk_you", "coding", "座位"), ("lounge", "coffee", "茶水間") })
        {
            var button = new Button { Content = IconLabel(glyph, text), Padding = new Thickness(8, 3, 9, 3), Margin = new Thickness(0, 0, 6, 0), ToolTip = "走到" + text };
            System.Windows.Automation.AutomationProperties.SetName(button, "走到" + text);
            button.Click += async (_, _) => { Map.Focus(); await client.SendAsync(new { type = "move", zone, roomId }); };
            ZonePanel.Children.Add(button);
        }
        foreach (var status in new[] { "idle", "thinking", "coding", "discussing", "reviewing", "coffee" })
        {
            var text = status == "idle" ? "待命" : AgentView.Label(status);
            var pick = new RadioButton { GroupName = "Status", Tag = status, Content = new PixelIcon { Glyph = status, Width = 19, Height = 19 }, Padding = new Thickness(6, 4, 6, 4), ToolTip = "我的狀態：" + text };
            System.Windows.Automation.AutomationProperties.SetName(pick, "我的狀態：" + text);
            pick.Click += async (_, _) => { Map.Focus(); await client.SendAsync(new { type = "status", status, detail = text }); };
            StatusPanel.Children.Add(pick);
        }
    }

    async void UseThing(string thing)
    {
        if (thing == "board") BoardTab.IsChecked = true;
        await client.SendAsync(new { type = "move", zone = thing == "board" ? "whiteboard" : "lounge", roomId });
        if (thing == "coffee") await client.SendAsync(new { type = "status", status = "coffee", detail = "喝咖啡" });
    }

    // --- Connection ---
    async Task ConnectAsync()
    {
        Banner.Visibility = Visibility.Collapsed;
        ConnectionText.Text = "連線中…";
        try { await client.EnsureServerAsync(); }
        catch (Exception e)
        {
            ConnectionText.Text = "未連線";
            ShowBanner(e is Win32Exception ? "找不到 Node.js，無法啟動伺服器。" : e.Message, retry: true);
            return;
        }
        await client.ListenAsync(closing.Token);
    }

    void ShowBanner(string text, bool retry = false)
    {
        BannerText.Text = text;
        RetryButton.Visibility = retry ? Visibility.Visible : Visibility.Collapsed;
        CloseBannerButton.Visibility = retry ? Visibility.Collapsed : Visibility.Visible;
        Banner.Visibility = Visibility.Visible;
    }

    async Task SendOrWarnAsync(object action)
    {
        if (!await client.SendAsync(action)) ShowBanner("目前沒有連線，剛才的操作沒有生效。");
    }

    // --- State from the server ---
    void Apply(OfficeState state)
    {
        rooms = state.Rooms;
        if (roomId == null)
        {
            // First state: go back to the room the user was last in, and treat old messages as read.
            foreach (var item in rooms) seen[item.Id] = item.LastMessageId;
            var last = state.Agents.TryGetValue("you", out var me) && rooms.Any(r => r.Id == me.Room) ? me.Room : Lobby;
            roomId = state.Room.Id;
            if (last != roomId) { _ = OpenRoomAsync(last); return; }
        }
        else if (state.Room.Id != roomId)
        {
            if (rooms.Any(r => r.Id == roomId)) return; // still switching
            ResetRoomView(state.Room.Id); // our room was deleted
        }

        room = state.Room;
        seen[room.Id] = rooms.First(r => r.Id == room.Id).LastMessageId;
        RoomTitle.Text = room.Name;
        RoomPath.Text = room.ProjectPath;
        RoomPath.ToolTip = room.ProjectPath == "" ? null : room.ProjectPath;
        RenameRoomButton.Visibility = Visibility.Visible;
        DeleteRoomButton.Visibility = room.Id == Lobby ? Visibility.Collapsed : Visibility.Visible;
        ShowRooms();
        ApplyAgents(state);
        ApplyMessages(state);
        ApplyBoard(state.Whiteboard);
        TaskList.ItemsSource = state.Tasks.OrderBy(t => t.Status == "done").Select(t => new TaskView(t, agents.FirstOrDefault(a => a.Id == t.Assignee))).ToList();
        NoTasks.Visibility = state.Tasks.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
        Map.Update(state, room.Id);
    }

    string roomsShown = "";
    void ShowRooms()
    {
        var views = rooms.Select(r => (r, unread: r.Id != roomId && r.LastMessageId > seen.GetValueOrDefault(r.Id))).ToList();
        var key = roomId + "|" + string.Join("|", views.Select(v => $"{v.r.Id},{v.r.Name},{v.unread}"));
        if (key == roomsShown) return; // rebuilding on every step would break clicks and focus
        roomsShown = key;
        updating = true;
        RoomList.ItemsSource = views.Select(v => new RoomView(v.r, v.unread)).ToList();
        RoomList.SelectedIndex = rooms.FindIndex(r => r.Id == roomId);
        updating = false;
    }

    string peopleShown = "", peopleListed = "";
    void ApplyAgents(OfficeState state)
    {
        var added = false;
        foreach (var gone in agents.Where(a => !state.Agents.ContainsKey(a.Id)).ToList()) { agents.Remove(gone); added = true; }
        foreach (var agent in state.Agents.Values.OrderBy(a => Array.IndexOf(AgentOrder, a.Id) is var i and >= 0 ? i : 99))
        {
            var view = agents.FirstOrDefault(a => a.Id == agent.Id);
            if (view == null) { agents.Add(view = new AgentView(agent.Id)); added = true; }
            view.Update(agent, agent.Room == room.Id || agent.Id == "you" ? "" : rooms.FirstOrDefault(r => r.Id == agent.Room)?.Name ?? "");
            RichText.MentionColors[agent.Id] = view.Color;
        }
        var here = room.Id + ":" + string.Join(",", agents.Where(a => a.Data.Here).Select(a => a.Id));
        if (added || here != peopleShown) { peopleShown = here; RebuildPeopleButtons(); }
        // Helpers that finished their work elsewhere would only fill up the list.
        static bool Listed(AgentView a) => a.Id == KindOf(a.Id) || a.Data.Here || a.Data.Online;
        var listed = string.Join(",", agents.Where(Listed).Select(a => a.Id));
        if (listed != peopleListed) { peopleListed = listed; AgentList.Items.Filter = a => a is AgentView v && Listed(v); }

        var typing = agents.Where(a => a.Id != "you" && a.Data.TypingRoom == room.Id).Select(a => a.Name.Split(' ')[0]).ToList();
        TypingText.Text = typing.Count == 0 ? "" : string.Join("、", typing) + " 正在輸入…";
        if (state.Agents.TryGetValue("you", out var me))
            foreach (RadioButton pick in StatusPanel.Children) pick.IsChecked = (string)pick.Tag == me.Status;
    }

    void ApplyMessages(OfficeState state)
    {
        if (state.LatestMessageId < lastMessageId)
        {
            // The server's history was reset.
            messages.Clear();
            lastMessageId = 0;
        }
        var added = false;
        foreach (var message in state.Messages.Where(m => m.Id > lastMessageId))
        {
            messages.Add(new MessageView(message, agents.FirstOrDefault(a => a.Id == message.SenderId), QuoteFor(message.ReplyTo)));
            lastMessageId = message.Id;
            added = true;
        }
        while (messages.Count > MaxMessages) messages.RemoveAt(0);
        if (!added) return;
        if (atBottom) Dispatcher.BeginInvoke(Scroll.ScrollToEnd, DispatcherPriority.Loaded);
        else NewButton.Visibility = Visibility.Visible;
    }

    string? QuoteFor(int? id) =>
        id != null && messages.FirstOrDefault(m => m.Message.Id == id) is { } source ? $"回覆 {source.Name}：{OneLine(source.Summary)}" : null;

    static string OneLine(string text)
    {
        var line = Regex.Replace(text, @"\s+", " ");
        return line.Length > 60 ? line[..60] + "…" : line;
    }

    void RebuildPeopleButtons()
    {
        MentionPanel.Children.Clear();
        AssigneePanel.Children.Clear();
        if (!agents.Any(a => a.Id == assignee && a.Data.Here)) assignee = "you";
        foreach (var id in agents.Where(a => a.Data.Here).Select(a => a.Id).OrderBy(id => Array.IndexOf(AgentOrder, KindOf(id)) is var i and >= 0 ? i : 99).ThenBy(id => id, StringComparer.Ordinal).Append("all"))
        {
            var button = new Button { Content = "@" + id, Foreground = RichText.MentionColors[id], FontSize = 12.5, Padding = new Thickness(6, 1, 6, 2), Margin = new Thickness(0, 0, 5, 4) };
            button.Click += (_, _) => InsertMention(id);
            MentionPanel.Children.Add(button);
        }
        foreach (var agent in agents.Where(a => a.Id == "you" || a.Data.Here))
        {
            var pick = new RadioButton { GroupName = "Assignee", Content = agent.Name.Split(' ')[0], FontSize = 13, IsChecked = agent.Id == assignee };
            pick.Checked += (_, _) => assignee = agent.Id;
            AssigneePanel.Children.Add(pick);
        }
    }

    // --- Rooms ---
    async void RoomSelected(object sender, SelectionChangedEventArgs e)
    {
        if (!updating && RoomList.SelectedItem is RoomView selected && selected.Id != roomId) await OpenRoomAsync(selected.Id);
    }

    async Task OpenRoomAsync(string id)
    {
        if (boardDirty && roomId != id && Board.Text != boardText)
        {
            ShowBanner("白板有還沒儲存的修改，請先儲存或放棄，再切換聊天室。");
            BoardTab.IsChecked = true;
            roomsShown = "";
            ShowRooms();
            return;
        }
        await StopTypingAsync();
        ResetRoomView(id);
        await SendOrWarnAsync(new { type = "room", roomId = id });
    }

    void ResetRoomView(string id)
    {
        if (roomId != null) drafts[roomId] = (Input.Text, attachments.ToList());
        roomId = id;
        messages.Clear();
        lastMessageId = 0;
        atBottom = true;
        NewButton.Visibility = Visibility.Collapsed;
        boardDirty = false;
        boardVersion = 0;
        replyTo = null;
        ReplyBar.Visibility = Visibility.Collapsed;
        updating = true;
        var draft = drafts.GetValueOrDefault(id, ("", []));
        Input.Text = draft.Text;
        attachments.Clear();
        foreach (var file in draft.Files) attachments.Add(file);
        updating = false;
        UpdateInputState();
    }

    void NewRoomClick(object sender, RoutedEventArgs e)
    {
        OpenDialog(RoomDialog.Create, "新增聊天室", "", "建立");
        RoomName.Clear();
        RoomFolder.Clear();
        RoomName.Focus();
    }

    void RenameRoomClick(object sender, RoutedEventArgs e)
    {
        OpenDialog(RoomDialog.Rename, "更改聊天室名稱", "", "儲存");
        RoomName.Text = room.Name;
        RoomName.Focus();
        RoomName.SelectAll();
    }

    void DeleteRoomClick(object sender, RoutedEventArgs e)
    {
        OpenDialog(RoomDialog.Delete, $"刪除「{room.Name}」？", "這間的訊息、白板和任務都會移除，裡面的 AI 會回到大廳。專案資料夾裡的檔案不受影響。", "刪除聊天室");
        DialogCancel.Focus();
    }

    void OpenDialog(RoomDialog kind, string title, string text, string ok)
    {
        dialog = kind;
        dialogRoomId = room.Id;
        DialogTitle.Text = title;
        DialogText.Text = text;
        DialogText.Visibility = kind == RoomDialog.Delete ? Visibility.Visible : Visibility.Collapsed;
        NameFields.Visibility = kind == RoomDialog.Delete ? Visibility.Collapsed : Visibility.Visible;
        CreateFields.Visibility = kind == RoomDialog.Create ? Visibility.Visible : Visibility.Collapsed;
        DialogError.Text = "";
        DialogOk.Content = ok;
        Overlay.Visibility = Visibility.Visible;
    }

    void CloseDialog() { Overlay.Visibility = Visibility.Collapsed; Map.Focus(); }
    void DialogCancelClick(object sender, RoutedEventArgs e) => CloseDialog();

    void OverlayKeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Escape) { CloseDialog(); e.Handled = true; }
        else if (e.Key == Key.Enter && dialog != RoomDialog.Delete && e.OriginalSource is TextBox) { DialogOkClick(sender, e); e.Handled = true; }
    }

    string[] PickedTools() => [.. SessionPicks.Children.OfType<CheckBox>().Where(c => c.IsChecked == true).Select(c => (string)c.Tag)];

    /// <summary>The folder's name, with a number behind it when a room already has that name.</summary>
    string FreeRoomName(string name)
    {
        var free = name[..Math.Min(name.Length, 40)];
        for (var n = 2; rooms.Any(r => r.Name.Equals(free, StringComparison.OrdinalIgnoreCase)); n++)
            free = $"{name[..Math.Min(name.Length, 39 - n.ToString().Length)]} {n}";
        return free;
    }

    async void PickFolderClick(object sender, RoutedEventArgs e) => await OpenPickerAsync(true, "選擇專案資料夾", RoomFolder.Text.Trim(), paths =>
    {
        RoomFolder.Text = paths[0];
        if (string.IsNullOrWhiteSpace(RoomName.Text) && Path.GetFileName(paths[0].TrimEnd('\\')) is { } name) RoomName.Text = FreeRoomName(name);
    });

    async void DialogOkClick(object sender, RoutedEventArgs e)
    {
        string name = RoomName.Text.Trim(), folder = RoomFolder.Text.Trim();
        if (dialog != RoomDialog.Delete)
        {
            var creating = dialog == RoomDialog.Create;
            DialogError.Text = name == "" ? "請輸入聊天室名稱。"
                : rooms.Any(r => (creating || r.Id != dialogRoomId) && r.Name.Equals(name, StringComparison.OrdinalIgnoreCase)) ? "已經有同名的聊天室，請換個名稱。同一個資料夾可以開好幾間。"
                : creating && folder != "" && !Directory.Exists(folder) ? "找不到這個資料夾。" : "";
            if (creating && DialogError.Text == "" && folder == "" && PickedTools().Length > 0) DialogError.Text = "要自動開 session，請先選專案資料夾；不需要的話，取消下面的勾選。";
            if (DialogError.Text != "") return;
        }
        DialogOk.IsEnabled = false;
        try
        {
            if (dialog == RoomDialog.Create)
            {
                var id = await client.CreateRoomAsync(name, folder);
                CloseDialog();
                await OpenRoomAsync(id);
                if (PickedTools() is { Length: > 0 } tools) _ = StartSessionsAsync(new RoomInfo { Id = id, Name = name, ProjectPath = folder }, tools);
            }
            else if (dialog == RoomDialog.Rename)
            {
                await client.RenameRoomAsync(dialogRoomId, name);
                CloseDialog();
            }
            else
            {
                await client.DeleteRoomAsync(dialogRoomId);
                CloseDialog();
            }
        }
        catch (Exception error) when (error is HttpRequestException or TaskCanceledException)
        {
            DialogError.Text = $"沒有{dialog switch { RoomDialog.Create => "建立", RoomDialog.Rename => "改名", _ => "刪除" }}成功，請確認連線後再試。";
        }
        finally { DialogOk.IsEnabled = true; }
    }

    async void InviteClick(object sender, RoutedEventArgs e)
    {
        var folder = room.ProjectPath == "" ? "" : $"\n專案資料夾：{room.ProjectPath}，請在這裡工作。";
        var text = $"請用 ai-pixel-office 的 join_office 加入聊天室「{room.Name}」（room: \"{room.Id}\"），用你自己的角色。{folder}\n"
            + "先用 get_office_state 看最近的訊息、白板和任務，再用 wait_for_messages（mention_only: true）等訊息；有人 @你 或 @all 時都要用 speak 回覆，然後繼續等，直到我叫你停。";
        var target = room;
        if (!Copy(text)) return;
        InviteText.Text = "已複製";
        if (target.ProjectPath != "")
        {
            try { await client.ConnectProjectAsync(target.Id); }
            catch (Exception error) when (error is HttpRequestException or TaskCanceledException) { InviteText.Text = "已複製，但沒加好設定"; }
        }
        await Task.Delay(1600);
        InviteText.Text = "邀請 AI";
    }

    // --- Tabs, whiteboard, tasks ---
    void TabChecked(object sender, RoutedEventArgs e)
    {
        if (TaskPanel == null) return; // raised while the window is still loading
        ChatPanel.Visibility = ChatTab.IsChecked == true ? Visibility.Visible : Visibility.Collapsed;
        BoardPanel.Visibility = BoardTab.IsChecked == true ? Visibility.Visible : Visibility.Collapsed;
        TaskPanel.Visibility = TaskTab.IsChecked == true ? Visibility.Visible : Visibility.Collapsed;
    }

    void ApplyBoard(Whiteboard board)
    {
        if (board.UpdatedAt == boardVersion) return;
        boardVersion = board.UpdatedAt;
        boardText = board.Content.ReplaceLineEndings("\r\n");
        var time = DateTimeOffset.FromUnixTimeMilliseconds(board.UpdatedAt).ToLocalTime();
        var info = $"{(board.UpdatedBy is "system" ? "系統" : board.UpdatedBy is "You" ? "你" : board.UpdatedBy)}在 {time:MM/dd HH:mm} 更新";
        if (boardDirty) info += "。你正在編輯，儲存會蓋掉這次更新。";
        else ShowBoardText();
        BoardInfo.Text = info;
    }

    void ShowBoardText()
    {
        updating = true;
        Board.Text = boardText;
        updating = false;
        boardDirty = false;
        UpdateBoardState();
    }

    void BoardChanged(object sender, TextChangedEventArgs e)
    {
        if (updating) return;
        boardDirty = Board.Text != boardText;
        UpdateBoardState();
    }

    void UpdateBoardState() => SaveBoardButton.IsEnabled = RevertBoardButton.IsEnabled = boardDirty;
    void RevertBoardClick(object sender, RoutedEventArgs e) { ShowBoardText(); Banner.Visibility = Visibility.Collapsed; }

    async void SaveBoardClick(object sender, RoutedEventArgs e)
    {
        if (!await client.SendAsync(new { type = "whiteboard", content = Board.Text.ReplaceLineEndings("\n"), mode = "replace", roomId }))
        {
            ShowBanner("白板沒有儲存，內容還留在畫面上。請確認連線後再試。");
            return;
        }
        boardDirty = false;
        UpdateBoardState();
        Banner.Visibility = Visibility.Collapsed;
    }

    async void CycleTaskClick(object sender, RoutedEventArgs e)
    {
        var task = (TaskView)((FrameworkElement)sender).DataContext;
        var status = TaskFlow[(Array.IndexOf(TaskFlow, task.Status) + 1) % TaskFlow.Length];
        await SendOrWarnAsync(new { type = "task", action = "update", taskId = task.Id, status, roomId });
    }

    async void DeleteTaskClick(object sender, RoutedEventArgs e) =>
        await SendOrWarnAsync(new { type = "task", action = "delete", taskId = ((TaskView)((FrameworkElement)sender).DataContext).Id, roomId });

    void TaskTitleChanged(object sender, TextChangedEventArgs e) => AddTaskButton.IsEnabled = !string.IsNullOrWhiteSpace(TaskTitle.Text);
    void TaskTitleKeyDown(object sender, KeyEventArgs e) { if (e.Key == Key.Enter) { AddTaskClick(sender, e); e.Handled = true; } }

    async void AddTaskClick(object sender, RoutedEventArgs e)
    {
        var title = TaskTitle.Text.Trim();
        if (title == "") return;
        if (await client.SendAsync(new { type = "task", action = "create", title, assignee, roomId })) TaskTitle.Clear();
        else ShowBanner("任務沒有新增，請確認連線後再試。");
    }

    // --- Chat input ---
    void InsertMention(string id)
    {
        if (!Regex.IsMatch(Input.Text, $@"@{Regex.Escape(id)}(?![\w-])", RegexOptions.IgnoreCase))
        {
            var at = Input.CaretIndex;
            var text = (at > 0 && !char.IsWhiteSpace(Input.Text[at - 1]) ? " " : "") + $"@{id} ";
            Input.Text = Input.Text.Insert(at, text);
            Input.CaretIndex = at + text.Length;
        }
        Input.Focus();
    }

    void UpdateInputState()
    {
        var hasContent = !string.IsNullOrWhiteSpace(Input.Text) || attachments.Count > 0;
        SendButton.IsEnabled = !sending && hasContent;
        Hint.Text = hasContent && !Input.Text.Contains('@') ? "沒有點名，AI 可能不會看到" : "Enter 送出，Shift+Enter 換行";
    }

    async void InputChanged(object sender, TextChangedEventArgs e)
    {
        UpdateInputState();
        if (updating || sending) return;
        if (string.IsNullOrWhiteSpace(Input.Text)) { await StopTypingAsync(); return; }
        typingTimer.Stop();
        typingTimer.Start();
        if (DateTime.UtcNow - typingSentAt < TimeSpan.FromSeconds(2)) return;
        typingSentAt = DateTime.UtcNow;
        await client.SendAsync(new { type = "typing", typing = true, roomId });
    }

    async Task StopTypingAsync()
    {
        typingTimer.Stop();
        if (typingSentAt == default) return;
        typingSentAt = default;
        await client.SendAsync(new { type = "typing", typing = false, roomId });
    }

    async Task SendAsync()
    {
        var text = Input.Text.Trim();
        var files = attachments.ToList();
        if (sending || text.Length == 0 && files.Count == 0 || roomId is not { } target) return;
        sending = true;
        UpdateInputState();
        try
        {
            await client.SpeakAsync(Attachment.Compose(text, files), replyTo, target);
            if (roomId != target) { drafts.Remove(target); return; } // switched rooms while sending
            if (Input.Text.Trim() == text) Input.Clear();
            foreach (var file in files) attachments.Remove(file);
            typingTimer.Stop();
            typingSentAt = default;
            SetReply(null);
            Banner.Visibility = Visibility.Collapsed;
            atBottom = true;
            Scroll.ScrollToEnd();
        }
        catch (Exception e) when (e is HttpRequestException or TaskCanceledException)
        {
            ShowBanner("訊息沒有送出，文字還留在輸入框。請確認連線後再送一次。");
        }
        finally
        {
            sending = false;
            UpdateInputState();
        }
    }

    // --- Attachments ---
    void Attach(IEnumerable<string> paths)
    {
        var skipped = false;
        foreach (var path in paths)
        {
            if (attachments.Any(a => a.Path.Equals(path, StringComparison.OrdinalIgnoreCase))) continue;
            if (attachments.Count < MaxAttachments && Attachment.From(path) is { } item) attachments.Add(item);
            else skipped = true;
        }
        if (skipped) ShowBanner($"有些項目沒有附加：找不到，或超過一次 {MaxAttachments} 個。檔案很多時，直接附加整個資料夾就好。");
        ChatTab.IsChecked = true;
        Input.Focus();
    }

    // A text box refuses Ctrl+V by itself when the clipboard holds no text, so pictures need their own check.
    void InputPreviewCanPaste(object sender, CanExecuteRoutedEventArgs e)
    {
        if (e.Command != ApplicationCommands.Paste) return;
        if (sender == SessionText && !SessionTakesPictures) return;
        try { if (Clipboard.ContainsImage() && !Clipboard.ContainsText() || Clipboard.ContainsFileDropList()) { e.CanExecute = true; e.Handled = true; } }
        catch (COMException) { }
    }

    async void InputPreviewPaste(object sender, ExecutedRoutedEventArgs e)
    {
        if (e.Command != ApplicationCommands.Paste) return;
        var toSession = sender == SessionText;
        if (toSession && !SessionTakesPictures) return;
        try
        {
            if (Clipboard.ContainsFileDropList())
            {
                e.Handled = true;
                if (toSession) AttachToSession(shownSession!.Key, Clipboard.GetFileDropList().Cast<string>());
                else Attach(Clipboard.GetFileDropList().Cast<string>());
            }
            else if (Clipboard.ContainsImage() && !Clipboard.ContainsText())
            {
                e.Handled = true;
                await AttachClipboardImageAsync(toSession ? shownSession!.Key : null);
            }
        }
        catch (COMException) { Complain("剪貼簿正被其他程式使用，請再試一次。"); }

        void Complain(string text) { if (toSession) SessionSendError.Text = text; else ShowBanner(text); }
    }

    /// <summary>Saves the picture on the clipboard and attaches it to a conversation of another app, or to this room.</summary>
    async Task AttachClipboardImageAsync(string? sessionKey)
    {
        var target = roomId;
        try
        {
            if (Clipboard.GetImage() is not { } image) return;
            var png = new PngBitmapEncoder();
            // Screenshots often carry an empty alpha channel, which would save as an invisible picture.
            png.Frames.Add(BitmapFrame.Create(new FormatConvertedBitmap(image, PixelFormats.Bgr24, null, 0)));
            using var data = new MemoryStream();
            png.Save(data);
            var path = await client.SaveImageAsync(data.ToArray());
            if (sessionKey != null) AttachToSession(sessionKey, [path]);
            else if (roomId == target) Attach([path]);
        }
        catch (Exception e) when (e is COMException or HttpRequestException or TaskCanceledException or NotSupportedException)
        {
            const string problem = "圖片沒有貼上，請再試一次。圖片上限是 20 MB。";
            if (sessionKey == null) ShowBanner(problem);
            else if (shownSession?.Key == sessionKey) SessionSendError.Text = problem;
        }
    }

    void PictureClick(object sender, RoutedEventArgs e)
    {
        var item = (Attachment)((FrameworkElement)sender).DataContext;
        if (item.Load(3840) is not { } picture) { ShowBanner($"找不到「{item.Name}」，可能已經移動或刪除。"); return; }
        Viewer.DataContext = item;
        ViewerReveal.Visibility = Visibility.Visible;
        ShowViewer(picture, item.Name);
    }

    void ShowViewer(BitmapSource picture, string name)
    {
        ViewerImage.Source = picture;
        ViewerName.Text = name;
        Viewer.Visibility = Visibility.Visible;
        ViewerClose.Focus();
    }

    void CloseViewer() { Viewer.Visibility = Visibility.Collapsed; ViewerImage.Source = null; if (HubOpen) SessionClose.Focus(); else Input.Focus(); }
    void ViewerCloseClick(object sender, RoutedEventArgs e) => CloseViewer();
    void ViewerMouseDown(object sender, MouseButtonEventArgs e) { if (e.OriginalSource is not Image) CloseViewer(); }
    void ViewerKeyDown(object sender, KeyEventArgs e) { if (e.Key == Key.Escape) { CloseViewer(); e.Handled = true; } }

    bool CanDrop => Overlay.Visibility != Visibility.Visible && Picker.Visibility != Visibility.Visible && (HubOpen ? SessionTakesPictures : roomId != null);

    bool filesOver;

    // Preview events, because the text box would otherwise refuse dropped files.
    void FilesOver(object sender, DragEventArgs e)
    {
        filesOver = true;
        if (!e.Data.GetDataPresent(DataFormats.FileDrop)) return;
        var allowed = CanDrop;
        e.Effects = !allowed ? DragDropEffects.None : e.AllowedEffects.HasFlag(DragDropEffects.Link) ? DragDropEffects.Link : DragDropEffects.Copy;
        DropHint.Visibility = allowed ? Visibility.Visible : Visibility.Collapsed;
        e.Handled = true;
    }

    void FilesLeave(object sender, DragEventArgs e)
    {
        // Also raised when moving between children, but then the next element is entered right away. The pointer's
        // position can't tell: after a quick move out it is still the last one inside.
        filesOver = false;
        Dispatcher.BeginInvoke(() => { if (!filesOver) DropHint.Visibility = Visibility.Collapsed; });
    }

    void FilesDropped(object sender, DragEventArgs e)
    {
        DropHint.Visibility = Visibility.Collapsed;
        if (e.Data.GetData(DataFormats.FileDrop) is not string[] paths) return;
        e.Handled = true;
        if (!CanDrop) return;
        e.Effects = e.AllowedEffects.HasFlag(DragDropEffects.Link) ? DragDropEffects.Link : DragDropEffects.Copy;
        if (HubOpen) AttachToSession(shownSession!.Key, paths); else Attach(paths);
        Activate();
    }

    async void AttachClick(object sender, RoutedEventArgs e) => await OpenPickerAsync(false, "附加圖片、檔案或資料夾", "", Attach);

    void RemoveAttachmentClick(object sender, RoutedEventArgs e) => attachments.Remove((Attachment)((FrameworkElement)sender).DataContext);

    void RevealClick(object sender, RoutedEventArgs e)
    {
        var item = (Attachment)((FrameworkElement)sender).DataContext;
        if (!item.Reveal()) ShowBanner($"找不到「{item.Name}」，可能已經移動或刪除。");
    }

    void SetReply(MessageView? target)
    {
        replyTo = target?.Message.Id;
        ReplyBar.Visibility = target == null ? Visibility.Collapsed : Visibility.Visible;
        if (target != null) ReplyText.Text = $"回覆 {target.Name}：{OneLine(target.Summary)}";
        Input.Focus();
    }

    async void InputKeyDown(object sender, KeyEventArgs e)
    {
        // While an IME is composing, the key arrives as ImeProcessed, so Enter still picks characters.
        if (e.Key == Key.Escape)
        {
            if (replyTo != null) SetReply(null); else Map.Focus();
            e.Handled = true;
        }
        if (e.Key != Key.Enter || Keyboard.Modifiers.HasFlag(ModifierKeys.Shift)) return;
        e.Handled = true;
        await SendAsync();
    }

    void OnScrollChanged(object sender, ScrollChangedEventArgs e)
    {
        // Content or window size changes keep the pinned position; only real scrolling changes it.
        if (e.ExtentHeightChange != 0 || e.ViewportHeightChange != 0) { if (atBottom) Scroll.ScrollToEnd(); }
        else atBottom = Scroll.VerticalOffset >= Scroll.ScrollableHeight - 24;
        if (atBottom) NewButton.Visibility = Visibility.Collapsed;
    }

    internal bool Copy(string text)
    {
        try { Clipboard.SetText(text); return true; }
        catch (COMException) { ShowBanner("剪貼簿正被其他程式使用，請再試一次。"); return false; }
    }

    async void SendClick(object sender, RoutedEventArgs e) => await SendAsync();
    async void RetryClick(object sender, RoutedEventArgs e) => await ConnectAsync();
    void CloseBannerClick(object sender, RoutedEventArgs e) => Banner.Visibility = Visibility.Collapsed;
    void CancelReplyClick(object sender, RoutedEventArgs e) => SetReply(null);
    void JumpClick(object sender, RoutedEventArgs e) { atBottom = true; Scroll.ScrollToEnd(); }
    void ReplyClick(object sender, RoutedEventArgs e) => SetReply((MessageView)((MenuItem)sender).DataContext);
    void CopyClick(object sender, RoutedEventArgs e) => Copy(((MenuItem)sender).DataContext is MessageView view ? view.Message.Text : ((SessionLine)((MenuItem)sender).DataContext).Text);
    void CopySelectedClick(object sender, RoutedEventArgs e)
    {
        if (((ContextMenu)((MenuItem)sender).Parent).PlacementTarget is TextBlock block && SelectableText.TextOf(block) is { Length: > 0 } text) Copy(text);
    }
    void TextMenuOpened(object sender, RoutedEventArgs e)
    {
        var menu = (ContextMenu)sender;
        foreach (var item in menu.Items.OfType<MenuItem>().Where(i => (string)i.Header == "複製選取的文字"))
            item.IsEnabled = menu.PlacementTarget is TextBlock block && SelectableText.TextOf(block) != "";
    }

    static string FontPrefPath() => Path.Combine(AppContext.BaseDirectory, "..", "..", "data", "ui-font.txt");

    void LoadFontMode()
    {
        try
        {
            var saved = File.ReadAllText(FontPrefPath()).Trim();
            if (FontModes.Contains(saved)) fontMode = saved;
        }
        catch { }
        ApplyFontMode();
    }

    void FontClick(object sender, RoutedEventArgs e)
    {
        fontMode = FontModes[(Array.IndexOf(FontModes, fontMode) + 1) % FontModes.Length];
        try
        {
            var p = FontPrefPath();
            Directory.CreateDirectory(Path.GetDirectoryName(p)!);
            File.WriteAllText(p, fontMode);
        }
        catch { }
        ApplyFontMode();
    }

    void ApplyFontMode()
    {
        switch (fontMode)
        {
            case "pixel":
                FontFamily = PixelFont;
                AppTitle.FontFamily = PixelFont;
                RoomTitle.FontFamily = PixelFont;
                Board.FontFamily = PixelFont;
                Map.SetFont(PixelFont, FontWeights.Normal);
                FontButtonText.Text = "字體：全像素";
                break;
            case "modern":
                FontFamily = ModernFont;
                AppTitle.FontFamily = ModernFont;
                RoomTitle.FontFamily = ModernFont;
                Board.FontFamily = MonoFont;
                Map.SetFont(ModernFont, FontWeights.SemiBold);
                FontButtonText.Text = "字體：現代質感";
                break;
            default:
                FontFamily = ModernFont;
                AppTitle.FontFamily = PixelFont;
                RoomTitle.FontFamily = PixelFont;
                Board.FontFamily = MonoFont;
                Map.SetFont(PixelFont, FontWeights.Normal);
                FontButtonText.Text = "字體：像素混搭";
                break;
        }
    }
}
