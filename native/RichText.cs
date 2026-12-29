using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Media;

namespace PixelOffice;

/// <summary>Fills a TextBlock from chat text: colours @mentions and swaps known emoji for pixel art.</summary>
public static partial class RichText
{
    public static readonly Dictionary<string, Brush> MentionColors = new() { ["all"] = PixelArt.Palette['W'] };

    public static readonly DependencyProperty SourceProperty = DependencyProperty.RegisterAttached("Source", typeof(string), typeof(RichText),
        new PropertyMetadata("", (d, e) => Fill((TextBlock)d, (string?)e.NewValue ?? "")));
    public static string GetSource(DependencyObject d) => (string)d.GetValue(SourceProperty);
    public static void SetSource(DependencyObject d, string value) => d.SetValue(SourceProperty, value);

    [GeneratedRegex("@([a-zA-Z0-9_-]+)")] private static partial Regex Mention();

    static void Fill(TextBlock block, string text)
    {
        SelectableText.Enable(block);
        block.Inlines.Clear();
        var end = 0;
        foreach (Match match in Mention().Matches(text))
        {
            if (!MentionColors.TryGetValue(match.Groups[1].Value.ToLowerInvariant(), out var color)) continue;
            AddText(block, text[end..match.Index]);
            block.Inlines.Add(new Run(match.Value) { Foreground = color, FontWeight = FontWeights.Bold });
            end = match.Index + match.Length;
        }
        AddText(block, text[end..]);
    }

    static void AddText(TextBlock block, string text)
    {
        var plain = new StringBuilder();
        void Flush()
        {
            if (plain.Length > 0) block.Inlines.Add(new Run(plain.ToString()));
            plain.Clear();
        }
        var elements = StringInfo.GetTextElementEnumerator(text);
        while (elements.MoveNext())
        {
            var element = elements.GetTextElement();
            if (PixelArt.Emoji.TryGetValue(element.Replace("\uFE0F", ""), out var glyph))
            {
                Flush();
                block.Inlines.Add(new InlineUIContainer(new PixelIcon { Glyph = glyph, Tag = element, Width = 20, Height = 20, Margin = new Thickness(1, 0, 1, -4) })
                    { BaselineAlignment = BaselineAlignment.Baseline });
            }
            else plain.Append(element);
        }
        Flush();
    }
}
