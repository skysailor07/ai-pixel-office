$ErrorActionPreference = 'Stop'
Push-Location $PSScriptRoot
try {
$zip = Join-Path $PSScriptRoot 'webview.zip'
if (!(Test-Path $zip)) {
    Invoke-WebRequest -UseBasicParsing 'https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.3537.50/microsoft.web.webview2.1.0.3537.50.nupkg' -OutFile $zip
}
if ((Get-FileHash $zip).Hash -ne '5EA526BBD728ADDA0DA4D31219267E96460494A427E4894C4E09D9F320F4B9AA') { throw 'Unexpected WebView2 SDK hash' }
Add-Type -AssemblyName System.IO.Compression.FileSystem
$sdk = [IO.Compression.ZipFile]::OpenRead($zip)
try {
    foreach ($name in 'lib/net462/Microsoft.Web.WebView2.Core.dll','lib/net462/Microsoft.Web.WebView2.WinForms.dll','build/native/x64/WebView2Loader.dll','LICENSE.txt') {
        $entry = $sdk.GetEntry($name)
        [IO.Compression.ZipFileExtensions]::ExtractToFile($entry,(Join-Path $PSScriptRoot $entry.Name),$true)
    }
} finally { $sdk.Dispose() }
& "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:winexe /platform:x64 /codepage:65001 /out:PixelOffice.exe /r:Microsoft.Web.WebView2.Core.dll /r:Microsoft.Web.WebView2.WinForms.dll /r:System.Net.Http.dll /r:System.Web.Extensions.dll Office.cs
if ($LASTEXITCODE) { throw 'Build failed' }
} finally { Pop-Location }
