#!/usr/bin/env bash
# Installs the x86_64 debug APK on a running emulator, opens the app on the real
# open.spotify.com, and checks the log: GeckoView started, the Heartline extension
# connected, and what the Widevine check said. Saves a screenshot and the log.
# Usage: app/scripts/emulator-smoke.sh <apk> <out-dir>
set -euo pipefail
apk="$1"
out="$2"
mkdir -p "$out"

adb wait-for-device
adb shell 'while [[ -z $(getprop sys.boot_completed) ]]; do sleep 1; done'
adb install -r "$apk"
adb logcat -c
# The self-test address makes the page script check tab navigation once (android-flag.js).
adb shell am start -W -a android.intent.action.VIEW -d "https://open.spotify.com/?hl-selftest=1" -n com.jpluker.spotifyalt/.MainActivity
# Notification permission prompt (API 33+): allow it so the media card can show.
adb shell pm grant com.jpluker.spotifyalt android.permission.POST_NOTIFICATIONS || true

connected=no
for _ in $(seq 1 90); do
  if adb logcat -d -s SpotifyAlt:I | grep -q "Heartline connected"; then connected=yes; break; fi
  sleep 2
done
# The layout report comes once Spotify's shelves are on screen (or after 40 s).
for _ in $(seq 1 40); do
  if adb logcat -d -s SpotifyAlt:I | grep -q "Heartline layout 0"; then break; fi
  sleep 2
done
sleep 2

adb exec-out screencap -p > "$out/emulator-player.png"
adb logcat -d > "$out/logcat.txt"
grep -E "SpotifyAlt|GeckoConsole|Heartline" "$out/logcat.txt" | tail -n 80 > "$out/app-log.txt" || true

# A small copy of a screenshot in the job log, so it can be read without the artifact store.
print_shot() {
  local png="$1" small="${1%.png}-small.jpg"
  if command -v magick >/dev/null; then
    magick "$png" -resize 480x -quality 75 "$small"
  elif command -v convert >/dev/null; then
    convert "$png" -resize 480x -quality 75 "$small"
  elif command -v ffmpeg >/dev/null; then
    ffmpeg -loglevel error -y -i "$png" -vf scale=480:-1 -q:v 4 "$small"
  else
    small="$png"
  fi
  echo "SCREENSHOT-BEGIN"
  base64 -w 76 "$small"
  echo "SCREENSHOT-END"
}
print_shot "$out/emulator-player.png"

# Tab navigation self-test: the page script opens a search without reloading the page.
navline=""
for _ in $(seq 1 30); do
  navline=$(adb logcat -d -s SpotifyAlt:I | grep -o "Heartline nav: .*" | tail -n 1 || true)
  [[ -n "$navline" ]] && break
  sleep 2
done
adb exec-out screencap -p > "$out/emulator-search.png"
print_shot "$out/emulator-search.png"

echo "--- app log (tail)"
cat "$out/app-log.txt"

if [[ "$connected" != yes ]]; then
  echo "::error::The Heartline extension never connected to the app"
  exit 1
fi
echo "--- layout report"
grep -o "Heartline layout [0-9]*: .*" "$out/logcat.txt" || echo "(none)"
diag=$(grep -o "Heartline diag: .*" "$out/logcat.txt" | tail -n 1 || true)
if [[ -z "$diag" ]]; then
  echo "::error::No Widevine check result in the log"
  exit 1
fi
echo "$diag"
if [[ "$diag" == *"widevine=true"* ]]; then
  echo "Widevine: available"
else
  # This image has had Widevine on every run; losing it in a release-like build means the
  # DRM prefs aren't being applied there.
  echo "::error::Widevine not available in the release-like build: $diag"
  exit 1
fi
# The layout report is logged in chunks; join them and check the numbers.
python3 - "$out/logcat.txt" <<'PY' || exit 1
import json, re, sys
parts = {}
for line in open(sys.argv[1], errors="replace"):
    m = re.search(r"Heartline layout (\d+): (.*)$", line.rstrip("\n"))
    if m:
        parts[int(m.group(1))] = m.group(2)
if not parts:
    print("::error::No layout report in the log"); sys.exit(1)
d = json.loads("".join(parts[k] for k in sorted(parts)))
for k in sorted(d):
    if k not in ("outline", "bodyText"):
        print(f"{k} = {d[k]}")
problems = []
if not d.get("cssLoaded"): problems.append("Heartline CSS not loaded")
if (d.get("innerWidth") or 9999) > 500: problems.append(f"page is {d.get('innerWidth')} px wide, should be about the screen width")
if d.get("mainBg") not in ("rgb(25, 25, 24)", "rgb(17, 17, 16)", None): problems.append(f"restyle not on the main view ({d.get('mainBg')})")
inset = d.get("shelfInset") or {}
if inset.get("head") is not None and not (8 <= inset["head"] <= 24): problems.append(f"shelf headers start {inset['head']} px in, should be about 16")
if inset.get("head") is not None and inset.get("cover") is not None and abs(inset["head"] - inset["cover"]) > 4: problems.append(f"first cover ({inset['cover']} px) doesn't line up with its header ({inset['head']} px)")
if inset.get("listRight") is not None and inset.get("width") and inset["listRight"] < inset["width"] - 4: problems.append(f"shelves stop {inset['width'] - inset['listRight']} px short of the right edge")
if d.get("miniOn"): problems.append("Heartline's player is on while signed out (nothing playing)")
# Nav must sit fully above the page: nav top + height <= main top.
boxes = d.get("navBoxes") or []
try:
    nav_top, nav_h = map(float, boxes[0].split(":")[1].split(" ")[0].split("+"))
    main_top = float(boxes[-1].split(":")[1].split("+")[0])
    if nav_top < 0 or nav_top + nav_h > main_top + 1:
        problems.append(f"nav ({nav_top}+{nav_h}) overlaps the page (starts at {main_top})")
except (IndexError, ValueError) as err:
    print(f"::warning::Couldn't read nav boxes: {err}")
if d.get("baseVar", "").lower() not in ("#191918", "rgb(25, 25, 24)", "var(--hl-surface)"): print(f"::warning::--background-base on the theme root is {d.get('baseVar')}")
for p in problems: print(f"::error::{p}")
sys.exit(1 if problems else 0)
PY
echo "--- navigation self-test"
echo "${navline:-(none)}"
python3 - "$navline" <<'PY' || exit 1
import json, sys
line = sys.argv[1]
if not line:
    print("::error::No navigation self-test result: the page may have reloaded or the script stopped")
    sys.exit(1)
nav = json.loads(line.split("Heartline nav: ", 1)[1])
if not nav.get("ok"):
    print(f"::error::Tab navigation didn't move Spotify's page in place: {nav}")
    sys.exit(1)
if nav.get("rows") and not nav.get("titlesShown"):
    print(f"::error::Song rows on the search page show no titles: {nav}")
    sys.exit(1)
if nav.get("tooWide"):
    print(f"::warning::Wider than the screen on the search page: {nav['tooWide']}")
print(f"Navigation in place: {nav.get('path')}, {nav.get('rows')} song rows")
PY
if grep -q "google-analytics.com/g/collect" "$out/logcat.txt"; then
  echo "::warning::Google Analytics still loaded; tracker blocking isn't catching it"
fi
# Only our own crashes count; the emulator's launcher sometimes crashes on its own.
if grep -A3 "FATAL EXCEPTION" "$out/logcat.txt" | grep -q "Process: com.jpluker.spotifyalt" \
  || grep -q "Page process crashed" "$out/logcat.txt"; then
  grep -A12 "FATAL EXCEPTION" "$out/logcat.txt" | head -40
  echo "::error::Crash in the log"
  exit 1
fi
echo "Emulator smoke test passed"

