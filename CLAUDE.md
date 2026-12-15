# SpotifyAlt — notes for agents

Read [JPLuker/InternalDesignGuidelines](https://github.com/JPLuker/InternalDesignGuidelines) first (README, SOP Part 1, WORKING-WITH-JOSEPH, WORKFLOW). Then the open issues in this repo.

## What's here
| Path | What |
|---|---|
| `app/` | Android app (0.3.x): GeckoView browser for open.spotify.com with `extension/` built in, plus the media card. See `ARCHITECTURE.md`. |
| `desktop/` | **Heartline**, the desktop app (Linux, Windows): castLabs Electron running `https://open.spotify.com` with the page script injected. |
| `extension/` | The page script: one-click Liked Songs hearts, restyle, settings panel, custom CSS, app bridge. Runs in Spotify's page (main world). Shared by Android, desktop and Chrome. |

## Direction (Joseph, 2026-11-23)
"Both, Android first", then "We are focusing on android first". Android was rebuilt as GeckoView + the extension (Joseph: "just do whatever you want", taken as yes to GeckoView, issue #5). Desktop is done and on hold until he tests. He also asked for a **full restyle** of Spotify's UI through the extension (see Identity). No license, all rights reserved (issue #2). The repo stays public so the app's in-app updates can read GitHub Releases (Joseph, 2026-11-29).

## Android map
| Path | Job |
|---|---|
| `app/src/main/java/.../PlayerSession.kt` | GeckoRuntime and the one GeckoSession, delegates (navigation, permissions, crash, media), the extension port, commands |
| `app/src/main/java/.../SpotifyAltService.kt` | Foreground service: Android MediaSession and the media notification with the heart |
| `app/src/main/java/.../UrlPolicy.kt` | What loads in the app, what goes to the browser, what's blocked |
| `app/src/main/java/.../PlayerState.kt` | Now-playing state; parses the extension's messages |
| `app/src/main/java/.../Links.kt` | Spotify links from other apps: open.spotify.com once allowed in Android's Open by default, Share → Heartline (follows tracker and short-link redirects, only to open.spotify.com), `spotify:` links; the settings line on where links open |
| `app/src/main/heartline-android/` | Android-only extension files: main-world flag (platform spoof, Widevine check, CI layout report and `?hl-selftest=1` navigation test), isolated bridge, manifest overlay |
| `extension/heartline.js` (phone sections) | Phone layout, Heartline's player (mini + sheet), top bar (Library, Settings), Heartline Home and Library (from the page's own `libraryV3` answer and Home shelves), Back handling, in-place navigation |
| `desktop/scripts/phone-preview.sh` | Headless Chrome screenshots of `desktop/test/fixtures/phone-home.html` at phone width (Home, player sheet, Library) |
| `app/src/main/java/.../Updater.kt`, `UpdateFeed.kt` | In-app updates from GitHub Releases: daily check, hash + package + version + signer checks, Android's installer |
| `art/heartline-logo.png` | Joseph's logo; every app, tray and status-bar icon is made from it (see `art/README.md`) |
| `app/scripts/setup-signing.sh` | Joseph's one-line release key setup (SECURITY-BASELINE 2.1) |
| `app/src/main/java/.../DeepDive.kt`, `DeepDiveAuth.kt`, `SecretStore.kt` | DeepDive in Heartline (Joseph, 2026-11-30: dives, dips etc. inside Heartline, looking like Heartline, on the user's **own** Spotify Client ID, in the background). Done in 0.5.19: one-Connect setup and PKCE sign-in through `heartline://deepdive` in the browser; Client ID, Last.fm key and refresh token encrypted with an Android Keystore key; the page gets a short-lived access token (and the Last.fm key) on request and keeps them in memory. `heartline-deepdive.js` (Android-only, after heartline.js): Dip (Last.fm top tracks made playable by search, an hour; whole catalogue when too few are known), Dive (paced catalogue read vs Liked Songs with DeepDive's matching, `heartline-deepdive-matching.js` copied from DeepDive 2.9.58), Multi-Dip (buildShow), one job at a time in the background with checkpoints in IndexedDB (a refresh carries on), a chip above the mini player, a notification when done while away, results with Make playlist (reused by name) / Like / Play. Dive results follow DeepDive (0.5.27, Joseph: "Why is it asking me to like non dupes"): "Already yours, elsewhere" (copies of liked songs on other releases, matched by ISRC or DeepDive's fuzzy match) gets Like; "New to you" gets the playlist. Entry point: the DeepDive button in the top bar (DeepDive's logo); on an artist page it opens with that artist's Dip and Dive at the top (Joseph, 0.5.24; nothing is added to Spotify's artist page). Not ported: Mixes, the crate, Dive options (compilations, guest spots, live/censored filters). DeepDive's own code (MIT, Joseph's) is the reference: github.com/JPLuker/DeepDive, `API_SURFACE.md` for what the Web API still allows |
| `app/src/test/` | JUnit tests; `desktop/test/android-bridge.test.js` covers the bridge script |

Android toolchain: AGP 9.1.1 (built-in Kotlin), Kotlin compiler 2.4.21, Gradle 9.3.1, compileSdk 37, all because GeckoView 160 requires them. GeckoView is pinned in `gradle.properties`; bump it on purpose, and keep it current since it's a browser engine.

## Identity
- Visual style: Quiet Precision — approved by Joseph 2026-11-23: asked for a "Full restyle", then for the look: "Check out internal guidelines standards"
- Accent: ink (`#EDEDEA` on dark); Spotify's green is replaced, including the big play button and the filled heart
- Neutrals: warm (default), dark only for now; Spotify's web player has no light theme to map yet
- Semantic shifts: none
- Display font: none (Geist if installed, else the system UI font)
- Shape: default
- Density: Spotify's own for now
- Signature detail: the heart
- How: `extension/heartline.css` part 4 maps Spotify's Encore tokens and `Root__` layout classes under `html.hl-qp`. "Restyle Spotify" in settings turns it off.

## Desktop map
| Path | Job |
|---|---|
| `desktop/src/main/main.js` | Window, session, navigation rules, menu, tray, IPC |
| `desktop/src/main/policy.js` | Which URLs stay in the app, which go to the browser |
| `desktop/src/main/store.js` | `settings.json` in userData (temp file, read back, swap) |
| `desktop/src/main/state.js` | Validates now-playing state from the page |
| `desktop/src/main/ua.js` | Chrome user agent from the bundled Chromium version |
| `desktop/src/preload/preload.js` | Sandboxed preload: injects the page script, relays state and commands |
| `desktop/docs/SELECTORS.md` | Every Spotify hook the page script depends on. Update it when Spotify changes |
| `desktop/test/` | `npm test` (node + jsdom), `npm run smoke` (real app against `test/fixtures/player.html`) |

## Rules for this repo
- **Desktop Electron must be castLabs ECS** (`electron@https://github.com/castlabs/electron-releases#v<ver>+wvcus`). Stock Electron has no Widevine. Bump by hand; Dependabot ignores it. Run the smoke test after a bump.
- **Desktop version lives in `desktop/package.json`.** `npm run version:sync` copies it into `extension/`; a test fails on drift. Android's version stays in `app/build.gradle.kts`.
- **Never store the Spotify token.** Memory only (SECURITY-BASELINE 2). DeepDive's own sign-in is the one stored token: its refresh token, encrypted in the Android app (`SecretStore`), never in the page or Spotify's `localStorage`.
- **DeepDive never uses the web player's sign-in.** Its requests go out on the user's own Client ID (Joseph's call), so a dive can't slow down the player or the hearts.
- **When a Spotify lookup fails, show Spotify's own button.** Never guess a heart state. `♡` = not in Liked Songs, `♥` = in Liked Songs, never "in some playlist".
- **Smoke test before every push** that touches `desktop/` or `extension/`. CI runs it with Widevine required.
- **Gate the push on the commands' exit codes**, never on piped output: `npm test | grep …` succeeds when grep does, which pushed 0.5.25 with a failing test (2026-11-30). Use `if npm test > /tmp/t.txt 2>&1 && npm run smoke …; then git push; fi`.

## Deviations
- **Two products in one repo.** Desktop tags are `desktop-v<version>`; Android keeps its own. "Latest release" on GitHub can only point at one of them; desktop releases take it when published as tested.
- **Preload injection instead of `session.extensions.loadExtension`.** The script must wrap `fetch`, XHR and WebSocket before Spotify's first request, and Electron's extension support doesn't guarantee `"world": "MAIN"` content scripts. The smoke test proves the timing.
- **Page-script settings live in Spotify's `localStorage`.** That's the one place the app and Chrome can both read. No secrets go there.
- **No Flatpak yet** for desktop. Widevine inside the Flatpak sandbox needs its own work; it ships as an untested release first (RELEASES.md Part 4).
- **No macOS build, no auto-updater** in desktop 0.x.
- **Windows Widevine is not VMP-signed.** castLabs' EVS signing needs an account; until then Windows playback is unconfirmed.
- **Android is arm64 only** to keep GeckoView's size down (Joseph's phone is a Pixel).
- **Android release builds aren't minified** yet; GeckoView's R8 rules need checking first.
- **Android updates follow test builds by default.** Every main build that passes the emulator test is published as `android-v<v>-untested-android` (pre-release, never Latest) and the app offers it. DATA-AND-UPDATES 3.2 says stable users never get untested builds; there is no tested Android release yet and Joseph is the tester. When one exists, flip the default of "Include test builds" to off. Updater: `UpdateFeed.kt` (parsing, tested), `Updater.kt` (network, verify, install).
- **Android signing:** Joseph's release key is in the repo's secrets (set up 2026-11-29 with `app/scripts/setup-signing.sh`). CI's `SpotifyAlt-<v>-Android-arm64.apk` is signed with it and installs over the last one; the `-debug.apk` beside it uses CI's throwaway key. The `qa` build type (release settings, debug key) exists only for the emulator test.

## Waiting on Joseph
**Final test round (2026-12-15).** Desktop: Heartline 0.3.42 from Desktop CI run 49594090639 (commit c42c2a6, tests and Widevine smoke passed), never run by a person yet. Once he has run it, publish those same files with Desktop release (`run_id=49594090639`, `mode=tested`, `platforms=linux`; Windows as its own untested release until he runs it). Android: 0.5.32 (`android-v0.5.32-untested-android`). DeepDive scope, Claude's recommendation: keep Android's as is, leave it out of the first desktop release, Mixes / crate / Dive options to the roadmap; his call. Dependabot PRs #7 and #8 merged 2026-12-15. Dependabot alerts are off on the repo (SECURITY-BASELINE 3); turning them on is his setting.

Search usable while typing, 0.5.29 (box across the whole top bar, suggestions across the screen, no "Navigate / Enter"; built against a mock of his screenshot, so `Search:` in diagnostics is the check if it misses; Joseph: works, but the buttons came back late, fixed in 0.5.30). 0.5.31, from his screenshots: the search box on the results page no longer crunched (browse button hidden on phones), the player's cover at 640 px instead of 300, keyboard shortcuts hidden on phones (`kbd` hints, the "Keyboard shortcuts" item and dialog). 0.5.32: suggestions back while typing (Joseph 2026-12-01: "no results show while typing in search"; 0.5.31's hint hiding took the list), the box's hint "Search" ("Why is 'wh' in the search bar"), Spotify links into Heartline (`Links.kt`: Settings → Spotify links with Android's Open-by-default button, Share → Heartline that follows tracker / short-link redirects to open.spotify.com, `spotify:` links; Joseph's sendgrid email link didn't open it), and `Artist liked songs:` in diagnostics for "Where are my liked songs for artists" (not fixed yet: needs his paste from an artist page). Equalizer: Joseph, 2026-11-30: "We can back burner it for now" (a page EQ can't touch DRM audio; a native one through GeckoView is unproven; Wavelet works system-wide). no loading screen cutting in on return, 0.5.28 (the page refreshes in the background ten minutes after leaving; the on-return refresh is skipped once he's touched the screen); Dive results split like DeepDive's, 0.5.27 (copies to like, new songs to a playlist; his WARGASM Dive predates it and needs re-diving to show its 3 copies); the artist card's photo, 0.5.25 (0.5.24: broken outline); the DeepDive button on an artist page offering Dip / Dive, 0.5.24; the DeepDive button on Home, 0.5.23 (0.5.22: lit up, screen hidden under Heartline's Home), DeepDive's logo on its top-bar button, 0.5.22 (`art/deepdive-logo.png`, resized only), and its visuals from 0.5.21 (Joseph 2026-11-30: "Functionality it works, visual issues"; fixed: the result header's gap, "Like" counting songs he has, the text ♥, Dip / Dive indented past the play button). Also a phone test of DeepDive (0.5.20 fixed names from the page): Dip and Dive beside Follow on an artist page, the chip above the mini player, the notification, Make playlist / Like / Play, Multi-Dip from the DeepDive button in the top bar; Dips need the Last.fm key (Settings → DeepDive → Add key). A phone test of 0.5.16 (one tap on a song plays it; no half-size page at launch; after an update, play carries on where the song was), 0.5.15 (top-left Home and search mirror Library and Settings; `Top bar:` in diagnostics should read the same edge and gap both sides), 0.5.14 (the playlist's name under "Now playing", tap opens it) and 0.5.13: opening the app after 10+ minutes away refreshes the page (loading screen) unless music plays here; the notification shows playing and the right position; with the official Spotify app playing, play in Heartline moves the music to Heartline (issue #6). Also open from 0.5.11: the "…with the Linux app" ad gone, "Spotify hooks" all found. Hardening (Joseph, 2026-11-29: "Fix the Linux thing first, then harden the build"): hook check and media-control fallbacks done in 0.5.11; still to do: a daily live check of the hooks against open.spotify.com, which needs a Spotify test account whose login Joseph enters into GitHub secrets himself. Icons are done: Joseph's logo, `art/` (issue #3).
