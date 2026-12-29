using System.Runtime.InteropServices;
using System.Windows;

namespace PixelOffice;

public partial class App : Application
{
    [DllImport("user32.dll")] static extern bool AllowSetForegroundWindow(int processId);

    Mutex? guard;
    EventWaitHandle? showSignal;

    protected override void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);
        var client = new OfficeClient();
        var name = $@"Local\PixelOfficeNative{client.Port}";
        showSignal = new EventWaitHandle(false, EventResetMode.AutoReset, name + "Show");
        guard = new Mutex(false, name, out var first);
        if (!first)
        {
            // Already open: ask that window to come forward instead of opening another.
            AllowSetForegroundWindow(-1);
            showSignal.Set();
            Shutdown();
            return;
        }

        var window = new MainWindow(client);
        MainWindow = window;
        window.Show();
        ThreadPool.RegisterWaitForSingleObject(showSignal, (_, _) => Dispatcher.BeginInvoke(() =>
        {
            if (window.WindowState == WindowState.Minimized) window.WindowState = WindowState.Normal;
            window.Activate();
        }), null, Timeout.Infinite, false);
    }
}
