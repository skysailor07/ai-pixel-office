using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;

namespace PixelOffice;

/// <summary>A border with notched pixel corners and a darker bottom edge, drawn on whole device pixels.</summary>
public sealed class PixelFrame : Border
{
    static readonly Brush Shade = PixelArt.Hex("#38000000");

    public PixelFrame()
    {
        BorderThickness = new Thickness(2);
        RenderOptions.SetEdgeMode(this, EdgeMode.Aliased);
    }

    protected override void OnDpiChanged(DpiScale oldDpi, DpiScale newDpi) => InvalidateVisual();

    protected override void OnRender(DrawingContext dc)
    {
        var scale = VisualTreeHelper.GetDpi(this).PixelsPerDip;
        var u = Math.Round(2 * scale) / scale;
        double w = ActualWidth, h = ActualHeight;
        if (w < 4 * u || h < 4 * u) return;
        // Only the edges: a filled box would show through a transparent background.
        dc.DrawRectangle(BorderBrush, null, new Rect(u, 0, w - 2 * u, u));
        dc.DrawRectangle(BorderBrush, null, new Rect(u, h - u, w - 2 * u, u));
        dc.DrawRectangle(BorderBrush, null, new Rect(0, u, u, h - 2 * u));
        dc.DrawRectangle(BorderBrush, null, new Rect(w - u, u, u, h - 2 * u));
        dc.DrawRectangle(Background, null, new Rect(u, u, w - 2 * u, h - 2 * u));
        if (Background is SolidColorBrush { Color.A: > 0 }) dc.DrawRectangle(Shade, null, new Rect(u, h - 2 * u, w - 2 * u, u));
    }
}
