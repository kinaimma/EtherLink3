# =====================================================================
#  SC Ether Link 3 - personal build
#  Builds one SCEtherLink.exe with YOUR credits art and icon inside it.
#  No game data goes into the exe: the app builds it from your game files (or an imported game cache).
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

# ---------- game cache set versions (cacheversions.go) ----------
# The app rebuilds a cache set when its version differs from the one the cache was built with. This shows the
# versions, which sets' builder files changed since the last bump (cacheversions.lock keeps their fingerprints),
# and asks which sets to bump. The sets drawn from another (the pictures) are rebuilt with it on their own.
$verFile  = Join-Path $Here "app\cacheversions.go"
$lockFile = Join-Path $Here "cacheversions.lock"
$readers  = @("internal/ivo", "internal/anim", "internal/mtl", "internal/tex", "internal/p4k", "internal/dcb", "internal/zstd")
$modelSets = @("ships", "cargo", "intel", "weapons", "fps", "outfits", "paints", "gamedata")
$setFiles = [ordered]@{
    "ships"    = @("internal/live/live.go", "internal/live/subparts.go", "internal/live/gear.go", "internal/live/fold.go", "internal/live/ships.go", "internal/live/interior.go", "internal/live/hardpoints.go", "internal/live/openings.go", "internal/live/subgeo.go", "internal/live/selection.go", "app/gamedata/live/openings.json", "app/gamedata/live/ships.json")
    "cargo"    = @("internal/live/cargo.go", "internal/live/crates.go")
    "intel"    = @("internal/live/hull.go")
    "weapons"  = @("internal/live/library.go", "internal/live/selection.go")
    "fps"      = @("internal/live/fps.go", "internal/live/selection.go")
    "outfits"  = @("internal/live/outfit.go")
    "paints"   = @("internal/live/paints.go")
    "gamedata" = @("internal/live/wikelo.go", "internal/live/mining.go", "internal/live/keybinds.go", "internal/live/factions.go", "internal/live/uiasset.go", "internal/live/loot.go", "internal/live/starmap.go", "internal/live/components.go", "internal/live/weaponstats.go", "internal/live/armor.go", "internal/live/places.go", "internal/live/station.go", "internal/live/stationlo.go")
    "pictures" = @("app/web/js/m3d/viewer.js", "app/web/js/m3d/mat2.js", "app/web/js/m3d/meshworker.js", "app/web/js/core.js#ShipPics")
}
$picSets = @("pictures", "itempics", "outfitpics")

function Get-TextHash([string]$text) {
    $sha = [Security.Cryptography.SHA256]::Create()
    ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($text))) -replace "-", "").ToLower()
}
function Get-SourceHash([string]$rel) {
    if ($rel -eq "app/web/js/core.js#ShipPics") {   # only the picture-drawing part of core.js
        $t = [IO.File]::ReadAllText((Join-Path $Here "app\web\js\core.js"))
        $a = $t.IndexOf("const ShipPics = {"); $b = $t.IndexOf("const GameCache = {")
        if ($a -lt 0 -or $b -le $a) { return Get-TextHash $t }
        return Get-TextHash $t.Substring($a, $b - $a)
    }
    $p = Join-Path $Here ($rel -replace "/", "\")
    if (-not (Test-Path -LiteralPath $p)) { return "missing" }
    return (Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash.ToLower()
}

if (Test-Path -LiteralPath $verFile) { try {
    $verText = [IO.File]::ReadAllText($verFile)
    $vers = [ordered]@{}
    foreach ($m in [regex]::Matches($verText, '"(\w+)":\s*(\d+),')) { $vers[$m.Groups[1].Value] = [int]$m.Groups[2].Value }

    # every source file the cache depends on, and its fingerprint now
    $all = New-Object System.Collections.Generic.List[string]
    foreach ($d in $readers) { Get-ChildItem -LiteralPath (Join-Path $Here ($d -replace "/", "\")) -Filter *.go | Where-Object { $_.Name -notlike "*_test.go" } | ForEach-Object { $all.Add("$d/" + $_.Name) } }
    foreach ($k in $setFiles.Keys) { foreach ($f in $setFiles[$k]) { if (-not $all.Contains($f)) { $all.Add($f) } } }
    $now = [ordered]@{}
    foreach ($f in $all) { $now[$f] = Get-SourceHash $f }

    $old = @{}
    if (Test-Path -LiteralPath $lockFile) {
        (Get-Content -LiteralPath $lockFile -Raw | ConvertFrom-Json).PSObject.Properties | ForEach-Object { $old[$_.Name] = $_.Value }
    }
    $changedFiles = @($now.Keys | Where-Object { $old.Count -gt 0 -and $old[$_] -ne $now[$_] })
    $rec = New-Object System.Collections.Generic.List[string]
    foreach ($f in $changedFiles) {
        if ($readers | Where-Object { $f.StartsWith($_ + "/") }) { foreach ($s in $modelSets) { if (-not $rec.Contains($s)) { $rec.Add($s) } } }
        foreach ($k in $setFiles.Keys) {
            if ($setFiles[$k] -contains $f) {
                $targets = if ($k -eq "pictures") { $picSets } else { @($k) }
                foreach ($s in $targets) { if (-not $rec.Contains($s)) { $rec.Add($s) } }
            }
        }
    }

    Write-Host ""
    Write-Host "  Game cache versions: " -NoNewline
    Write-Host (($vers.Keys | ForEach-Object { "$_ $($vers[$_])" }) -join " | ")
    if ($old.Count -eq 0) {
        Write-Host "  No fingerprints saved yet (first run): saving them now." -ForegroundColor DarkGray
        Write-Host "  Rebuild not needed" -ForegroundColor Green
    } elseif ($rec.Count -eq 0) {
        Write-Host "  Rebuild not needed: no builder code changed since the last bump" -ForegroundColor Green
    } else {
        Write-Host "  Builder code changed since the last bump:" -ForegroundColor Yellow
        foreach ($f in $changedFiles) { Write-Host "    $f" -ForegroundColor Yellow }
        Write-Host "  Rebuild recommended: $($rec -join ', ')" -ForegroundColor Yellow
    }
    Write-Host "  (the pictures are rebuilt on their own when the models they're drawn from are)" -ForegroundColor DarkGray
    $ans = (Read-Host "  Rebuild cache sets with this build? [N]o / [r]ecommended / [a]ll / list (e.g. ships,outfits)").Trim().ToLower()
    $bump = @()
    if ($ans -eq "a" -or $ans -eq "all") { $bump = @($vers.Keys) }
    elseif ($ans -eq "r") { $bump = @($rec) }
    elseif ($ans -ne "" -and $ans -ne "n" -and $ans -ne "no") {
        $bump = @($ans -split "[,\s]+" | Where-Object { $_ -ne "" })
        $bad = @($bump | Where-Object { -not $vers.Contains($_) })
        if ($bad.Count -gt 0) { Fail "Unknown cache set(s): $($bad -join ', ')  (sets: $($vers.Keys -join ', '))" }
    }
    if ($bump.Count -gt 0) {
        foreach ($s in $bump) {
            $n = $vers[$s] + 1
            $verText = [regex]::Replace($verText, '("' + $s + '":\s*)\d+,', ('${1}' + $n + ','))
            $vers[$s] = $n
        }
        [IO.File]::WriteAllText($verFile, $verText, (New-Object Text.UTF8Encoding $false))
        Write-Host "  Bumped: $($bump -join ', ') (these and the pictures drawn from them rebuild on the next launch)" -ForegroundColor Cyan
    } else {
        Write-Host "  No cache rebuild with this build." -ForegroundColor Cyan
    }
    # the fingerprints now are the new baseline, bumped or not (No means: these changes don't need a rebuild)
    ($now | ConvertTo-Json) | Set-Content -LiteralPath $lockFile -Encoding UTF8
    Write-Host ""
} catch {   # a problem here never stops the build: it goes on with the versions as they are
    Write-Host "  Couldn't check the cache versions ($($_.Exception.Message)): building with them as they are." -ForegroundColor Yellow
} }

# ---------- Interlink Portable ----------
# A second, stripped exe with only Interlink (telemetry deck + Fleet) for org members who don't want the full app.
# Same source, built with -X main.edition=interlink (edition.go); no credits art inside.
$ansP = (Read-Host "  Also build Interlink Portable (InterlinkPortable.exe, Interlink only)? [y/N]").Trim().ToLower()
$BuildPortable = ($ansP -eq "y" -or $ansP -eq "yes")
Write-Host ""

# Work on a temporary copy so the source folder stays untouched.
# %LOCALAPPDATA%, not %TEMP%: on some PCs TEMP holds an 8.3 short path (C:\Users\ABCDEF~1.XYZ\...) that PowerShell's
# Push-Location / Copy-Item / Remove-Item can't resolve.
# The HUD (12-20) carries Microsoft's WebView2Loader.dll, which isn't kept in git: fetched once from nuget.org and
# checked against its SHA-256 (cmd/overlaytest/getloader).
if (-not (Test-Path (Join-Path $Here "app\webview2\WebView2Loader.dll"))) {
    Write-Host "Fetching Microsoft's WebView2Loader.dll for the HUD (once)..."
    Push-Location $Here
    & go run ./cmd/overlaytest/getloader
    $code = $LASTEXITCODE
    Pop-Location
    if ($code -ne 0) { Fail "Couldn't fetch WebView2Loader.dll, which the HUD needs. Check the internet connection and try again." }
}
$Work = Join-Path $env:LOCALAPPDATA ("SCEtherLink-build\" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $Work -Force | Out-Null
try {
    Write-Host "Copying the source (robocopy, about 700 files)..."
    # robocopy copies 16 files at a time; Copy-Item could take an hour on this many small files (antivirus scans each one).
    & robocopy $Here $Work /E /MT:16 /R:1 /W:1 /NFL /NDL /NP /NJH /XD (Join-Path $Here "dist") (Join-Path $Here ".git") (Join-Path $Here "m3d-ships") (Join-Path $Here "_incoming") (Join-Path $Here "streamdeck\node_modules") (Join-Path $Here "relay\node_modules") /XF build-3.ps1 build-3.bat cacheversions.lock *.tmp | Out-Host
    if ($LASTEXITCODE -ge 8) { Fail "Copying the source failed (robocopy code $LASTEXITCODE)." }
    # Ether Link 3.0.0: no 2.4 game data in the exe at all (ships, paints, hulls, weapons, cargo, FPS items, outfits,
    # their pictures, the Star Map and its planets): the app builds everything from your game files, and a game cache
    # can be imported from another PC. The m3d folder the code embeds is just a placeholder now.
    $m3dDir = Join-Path $Work "app\m3d"
    if (Test-Path -LiteralPath $m3dDir) { Remove-Item -LiteralPath $m3dDir -Recurse -Force }
    New-Item -ItemType Directory -Path $m3dDir -Force | Out-Null
    [IO.File]::WriteAllText((Join-Path $m3dDir "placeholder.json"), "{}", (New-Object Text.UTF8Encoding $false))
    New-Item -ItemType Directory -Path (Join-Path $Work "app\web\img") -Force | Out-Null

    Write-Host "Adding your credits art..."
    Copy-Item -LiteralPath $ArtFile -Destination (Join-Path $Work "app\web\img\credits-art$artExt")
    $isVideo = if ($artExt -eq ".mp4" -or $artExt -eq ".webm") { "true" } else { "false" }
    $inv = [Globalization.CultureInfo]::InvariantCulture
    $config = "/* written by build-custom.ps1 */`r`nwindow.EL_BUILD = {art:`"img/credits-art$artExt`", video:$isVideo, box:{right:$($BoxRight.ToString($inv)), top:$($BoxTop.ToString($inv)), width:$($BoxWidth.ToString($inv))}};`r`n"

    if ($IconFile -ne "") {
        Write-Host "Making the exe icon..."
        $iconExt = [IO.Path]::GetExtension($IconFile).ToLower()
        Copy-Item -LiteralPath $IconFile -Destination (Join-Path $Work "app\web\img\app-icon$iconExt")
        $config += "document.querySelector('link[rel=icon]')?.setAttribute('href', 'img/app-icon$iconExt');`r`n"
        Push-Location $Work
        & go run ./tools/winres -icon $IconFile -out app\rsrc_windows_amd64.syso
        if ($LASTEXITCODE -ne 0) { Pop-Location; Fail "Couldn't turn the icon into a Windows icon (see the message above)." }
        Pop-Location
    }
    [IO.File]::WriteAllText((Join-Path $Work "app\web\js\build-config.js"), $config, (New-Object Text.UTF8Encoding $false))

    # (12-24) the Stream Deck plugin goes inside the exe (deckplug.go); Ether Link's Stream Deck page installs it from there
    $deckPkg = Join-Path $Here "dist\xyz.kinaimma.etherlink.streamDeckPlugin"
    if (Test-Path -LiteralPath $deckPkg) {
        Write-Host "Adding the Stream Deck plugin..."
        Copy-Item -LiteralPath $deckPkg -Destination (Join-Path $Work "app\deckplug\xyz.kinaimma.etherlink.streamDeckPlugin")
        $deckSrc = Get-ChildItem -LiteralPath (Join-Path $Here "streamdeck\src"), (Join-Path $Here "streamdeck\tools") -Recurse -File -ErrorAction SilentlyContinue |
            Sort-Object LastWriteTime -Descending | Select-Object -First 1
        if ($deckSrc -and $deckSrc.LastWriteTime -gt (Get-Item -LiteralPath $deckPkg).LastWriteTime) {
            Write-Host "  The plugin is older than its source ($($deckSrc.Name)). To include the newest: in streamdeck, npm run pack, then build again." -ForegroundColor Yellow
        }
    } else {
        Write-Host "  The Stream Deck plugin isn't built yet (in streamdeck: npm run pack), so this exe won't include it." -ForegroundColor Yellow
    }

    # (12-25) FrontierNav's domain isn't in the source: it comes from relay\private.toml (not in git, written by
    # relay\setup.ps1) and goes into the exe here
    $fnDomain = ""
    $fnPriv = Join-Path $Here "relay\private.toml"
    if (Test-Path -LiteralPath $fnPriv) {
        $m = Select-String -LiteralPath $fnPriv -Pattern '^\s*domain\s*=\s*"([^"]+)"' | Select-Object -First 1
        if ($m) { $fnDomain = $m.Matches[0].Groups[1].Value.Trim() }
    }
    if ($fnDomain -eq "") { Write-Host "  relay\private.toml has no FrontierNav domain, so this exe won't connect to FrontierNav (run relay\setup.ps1 once)." -ForegroundColor Yellow }
    $fnFlag = if ($fnDomain -ne "") { " -X main.fnavDomain=$fnDomain" } else { "" }

    Write-Host "Compiling (the first time can take a minute)..."
    $dist = Join-Path $Here "dist"
    New-Item -ItemType Directory -Path $dist -Force | Out-Null
    $out = Join-Path $dist $OutName
    Push-Location $Work
    $env:GOOS = "windows"; $env:GOARCH = "amd64"; $env:CGO_ENABLED = "0"
    & go build -trimpath -ldflags "-H windowsgui -s -w -X main.artLocked=1$fnFlag" -o $out ./app
    $code = $LASTEXITCODE
    Pop-Location
    if ($code -ne 0) { Fail "The build failed (see the messages above)." }

    # (2.4 appended its 1.1 GB ship pack here; Ether Link 3 builds ships from the game files instead.)

    if ($BuildPortable) {
        Write-Host "Compiling Interlink Portable..."
        # no credits art in it (it has no About page): only the icon line stays in build-config.js
        Get-ChildItem -LiteralPath (Join-Path $Work "app\web\img") -Filter "credits-art*" | Remove-Item -Force
        $pconfig = "/* written by build-3.ps1 (Interlink Portable) */`r`nwindow.EL_BUILD = {};`r`n"
        if ($IconFile -ne "") { $pconfig += "document.querySelector('link[rel=icon]')?.setAttribute('href', 'img/app-icon$iconExt');`r`n" }
        [IO.File]::WriteAllText((Join-Path $Work "app\web\js\build-config.js"), $pconfig, (New-Object Text.UTF8Encoding $false))
        $pout = Join-Path $dist "InterlinkPortable.exe"
        Push-Location $Work
        & go build -trimpath -ldflags "-H windowsgui -s -w -X main.artLocked=1 -X main.edition=interlink$fnFlag" -o $pout ./app
        $pcode = $LASTEXITCODE
        Pop-Location
        if ($pcode -ne 0) { Fail "The Interlink Portable build failed (see the messages above)." }
        $pmb = [math]::Round((Get-Item -LiteralPath $pout).Length / 1MB, 1)
        Write-Host "  Done: $pout ($pmb MB)" -ForegroundColor Green
        Write-Host "  Share it on its own. On first start it asks for a ship cache: build it from the game folder (about 10 min)," -ForegroundColor Green
        Write-Host "  or import a .zip from Ether Link (Systems > Cache > Export for Interlink Portable)." -ForegroundColor Green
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
