using System.Windows;
using System.Windows.Media;

namespace PixelOffice;

/// <summary>Draws a 12x12 hand-made glyph on whole device pixels, so it stays sharp at any display scale.</summary>
public sealed class PixelIcon : FrameworkElement
{
    const int Grid = 12;

    public static readonly DependencyProperty GlyphProperty = Register<string>(nameof(Glyph), "idle");
    public static readonly DependencyProperty TintProperty = Register<Brush>(nameof(Tint), Brushes.White);
    public static readonly DependencyProperty HairProperty = Register<Brush?>(nameof(Hair), null);
    public static readonly DependencyProperty SkinProperty = Register<Brush?>(nameof(Skin), null);
    public static readonly DependencyProperty ShirtProperty = Register<Brush?>(nameof(Shirt), null);

    static DependencyProperty Register<T>(string name, T value) => DependencyProperty.Register(name, typeof(T), typeof(PixelIcon),
        new FrameworkPropertyMetadata(value, FrameworkPropertyMetadataOptions.AffectsRender));

    public string Glyph { get => (string)GetValue(GlyphProperty); set => SetValue(GlyphProperty, value); }
    public Brush Tint { get => (Brush)GetValue(TintProperty); set => SetValue(TintProperty, value); }
    public Brush? Hair { get => (Brush?)GetValue(HairProperty); set => SetValue(HairProperty, value); }
    public Brush? Skin { get => (Brush?)GetValue(SkinProperty); set => SetValue(SkinProperty, value); }
    public Brush? Shirt { get => (Brush?)GetValue(ShirtProperty); set => SetValue(ShirtProperty, value); }

    public PixelIcon()
    {
        RenderOptions.SetEdgeMode(this, EdgeMode.Aliased);
        IsHitTestVisible = false;
    }

    protected override void OnDpiChanged(DpiScale oldDpi, DpiScale newDpi) => InvalidateVisual();

    Brush? Resolve(char key) => key switch
    {
        '.' => null,
        '#' => Tint,
        'H' => Hair,
        'S' => Skin,
        'C' => Shirt,
        _ => PixelArt.Palette[key],
    };

    protected override void OnRender(DrawingContext dc)
    {
        if (!PixelArt.Glyphs.TryGetValue(Glyph, out var rows)) return;
        var scale = VisualTreeHelper.GetDpi(this).PixelsPerDip;
        var cell = Math.Max(1, Math.Floor(Math.Min(ActualWidth, ActualHeight) * scale / Grid));
        var left = Math.Round((ActualWidth * scale - cell * Grid) / 2);
        var top = Math.Round((ActualHeight * scale - cell * Grid) / 2);
        for (var y = 0; y < Grid; y++)
            for (var x = 0; x < Grid;)
            {
                var start = x;
                var key = rows[y][x];
                while (x < Grid && rows[y][x] == key) x++;
                if (Resolve(key) is { } brush)
                    dc.DrawRectangle(brush, null, new Rect((left + start * cell) / scale, (top + y * cell) / scale, (x - start) * cell / scale, cell / scale));
            }
    }
}
