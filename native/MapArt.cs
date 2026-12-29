using System.Windows;
using System.Windows.Media;

namespace PixelOffice;

/// <summary>Draws the room and people in art pixels (16 per tile), snapped to device pixels.</summary>
public sealed class MapArt(DrawingContext dc, double scale, double dpi)
{
    public const int Tile = 16, Width = OfficeMap.Cols * Tile, Height = OfficeMap.Rows * Tile;
    static readonly Dictionary<string, Brush> brushes = [];

    static Brush B(string hex) => brushes.TryGetValue(hex, out var brush) ? brush : brushes[hex] = PixelArt.Hex(hex);

    double Snap(double art) => Math.Round(art * scale * dpi) / dpi;

    public void Rect(double x, double y, double w, double h, Brush brush)
    {
        double left = Snap(x), top = Snap(y);
        dc.DrawRectangle(brush, null, new Rect(left, top, Math.Max(0, Snap(x + w) - left), Math.Max(0, Snap(y + h) - top)));
    }

    void R(double x, double y, double w, double h, string hex) => Rect(x, y, w, h, B(hex));

    public void Room()
    {
        Floor();
        Walls();
        Rug();
        MeetingTable();
        Desk(40, 40, "#fbbf24"); Desk(296, 40, "#38bdf8"); Desk(40, 195, "#34d399"); Desk(296, 195, "#fb923c");
        Lounge();
        Shelf(126, 22);
        Plant(17, 28); Plant(17, 252); Plant(353, 252); Plant(417, 252);
        // Soft shade along the edges gives the room depth.
        R(8, 34, Width - 16, 3, "#40000000"); R(8, 37, Width - 16, 3, "#20000000");
        R(8, 34, 3, Height - 42, "#28000000"); R(Width - 11, 34, 3, Height - 42, "#28000000");
    }

    void Floor()
    {
        string[] wood = ["#6b4d39", "#664936", "#705140", "#624533"];
        var random = new Random(7);
        for (var y = 32; y < Height; y += 8)
        {
            // Staggered planks with a light top edge, a dark seam and the odd grain mark.
            for (var x = -random.Next(0, 32); x < 368;)
            {
                var length = random.Next(34, 62);
                double left = Math.Max(0, x), right = Math.Min(368, x + length);
                if (right > left)
                {
                    R(left, y, right - left, 8, wood[random.Next(wood.Length)]);
                    R(left, y, right - left, 1, "#0effffff");
                    R(left, y + 7, right - left, 1, "#30000000");
                    if (right < 368) R(right - 1, y, 1, 8, "#30000000");
                    if (right - left > 24) R(left + 6 + random.Next(0, 10), y + 3, 8, 1, "#18000000");
                }
                x += length;
            }
        }
        for (var ty = 2; ty < OfficeMap.Rows; ty++)
            for (var tx = 23; tx < OfficeMap.Cols; tx++)
            {
                R(tx * 16, ty * 16, 16, 16, (tx + ty) % 2 == 0 ? "#4a5a6b" : "#414f60");
                R(tx * 16, ty * 16, 16, 1, "#14ffffff"); R(tx * 16, ty * 16 + 15, 16, 1, "#20000000");
            }
        R(366, 32, 3, Height - 32, "#2b2436"); R(366, 32, 1, Height - 32, "#4b4058");
        // Moonlight falling through the windows.
        foreach (var x in new[] { 40, 100, 296 })
            for (var i = 0; i < 4; i++) R(x - i * 4, 36 + i * 9, 40, 9, i < 2 ? "#127fb4ff" : "#0a7fb4ff");
    }

    void Walls()
    {
        R(0, 0, Width, 34, "#3a3f5c"); R(0, 0, Width, 3, "#4b5175");
        for (var x = 4; x < Width; x += 12) R(x, 3, 1, 21, "#0affffff");
        R(0, 24, Width, 8, "#54402f"); R(0, 24, Width, 1, "#7a5d44"); R(0, 31, Width, 3, "#33261c");
        for (var x = 0; x < Width; x += 24) R(x, 25, 1, 6, "#3d2e22");
        Window(40); Window(100); Window(296); Window(392);
        // Whiteboard
        R(168, 3, 104, 25, "#262a40"); R(169, 3, 102, 23, "#b9c1d3"); R(171, 5, 98, 19, "#f6f7fb"); R(171, 5, 98, 1, "#dfe4ef");
        R(175, 8, 9, 7, "#ffd166"); R(186, 8, 9, 7, "#8ecbff"); R(175, 17, 9, 5, "#ff9f9f");
        R(200, 8, 30, 1, "#4b5470"); R(200, 11, 42, 1, "#7b849e"); R(200, 14, 24, 1, "#3478d4"); R(200, 17, 36, 1, "#7b849e"); R(200, 20, 18, 1, "#4b5470");
        R(248, 9, 14, 1, "#e0564f"); R(248, 18, 14, 1, "#e0564f"); R(248, 9, 1, 10, "#e0564f"); R(261, 9, 1, 10, "#e0564f"); R(252, 13, 6, 2, "#5fd38d");
        R(196, 26, 48, 2, "#8790a8"); R(202, 25, 6, 1, "#e0564f"); R(210, 25, 6, 1, "#3478d4"); R(218, 25, 6, 1, "#2f9e62");
        // Side and bottom walls
        R(0, 0, 8, Height, "#2c3049"); R(7, 0, 1, Height, "#454b6d");
        R(Width - 8, 0, 8, Height, "#2c3049"); R(Width - 8, 0, 1, Height, "#454b6d");
        R(0, Height - 6, Width, 6, "#2c3049"); R(8, Height - 6, Width - 16, 1, "#454b6d");
    }

    void Window(double x)
    {
        R(x - 1, 3, 42, 20, "#22263a"); R(x, 4, 40, 18, "#c9b08c"); R(x + 2, 6, 36, 14, "#16244a");
        R(x + 2, 14, 36, 6, "#22386b"); R(x + 4, 13, 5, 7, "#101a36"); R(x + 10, 10, 6, 10, "#0d1530"); R(x + 23, 12, 7, 8, "#101a36"); R(x + 31, 9, 5, 11, "#0d1530");
        R(x + 11, 12, 1, 1, "#ffd166"); R(x + 13, 15, 1, 1, "#ffd166"); R(x + 25, 14, 1, 1, "#ffd166"); R(x + 32, 11, 1, 1, "#ffd166"); R(x + 34, 14, 1, 1, "#ffd166");
        R(x + 6, 8, 1, 1, "#f4f1e8"); R(x + 28, 8, 1, 1, "#f4f1e8"); R(x + 18, 9, 1, 1, "#a9bfe8");
        R(x + 19, 4, 2, 18, "#c9b08c"); R(x - 1, 22, 42, 2, "#e2cba8");
    }

    void Rug()
    {
        R(136, 104, 144, 90, "#2a2340"); R(138, 106, 140, 86, "#4a3d74"); R(141, 109, 134, 80, "#c9a45c"); R(142, 110, 132, 78, "#3f3566");
        for (var x = 146; x < 270; x += 8) { R(x, 112, 3, 1, "#6b5aa0"); R(x, 185, 3, 1, "#6b5aa0"); }
        for (var y = 116; y < 182; y += 8) { R(144, y, 1, 3, "#6b5aa0"); R(271, y, 1, 3, "#6b5aa0"); }
    }

    void Chair(double x, double y)
    {
        R(x + 2, y + 13, 12, 3, "#40000000"); R(x + 2, y + 3, 12, 11, "#2c3350"); R(x + 3, y + 4, 10, 8, "#46527c"); R(x + 3, y + 4, 10, 1, "#6272a4");
    }

    void MeetingTable()
    {
        foreach (var (x, y) in new[] { (11, 7), (14, 7), (11, 11), (14, 11), (9, 9), (16, 9) }) Chair(x * 16, y * 16);
        R(163, 134, 96, 42, "#50000000");
        R(160, 128, 96, 42, "#5a351d"); R(160, 128, 96, 36, "#8f5a34"); R(162, 129, 92, 33, "#ab7043"); R(162, 129, 92, 1, "#cf9562");
        R(166, 138, 38, 1, "#9b6239"); R(214, 146, 34, 1, "#9b6239"); R(176, 154, 48, 1, "#9b6239");
        Laptop(174, 133, "#8ecbff"); Laptop(224, 133, "#ffb56b"); Laptop(174, 149, "#7be0a8"); Laptop(224, 149, "#d3a5ff");
        R(202, 140, 12, 9, "#f4f1e8"); R(204, 142, 8, 1, "#9aa3b8"); R(204, 144, 6, 1, "#9aa3b8"); R(204, 146, 7, 1, "#9aa3b8");
        R(196, 134, 4, 4, "#f4f1e8"); R(197, 135, 2, 2, "#6b3f22"); R(216, 153, 4, 4, "#ef5b5b"); R(217, 154, 2, 2, "#6b3f22");
    }

    void Laptop(double x, double y, string screen)
    {
        R(x, y, 14, 9, "#1c2136"); R(x + 1, y + 1, 12, 6, screen); R(x + 2, y + 2, 6, 1, "#60ffffff"); R(x + 2, y + 4, 8, 1, "#40ffffff"); R(x - 1, y + 8, 16, 2, "#8790a8");
    }

    void Desk(double x, double y, string accent)
    {
        Chair(x + 24, y + 22);
        R(x + 3, y + 6, 64, 22, "#48000000");
        R(x, y, 64, 23, "#5a351d"); R(x, y, 64, 17, "#8f5a34"); R(x + 1, y + 1, 62, 14, "#ab7043"); R(x + 1, y + 1, 62, 1, "#cf9562");
        R(x + 44, y + 18, 16, 4, "#74451f"); R(x + 51, y + 19, 2, 1, "#ffd166");
        R(x + 9, y - 7, 20, 13, "#161a2b"); R(x + 10, y - 6, 18, 10, accent); R(x + 10, y - 6, 18, 2, "#50ffffff"); R(x + 12, y - 2, 9, 1, "#80161a2b"); R(x + 12, y, 12, 1, "#80161a2b"); R(x + 17, y + 6, 4, 2, "#161a2b");
        R(x + 32, y - 7, 20, 13, "#161a2b"); R(x + 33, y - 6, 18, 10, "#25304f"); R(x + 35, y - 4, 8, 1, accent); R(x + 37, y - 2, 10, 1, "#9aa3b8"); R(x + 37, y, 6, 1, "#5fd38d"); R(x + 35, y + 2, 9, 1, accent); R(x + 40, y + 6, 4, 2, "#161a2b");
        R(x + 18, y + 9, 22, 5, "#d8dce8"); R(x + 19, y + 10, 20, 1, "#9aa3b8"); R(x + 19, y + 12, 20, 1, "#9aa3b8"); R(x + 43, y + 10, 4, 4, "#d8dce8");
        R(x + 55, y + 6, 5, 5, "#f4f1e8"); R(x + 56, y + 7, 3, 2, "#6b3f22");
        R(x + 3, y + 5, 3, 7, "#5c647a"); R(x + 2, y + 3, 6, 3, accent); R(x + 1, y + 11, 8, 2, "#38ffe9a8");
    }

    void Lounge()
    {
        // Counter with coffee machine, mugs and a tiny fridge
        R(385, 52, 46, 28, "#40000000"); R(384, 44, 48, 34, "#2f3b4c"); R(384, 44, 48, 12, "#d7dbe5"); R(384, 44, 48, 2, "#f4f1e8"); R(386, 60, 14, 16, "#3d4c61"); R(402, 60, 14, 16, "#3d4c61"); R(398, 66, 1, 4, "#d7dbe5"); R(404, 66, 1, 4, "#d7dbe5");
        R(387, 33, 17, 18, "#23283c"); R(388, 34, 15, 4, "#ef5b5b"); R(390, 35, 2, 2, "#ffd166"); R(390, 41, 11, 7, "#0f1322"); R(393, 45, 5, 4, "#f4f1e8"); R(389, 50, 13, 1, "#9aa3b8");
        R(407, 46, 4, 5, "#58a6ff"); R(413, 46, 4, 5, "#ffd166"); R(419, 30, 13, 48, "#e6e9f1"); R(419, 30, 13, 1, "#ffffff"); R(419, 48, 13, 1, "#9aa3b8"); R(421, 40, 1, 6, "#8790a8"); R(421, 51, 1, 8, "#8790a8"); R(426, 34, 3, 3, "#ef5b5b"); R(425, 39, 3, 2, "#5fd38d");
        // Rug, sofa and side table
        R(374, 126, 26, 78, "#3b4a5c"); R(376, 128, 22, 74, "#5a7186"); R(378, 130, 18, 70, "#4e6377");
        R(402, 130, 34, 76, "#40000000"); R(402, 126, 32, 76, "#7a2e1d"); R(424, 126, 10, 76, "#96402a"); R(402, 126, 32, 7, "#a94a31"); R(402, 195, 32, 7, "#a94a31");
        R(405, 134, 19, 29, "#c75f3f"); R(405, 134, 19, 1, "#e58360"); R(405, 165, 19, 29, "#c75f3f"); R(405, 165, 19, 1, "#e58360"); R(417, 137, 7, 11, "#ffd166"); R(417, 181, 7, 11, "#58a6ff");
    }

    void Shelf(double x, double y)
    {
        R(x + 2, y + 25, 22, 4, "#40000000"); R(x, y, 22, 27, "#5a351d"); R(x + 1, y + 1, 20, 25, "#38200f");
        string[] books = ["#ef5b5b", "#ffd166", "#58a6ff", "#5fd38d", "#f4f1e8", "#d3a5ff"];
        for (var row = 0; row < 3; row++)
        {
            for (var i = 0; i < 6; i++) R(x + 2 + i * 3, y + 2 + row * 8 + (i + row) % 3 % 2, 2, 6 - (i + row) % 3 % 2, books[(i * 2 + row) % 6]);
            R(x + 1, y + 8 + row * 8, 20, 1, "#8f5a34");
        }
    }

    void Plant(double x, double y)
    {
        R(x + 1, y + 16, 13, 3, "#40000000"); R(x + 3, y + 10, 9, 7, "#b5532f"); R(x + 2, y + 9, 11, 3, "#d56b41"); R(x + 4, y + 16, 7, 1, "#82371c");
        R(x + 6, y, 3, 9, "#3aa362"); R(x + 2, y + 2, 3, 6, "#2f8a51"); R(x + 10, y + 2, 3, 6, "#2f8a51"); R(x, y + 5, 4, 3, "#3aa362"); R(x + 11, y + 5, 4, 3, "#3aa362"); R(x + 4, y + 4, 7, 5, "#267343"); R(x + 7, y + 1, 1, 6, "#6fd694"); R(x + 3, y + 3, 1, 3, "#5cc282");
    }

    public void Steam(double time)
    {
        var drift = Math.Round(Math.Sin(time * 2.4));
        R(394 + drift, 28, 1, 4, "#80ffffff"); R(397 - drift, 25, 1, 4, "#50ffffff");
        // Blinking star and city light
        if ((int)(time * 1.3) % 4 != 0) R(326, 9, 1, 1, "#ffffff");
        if ((int)(time * 0.7) % 3 != 0) R(405, 15, 1, 1, "#ffd166");
    }

    public static readonly string[] Front =
    [
        "....HHHHHH....", "...HHhhHHHH...", "..HHhHHHHHHH..", "..HHHHHHHHHH..", "..HHSSSSSSHH..", "..HSSSSSSSSH..", "..HSKSSSSKSH..", "..SSKSSSSKSS..", "...SSSSSSSS...",
        "...sSSSSSSs...", "....ssssss....", "...CCCssCCC...", "..CCCCCCCCCC..", "..CcCCWWCCcC..", "..CcCCCCCCcC..", "..SsCCCCCCsS..", "....cccccc....",
    ];
    public static readonly string[] Back =
    [
        "....HHHHHH....", "...HHhhHHHH...", "..HHhHHHHHHH..", "..HHHHHHHHHH..", "..HHHHHHHHHH..", "..HHHHHHHHHH..", "..HHHHHHHHHH..", "..HHHHHHHHHH..", "...HHHHHHHH...",
        "...HHHHHHHH...", "....ssssss....", "...CCCCCCCC...", "..CCCCCCCCCC..", "..CcCCCCCCcC..", "..CcCCCCCCcC..", "..SsCCCCCCsS..", "....cccccc....",
    ];
    public static readonly string[] Side =
    [
        "....HHHHHH....", "...HHhhHHHH...", "..HHhHHHHHHH..", "..HHHHHHHHHH..", "..HHHHHSSSSS..", "..HHHHSSSSSS..", "..HHHSSSSKSS..", "..HHHSSSSKSS..", "...HHSSSSSSS..",
        "....SSSSSSs...", "....ssssss....", "....CCCCCC....", "...CCCCCCCC...", "...CCccCCCC...", "...CCccCCCC...", "...CCSSCCCC...", "....cccccc....",
    ];
    static readonly string[][] Legs =
    [
        ["....PP..PP....", "....PP..PP....", "....BB..BB...."],
        ["....PP..PP....", "....PP..BB....", "....BB........"],
        ["....PP..PP....", "....BB..PP....", "........BB...."],
    ];
    static readonly string[][] SideLegs =
    [
        [".....PPPP.....", ".....PPPP.....", ".....BBBBB...."],
        ["....PP.PPP....", "...PP...PP....", "...BB...BBB..."],
        [".....PPPP.....", ".....PPPP.....", ".....BBBBB...."],
    ];

    /// <summary>x, y is the top-left of the person's tile; step 0 stands still, 1 and 2 are walking poses.</summary>
    public void Person(Look look, string facing, double x, double y, int step, double bob)
    {
        R(x + 3, y + 13, 10, 3, "#48000000"); R(x + 2, y + 14, 12, 1, "#48000000");
        var side = facing is "left" or "right";
        Rows(look, facing == "up" ? Back : side ? Side : Front, x + 1, y - 5 - bob, facing == "left");
        Rows(look, (side ? SideLegs : Legs)[step], x + 1, y + 12, facing == "left");
    }

    void Rows(Look look, string[] rows, double left, double top, bool mirror)
    {
        for (var y = 0; y < rows.Length; y++)
            for (var x = 0; x < rows[y].Length;)
            {
                var start = x;
                var key = rows[y][x];
                while (x < rows[y].Length && rows[y][x] == key) x++;
                if (key != '.') Rect(left + (mirror ? rows[y].Length - x : start), top + y, x - start, 1, look[key]);
            }
    }
}

/// <summary>One person's colours, with shades worked out from the base ones.</summary>
public sealed class Look(Agent agent)
{
    readonly Brush hair = PixelArt.Hex(agent.HairColor), hairLight = Mix(agent.HairColor, Colors.White, 0.22),
        skin = PixelArt.Hex(agent.SkinColor), skinDark = Mix(agent.SkinColor, Colors.SaddleBrown, 0.25),
        shirt = PixelArt.Hex(agent.ShirtColor), shirtDark = Mix(agent.ShirtColor, Colors.Black, 0.25);
    static readonly Brush pants = PixelArt.Hex("#333a5c"), shoes = PixelArt.Hex("#171a29");

    static Brush Mix(string hex, Color other, double amount)
    {
        var color = ((SolidColorBrush)PixelArt.Hex(hex)).Color;
        byte Blend(byte a, byte b) => (byte)(a + (b - a) * amount);
        var brush = new SolidColorBrush(Color.FromRgb(Blend(color.R, other.R), Blend(color.G, other.G), Blend(color.B, other.B)));
        brush.Freeze();
        return brush;
    }

    public Brush this[char key] => key switch
    {
        'H' => hair, 'h' => hairLight, 'S' => skin, 's' => skinDark, 'C' => shirt, 'c' => shirtDark, 'P' => pants, 'B' => shoes, 'W' => PixelArt.Palette['W'], _ => PixelArt.Palette['K'],
    };
}
