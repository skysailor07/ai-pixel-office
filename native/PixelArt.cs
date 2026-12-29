using System.Windows.Media;

namespace PixelOffice;

/// <summary>All icons in the app. '.' is empty, '#' takes the tint, H/S/C are hair, skin and shirt.</summary>
public static class PixelArt
{
    public static readonly Dictionary<char, Brush> Palette = new()
    {
        ['K'] = Hex("#1b1b2a"), ['W'] = Hex("#f4f1e8"), ['Y'] = Hex("#ffd166"), ['O'] = Hex("#f58b3c"),
        ['R'] = Hex("#ef5b5b"), ['G'] = Hex("#5fd38d"), ['B'] = Hex("#58a6ff"), ['N'] = Hex("#a56a43"),
        ['L'] = Hex("#aab3c8"), ['D'] = Hex("#5c647a"),
    };

    public static Brush Hex(string value)
    {
        Color color;
        try { color = (Color)ColorConverter.ConvertFromString(value); }
        catch (FormatException) { color = Colors.LightGray; }
        var brush = new SolidColorBrush(color);
        brush.Freeze();
        return brush;
    }

    /// <summary>Emoji in chat text that are swapped for our own drawings.</summary>
    public static readonly Dictionary<string, string> Emoji = new()
    {
        ["😀"] = "smile", ["😃"] = "smile", ["😄"] = "smile", ["😁"] = "smile", ["😆"] = "smile", ["😊"] = "smile", ["🙂"] = "smile",
        ["🎉"] = "party", ["🎊"] = "party", ["📋"] = "clipboard", ["📝"] = "clipboard", ["✅"] = "check", ["☑"] = "check", ["✔"] = "check",
        ["❤"] = "heart", ["👍"] = "thumb", ["🚀"] = "rocket", ["🔥"] = "fire", ["⚠"] = "warning", ["☕"] = "coffee",
        ["💡"] = "thinking", ["💬"] = "discussing", ["🔍"] = "reviewing", ["🔎"] = "reviewing", ["💻"] = "coding", ["🖥"] = "coding",
    };

    public static readonly Dictionary<string, string[]> Glyphs = new()
    {
        ["file"] = ["..WWWWWWW...", "..WLLLLLWW..", "..WWWWWWWLW.", "..WDDDDWWWW.", "..WWWWWWWWW.", "..WDDDDDDWW.", "..WWWWWWWWW.", "..WDDDDDDWW.", "..WWWWWWWWW.", "..WDDDDWWWW.", "..WWWWWWWWW.", "............"],
        ["minimize"] = ["............", "............", "............", "............", "............", "............", "............", "............", ".##########.", ".##########.", "............", "............"],
        ["maximize"] = ["............", ".##########.", ".##########.", ".#........#.", ".#........#.", ".#........#.", ".#........#.", ".#........#.", ".#........#.", ".#........#.", ".##########.", "............"],
        ["clip"] = ["......###...", ".....#...#..", "....#..#.#..", "...#..#..#..", "..#..#..#...", ".#..#..#....", ".#.#..#.....", ".#.#.#..#...", ".#..#..#....", "..#...#.....", "...###......", "............"],
        ["listening"] = ["............", "...GGGGGG...", "..GG....GG..", ".GG......GG.", ".G........G.", ".G........G.", "GGG......GGG", "GGG......GGG", "GGG......GGG", "GGG......GGG", ".G........G.", "............"],
        ["busy"] = [".YYYYYYYYYY.", "..YWWWWWWY..", "..YWOOOOWY..", "...YWOOWY...", "....YWWY....", ".....YY.....", "....YWWY....", "...YWOWWY...", "..YWWOWWWY..", "..YWOOOOWY..", ".YYYYYYYYYY.", "............"],
        ["plus"] = ["............", ".....##.....", ".....##.....", ".....##.....", ".....##.....", ".##########.", ".##########.", ".....##.....", ".....##.....", ".....##.....", ".....##.....", "............"],
        ["pencil"] = ["........##..", ".......####.", "......#.####", ".....###.##.", "....#####...", "...#####....", "..#####.....", ".#####......", ".####.......", ".##.........", "............", "............"],
        ["trash"] = ["....####....", ".##########.", "............", "..########..", "..##.##.##..", "..##.##.##..", "..##.##.##..", "..##.##.##..", "..##.##.##..", "..########..", "..########..", "............"],
        ["copy"] = ["............", "..#######...", "..#.....#...", "..#.#######.", "..#.#.....#.", "..#.#.###.#.", "..#.#.....#.", "..#.#.###.#.", "..###.....#.", "....#.....#.", "....#######.", "............"],
        ["folder"] = ["............", ".OOOO.......", ".OOOOOO.....", ".OOOOOOOOOO.", ".OYYYYYYYYO.", ".OYYYYYYYYO.", ".OYYYYYYYYO.", ".OYYYYYYYYO.", ".OYYYYYYYYO.", ".OOOOOOOOOO.", "............", "............"],
        ["room"] = ["..NNNNNNNN..", "..NOOOOOON..", "..NOOOOOON..", "..NOOOOOON..", "..NOOOOOON..", "..NOOOOOON..", "..NOOOOYON..", "..NOOOOYON..", "..NOOOOOON..", "..NOOOOOON..", "..NOOOOOON..", "DDDDDDDDDDDD"],
        ["table"] = ["............", "............", ".NNNNNNNNNN.", "NOOOOOOOOOON", "NOOOOOOOOOON", ".NNNNNNNNNN.", "..NN....NN..", "..NN....NN..", "..NN....NN..", "..NN....NN..", "............", "............"],
        ["board"] = ["LLLLLLLLLLLL", "LWWWWWWWWWWL", "LWBBBBWWWWWL", "LWWWWWWWWWWL", "LWDDDDDDWWWL", "LWWWWWWWWWWL", "LWDDDDWWYYWL", "LWWWWWWWYYWL", "LLLLLLLLLLLL", "...D....D...", "..D......D..", "............"],
        ["avatar"] = ["..HHHHHHHH..", ".HHHHHHHHHH.", ".HHHHHHHHHH.", ".HSSSSSSSSH.", ".HSSSSSSSSH.", ".SSKSSSSKSS.", ".SSKSSSSKSS.", "..SSSSSSSS..", "..SSSKKSSS..", "...SSSSSS...", ".CCCCCCCCCC.", "CCCCCWWCCCCC"],
        ["office"] = ["............", ".BBBBBBBBBB.", ".BYYBYYBYYB.", ".BYYBYYBYYB.", ".BBBBBBBBBB.", ".BYYBYYBYYB.", ".BYYBYYBYYB.", ".BBBBBBBBBB.", ".BYYBNNBYYB.", ".BYYBNNBYYB.", ".BBBBNNBBBB.", "DDDDDDDDDDDD"],
        ["send"] = ["............", ".##.........", ".####.......", "..#####.....", "..#######...", "...########.", "...########.", "..#######...", "..#####.....", ".####.......", ".##.........", "............"],
        ["reply"] = ["............", "....#.......", "...##.......", "..#######...", ".#########..", "..########..", "...##...###.", "....#....##.", ".........##.", ".........##.", "............", "............"],
        ["close"] = ["............", "............", "..##....##..", "..###..###..", "...######...", "....####....", "....####....", "...######...", "..###..###..", "..##....##..", "............", "............"],
        ["down"] = ["............", "....####....", "....####....", "....####....", "....####....", ".##########.", "..########..", "...######...", "....####....", ".....##.....", "............", "............"],
        ["idle"] = ["............", "............", "....GGGG....", "...GGGGGG...", "..GGWGGGGG..", "..GGGGGGGG..", "..GGGGGGGG..", "..GGGGGGGG..", "...GGGGGG...", "....GGGG....", "............", "............"],
        ["offline"] = ["............", "............", "....DDDD....", "...D....D...", "..D......D..", "..D......D..", "..D......D..", "..D......D..", "...D....D...", "....DDDD....", "............", "............"],
        ["thinking"] = ["....YYYY....", "...YYYYYY...", "..YYWYYYYY..", "..YWYYYYYY..", "..YYYYYYYY..", "..YYYYYYYY..", "...YYYYYY...", "....YYYY....", "....LLLL....", "....DDDD....", "....LLLL....", ".....DD....."],
        ["coding"] = ["............", ".LLLLLLLLLL.", ".LKKKKKKKKL.", ".LKGGKKKKKL.", ".LKKKGGGKKL.", ".LKGGGKKKKL.", ".LKKKKKKKKL.", ".LLLLLLLLLL.", ".....LL.....", "...DDDDDD...", "............", "............"],
        ["discussing"] = ["............", ".WWWWWWWWWW.", "WWWWWWWWWWWW", "WWWWWWWWWWWW", "WWKKWKKWKKWW", "WWKKWKKWKKWW", "WWWWWWWWWWWW", "WWWWWWWWWWWW", ".WWWWWWWWWW.", "..WWW.......", "..WW........", "..W........."],
        ["reviewing"] = ["...LLLL.....", "..LBBBBL....", ".LBWBBBBL...", ".LWBBBBBL...", ".LBBBBBBL...", ".LBBBBBBL...", "..LBBBBL....", "...LLLLNN...", ".......NNN..", "........NNN.", ".........NN.", "............"],
        ["coffee"] = ["...L..L.....", "..L..L......", "...L..L.....", "............", ".WWWWWWWW...", ".WNNNNNNWWW.", ".WWWWWWWW.W.", ".WWWWWWWW.W.", ".WWWWWWWWWW.", ".WWWWWWWW...", "..WWWWWW....", "DDDDDDDDDD.."],
        ["smile"] = ["...YYYYYY...", "..YYYYYYYY..", ".YYYYYYYYYY.", "YYYKYYYYKYYY", "YYYKYYYYKYYY", "YYYYYYYYYYYY", "YYKYYYYYYKYY", "YYYKKKKKKYYY", ".YYYWWWWYYY.", "..YYYYYYYY..", "...YYYYYY...", "............"],
        ["party"] = [".B....R...Y.", "...Y....G...", ".....O.....B", "..R...YY....", "...YOYY.....", "...OYYOY..R.", "..YYOYYY....", "..OYYOY..G..", ".YYOYY......", ".OYYY.......", "YYO.........", "YY.........."],
        ["clipboard"] = ["....LLLL....", ".NNNLLLLNNN.", ".NWWWWWWWWN.", ".NWDDDDDWWN.", ".NWWWWWWWWN.", ".NWDDDDDDWN.", ".NWWWWWWWWN.", ".NWDDDDWWWN.", ".NWWWWWWWWN.", ".NWDDDDDWWN.", ".NNNNNNNNNN.", "............"],
        ["check"] = ["GGGGGGGGGGGG", "GGGGGGGGGGGG", "GGGGGGGGGWGG", "GGGGGGGGWWGG", "GGGGGGGWWWGG", "GWWGGGWWWGGG", "GWWWGWWWGGGG", "GGWWWWWGGGGG", "GGGWWWGGGGGG", "GGGGWGGGGGGG", "GGGGGGGGGGGG", "GGGGGGGGGGGG"],
        ["heart"] = ["............", "..RRR..RRR..", ".RWWRRRRRRR.", ".RWRRRRRRRR.", ".RRRRRRRRRR.", ".RRRRRRRRRR.", "..RRRRRRRR..", "...RRRRRR...", "....RRRR....", ".....RR.....", "............", "............"],
        ["thumb"] = [".....YY.....", "....YYY.....", "....YYY.....", "...YYYY.....", "BBYYYYYYYYY.", "BBYYYYYYYYYY", "BBYYYYYYYYY.", "BBYYYYYYYYYY", "BBYYYYYYYYY.", "BBYYYYYYYY..", "............", "............"],
        ["rocket"] = [".....WW.....", "....WWWW....", "....WWWW....", "...WWBBWW...", "...WWBBWW...", "...WWWWWW...", "..RWWWWWWR..", ".RRWWWWWWRR.", ".RR.WWWW.RR.", ".....OO.....", "....OYYO....", ".....OO....."],
        ["fire"] = [".....R......", ".....RR.....", "....RRR..R..", "...RRRR.RR..", "..RRORRRRR..", "..RROORRRRR.", ".RROOOROORR.", ".RROYOOOORR.", ".ROOYYYOORR.", "..ROYYYYOR..", "...OYYYOR...", "............"],
        ["warning"] = ["............", ".....YY.....", "....YYYY....", "....YKKY....", "...YYKKYY...", "...YYKKYY...", "..YYYKKYYY..", "..YYYYYYYY..", ".YYYYKKYYYY.", ".YYYYYYYYYY.", "............", "............"],
    };
}
