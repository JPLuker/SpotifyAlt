# SpotifyAlt

The Spotify web player as its own app, with the heart button back and Spotify restyled.

- **Android** (`app/`): a dedicated browser built on GeckoView (Firefox's engine) that runs open.spotify.com.
- **Desktop** (`desktop/`, called Heartline): the same idea for Linux and Windows, on castLabs Electron. See [desktop/README.md](desktop/README.md).
- **The extension** (`extension/`): the part that changes Spotify. Both apps run it, and it also works in Chrome.

## What you get

- **The heart.** One tap saves a song to Liked Songs, one tap takes it out. A full heart means it's in Liked Songs, not just in some playlist. It's on every song row, in the now-playing bar and in Android's media card.
- **A calmer Spotify.** Warm dark grays, no green, quieter chrome and your system font. You can turn it off.
- **Media controls.** Android's notification and lock-screen card with Like, Previous, Play/Pause and Next. Headset and Bluetooth buttons work too.
- **No setup.** Sign in with your Spotify account inside the app. No developer account, no client ID.

## Android

Install `SpotifyAlt-<version>-Android-arm64.apk` from the newest `android-v<version>-untested-android` release on the Releases page. After that the app updates itself. It's signed with your release key, so each new one installs over the last and keeps you signed in. The `-debug.apk` beside it is for troubleshooting only. arm64 only, which covers current phones.

- **Phone layout:** the top bar has **Home** and Spotify's search on the left, **Library** and **Settings** at the right. Home is also always one Back away. The page fits the screen; shelves scroll sideways and song lists show title and length only.
- **Home:** Heartline's own Home shows only your music in a fixed set of sections that ends (no endless feed): Jump back in (Liked Songs and your Recents), Made for you (your Daily Mixes and the like), your mixes, and your playlists. Shelves like "More like …", stations and new releases stay out. It's built from what Spotify's page already loads, so it makes no extra requests. Turn it off in settings to get Spotify's Home back.
- **Library:** your playlists (Liked Songs first), albums, artists and podcasts.
- **Start-up:** a loading screen with the Heartline logo until Heartline's player and Home are ready (10 s at most), so Spotify's own bar doesn't flash first.
- **Back:** closes whatever is open (Library, settings, the full player, the queue), then goes back through pages to Home. On Home, Back sends the app to the background and the music keeps playing.
- **Player:** the mini player has the heart, play/pause and next. Tap it for the full player: big cover, the song (opens its album) and the artist (opens the artist), seek bar, shuffle, previous, next, repeat, and Devices and Queue, which open inside the player with a way back. Every button presses Spotify's own, so the queue and state stay Spotify's.
- **Updates:** SpotifyAlt checks for a new version once a day and tells you in a notification. Tap **Update**, then confirm in Android's installer. Music stops while it installs. Heartline settings has **Check now**, and switches for the daily check and for test builds.
- **Settings:** the gear at the top right (or long-press the app icon and choose **Heartline settings**). Spotify settings, Account and Log out are there too, since the profile menu is gone. You can turn the restyle, the hearts and the phone layout on or off there, and add your own CSS. **Copy diagnostic info** copies what's needed to fix a problem (no passwords or tokens).
- **Back** goes back a page. At the start page it sends the app to the background so music keeps playing.
- **Spotify links:** Settings → Spotify links shows where links open and opens Android's Open by default page. Share → Heartline works from any app, including short links and email click trackers that end at open.spotify.com.
- **DeepDive:** Dip, Dive and Multi-Dip from the DeepDive button in the top bar or an artist page. It runs on your own Spotify app's Client ID (Settings → DeepDive → Connect), never on the web player's sign-in, and Dips need a Last.fm key. Jobs run in the background, with a notification when one finishes while you are away.

## Network connections

| Host | When | What it sends |
|---|---|---|
| `*.spotify.com`, `*.scdn.co`, `*.spotifycdn.com` | While you use it | The same requests Spotify's web player makes. Heartline adds Liked Songs lookups and saves to `api-partner.spotify.com` (or, if that fails, `api.spotify.com/v1/me/library`), and, only when the page doesn't say which song is playing, one "currently playing" request to `api.spotify.com` per song, using the sign-in token Spotify's own page already sends. The media card loads album art from Spotify's image server. |
| `api.github.com`, `github.com`, GitHub's download hosts | Once a day, and when you tap **Check now** or **Update** | Asks for SpotifyAlt's release list and downloads an update you chose. Nothing about you. |
| `accounts.spotify.com`, `api.spotify.com` | Only after you connect DeepDive, and while a DeepDive job runs | DeepDive's sign-in, then catalogue and Liked Songs reads, playlist saves and likes, on **your own** Client ID. The sign-in is encrypted on the phone and never given to Spotify's page. |
| `ws.audioscrobbler.com` (Last.fm) | When you start a Dip | An artist's name and your Last.fm key, to get that artist's top tracks. |
| The host of a link you share to Heartline | When you share a short or tracking link | Plain requests, no cookies, following redirects until the link reaches open.spotify.com or stops. |
| Google's Widevine services | When playback starts | Android's DRM system fetches licenses for Spotify's protected audio, the same as any browser. |

On Android, Firefox's tracker blocking is on, with analytics added, so Spotify's page can't send your listening to Google Analytics. Ads aren't blocked.

The Spotify token stays in memory and is never saved or sent anywhere but Spotify. Settings stay on your phone. No analytics, no tracking.

## Build

```bash
gradle :app:testDebugUnitTest :app:assembleDebug      # Android (needs JDK 17 and the Android SDK)
cd desktop && npm ci && npm test && npm run smoke    # desktop and the extension
```

CI builds both on every push. Android needs AGP 9.1, Gradle 9.3 and compileSdk 37 because GeckoView 160 does.

## Credits

- Logo and app icon: Joseph ([art/](art/README.md)).

Made by Joseph Luker. GeckoView by Mozilla. The heart lookup approach and starting query hashes come from [Heartify](https://github.com/momir64/heartify) by Momir Stanišić.

Not made by, endorsed by or connected to Spotify.
