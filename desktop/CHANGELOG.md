# Changelog

## [0.3.42] — 2026-12-01
### Fixed
- Phone search: suggestions show again while typing. 0.3.41's keyboard-hint hiding took the whole suggestion list when it held only its "Navigate / Enter" row as it opened; it now never hides a box with a list, link, button, picture or input in it.
- Phone search box: the hint reads "Search" (Spotify's "What do you want to play?" showed as "Wh") and the words get the whole box.
### Added
- Settings → Spotify links (Android): where Spotify links open, and a button to Android's link settings. Diagnostics gain `Artist liked songs:` (where Spotify's liked-songs box on an artist page is) and say what each hidden keyboard bit is. No desktop change.

## [0.3.41] — 2026-11-30
### Fixed
- Player cover: asks Spotify for the 640 px cover instead of the 300 px (or 64 px) one, so the phone's full-screen player is sharp.
- Phone: the search box's browse button is hidden, so the words you typed have room on the results page; keyboard hints (`<kbd>` keys, "Navigate / Enter") and the "Keyboard shortcuts" menu item and dialog are hidden. Diagnostics gain `Keyboard bits hidden:`. No desktop change.

## [0.3.40] — 2026-11-30
### Fixed
- Search on a phone: leaving the box brings Home and the right-hand buttons back at once (they waited 150 ms); only a tap on a suggestion waits, so it lands. No desktop change.

## [0.3.39] — 2026-11-30
### Fixed
- Search on a phone: while you type, the box takes the whole top bar, Spotify's suggestions span the screen, and the keyboard hints ("Navigate", "Enter") and the browse button go. Diagnostics gain a `Search:` line with the suggestions' outline. No desktop change.

## [0.3.38] — 2026-11-30
### Changed
- Shared page script for Android's refresh: done in the background ten minutes after leaving the app (`idle-refresh`), and the refresh on return is skipped once you've touched the screen. No desktop change.

## [0.3.37] — 2026-11-30
### Changed
- Shared CSS for Android's DeepDive Dive results: two sections, copies to like and songs new to you. No desktop change.

## [0.3.36] — 2026-11-30
### Fixed
- Tests only: the DeepDive notification test waits for the page's message instead of racing it (failed under load; 0.3.35 was pushed with it failing because the push was gated on a filtered output, not the test's exit code).

## [0.3.35] — 2026-11-30
### Fixed
- Shared CSS for Android's DeepDive: artist photos show the artist's initial until they load (no broken outline). No desktop change.

## [0.3.34] — 2026-11-30
### Changed
- Shared CSS for Android's DeepDive: no Dip / Dive row on artist pages; the DeepDive button opens with that artist's Dip and Dive at the top. No desktop change.

## [0.3.33] — 2026-11-30
### Fixed
- Shared CSS for Android's DeepDive: its screen sits above Heartline's Home (on Home the button lit up and nothing showed). No desktop change.

## [0.3.32] — 2026-11-30
### Changed
- Shared CSS for Android's DeepDive button: it shows DeepDive's own logo (Joseph's artwork, resized). No desktop change.

## [0.3.31] — 2026-11-30
### Fixed
- Shared CSS for Android's DeepDive results: the summary sits beside the cover, songs you have show Heartline's heart, and Dip / Dive line up with the artist's play button. No desktop change.

## [0.3.30] — 2026-11-30
### Fixed
- Shared CSS for Android's DeepDive: Dip and Dive get their own row under an artist's buttons (Dive ran off the screen). No desktop change.

## [0.3.29] — 2026-11-30
### Added
- Shared page script hooks for Android's DeepDive (Dip, Dive, Multi-Dip in `app/src/main/heartline-android/heartline-deepdive*.js`): Back, Home, the refresh on return (skipped while a job runs), the notification's open command, playing a playlist page, and a `DeepDive:` diagnostics line. DeepDive setup is one Connect (no separate Save).
### Fixed
- The launch loading screen's phone-width check no longer depends on `screen.width` matching exactly.

## [0.3.28] — 2026-11-30
### Changed
- No page-script change: Android 0.5.18 fixes a unit test's PKCE example (0.5.17's build stopped there and wasn't published).

## [0.3.27] — 2026-11-30
### Added
- Shared page script update for Android: DeepDive setup in Heartline's settings (Client ID, optional Last.fm key, Connect / Disconnect, "Connected as …"). DeepDive runs on the user's own Spotify app; the keys and sign-in stay encrypted in the Android app (no desktop change).

## [0.3.26] — 2026-11-30
### Changed
- Android: Heartline's phone viewport tag stays the last one and any other says the same, so the page can't go back to desktop width at launch; the loading screen waits for phone width (10 s at most).
- Moving playback here goes back to where the song was (it started over after an update).
- Android: one tap on a song plays it, like the official app (Spotify's site plays on a double tap); the heart and ••• keep their own taps.

## [0.3.25] — 2026-11-30
### Changed
- Shared page script update for Android: the top bar's Home and search match Library and Settings (48 px circles, same distance from the edge, same gap, measured on the page); diagnostics show a `Top bar:` line (no desktop change).

## [0.3.24] — 2026-11-30
### Changed
- Shared page script update for Android: the player names the playlist or album it's playing from under "Now playing" (from your Library, else Spotify's name); tapping it opens it (no desktop change).

## [0.3.23] — 2026-11-30
### Changed
- Android: opening the app after 10 minutes or more away refreshes Spotify's page so Heartline is signed in as a player before you press play (not while music plays here).
- The app's now-playing state (Android notification, desktop tray) takes playing / paused and the position from Heartline's player instead of the media session's, which went stale after a refresh.

## [0.3.22] — 2026-11-30
### Changed
- When another Spotify player is active (the official app on the same phone, say), play and next in Heartline move playback to Heartline instead of remote-controlling the other player. Pause still pauses it.
- "No such device" (Spotify dropped this player, e.g. after a night in the background) reloads Spotify's page once to sign back in; at most once every 5 minutes.
- Diagnostics: a `Connect:` line says where music is playing.

## [0.3.21] — 2026-11-29
### Changed
- Hardening against Spotify site changes: play, pause, next and previous fall back to Spotify's own media controls when its buttons can't be found; play / pause state falls back to the player's own data; "Copy diagnostic info" lists any Spotify hooks that went missing (and logs them 20 s after start).

## [0.3.20] — 2026-11-29
### Changed
- Spotify's desktop-app ad in Settings ("Fine-tune your sound with the Linux app") is hidden in the Android app, and anywhere "Hide Premium and app download buttons" is on.

## [0.3.19] — 2026-11-29
### Changed
- Shared page script update for Android: play / pause asks for the right one from Spotify's button (with Spotify's button as a fallback), and the loading screen starts centred (no desktop change).

## [0.3.18] — 2026-11-29
### Changed
- Shared page script update for Android: closing the queue or devices panel no longer flashes the Now Playing view (no desktop change).

## [0.3.17] — 2026-11-29
### Changed
- Shared page script update for Android: closing Spotify's queue or devices panel returns to the player (no desktop change).

## [0.3.16] — 2026-11-29
### Changed
- Shared page script update for Android: queue and devices visible, artist and album links in the player, the song's own cover, logo loading screen (no desktop change).

## [0.3.15] — 2026-11-29
### Added
- App and tray icons: Joseph's Heartline logo (issue #3). The tray appears now that its icon exists, and the Windows MSI builds.

## [0.3.14] — 2026-11-29
### Changed
- Shared page script update for Android: Home button left of search (no desktop change).

## [0.3.13] — 2026-11-29
### Changed
- Shared page script update for Android: queue and devices inside the player, shuffle and repeat show at once (no desktop change).

## [0.3.12] — 2026-11-29
### Changed
- Shared page script update for Android: queue and devices panel, shuffle and repeat state, loading screen (no desktop change).

## [0.3.11] — 2026-11-29
### Changed
- Shared page script update for the Android player sheet (no desktop change).

## [0.3.10] — 2026-11-29
### Fixed
- Saving to Liked Songs retries with the other list name when Spotify answers 400 (newer builds use `libraryItemUris`).
- The current song is known at start-up from Spotify's connect-state answer and the v2 now-playing widget, so the heart shows before you press play.
- The "currently playing" fallback no longer repeats while the Web API says 429.

## [0.3.9] — 2026-11-29
### Changed
- Saving to Liked Songs reads the current query hashes from Spotify's scripts at start-up, so it works before the page has saved anything itself.
- The Web API waits out Retry-After after a 429.
- Settings: no per-shelf switches; the main items first, the rest under More.
- Diagnostics: only Widevine DRM results are logged (Spotify probes many systems), plus where each hash came from.

## [0.3.8] — 2026-11-29
### Changed
- Shared page script: phone song lists keep the title column on every page (no desktop change).

## [0.3.7] — 2026-11-29
### Changed
- Version kept in step with Android 0.4.7 (no desktop change).

## [0.3.6] — 2026-11-29
### Changed
- Shared page script: phone margins settle faster (no desktop change).

## [0.3.5] — 2026-11-29
### Changed
- Shared page script update for Android: tab bar, Heartline Home and Library, queue and devices in the player (no desktop change).
- The site footer is found even when it holds a button (a language picker).

## [0.3.4] — 2026-11-29
### Changed
- Shared page script update for Android: shelves reach the right edge again after the margin fix (no desktop change).

## [0.3.3] — 2026-11-29
### Changed
- Shared page script update for Android: phone margins measured on the page, Heartline's player only once a track shows (no desktop change).
### Fixed
- The smoke test no longer fails when GitHub's runner can't take a screenshot (UnknownVizError); it warns instead.

## [0.3.2] — 2026-11-29
### Changed
- Shared page script update for the Android phone redesign (Heartline's own player, phone Home). Desktop gets these too:
  - single big recommendation cards on Home are a shelf switch, hidden by default;
  - the heart lookup falls back to Spotify's public Web API.
### Fixed
- Pages without shelves (Settings) no longer go blank: the footer clean-up only takes boxes that hold nothing but footer links.

## [0.3.1] — 2026-11-29
### Changed
- Home shelves are found by their "Show all" / "New release from" header text instead of `section` markup, so the switches work on Spotify's live pages.
- The site footer (company, social and legal links) is gone.
- Diagnostics outline the nav, the shelves and the page.

## [0.3.0] — 2026-11-29
### Added
- Home shelves: settings lists every shelf with a switch. Promo cards ("New release from…", promoted) start hidden.
### Fixed
- The now-playing heart and Like/Unlike find the current song even when Spotify's bar has no widget test id: any track link in the bar, then Spotify's own "currently playing" answer as a last resort.
- Diagnostics include the current song and an outline of the player bar.

## [0.2.9] — 2026-11-29
### Changed
- Shared page script update for the Android player bar (no desktop change).

## [0.2.8] — 2026-11-23
### Changed
- Shared page script update for the Android phone layout (no desktop change).

## [0.2.7] — 2026-11-23
### Fixed
- The now-playing heart finds the current song from any track link in the bar, not only the old context link.

## [0.2.6] — 2026-11-23
### Changed
- Shared page script: the Android phone layout only touches the desktop player's markup.

## [0.2.5] — 2026-11-23
### Changed
- Shared page script update for the Android phone layout (no desktop change).

## [0.2.4] — 2026-11-23
### Changed
- Shared page script update for the Android phone layout (no desktop change).

## [0.2.3] — 2026-11-23
### Fixed
- Restyle didn't apply on the live site: Spotify puts its theme class on `<html>`, and its layout now uses `#global-nav-bar`, `#Desktop_LeftSidebar_Id` and `#main-view` instead of `Root__` classes.
### Added
- "Copy diagnostic info" in settings: version, page width, DRM result, player state and recent errors, with tokens removed.

## [0.2.2] — 2026-11-23
### Changed
- On touch screens the empty heart stays visible on every row (there's no hover).
- The page script also runs in the Android app (phone-width layout option there).

## [0.2.1] — 2026-11-23
### Fixed
- Windows builds no longer fail without an app icon. The MSI waits for the icon; the installer and portable `.exe` build now.

## [0.2.0] — 2026-11-23
### Added
- Restyle Spotify: the web player in the Quiet Precision look (warm dark neutrals, ink instead of green, quieter sidebars, system font). On by default; "Restyle Spotify" in settings turns it off.
### Changed
- Settings panel uses Quiet Precision switches, buttons and dialog.
- The filled heart is ink instead of green while the restyle is on.
### Fixed
- `npm ci` now downloads the castLabs Electron binary.

## [0.1.0] — 2026-11-23
### Added
- Desktop app: the Spotify web player in its own window, on castLabs Electron (Widevine) so music plays.
- Heart buttons on song rows and in the now-playing bar. One click saves to or removes from Liked Songs. Spotify's + button comes back by itself if a lookup fails.
- Media keys and desktop media controls, a Playback menu with Like/Unlike (`Ctrl+Shift+L`), current song in the window title, optional tray menu.
- Settings panel (`Ctrl+,` in the app, `Alt+Shift+H` in Chrome): hearts on or off, keep Spotify's + button, hide Premium and download prompts, custom CSS.
- The same page script as a Chrome extension.
- "Can't reach Spotify" page with a retry when the player won't load.
