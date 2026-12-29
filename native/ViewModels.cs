using System.ComponentModel;
using System.Windows;
using System.Windows.Media;

namespace PixelOffice;

public sealed class AgentView(string id) : INotifyPropertyChanged
{
    Agent agent = new() { Id = id };
    string elsewhere = "";
    public event PropertyChangedEventHandler? PropertyChanged;

    public string Id => id;
    public string Name => id == "you" ? "你" : agent.Name;
    public Brush Color { get; private set; } = Brushes.LightGray;
    public Brush Hair { get; private set; } = Brushes.Black;
    public Brush Skin { get; private set; } = Brushes.Bisque;
    public Brush Shirt { get; private set; } = Brushes.Gray;
    public Agent Data => agent;
    public bool IsTyping => agent.TypingRoom != null;
    public double Opacity => agent.Presence == "offline" ? 0.45 : 1;
    // Presence is measured by the server; the agent's own status and detail can be stale, so they come second.
    public string StatusGlyph => IsTyping ? "discussing" : agent.Presence switch { "listening" => id == "you" ? "idle" : "listening", "busy" => "busy", _ => "offline" };
    public string StatusText => IsTyping ? "輸入中…" : agent.Presence switch { "listening" => id == "you" ? "在線" : "聆聽中", "busy" => "忙碌中", _ => "離線" };
    public string Detail => id == "you" || agent.Presence == "offline" ? "" : string.Join("：", new[] { Label(agent.Status), agent.Detail }.Where(s => s != ""));
    public string Elsewhere => elsewhere;

    public static string Label(string status) => status switch
    {
        "thinking" => "思考", "coding" => "寫程式", "discussing" => "討論", "reviewing" => "檢查", "coffee" => "休息", _ => "",
    };

    public string LastSeen
    {
        get
        {
            if (id == "you" || agent.LastSeenAt == 0 || agent.Presence == "listening") return "";
            var ago = DateTimeOffset.UtcNow - DateTimeOffset.FromUnixTimeMilliseconds(agent.LastSeenAt);
            return ago.TotalMinutes < 1 ? "剛剛有活動" : ago.TotalHours < 1 ? $"{(int)ago.TotalMinutes} 分鐘前活動"
                : ago.TotalDays < 1 ? $"{(int)ago.TotalHours} 小時前活動" : $"{(int)ago.TotalDays} 天前活動";
        }
    }

    public void Update(Agent value, string otherRoom)
    {
        agent = value;
        elsewhere = otherRoom == "" ? "" : "在「" + otherRoom + "」";
        Color = PixelArt.Hex(value.Color);
        Hair = PixelArt.Hex(value.HairColor);
        Skin = PixelArt.Hex(value.SkinColor);
        Shirt = PixelArt.Hex(value.ShirtColor);
        Refresh();
    }

    public void Refresh() => PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(null));
}

public sealed class RoomView(RoomInfo room, bool unread)
{
    public string Id => room.Id;
    public string Name => room.Name;
    public string ProjectPath => room.ProjectPath;
    public string Folder => room.ProjectPath == "" ? "" : System.IO.Path.GetFileName(room.ProjectPath.TrimEnd('\\', '/'));
    public string Glyph => room.IsLobby ? "office" : "room";
    public bool IsLobby => room.IsLobby;
    public Visibility UnreadVisibility => unread ? Visibility.Visible : Visibility.Hidden;
}

public sealed class TaskView(OfficeTask task, AgentView? assignee)
{
    public int Id => task.Id;
    public string Title => task.Title;
    public string Notes => task.Notes;
    public string Status => task.Status;
    public string Assignee => assignee?.Name ?? (task.Assignee == "" ? "未指派" : task.Assignee);
    public Brush AssigneeColor => assignee?.Color ?? PixelArt.Palette['L'];
    public string StatusText => task.Status switch { "in_progress" => "進行中", "review" => "檢查中", "done" => "完成", _ => "待辦" };
    public Brush StatusColor => PixelArt.Palette[task.Status switch { "in_progress" => 'B', "review" => 'O', "done" => 'G', _ => 'L' }];
    public double Opacity => task.Status == "done" ? 0.6 : 1;
}

public sealed class MessageView(ChatMessage message, AgentView? sender, string? quote)
{
    readonly (string Text, List<Attachment> Items) parts = Attachment.Parse(message.Text);

    public ChatMessage Message => message;
    public string Text => parts.Text;
    public Visibility TextVisibility => parts.Text == "" ? Visibility.Collapsed : Visibility.Visible;
    public List<Attachment> Attachments => parts.Items;
    public string Summary => parts.Text != "" ? parts.Text : "附件 " + string.Join("、", parts.Items.Select(a => a.Name));
    public string Name => message.SenderId == "system" ? "系統" : sender?.Name ?? message.SenderName;
    public string Time => DateTimeOffset.FromUnixTimeMilliseconds(message.Timestamp).ToLocalTime().ToString("HH:mm");
    public string FullTime => DateTimeOffset.FromUnixTimeMilliseconds(message.Timestamp).ToLocalTime().ToString("yyyy/MM/dd HH:mm:ss");
    public string Glyph => sender == null ? "office" : "avatar";
    public Brush Color => sender?.Color ?? PixelArt.Palette['L'];
    public Brush? Hair => sender?.Hair;
    public Brush? Skin => sender?.Skin;
    public Brush? Shirt => sender?.Shirt;
    public string? Quote => quote;
    public Visibility QuoteVisibility => quote == null ? Visibility.Collapsed : Visibility.Visible;
    public bool IsMine => message.SenderId == "you";
}
