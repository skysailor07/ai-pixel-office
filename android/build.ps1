# Builds the phone app for one computer's Tailscale address. Needs a JDK and the Android SDK.
#   .\android\build.ps1                                                 uses this computer's address
#   .\android\build.ps1 -OfficeHost my-pc.example-tailnet.ts.net
param([string]$OfficeHost)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$sdk = Join-Path $HOME 'AppData\Local\Android\Sdk'
$bt = Join-Path $sdk 'build-tools\36.0.0'
$api = Join-Path $sdk 'platforms\android-35\android.jar'
$keys = Join-Path $HOME '.android\pixeloffice'
$store = Join-Path $keys 'office.p12'
$secret = Join-Path $keys 'password.dpapi'
if (!$OfficeHost) { $OfficeHost = (tailscale status --json | ConvertFrom-Json).Self.DNSName }
$OfficeHost = "$OfficeHost".TrimEnd('.').ToLowerInvariant()
if ($OfficeHost -notmatch '^[a-z0-9-]+(\.[a-z0-9-]+)+$') { throw 'Give the Tailscale name of the office computer with -OfficeHost.' }
Push-Location $PSScriptRoot
try {
    # Start empty, so a failed step cannot leave an older APK to be copied at the end.
    Remove-Item out -Recurse -Force -ErrorAction Ignore
    New-Item -ItemType Directory -Force -Path out,out\classes | Out-Null
    # The address only goes into a copy under out, which Git ignores.
    Copy-Item res out\res -Recurse
    foreach ($file in 'out\res\values\office.xml', 'out\res\xml\network.xml') {
        (Get-Content $file -Raw).Replace('your-computer.your-tailnet.ts.net', $OfficeHost) | Set-Content $file -NoNewline
    }
    & "$bt\aapt2.exe" compile --dir out\res -o out\resources.zip
    & "$bt\aapt2.exe" link -I $api --manifest AndroidManifest.xml --java out -o out\base.apk out\resources.zip
    javac -encoding UTF-8 -source 8 -target 8 -Xlint:-options -bootclasspath "$api;$bt\core-lambda-stubs.jar" -d out\classes MainActivity.java out\net\pixeloffice\pocket\R.java
    jar cf out\app.jar -C out\classes .
    java -cp "$bt\lib\d8.jar" com.android.tools.r8.D8 --lib $api --min-api 26 --output out out\app.jar
    jar uf out\base.apk -C out classes.dex
    & "$bt\zipalign.exe" -f -p 4 out\base.apk out\aligned.apk
    New-Item -ItemType Directory -Force -Path $keys | Out-Null
    if (!(Test-Path $secret) -and !(Test-Path $store)) {
        $bytes = [byte[]]::new(32)
        [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
        ConvertTo-SecureString ([Convert]::ToBase64String($bytes)) -AsPlainText -Force |
            ConvertFrom-SecureString | Set-Content $secret
    }
    $password = Get-Content $secret | ConvertTo-SecureString
    $env:PO_SIGN_PASS = [Net.NetworkCredential]::new('', $password).Password
    if (!(Test-Path $store)) {
        keytool -genkeypair -alias pixeloffice -keyalg RSA -keysize 3072 -validity 10000 -storetype PKCS12 -keystore $store -storepass:env PO_SIGN_PASS -dname 'CN=Pixel Office'
    }
    java -jar "$bt\lib\apksigner.jar" sign --ks $store --ks-pass env:PO_SIGN_PASS --out out\PixelOffice.apk out\aligned.apk
    java -jar "$bt\lib\apksigner.jar" verify --verbose out\PixelOffice.apk
    if ($LASTEXITCODE) { throw 'The APK was not signed correctly.' }
    Copy-Item out\PixelOffice.apk ..\mobile\PixelOffice.apk -Force
} finally {
    $env:PO_SIGN_PASS = $null
    Pop-Location
}
