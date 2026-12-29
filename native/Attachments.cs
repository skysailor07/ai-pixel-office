using System.Diagnostics;
using System.IO;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Media.Imaging;

namespace PixelOffice;

/// <summary>A file or folder shared by location. It travels as a plain line of message text, so every AI can read it.</summary>
public sealed partial record Attachment(string Path, bool IsFolder)
{
    const string Note = "（以上是原檔位置，不是複本；修改前請先問我）";

    // Only drive paths become clickable: opening a network path from a message could contact another computer.
    [GeneratedRegex(@"^\[(檔案|資料夾)\] ([A-Za-z]:\\.*)$")] private static partial Regex Line();

    public string Glyph => IsFolder ? "folder" : "file";
    public string Name => System.IO.Path.GetFileName(Path.TrimEnd('\\')) is { Length: > 0 } name ? name : Path;

    static readonly string[] ImageTypes = [".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"];
    BitmapSource? picture;
    bool pictureTried;

    /// <summary>A small preview for image files, or null when it is not one or cannot be read.</summary>
    public BitmapSource? Picture
    {
        get
        {
            if (pictureTried) return picture;
            pictureTried = true;
            if (IsFolder || !ImageTypes.Contains(System.IO.Path.GetExtension(Path).ToLowerInvariant())) return null;
            return picture = Load(560);
        }
    }

    public Visibility PictureVisibility => Picture == null ? Visibility.Collapsed : Visibility.Visible;
    public Visibility FileVisibility => Picture == null ? Visibility.Visible : Visibility.Collapsed;

    /// <summary>Reads the whole file first, so the original is never kept locked.</summary>
    public BitmapSource? Load(int maxWidth)
    {
        try { return new FileInfo(Path) is { Exists: true, Length: < 60_000_000 } ? Decode(File.ReadAllBytes(Path), maxWidth) : null; }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return null; }
    }

    /// <summary>Turns the bytes of an image file into a picture, or null. Only shrinks, never enlarges.</summary>
    public static BitmapSource? Decode(byte[] bytes, int maxWidth)
    {
        try
        {
            var size = BitmapDecoder.Create(new MemoryStream(bytes), BitmapCreateOptions.DelayCreation, BitmapCacheOption.None).Frames[0];
            var image = new BitmapImage();
            image.BeginInit();
            image.CacheOption = BitmapCacheOption.OnLoad;
            if (size.PixelWidth > maxWidth) image.DecodePixelWidth = maxWidth;
            image.Rotation = Turn(size);
            image.StreamSource = new MemoryStream(bytes);
            image.EndInit();
            image.Freeze();
            return image;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or NotSupportedException or FileFormatException
            or ArgumentException or InvalidOperationException or OverflowException or System.Runtime.InteropServices.COMException) { return null; }
    }

    // Phones store photos sideways and note which way is up.
    static Rotation Turn(BitmapFrame frame)
    {
        try
        {
            return (frame.Metadata as BitmapMetadata)?.GetQuery("System.Photo.Orientation") switch
            {
                (ushort)3 => Rotation.Rotate180, (ushort)6 => Rotation.Rotate90, (ushort)8 => Rotation.Rotate270, _ => Rotation.Rotate0,
            };
        }
        catch (Exception e) when (e is NotSupportedException or ArgumentException or InvalidOperationException or IOException) { return Rotation.Rotate0; }
    }

    public static Attachment? From(string path) =>
        Directory.Exists(path) ? new(path, true) : File.Exists(path) ? new(path, false) : null;

    public static string Compose(string text, IReadOnlyCollection<Attachment> items) => items.Count == 0 ? text
        : string.Join("\n", items.Select(a => $"[{(a.IsFolder ? "資料夾" : "檔案")}] {a.Path}").Prepend(text).Append(Note)).Trim();

    /// <summary>Splits a message into its words and its attachments.</summary>
    public static (string Text, List<Attachment> Items) Parse(string message)
    {
        var words = new List<string>();
        var items = new List<Attachment>();
        foreach (var line in message.ReplaceLineEndings("\n").Split('\n'))
        {
            if (Line().Match(line) is { Success: true } match) items.Add(new(match.Groups[2].Value.Trim(), match.Groups[1].Value == "資料夾"));
            else words.Add(line);
        }
        if (items.Count > 0) words.Remove(Note);
        return (string.Join("\n", words).Trim(), items);
    }

    /// <summary>Shows the item in Explorer; never runs it.</summary>
    public bool Reveal()
    {
        if (From(Path) == null) return false;
        using var explorer = Process.Start(new ProcessStartInfo("explorer.exe", $"/select,\"{Path}\"") { UseShellExecute = false });
        return true;
    }
}
