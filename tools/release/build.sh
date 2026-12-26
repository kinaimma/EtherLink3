#!/usr/bin/env bash
# Release build (GitHub Actions, .github/workflows/release.yml): what build-3.ps1 does, without its questions.
#   tools/release/build.sh <version> <out dir>      e.g. tools/release/build.sh 3.1.0-RC2 out
# Makes SCEtherLink.exe, InterlinkPortable.exe and the Stream Deck plugin from the repo, on Linux or Windows (Git Bash).
# The credits art and icon come from build/art/ (credits-art.mp4|webm|gif|png|jpg|webp, app-icon.ico|png|jpg).
# Game cache versions are NOT bumped here: bump them in app/cacheversions.go before tagging when builder code changed.
set -euo pipefail
VER="${1:?version, e.g. 3.1.0-RC2}"; OUT="$(mkdir -p "${2:?out dir}" && cd "$2" && pwd)"
HERE="$(cd "$(dirname "$0")/../.." && pwd)"
BOX_RIGHT=3.5; BOX_TOP=12; BOX_WIDTH=42           # where the credits box sits on the art (percent), as in build-3.ps1
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT

echo "== copying the source"
tar -C "$HERE" --exclude=./.git --exclude=./dist --exclude=./_incoming --exclude=./m3d-ships --exclude=./streamdeck/node_modules \
    --exclude=./relay/node_modules -cf - . | tar -C "$WORK" -xf -
cd "$WORK"

# Ether Link 3 builds all game data from the player's files: the m3d folder the code embeds is only a placeholder
rm -rf app/m3d && mkdir -p app/m3d && printf '{}' > app/m3d/placeholder.json
[ -f app/frontiernav-server.txt ] || { echo "app/frontiernav-server.txt is missing: FrontierNav would be off in this build" >&2; exit 1; }

echo "== WebView2Loader.dll for the HUD (from nuget.org, checked against its SHA-256)"
[ -f app/webview2/WebView2Loader.dll ] || go run ./cmd/overlaytest/getloader

echo "== credits art and icon"
ART="$(ls build/art/credits-art.* 2>/dev/null | head -1 || true)"
ICON="$(ls build/art/app-icon.* 2>/dev/null | head -1 || true)"
CFG='/* written by tools/release/build.sh */'$'\n'
PCFG="$CFG"'window.EL_BUILD = {};'$'\n'
if [ -n "$ART" ]; then
  EXT=".${ART##*.}"; EXT="${EXT,,}"; mkdir -p app/web/img; cp "$ART" "app/web/img/credits-art$EXT"
  VID=false; case "$EXT" in .mp4|.webm) VID=true;; esac
  CFG+="window.EL_BUILD = {art:\"img/credits-art$EXT\", video:$VID, box:{right:$BOX_RIGHT, top:$BOX_TOP, width:$BOX_WIDTH}};"$'\n'
else
  echo "  no build/art/credits-art.*: the About page has no credits art in this build" >&2
  CFG+='window.EL_BUILD = {};'$'\n'
fi
if [ -n "$ICON" ]; then
  IEXT=".${ICON##*.}"; IEXT="${IEXT,,}"; cp "$ICON" "app/web/img/app-icon$IEXT"
  LINE="document.querySelector('link[rel=icon]')?.setAttribute('href', 'img/app-icon$IEXT');"$'\n'
  CFG+="$LINE"; PCFG+="$LINE"
  GOOS= GOARCH= go run ./tools/winres -icon "$ICON" -out app/rsrc_windows_amd64.syso
else
  echo "  no build/art/app-icon.*: default icon" >&2
fi
printf '%s' "$CFG" > app/web/js/build-config.js

echo "== Stream Deck plugin"
# a fresh clone lacks the plugin's build folders (git ignores them): make them first
mkdir -p streamdeck/xyz.kinaimma.etherlink.sdPlugin/{bin,imgs,profiles,layouts,logs}
( cd streamdeck && npm ci --no-audit --no-fund && npm run pack -- "$OUT" )
cp "$OUT/xyz.kinaimma.etherlink.streamDeckPlugin" app/deckplug/

export GOOS=windows GOARCH=amd64 CGO_ENABLED=0
echo "== go vet"
go vet ./app

echo "== SCEtherLink.exe $VER"
# FrontierNav's domain isn't in the source (12-25): GitHub passes the FN_DOMAIN repository secret. A release without it
# couldn't reach FrontierNav, so a GitHub build stops; a local test build just leaves FrontierNav out.
if [ -z "${FN_DOMAIN:-}" ]; then
  if [ -n "${GITHUB_ACTIONS:-}" ]; then echo "::error::The FN_DOMAIN repository secret isn't set (Settings > Secrets and variables > Actions): the exes wouldn't reach FrontierNav." >&2; exit 1; fi
  echo "FN_DOMAIN isn't set: this build won't connect to FrontierNav" >&2
fi
LD="-H windowsgui -s -w -X main.artLocked=1 -X main.appVersion=$VER${FN_DOMAIN:+ -X main.fnavDomain=$FN_DOMAIN}"
go build -trimpath -ldflags "$LD" -o "$OUT/SCEtherLink.exe" ./app

echo "== InterlinkPortable.exe $VER"
rm -f app/web/img/credits-art.*; printf '%s' "$PCFG" > app/web/js/build-config.js
go build -trimpath -ldflags "$LD -X main.edition=interlink" -o "$OUT/InterlinkPortable.exe" ./app

( cd "$OUT" && sha256sum SCEtherLink.exe InterlinkPortable.exe xyz.kinaimma.etherlink.streamDeckPlugin > SHA256SUMS.txt && ls -la )
