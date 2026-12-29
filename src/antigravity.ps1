# Starts a new Antigravity conversation in the right project and sends one message, or shows an existing conversation.
# It reads the message box and presses the send button through UI Automation, never the keyboard, so it cannot type into
# another window. Anything unexpected stops it before sending. Prints {"sent":bool,"reason":string}.
param([Parameter(Mandatory)][string]$Job)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$A = [Windows.Automation.AutomationElement]
$Types = [Windows.Automation.ControlType]
$data = Get-Content -Raw -Encoding UTF8 -LiteralPath $Job | ConvertFrom-Json
Remove-Item -LiteralPath $Job

function Finish($sent, $reason) { @{ sent = $sent; reason = $reason } | ConvertTo-Json -Compress; exit 0 }
function Is($property, $value) { New-Object Windows.Automation.PropertyCondition($property, $value) }
function Get-Value($element) {
    $pattern = $null
    if ($element -and $element.TryGetCurrentPattern([Windows.Automation.ValuePattern]::Pattern, [ref]$pattern)) { $pattern.Current.Value } else { '' }
}
function Get-Plain($text) { ($text -replace '[\s\u200B\uFEFF\uFFFC]+', '') }
function Invoke-Element($element) { $element.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke() }
function Get-Hub {
    $ids = @(Get-Process Antigravity -ErrorAction SilentlyContinue | ForEach-Object Id)
    foreach ($window in $A::RootElement.FindAll('Children', (Is $A::ClassNameProperty 'Chrome_WidgetWin_1'))) {
        if ($ids -notcontains $window.Current.ProcessId) { continue }
        foreach ($page in $window.FindAll('Descendants', (Is $A::ControlTypeProperty $Types::Document))) {
            if ((Get-Value $page) -match '^http://127\.0\.0\.1:\d+/') { return $page }
        }
    }
}
function Get-Button($page) {
    foreach ($button in $page.FindAll('Descendants', (Is $A::ControlTypeProperty $Types::Button))) {
        if ($button.Current.ClassName -match '(^|\s)agy-send-button(\s|$)') { return $button }
    }
}
# The message box is the only text box next to a send button.
function Get-Box($page) {
    $boxes = @($page.FindAll('Descendants', (Is $A::ControlTypeProperty $Types::ComboBox)) | Where-Object { $_.Current.ClassName -match 'cursor-text' })
    if ($boxes.Count -eq 1) { $boxes[0] }
}
function Wait-For([scriptblock]$check, [double]$seconds) {
    $watch = [Diagnostics.Stopwatch]::StartNew()
    do {
        try { $found = & $check } catch { $found = $null } # elements vanish while the page redraws
        if ($found) { return $found }
        Start-Sleep -Milliseconds 250
    } while ($watch.Elapsed.TotalSeconds -lt $seconds)
}

# Shows an existing conversation by pressing its link in the sidebar, which carries the conversation's id.
if ($data.open) {
    Add-Type -Namespace Office -Name Native -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr w); [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr w, int c); [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr w);'
    $target = "^http://127\.0\.0\.1:\d+/c/$([regex]::Escape($data.open))([?#]|$)"
    function Find-Link { (Get-Hub).FindAll('Descendants', (Is $A::ControlTypeProperty $Types::Hyperlink)) | Where-Object { (Get-Value $_) -match $target } | Select-Object -First 1 }
    # Folded sections and projects leave their links out of the page.
    function Open-Folded($names) {
        foreach ($button in (Get-Hub).FindAll('Descendants', (Is $A::ControlTypeProperty $Types::Button))) {
            $fold = $null
            if ($names -contains $button.Current.Name -and $button.TryGetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$fold) -and
                $fold.Current.ExpandCollapseState -eq 'Collapsed') { $fold.Expand() }
        }
    }
    $page = Wait-For { Get-Hub } 3 # the first look at a window that nobody has read yet can come back empty
    if (!$page) { Start-Process 'antigravity://open'; $page = Wait-For { Get-Hub } 40 }
    if (!$page) { Finish $false 'no-window' }
    $walker = [Windows.Automation.TreeWalker]::ControlViewWalker
    for ($window = $page; $window -and $window.Current.ClassName -ne 'Chrome_WidgetWin_1'; ) { $window = $walker.GetParent($window) }
    if ($window) {
        $handle = [IntPtr]$window.Current.NativeWindowHandle
        if ([Office.Native]::IsIconic($handle)) { [void][Office.Native]::ShowWindow($handle, 9) }
        [void][Office.Native]::SetForegroundWindow($handle)
    }
    if ((Get-Value $page) -match $target) { Finish $true '' }
    $item = Wait-For { Find-Link } 2
    if (!$item) {
        Open-Folded @('專案', 'Projects', '對話', 'Conversations')
        Start-Sleep -Milliseconds 400
        if ($data.folder) { Open-Folded @($data.folder) }
        $item = Wait-For { Find-Link } 4
    }
    if (!$item) { Finish $false 'not-listed' }
    Invoke-Element $item
    if (Wait-For { (Get-Value (Get-Hub)) -match $target } 8) { Finish $true '' }
    Finish $false 'not-opened'
}

$link = 'antigravity://open?prompt=' + [uri]::EscapeDataString($data.prompt)
if (!$data.project) { Start-Process $link; Finish $false 'no-project' }

$page = Get-Hub
if (!$page) { Start-Process 'antigravity://open'; $page = Wait-For { Get-Hub } 40 }
if (!$page) { Finish $false 'no-window' }

$target = "[?&]project=$([regex]::Escape($data.project))(&|$)"
$new = Wait-For { $page.FindAll('Descendants', (Is $A::ControlTypeProperty $Types::Hyperlink)) | Where-Object { (Get-Value $_) -match $target } | Select-Object -First 1 } 10
if (!$new) { Start-Process $link; Finish $false 'no-project' }
Invoke-Element $new
if (!(Wait-For { (Get-Value (Get-Hub)) -match $target } 8)) { Finish $false 'not-opened' }
Start-Sleep -Milliseconds 600

$wanted = Get-Plain $data.prompt
$box = (Get-Box (Get-Hub))
if (!$box) { Start-Process $link; Finish $false 'no-box' }
$draft = Get-Plain (Get-Value $box)
# The link adds to whatever is already in the box, so leave a message the user is still writing alone.
if ($draft -and $draft -ne $wanted) { Finish $false 'has-draft' }

if (!$draft) { Start-Process $link }
$ready = Wait-For {
    $page = Get-Hub
    ((Get-Value $page) -match $target) -and ((Get-Plain (Get-Value (Get-Box $page))) -eq $wanted) -and (Get-Button $page).Current.IsEnabled
} 10
if (!$ready) { Finish $false 'not-filled' }
Invoke-Element (Get-Button (Get-Hub))
if (Wait-For { (Get-Value (Get-Hub)) -match '/c/[0-9a-f-]{36}' } 12) { Finish $true '' }
Finish $false 'not-confirmed'
