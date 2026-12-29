using System.Diagnostics;
using System.Globalization;
using System.Text;
using System.Windows;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;

namespace PixelOffice;

/// <summary>The walkable office. The room is a cached bitmap; people, labels and bubbles are redrawn on top.</summary>
public sealed class MapView : FrameworkElement
{
    const double TilesPerSecond = 5.5, BubbleSeconds = 12;

    sealed class Walker(Agent agent)
    {
        public Agent Agent = agent;
        public Look Look = new(agent);
        public double X = agent.X, Y = agent.Y, Walked;
        public (int X, int Y) Target = (agent.X, agent.Y);
        public Queue<(int X, int Y)> Route = [];
        public string Facing = agent.Facing;
        public bool Moving => Route.Count > 0;
    }

    Typeface font = new(new FontFamily("Segoe UI Variable Text, Noto Sans TC, Microsoft JhengHei UI"), FontStyles.Normal, FontWeights.Bold, FontStretches.Normal);
    static readonly Brush TagBack = PixelArt.Hex("#d8171a29"), Dark = PixelArt.Palette['K'], Paper = PixelArt.Palette['W'], Highlight = PixelArt.Hex("#30ffffff");

    public void SetFont(FontFamily family, FontWeight weight)
    {
        font = new(family, FontStyles.Normal, weight, FontStretches.Normal);
        lastDraw = 0;
        if (scale > 0) DrawActors(clock.Elapsed.TotalSeconds);
    }

    readonly DrawingVisual room = new(), actors = new();
    readonly Dictionary<string, Walker> walkers = [];
    readonly List<Key> held = [];
    readonly Stopwatch clock = Stopwatch.StartNew();
    readonly DispatcherTimer timer = new(DispatcherPriority.Render) { Interval = TimeSpan.FromMilliseconds(33) };
    double scale, dpi = 1, lastTick, lastDraw;
    Vector offset;
    string? hover;

    /// <summary>Raised when the user walks: tile and facing.</summary>
    public event Action<int, int, string?>? Walk;
    /// <summary>Raised when the user clicks the "board" or the "coffee" machine.</summary>
    public event Action<string>? Use;

    public MapView()
    {
        Focusable = true;
        FocusVisualStyle = null;
        ClipToBounds = true;
        InputMethod.SetIsInputMethodEnabled(this, false); // so WASD works with a Chinese IME on
        RenderOptions.SetEdgeMode(actors, EdgeMode.Aliased);
        RenderOptions.SetBitmapScalingMode(room, BitmapScalingMode.NearestNeighbor);
        AddVisualChild(room);
        AddVisualChild(actors);
        timer.Tick += (_, _) => Tick();
        IsVisibleChanged += (_, _) => timer.IsEnabled = IsVisible;
        LostKeyboardFocus += (_, _) => held.Clear();
    }

    protected override int VisualChildrenCount => 2;
    protected override Visual GetVisualChild(int index) => index == 0 ? room : actors;
    protected override HitTestResult HitTestCore(PointHitTestParameters p) => new PointHitTestResult(this, p.HitPoint);

    public void Update(OfficeState state, string roomId)
    {
        foreach (var id in walkers.Keys.Where(id => !state.Agents.TryGetValue(id, out var a) || a.Room != roomId).ToList()) walkers.Remove(id);
        foreach (var agent in state.Agents.Values.Where(a => a.Room == roomId))
        {
            if (!walkers.TryGetValue(agent.Id, out var walker))
            {
                walkers[agent.Id] = new Walker(agent);
                continue;
            }
            walker.Agent = agent;
            if (walker.Target != (agent.X, agent.Y)) SetTarget(walker, agent.X, agent.Y);
            if (!walker.Moving) walker.Facing = agent.Facing;
        }
        lastDraw = 0;
    }

    static void SetTarget(Walker walker, int x, int y)
    {
        // Continue from the tile being stepped onto, so direction changes stay smooth.
        var from = walker.Route.TryPeek(out var next) ? next : ((int)Math.Round(walker.X), (int)Math.Round(walker.Y));
        var route = OfficeMap.Route(from, (x, y));
        walker.Route = walker.Moving ? new(route.Prepend(from)) : route;
        walker.Target = (x, y);
    }

    void Tick()
    {
        var now = clock.Elapsed.TotalSeconds;
        var elapsed = Math.Min(0.1, now - lastTick);
        lastTick = now;
        StepWithKeys();
        var busy = false;
        foreach (var walker in walkers.Values)
        {
            busy |= walker.Moving || walker.Agent.TypingRoom != null;
            var budget = elapsed * TilesPerSecond * (walker.Route.Count > 12 ? 1.6 : 1);
            while (budget > 0 && walker.Route.TryPeek(out var next))
            {
                double dx = next.X - walker.X, dy = next.Y - walker.Y, distance = Math.Abs(dx) + Math.Abs(dy);
                if (distance > 0.001) walker.Facing = Math.Abs(dx) >= Math.Abs(dy) ? (dx > 0 ? "right" : "left") : dy > 0 ? "down" : "up";
                if (distance <= budget)
                {
                    (walker.X, walker.Y) = next;
                    walker.Route.Dequeue();
                    if (!walker.Moving) walker.Facing = walker.Agent.Facing;
                }
                else
                {
                    walker.X += dx / distance * budget;
                    walker.Y += dy / distance * budget;
                }
                var used = Math.Min(distance, budget);
                walker.Walked += used;
                budget -= Math.Max(used, 0.001);
            }
        }
        // A still office only needs a few frames a second.
        if (busy || now - lastDraw > 0.25) DrawActors(now);
    }

    // --- Input ---
    static string? Direction(Key key) => key switch
    {
        Key.W or Key.Up => "up", Key.S or Key.Down => "down", Key.A or Key.Left => "left", Key.D or Key.Right => "right", _ => null,
    };

    protected override void OnKeyDown(KeyEventArgs e)
    {
        if (Direction(e.Key) == null || Keyboard.Modifiers != ModifierKeys.None) return;
        if (!held.Contains(e.Key)) { held.Add(e.Key); StepWithKeys(); }
        e.Handled = true;
    }

    protected override void OnKeyUp(KeyEventArgs e) => held.Remove(e.Key);

    void StepWithKeys()
    {
        if (held.Count == 0 || !walkers.TryGetValue("you", out var me)) return;
        // Take the next step just before finishing this one, so walking has no pauses.
        if (me.Route.Count > 1 || me.Route.TryPeek(out var next) && Math.Abs(next.X - me.X) + Math.Abs(next.Y - me.Y) > 0.25) return;
        var facing = Direction(held[^1])!;
        var (x, y) = me.Target;
        (int X, int Y) to = facing switch { "up" => (x, y - 1), "down" => (x, y + 1), "left" => (x - 1, y), _ => (x + 1, y) };
        if (OfficeMap.CanWalk(to.X, to.Y)) GoTo(me, to.X, to.Y, facing);
        else if (me.Agent.Facing != facing) GoTo(me, x, y, facing);
    }

    void GoTo(Walker me, int x, int y, string? facing)
    {
        if (me.Target != (x, y)) SetTarget(me, x, y); // move now; the server's echo then matches
        if (facing != null) me.Agent.Facing = facing;
        if (!me.Moving && facing != null) me.Facing = facing;
        lastDraw = 0;
        Walk?.Invoke(x, y, facing);
    }

    (double X, double Y) ToArt(Point p) => ((p.X - offset.X) / scale, (p.Y - offset.Y) / scale);

    static string? ThingAt((double X, double Y) p) =>
        p is { X: >= 168 and <= 272, Y: >= 2 and <= 28 } ? "board" : p is { X: >= 384 and <= 418, Y: >= 28 and <= 78 } ? "coffee" : null;

    protected override void OnMouseMove(MouseEventArgs e)
    {
        var thing = scale > 0 ? ThingAt(ToArt(e.GetPosition(this))) : null;
        if (thing == hover) return;
        hover = thing;
        Cursor = thing == null ? null : Cursors.Hand;
        ToolTip = thing switch { "board" => "打開白板", "coffee" => "去喝咖啡", _ => null };
        lastDraw = 0;
    }

    protected override void OnMouseLeftButtonDown(MouseButtonEventArgs e)
    {
        Focus();
        if (scale <= 0) return;
        var art = ToArt(e.GetPosition(this));
        if (ThingAt(art) is { } thing) { Use?.Invoke(thing); return; }
        int x = (int)Math.Floor(art.X / MapArt.Tile), y = (int)Math.Floor(art.Y / MapArt.Tile);
        if (x is < 0 or >= OfficeMap.Cols || y is < 0 or >= OfficeMap.Rows || !walkers.TryGetValue("you", out var me)) return;
        if (!OfficeMap.CanWalk(x, y)) (x, y) = OfficeMap.Nearest(x, y);
        GoTo(me, x, y, null);
    }

    // --- Drawing ---
    // Take exactly the room's proportions, so the frame around the map fits it.
    protected override Size MeasureOverride(Size available)
    {
        var fit = Math.Min(available.Width / MapArt.Width, available.Height / MapArt.Height);
        return double.IsFinite(fit) ? new Size(MapArt.Width * fit, MapArt.Height * fit) : new Size(MapArt.Width, MapArt.Height);
    }

    protected override void OnRenderSizeChanged(SizeChangedInfo info) => DrawRoom();
    protected override void OnDpiChanged(DpiScale oldDpi, DpiScale newDpi) => DrawRoom();

    void DrawRoom()
    {
        dpi = VisualTreeHelper.GetDpi(this).PixelsPerDip;
        scale = Math.Min(ActualWidth / MapArt.Width, ActualHeight / MapArt.Height);
        if (scale <= 0) return;
        int w = (int)Math.Round(MapArt.Width * scale * dpi), h = (int)Math.Round(MapArt.Height * scale * dpi);
        if (w == 0 || h == 0) return;
        offset = new Vector(Math.Floor((ActualWidth * dpi - w) / 2) / dpi, Math.Floor((ActualHeight * dpi - h) / 2) / dpi);
        var drawing = new DrawingVisual();
        RenderOptions.SetEdgeMode(drawing, EdgeMode.Aliased);
        using (var dc = drawing.RenderOpen()) new MapArt(dc, scale, dpi).Room();
        var bitmap = new RenderTargetBitmap(w, h, 96 * dpi, 96 * dpi, PixelFormats.Pbgra32);
        bitmap.Render(drawing);
        bitmap.Freeze();
        using (var dc = room.RenderOpen()) dc.DrawImage(bitmap, new Rect(0, 0, w / dpi, h / dpi));
        room.Offset = actors.Offset = offset;
        DrawActors(clock.Elapsed.TotalSeconds);
    }

    FormattedText Text(string text, double size, Brush brush) =>
        new(text, CultureInfo.CurrentUICulture, FlowDirection.LeftToRight, font, size, brush, null, TextFormattingMode.Display, dpi);

    double Snap(double value) => Math.Round(value * dpi) / dpi;

    void Box(DrawingContext dc, Rect r, Brush fill, Brush? edge)
    {
        var u = Snap(2);
        r = new Rect(Snap(r.X), Snap(r.Y), Snap(r.Width), Snap(r.Height));
        if (edge != null)
        {
            dc.DrawRectangle(edge, null, new Rect(r.X - u, r.Y, r.Width + 2 * u, r.Height));
            dc.DrawRectangle(edge, null, new Rect(r.X, r.Y - u, r.Width, r.Height + 2 * u));
        }
        dc.DrawRectangle(fill, null, r);
    }

    void DrawActors(double now)
    {
        if (scale <= 0) return;
        lastDraw = now;
        using var dc = actors.RenderOpen();
        var art = new MapArt(dc, scale, dpi);
        art.Steam(now);
        if (hover == "board") art.Rect(169, 3, 102, 23, Highlight);
        if (hover == "coffee") art.Rect(387, 33, 17, 18, Highlight);
        Label(dc, "白板", 220, 36); Label(dc, "會議桌", 208, 197); Label(dc, "茶水間", 408, 86);

        var order = walkers.Values.OrderBy(w => w.Y).ToList();
        foreach (var w in order)
        {
            var step = w.Moving ? (int)(w.Walked * 3) % 2 + 1 : 0;
            var bob = w.Moving ? step - 1 : Math.Sin(now * 2 + w.X) > 0.6 ? 0.5 : 0;
            if (w.Agent.Presence == "offline") dc.PushOpacity(0.45);
            art.Person(w.Look, w.Facing, w.X * MapArt.Tile, w.Y * MapArt.Tile, step, bob);
            if (w.Agent.Presence == "offline") dc.Pop();
        }
        foreach (var w in order) NameTag(dc, w);

        var placed = new List<Rect>();
        var time = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        foreach (var w in order.OrderByDescending(w => w.Agent.LastMessageAt))
        {
            if (w.Agent.TypingRoom != null) TypingBubble(dc, w, now, placed);
            else if (w.Agent.LastMessage != "" && time - w.Agent.LastMessageAt < BubbleSeconds * 1000) SpeechBubble(dc, w, placed);
        }
    }

    void Label(DrawingContext dc, string text, double artX, double artY)
    {
        var label = Text(text, 11, Paper);
        var box = new Rect(artX * scale - label.Width / 2 - 6, artY * scale, label.Width + 12, label.Height + 2);
        Box(dc, box, TagBack, null);
        dc.DrawText(label, new Point(Snap(box.X + 6), Snap(box.Y + 1)));
    }

    void NameTag(DrawingContext dc, Walker w)
    {
        var name = Text(w.Agent.Id == "you" ? "你" : w.Agent.Name.Split(' ')[0], 11.5, PixelArt.Hex(w.Agent.Color));
        var dot = Snap(6);
        var width = name.Width + dot + 16;
        var x = Math.Clamp((w.X + 0.5) * MapArt.Tile * scale - width / 2, 0, MapArt.Width * scale - width);
        var box = new Rect(x, (w.Y + 1) * MapArt.Tile * scale + 2, width, name.Height + 2);
        Box(dc, box, TagBack, null);
        dc.DrawRectangle(PixelArt.Palette[w.Agent.Presence switch { "listening" => 'G', "busy" => 'Y', _ => 'D' }], null, new Rect(Snap(box.X + 5), Snap(box.Y + (box.Height - dot) / 2), dot, dot));
        dc.DrawText(name, new Point(Snap(box.X + dot + 10), Snap(box.Y + 1)));
    }

    /// <summary>Places a bubble above the person, moving it up past ones already drawn.</summary>
    Rect Bubble(DrawingContext dc, Walker w, double width, double height, List<Rect> placed)
    {
        double head = (w.Y * MapArt.Tile - 7) * scale, middle = (w.X + 0.5) * MapArt.Tile * scale;
        var box = new Rect(Math.Clamp(middle - width / 2, 4, Math.Max(4, MapArt.Width * scale - width - 4)), Math.Max(4, head - height - 8), width, height);
        for (var i = 0; i < placed.Count && box.Y > 4; i++)
            if (placed[i].IntersectsWith(box)) { box.Y = Math.Max(4, placed[i].Y - height - 8); i = -1; if (box.Y <= 4) break; }
        placed.Add(box);
        Box(dc, box, Paper, Dark);
        if (Math.Abs(box.Bottom + 8 - head) < 2)
        {
            double tail = Snap(middle - 4), bottom = Snap(box.Bottom);
            dc.DrawRectangle(Dark, null, new Rect(tail - Snap(2), bottom, Snap(12), Snap(4)));
            dc.DrawRectangle(Dark, null, new Rect(tail, bottom + Snap(4), Snap(8), Snap(2)));
            dc.DrawRectangle(Paper, null, new Rect(tail, bottom - Snap(1), Snap(8), Snap(4)));
        }
        return box;
    }

    static string BubbleText(string message)
    {
        var (text, items) = Attachment.Parse(message);
        return string.Join(" ", items.Select(a => "［" + a.Name + "］").Prepend(text.ReplaceLineEndings(" ")));
    }

    void SpeechBubble(DrawingContext dc, Walker w, List<Rect> placed)
    {
        var plain = new StringBuilder();
        var parts = StringInfo.GetTextElementEnumerator(BubbleText(w.Agent.LastMessage));
        while (parts.MoveNext())
            if (!PixelArt.Emoji.ContainsKey(parts.GetTextElement().Replace("\uFE0F", ""))) plain.Append(parts.GetTextElement());
        var content = plain.ToString().Trim();
        if (content == "") return;
        var text = Text(content, 12, Dark);
        text.MaxTextWidth = 210;
        text.MaxLineCount = 3;
        text.Trimming = TextTrimming.CharacterEllipsis;
        var box = Bubble(dc, w, text.Width + 18, text.Height + 10, placed);
        dc.DrawText(text, new Point(Snap(box.X + 9), Snap(box.Y + 5)));
    }

    void TypingBubble(DrawingContext dc, Walker w, double now, List<Rect> placed)
    {
        var box = Bubble(dc, w, 42, 20, placed);
        for (var i = 0; i < 3; i++)
        {
            var lift = (int)(now * 4) % 4 == i ? Snap(3) : 0;
            dc.DrawRectangle(PixelArt.Palette[(int)(now * 4) % 4 == i ? 'B' : 'D'], null, new Rect(Snap(box.X + 8 + i * 10), Snap(box.Y + 8) - lift, Snap(6), Snap(6)));
        }
    }
}
