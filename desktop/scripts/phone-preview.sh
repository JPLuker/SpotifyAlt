#!/usr/bin/env bash
# Screenshots of the Android phone layout against test/fixtures/phone-home.html, at a Pixel's
# width, with headless Chrome. Only Heartline's own UI is real here; Spotify's markup is a
# stand-in, so check the live app (emulator job) for how Spotify's parts look.
# Usage: desktop/scripts/phone-preview.sh [out-dir]
set -euo pipefail
repo="$(cd "$(dirname "$0")/../.." && pwd)"
out="${1:-$(mktemp -d)}"
mkdir -p "$out"
chrome="$(command -v google-chrome || command -v chromium || command -v chromium-browser)"
port=8765
python3 -m http.server "$port" --bind 127.0.0.1 --directory "$repo" >/dev/null 2>&1 &
server=$!
trap 'kill "$server" 2>/dev/null || true' EXIT
sleep 1
url="http://127.0.0.1:$port/desktop/test/fixtures/phone-home.html?android"
shot() { # name, extra hash
  "$chrome" --headless=new --no-sandbox --disable-gpu --hide-scrollbars \
    --window-size=412,915 --force-device-scale-factor=2 --virtual-time-budget=4000 \
    --screenshot="$out/$1.png" "$url$2" >/dev/null 2>&1
}
shot home ''
shot sheet '#sheet'
shot library '#library'
shot queue '#queue'
shot deepdive '#deepdive'
shot ddhub '#ddhub'
shot ddresult '#ddresult'
shot ddchip '#ddchip'
shot ddartist '#ddartist'
shot dddive '#dddive'
shot search '#search'
echo "$out"
