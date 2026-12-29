using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Input;

namespace PixelOffice;

/// <summary>Lets the text of a TextBlock be selected with the mouse and copied, as in a read-only text box.</summary>
public static class SelectableText
{
    // WPF has this for its own text boxes but keeps it internal. If a later version changes it, text is only not selectable.
    const BindingFlags Any = BindingFlags.Instance | BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic;
    static readonly Type? Editor = typeof(TextBlock).Assembly.GetType("System.Windows.Documents.TextEditor");
    static readonly PropertyInfo? Container = typeof(TextBlock).GetProperty("TextContainer", Any);
    static readonly PropertyInfo? Selected = Editor?.GetProperty("Selection", Any);
    static readonly bool Ready = Register();

    static readonly DependencyProperty EditorProperty = DependencyProperty.RegisterAttached("Editor", typeof(object), typeof(SelectableText));

    static bool Register()
    {
        try
        {
            if (Editor == null || Container == null || Selected == null) return false;
            var register = Editor.GetMethod("RegisterCommandHandlers", Any, [typeof(Type), typeof(bool), typeof(bool), typeof(bool)]);
            register!.Invoke(null, [typeof(TextBlock), true, true, true]);
            return true;
        }
        catch (Exception error) when (error is TargetInvocationException or NullReferenceException or AmbiguousMatchException) { return false; }
    }

    public static void Enable(TextBlock block)
    {
        if (!Ready || block.GetValue(EditorProperty) != null) return;
        try
        {
            var container = Container!.GetValue(block)!;
            var editor = Activator.CreateInstance(Editor!, Any, null, [container, block, false], null)!;
            Editor!.GetProperty("IsReadOnly", Any)!.SetValue(editor, true);
            var view = container.GetType().GetProperty("TextView", Any)!.GetValue(container);
            Editor.GetProperty("TextView", Any)!.SetValue(editor, view);
            block.SetValue(EditorProperty, editor);
        }
        catch (Exception error) when (error is TargetInvocationException or NullReferenceException or MissingMethodException) { return; }
        block.Focusable = true;
        block.FocusVisualStyle = null;
        block.Cursor = Cursors.IBeam;
        KeyboardNavigation.SetIsTabStop(block, false);
        // The built-in copy would leave out the emoji, which are drawn as pictures here.
        block.CommandBindings.Add(new CommandBinding(ApplicationCommands.Copy, (_, e) =>
        {
            e.Handled = true;
            if (Window.GetWindow(block) is MainWindow window && TextOf(block) is { Length: > 0 } text) window.Copy(text);
        }, (_, e) => { e.CanExecute = TextOf(block) != ""; e.Handled = true; }));
    }

    /// <summary>The selected part of the text, or nothing.</summary>
    public static string TextOf(TextBlock block)
    {
        if (block.GetValue(EditorProperty) is not { } editor || Selected!.GetValue(editor) is not TextSelection { IsEmpty: false } selection) return "";
        var text = new StringBuilder();
        for (var at = selection.Start; at != null && at.CompareTo(selection.End) < 0; at = at.GetNextContextPosition(LogicalDirection.Forward))
        {
            var kind = at.GetPointerContext(LogicalDirection.Forward);
            if (kind == TextPointerContext.Text)
            {
                var run = at.GetTextInRun(LogicalDirection.Forward);
                text.Append(run, 0, Math.Min(run.Length, at.GetOffsetToPosition(selection.End)));
            }
            else if (kind == TextPointerContext.EmbeddedElement && at.GetAdjacentElement(LogicalDirection.Forward) is FrameworkElement { Tag: string emoji }) text.Append(emoji);
            else if (kind == TextPointerContext.ElementStart && at.GetAdjacentElement(LogicalDirection.Forward) is LineBreak) text.Append('\n');
        }
        return text.ToString();
    }
}
