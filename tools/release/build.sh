#!/usr/bin/env bash
# Release build (GitHub Actions, .github/workflows/release.yml): what build-3.ps1 does, without its questions.
#   tools/release/build.sh <version> <out dir>      e.g. tools/release/build.sh 3.1.0-RC2 out
# Makes SCEtherLink.exe, InterlinkPortable.exe and the Stream Deck plugin from the repo, on Linux or Windows (Git Bash).
# The credits art and icon come from build/art/ (credits-art.mp4|webm|gif|png|jpg|webp, app-icon.ico|png|jpg).
# Game cache versions are NOT bumped here: tools/release/cachecheck.py --bump does that before a release (this only warns).
set -euo pipefail
VER="${1:?version, e.g. 3.1.0-RC2}"; OUT="$(mkdir -p "${2:?out dir}" && cd "$2" && pwd)"
HERE="$(cd "$(dirname "$0")/../.." && pwd)"
BOX_RIGHT=3.5; BOX_TOP=12; BOX_WIDTH=42           # where the credits box sits on the art (percent), as in build-3.ps1
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT

echo "== game cache versions"
python3 "$HERE/tools/release/cachecheck.py" || echo "::warning::Cache builder code changed without a version bump (run tools/release/cachecheck.py --bump before releasing)"

echo "== copying the source"
tar -C "$HERE" --exclude=./.git --exclude=./dist --exclude=./_incoming --exclude=./m3d-ships --exclude=./streamdeck/node_modules \
    --exclude=./relay/node_modules -cf - . | tar -C "$WORK" -xf -
cd "$WORK"

# Ether Link 3 builds all game data from the player's files: the m3d folder the code embeds is only a placeholder
rm -rf m3d && mkdir -p m3d && printf '{}' > m3d/placeholder.json
[ -f frontiernav-server.txt ] || { echo "frontiernav-server.txt is missing: FrontierNav would be off in this build" >&2; exit 1; }

echo "== WebView2Loader.dll for the HUD (from nuget.org, checked against its SHA-256)"
[ -f cmd/overlaytest/WebView2Loader.dll ] || go run ./cmd/overlaytest/getloader

echo "== credits art and icon"
ART="$(ls build/art/credits-art.* 2>/dev/null | head -1 || true)"
ICON="$(ls build/art/app-icon.* 2>/dev/null | head -1 || true)"
CFG='/* written by tools/release/build.sh */'$'\n'
PCFG="$CFG"'window.EL_BUILD = {};'$'\n'
if [ -n "$ART" ]; then
  EXT=".${ART##*.}"; EXT="${EXT,,}"; mkdir -p web/img; cp "$ART" "web/img/credits-art$EXT"
  VID=false; case "$EXT" in .mp4|.webm) VID=true;; esac
  CFG+="window.EL_BUILD = {art:\"img/credits-art$EXT\", video:$VID, box:{right:$BOX_RIGHT, top:$BOX_TOP, width:$BOX_WIDTH}};"$'\n'
else
  echo "  no build/art/credits-art.*: the About page has no credits art in this build" >&2
  CFG+='window.EL_BUILD = {};'$'\n'
fi
if [ -n "$ICON" ]; then
  IEXT=".${ICON##*.}"; IEXT="${IEXT,,}"; cp "$ICON" "web/img/app-icon$IEXT"
  LINE="document.querySelector('link[rel=icon]')?.setAttribute('href', 'img/app-icon$IEXT');"$'\n'
  CFG+="$LINE"; PCFG+="$LINE"
  GOOS= GOARCH= go run ./tools/winres -icon "$ICON" -out rsrc_windows_amd64.syso
else
  echo "  no build/art/app-icon.*: default icon" >&2
fi
printf '%s' "$CFG" > web/js/build-config.js

echo "== Stream Deck plugin"
# a fresh clone lacks the plugin's build folders (git ignores them): make them first
mkdir -p streamdeck/xyz.kinaimma.etherlink.sdPlugin/{bin,imgs,profiles,layouts,logs}
( cd streamdeck && npm ci --no-audit --no-fund && npm run pack -- "$OUT" )
cp "$OUT/xyz.kinaimma.etherlink.streamDeckPlugin" deckplug/

export GOOS=windows GOARCH=amd64 CGO_ENABLED=0
echo "== go vet"
go vet .

echo "== SCEtherLink.exe $VER"
LD="-H windowsgui -s -w -X main.artLocked=1 -X main.appVersion=$VER"
go build -trimpath -ldflags "$LD" -o "$OUT/SCEtherLink.exe" .

echo "== InterlinkPortable.exe $VER"
rm -f web/img/credits-art.*; printf '%s' "$PCFG" > web/js/build-config.js
go build -trimpath -ldflags "$LD -X main.edition=interlink" -o "$OUT/InterlinkPortable.exe" .

( cd "$OUT" && sha256sum SCEtherLink.exe InterlinkPortable.exe xyz.kinaimma.etherlink.streamDeckPlugin > SHA256SUMS.txt && ls -la )
