namespace PixelOffice;

/// <summary>Which tiles can be walked on, and routes around the furniture.</summary>
public static class OfficeMap
{
    public const int Cols = 28, Rows = 18;
    static readonly bool[,] blocked = new bool[Cols, Rows];

    static OfficeMap()
    {
        void Block(int x1, int y1, int x2, int y2)
        {
            for (var x = x1; x <= x2; x++) for (var y = y1; y <= y2; y++) blocked[x, y] = true;
        }
        Block(0, 0, 27, 1); Block(0, 0, 0, 17); Block(27, 0, 27, 17); Block(0, 17, 27, 17);
        Block(10, 8, 15, 10);                                               // meeting table
        Block(2, 2, 6, 3); Block(18, 2, 22, 3); Block(2, 12, 6, 13); Block(18, 12, 22, 13); // desks
        Block(24, 2, 26, 4);                                                // coffee counter
        Block(1, 2, 1, 2); Block(1, 16, 1, 16); Block(22, 16, 22, 16); Block(26, 16, 26, 16); Block(8, 2, 8, 2); // plants, shelf
    }

    public static bool CanWalk(int x, int y) => x is >= 0 and < Cols && y is >= 0 and < Rows && !blocked[x, y];

    /// <summary>The walkable tile closest to the given one.</summary>
    public static (int X, int Y) Nearest(int x, int y)
    {
        var best = (X: 13, Y: 12);
        var distance = int.MaxValue;
        for (var i = 1; i < Cols - 1; i++)
            for (var j = 2; j < Rows - 1; j++)
            {
                var d = (i - x) * (i - x) + (j - y) * (j - y);
                if (d < distance && CanWalk(i, j)) (best, distance) = ((i, j), d);
            }
        return best;
    }

    /// <summary>Shortest route, excluding the start. Goes straight there when no route exists.</summary>
    public static Queue<(int X, int Y)> Route((int X, int Y) from, (int X, int Y) to)
    {
        var previous = new Dictionary<(int, int), (int X, int Y)> { [from] = from };
        var open = new Queue<(int X, int Y)>([from]);
        while (open.TryDequeue(out var at) && at != to)
            foreach ((int X, int Y) next in new[] { (at.X + 1, at.Y), (at.X - 1, at.Y), (at.X, at.Y + 1), (at.X, at.Y - 1) })
                if ((CanWalk(next.X, next.Y) || next == to) && previous.TryAdd(next, at)) open.Enqueue(next);
        if (!previous.ContainsKey(to)) return new([to]);
        var path = new List<(int X, int Y)>();
        for (var at = to; at != from; at = previous[at]) path.Add(at);
        path.Reverse();
        return new(path);
    }
}
