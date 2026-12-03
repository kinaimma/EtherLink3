# =====================================================================
#  SC Ether Link - personal build
#  Builds one SCEtherLink.exe with YOUR credits art and icon inside it.
#  The art can't be swapped from inside the app in this build.
#
#  1. Install Go from https://go.dev/dl/ (once).
#  2. Edit the settings below.
#  3. Double-click build-custom.bat (or run this script in PowerShell).
#  The finished exe is written to the "dist" folder next to this script.
# =====================================================================

# ---------- edit these ----------
$ArtFile  = "G:\SC Ether Link\Source\KinaHomura.mp4"   # picture or video: .mp4 .webm .gif .png .jpg .webp
$IconFile = "G:\SC Ether Link\Source\Pyra_pic.ico"          # .ico, or a square .png/.jpg (256 px or larger). "" keeps the default icon.
$OutName  = "SCEtherLink.exe"

# Where the credits box sits on the art, in percent of the art's size.
$BoxRight = 3.5    # gap from the right edge
$BoxTop   = 12     # gap from the top edge
$BoxWidth = 42     # box width (its height fits the text)
# --------------------------------

$ErrorActionPreference = "Stop"
$Here = $PSScriptRoot
function Fail($msg) { Write-Host ""; Write-Host "  $msg" -ForegroundColor Red; Write-Host ""; exit 1 }

if (-not (Get-Command go -ErrorAction SilentlyContinue)) { Fail "Go isn't installed (or isn't on PATH). Get it from https://go.dev/dl/ and run this again." }
if (-not (Test-Path -LiteralPath $ArtFile)) { Fail "Can't find the credits art: $ArtFile  (edit `$ArtFile at the top of build-custom.ps1)" }
$artExt = [IO.Path]::GetExtension($ArtFile).ToLower()
if (@(".mp4", ".webm", ".gif", ".png", ".jpg", ".jpeg", ".webp") -notcontains $artExt) { Fail "The credits art must be .mp4, .webm, .gif, .png, .jpg or .webp (got $artExt)." }
if ($IconFile -ne "" -and -not (Test-Path -LiteralPath $IconFile)) { Fail "Can't find the icon: $IconFile  (or set `$IconFile = `"`" to keep the default)" }
$artMB = [math]::Round((Get-Item -LiteralPath $ArtFile).Length / 1MB, 1)
if ($artMB -gt 60) { Write-Host "  Heads up: the art is $artMB MB, and the exe grows by that much." -ForegroundColor Yellow }

# Work on a temporary copy so the source folder stays untouched.
# %LOCALAPPDATA%, not %TEMP%: on some PCs TEMP holds an 8.3 short path (C:\Users\ABCDEF~1.XYZ\...) that PowerShell's
# Push-Location / Copy-Item / Remove-Item can't resolve.
$Work = Join-Path $env:LOCALAPPDATA ("SCEtherLink-build\" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $Work -Force | Out-Null
try {
    Write-Host "Copying the source (robocopy, about 16,000 files)..."
    # robocopy copies 16 files at a time; Copy-Item could take an hour on this many small files (antivirus scans each one).
    & robocopy $Here $Work /E /MT:16 /R:1 /W:1 /NFL /NDL /NP /NJH /XD (Join-Path $Here "dist") (Join-Path $Here ".git") (Join-Path $Here "m3d-ships") /XF build-custom.ps1 build-custom.bat *.tmp | Out-Host
    if ($LASTEXITCODE -ge 8) { Fail "Copying the source failed (robocopy code $LASTEXITCODE)." }
    New-Item -ItemType Directory -Path (Join-Path $Work "web\img") -Force | Out-Null

    Write-Host "Adding your credits art..."
    Copy-Item -LiteralPath $ArtFile -Destination (Join-Path $Work "web\img\credits-art$artExt")
    $isVideo = if ($artExt -eq ".mp4" -or $artExt -eq ".webm") { "true" } else { "false" }
    $inv = [Globalization.CultureInfo]::InvariantCulture
    $config = "/* written by build-custom.ps1 */`r`nwindow.EL_BUILD = {art:`"img/credits-art$artExt`", video:$isVideo, box:{right:$($BoxRight.ToString($inv)), top:$($BoxTop.ToString($inv)), width:$($BoxWidth.ToString($inv))}};`r`n"

    if ($IconFile -ne "") {
        Write-Host "Making the exe icon..."
        $iconExt = [IO.Path]::GetExtension($IconFile).ToLower()
        Copy-Item -LiteralPath $IconFile -Destination (Join-Path $Work "web\img\app-icon$iconExt")
        $config += "document.querySelector('link[rel=icon]')?.setAttribute('href', 'img/app-icon$iconExt');`r`n"
        Push-Location $Work
        & go run ./tools/winres -icon $IconFile -out rsrc_windows_amd64.syso
        if ($LASTEXITCODE -ne 0) { Pop-Location; Fail "Couldn't turn the icon into a Windows icon (see the message above)." }
        Pop-Location
    }
    [IO.File]::WriteAllText((Join-Path $Work "web\js\build-config.js"), $config, (New-Object Text.UTF8Encoding $false))

    Write-Host "Compiling (the first time can take a minute)..."
    $dist = Join-Path $Here "dist"
    New-Item -ItemType Directory -Path $dist -Force | Out-Null
    $out = Join-Path $dist $OutName
    Push-Location $Work
    $env:GOOS = "windows"; $env:GOARCH = "amd64"; $env:CGO_ENABLED = "0"
    & go build -trimpath -ldflags "-H windowsgui -s -w -X main.artLocked=1" -o $out .
    $code = $LASTEXITCODE
    Pop-Location
    if ($code -ne 0) { Fail "The build failed (see the messages above)." }

    # Ships and paints are appended to the exe instead of built in: Go refuses more than 2 GB of data
    # in one binary. The app reads them back from its own file (m3d.go); it's still one exe.
    $ships = Join-Path $Here "m3d-ships"
    if (Test-Path -LiteralPath $ships) {
        Write-Host "Adding the ship models (this copies about a gigabyte)..."
        Push-Location $Here
        $env:GOOS = ""; $env:GOARCH = ""
        & go run ./tools/packoverlay -exe $out -dir $ships -prefix m3d/
        $code = $LASTEXITCODE
        Pop-Location
        if ($code -ne 0) { Fail "Couldn't add the ship models to the exe (see the message above)." }
    }

    $mb = [math]::Round((Get-Item -LiteralPath $out).Length / 1MB, 1)
    Write-Host ""
    Write-Host "  Done: $out ($mb MB)" -ForegroundColor Green
    Write-Host "  Copy it next to your saves (wikelo-tracker-save.md, ether-link-settings.json) to keep everything." -ForegroundColor Green
    Write-Host ""
}
finally {
    try { Remove-Item -LiteralPath $Work -Recurse -Force -ErrorAction SilentlyContinue } catch { }
}
