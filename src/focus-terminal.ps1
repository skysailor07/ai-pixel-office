# Brings a terminal window forward: the one that holds a process, or one with a matching tab. Prints "focused" when it worked.
param([int]$Id, [string]$Title)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -Namespace Office -Name Native -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr w); [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr w, int c); [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr w);'
$A = [Windows.Automation.AutomationElement]
$tabType = New-Object Windows.Automation.PropertyCondition($A::ControlTypeProperty, [Windows.Automation.ControlType]::TabItem)

$owners = @()
if ($Id) {
    $parents = @{}
    foreach ($p in Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId) { $parents[[int]$p.ProcessId] = [int]$p.ParentProcessId }
    for ($at = $Id; $at -and $owners -notcontains $at; $at = $parents[$at]) { $owners += $at }
} else { $owners = @(Get-Process WindowsTerminal -ErrorAction SilentlyContinue | ForEach-Object Id) }

$windows = @($A::RootElement.FindAll('Children', [Windows.Automation.Condition]::TrueCondition) | Where-Object { $owners -contains $_.Current.ProcessId -and $_.Current.NativeWindowHandle })
$window = $null
if ($Title) {
    foreach ($w in $windows) {
        $tab = $w.FindAll('Descendants', $tabType) | Where-Object { $_.Current.Name.Contains($Title) } | Select-Object -First 1
        if ($tab) { $tab.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Select(); $window = $w; break }
    }
}
# Without a process id only a matching tab is proof that this is the right window.
if (!$window -and $Id) { $window = $windows | Sort-Object { $owners.IndexOf($_.Current.ProcessId) } | Select-Object -First 1 }
if (!$window) { exit 1 }
$handle = [IntPtr]$window.Current.NativeWindowHandle
if ([Office.Native]::IsIconic($handle)) { [void][Office.Native]::ShowWindow($handle, 9) }
[void][Office.Native]::SetForegroundWindow($handle)
'focused'
