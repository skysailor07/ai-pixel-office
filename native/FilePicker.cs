using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;

namespace PixelOffice;

public sealed record PickEntry(string Name, string Path, bool IsFolder, DateTime Changed)
{
    public string Glyph => IsFolder ? "folder" : "file";
    public string Info => Changed == default ? "" : Changed.ToString("yyyy/MM/dd HH:mm");
}

/// <summary>The office's own file and folder picker, shown inside the window instead of the Windows dialog.</summary>
public partial class MainWindow
{
    Action<string[]>? picked;
    bool pickFolder;
    string pickerPath = "";
    int pickerTurn;

    void BuildPickerPlaces()
    {
        static string Home(Environment.SpecialFolder folder) => Environment.GetFolderPath(folder);
        var home = Home(Environment.SpecialFolder.UserProfile);
        var places = new List<(string Name, string Path)>
        {
            ("桌面", Home(Environment.SpecialFolder.DesktopDirectory)), ("下載", Path.Combine(home, "Downloads")),
            ("圖片", Home(Environment.SpecialFolder.MyPictures)), ("文件", Home(Environment.SpecialFolder.MyDocuments)), ("使用者", home),
        };
        // Names only: asking a disconnected network drive whether it is ready can hang.
        places.AddRange(DriveInfo.GetDrives().Select(d => (d.Name.TrimEnd('\\'), d.Name)));
        PickerPlaces.Children.Clear();
        foreach (var (name, path) in places.Where(p => p.Path != ""))
        {
            var button = new Button { Content = name, FontSize = 13, Padding = new Thickness(9, 3, 9, 4), Margin = new Thickness(0, 0, 6, 6) };
            button.Click += async (_, _) => await ShowFolderAsync(path);
            PickerPlaces.Children.Add(button);
        }
    }

    async Task OpenPickerAsync(bool folder, string title, string start, Action<string[]> done)
    {
        BuildPickerPlaces();
        pickFolder = folder;
        picked = done;
        PickerTitle.Text = title;
        PickerList.SelectionMode = folder ? SelectionMode.Single : SelectionMode.Extended;
        PickerHint.Text = folder ? "點兩下進入資料夾；沒有選取時，會使用目前這個資料夾" : "點兩下進入資料夾或附加檔案；按住 Ctrl 可以選多個";
        PickerPreview.Visibility = folder ? Visibility.Collapsed : Visibility.Visible;
        Picker.Visibility = Visibility.Visible;
        if (start == "" || !Directory.Exists(start)) start = pickerPath != "" ? pickerPath : Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
        await ShowFolderAsync(start);
        PickerList.Focus();
    }

    async Task ShowFolderAsync(string path)
    {
        var turn = ++pickerTurn;
        PickerError.Text = "";
        try
        {
            var foldersOnly = pickFolder;
            var entries = await Task.Run(() => List(path, foldersOnly));
            if (turn != pickerTurn) return;
            pickerPath = Path.GetFullPath(path);
            PickerPath.Text = pickerPath;
            PickerList.ItemsSource = entries;
            if (entries.Count > 0) PickerList.ScrollIntoView(entries[0]);
            PickerEmpty.Visibility = entries.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
            PickerUp.IsEnabled = Directory.GetParent(pickerPath) != null;
            PickerSelected(this, null);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or ArgumentException or NotSupportedException or System.Security.SecurityException)
        {
            if (turn == pickerTurn) PickerError.Text = e is UnauthorizedAccessException ? "沒有權限開啟這個資料夾。" : "打不開這個資料夾。";
        }
    }

    static List<PickEntry> List(string path, bool foldersOnly)
    {
        var options = new EnumerationOptions { IgnoreInaccessible = true, AttributesToSkip = FileAttributes.Hidden | FileAttributes.System };
        var folder = new DirectoryInfo(path);
        // Listing with IgnoreInaccessible would show a forbidden folder as empty, so touch it first.
        using (var probe = folder.EnumerateFileSystemInfos().GetEnumerator()) probe.MoveNext();
        var byName = Comparer<string>.Create((a, b) => string.Compare(a, b, StringComparison.CurrentCultureIgnoreCase));
        var result = folder.EnumerateDirectories("*", options).OrderBy(d => d.Name, byName).Select(d => new PickEntry(d.Name, d.FullName, true, d.LastWriteTime)).ToList();
        // Newest first: the file someone wants to share is usually the one they just made.
        if (!foldersOnly) result.AddRange(folder.EnumerateFiles("*", options).OrderByDescending(f => f.LastWriteTime).Select(f => new PickEntry(f.Name, f.FullName, false, f.LastWriteTime)));
        return result;
    }

    void PickerSelected(object sender, SelectionChangedEventArgs? e)
    {
        var chosen = PickerList.SelectedItems.Cast<PickEntry>().ToList();
        PickerOk.IsEnabled = pickFolder || chosen.Count > 0;
        PickerOk.Content = pickFolder ? (chosen.Count > 0 ? $"使用「{Short(chosen[0].Name)}」" : "使用這個資料夾") : chosen.Count > 1 ? $"附加 {chosen.Count} 個" : "附加";
        PickerImage.Source = !pickFolder && chosen.Count > 0 && !chosen[^1].IsFolder ? new Attachment(chosen[^1].Path, false).Picture : null;
    }

    static string Short(string name) => name.Length > 18 ? name[..18] + "…" : name;

    void FinishPicker(string[] paths)
    {
        var done = picked;
        ClosePicker();
        done?.Invoke(paths);
    }

    void ClosePicker()
    {
        pickerTurn++;
        picked = null;
        Picker.Visibility = Visibility.Collapsed;
        PickerList.ItemsSource = null;
        PickerImage.Source = null;
        if (Overlay.Visibility == Visibility.Visible) RoomName.Focus(); else if (HubOpen) SessionText.Focus(); else Input.Focus();
    }

    void PickerOkClick(object sender, RoutedEventArgs e)
    {
        var chosen = PickerList.SelectedItems.Cast<PickEntry>().Select(p => p.Path).ToArray();
        if (chosen.Length > 0) FinishPicker(chosen);
        else if (pickFolder) FinishPicker([pickerPath]);
    }

    void PickerCancelClick(object sender, RoutedEventArgs e) => ClosePicker();
    async void PickerUpClick(object sender, RoutedEventArgs e) { if (Directory.GetParent(pickerPath) is { } parent) await ShowFolderAsync(parent.FullName); }
    async void PickerDoubleClick(object sender, MouseButtonEventArgs e) => await EnterAsync((e.OriginalSource as FrameworkElement)?.DataContext as PickEntry);

    async Task EnterAsync(PickEntry? entry)
    {
        if (entry == null) return;
        if (entry.IsFolder) await ShowFolderAsync(entry.Path); else FinishPicker([entry.Path]);
    }

    async void PickerKeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Escape) { e.Handled = true; ClosePicker(); }
        else if (e.Key == Key.Enter && e.OriginalSource == PickerPath) { e.Handled = true; await ShowFolderAsync(PickerPath.Text.Trim().Trim('"')); }
        else if (e.Key == Key.Enter && e.OriginalSource is ListBoxItem) { e.Handled = true; await EnterAsync(PickerList.SelectedItem as PickEntry); }
        else if (e.Key == Key.Back && e.OriginalSource is ListBoxItem or ListBox) { e.Handled = true; PickerUpClick(sender, e); }
    }

    // --- Title bar ---
    void MinimizeClick(object sender, RoutedEventArgs e) => WindowState = WindowState.Minimized;
    void MaximizeClick(object sender, RoutedEventArgs e) => WindowState = WindowState == WindowState.Maximized ? WindowState.Normal : WindowState.Maximized;
    void CloseClick(object sender, RoutedEventArgs e) => Close();

    protected override void OnStateChanged(EventArgs e)
    {
        base.OnStateChanged(e);
        // A maximized window reaches past the screen by the width of its resize border.
        var big = WindowState == WindowState.Maximized;
        var edge = SystemParameters.WindowResizeBorderThickness;
        Shell.Margin = big ? new Thickness(edge.Left + 4, edge.Top + 4, edge.Right + 4, edge.Bottom + 4) : default;
        // The 34 high title bar starts below that margin; the chrome adds its own 6 for the resize border.
        System.Windows.Shell.WindowChrome.GetWindowChrome(this).CaptionHeight = 28 + Shell.Margin.Top;
        MaximizeButton.ToolTip = big ? "還原" : "最大化";
    }
}
