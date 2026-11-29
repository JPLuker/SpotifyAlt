# Spotify page hooks

Everything Heartline relies on in Spotify's web player. When Spotify changes something, it breaks here first. All of these live at the top of `extension/heartline.js` (`SEL`, `NATIVE_LABELS`, `DEFAULT_HASHES`).

| What | Where we find it | If it breaks |
|---|---|---|
| Spotify's own save button | `button[aria-label="Add to Liked Songs"]`, `button[aria-label="Add to playlist"]` | No hearts. Spotify's button stays (safe). English labels only. |
| Song rows | `[data-testid="tracklist-row"]` with a link containing `/track/<id>` | No hearts in lists. |
| Now playing bar | `[data-testid="now-playing-widget"]` or (live, 2026-11-29) `now-playing-widget-v2`, link `a[data-testid="context-link"]` (`?uri=spotify:track:…`) | No heart in the bar. |
| Current song at start-up | The page's `connect-state/v1/…` answer (`player_state.track.uri`), read as it arrives, before anything plays | Spotify's + shows until you press play. |
| Save list name | `addToLibrary` / `removeFromLibrary` take `libraryItemUris` or `uris`: learned from the page's own save, else tried in that order (a 400 tries the other) and remembered | Saving fails; the heart goes back. |
| Library when the page didn't load it | Heartline sends `libraryV3` itself with the hash from Spotify's scripts and the page's variables (`features: LIKED_SONGS, YOUR_EPISODES`, `limit`, `offset`…) | Library says "Couldn't load … yet". |
| Now Playing view | `[data-testid="NPV_Panel_OpenDiv"]` | No heart in the side panel. |
| Current song | The player's WebSocket ("dealer") message `payloads[].cluster.player_state.track.uri`; falls back to the bar's link | Bar heart may point at the last song until the link updates. |
| Play, next, previous | `[data-testid="control-button-playpause"]`, `control-button-skip-forward`, `control-button-skip-back` | Tray and menu controls do nothing. Media keys still work (Chromium handles those). |
| Library API | `POST https://api-partner.spotify.com/pathfinder/v2/query`, operations `areEntitiesInLibrary`, `addToLibrary`, `removeFromLibrary` | Settings shows "lookup failed"; Spotify's button comes back. |
| Query hashes | Learned from the page's own requests and saved; defaults from Heartify 1.0.15 | Same as above until the page sends one of these operations itself (save or unsave any song once with Spotify's own button). |
| Premium/download prompts | `[data-testid="upgrade-button"]`, links to `/premium` and `/download` | Prompts stay visible. Not checked against the live site yet. |
| Restyle colors | Encore token sets `.encore-dark-theme`, `.encore-base-set`, `.encore-bright-accent-set` (`--background-*`, `--text-*`, `--essential-*`, `--decorative-*`, `--encore-*-font-stack`) | Spotify's own colors come back in that area. |
| Theme root | `.encore-dark-theme` is on `<html>` itself (live site, 2026-11-23) | Restyle colors don't apply. |
| Layout | `[data-testid="root"] > div` (the grid), `#global-nav-bar`, `#Desktop_LeftSidebar_Id`, `#main-view`, `#lyrics-cinema`, `[data-testid="now-playing-bar"]`; older `Root__` classes kept for the desktop client | Restyle panels and the Android phone layout break. Checked on the live site by CI's emulator test. |
| Player bar (no test ids) | The `footer`/`aside` around `control-button-playpause`; its track area is the part with the cover `img` | No heart in the bar, Like from the notification does nothing. |
| Current song, last resort | `GET api.spotify.com/v1/me/player/currently-playing` with the page's own token, once per song change | Same as above. |
| Home shelves | The biggest box around one "Show all" / "New release from" / "Promoted" / "Sponsored" text, named by its header; on Home, the other boxes beside them with one or two cards are "Big recommendation cards" | A shelf can't be switched off. |
| Card rows (phone) | In a shelf, the box whose children are the most cards (an `img` and a link to `/playlist/`, `/album/`, `/artist/`…) | Shelf keeps Spotify's desktop grid. |
| Home filter chips (phone) | Buttons in `#main-view` reading All, Music, Podcasts, Audiobooks, and the band around them that holds nothing else | Chips stay. |
| Site footer | Spotify's social links (`instagram.com/spotify`…); climbs only through boxes of links to other sites and text (no buttons, inputs, images, sections) | Footer stays. Before 0.4.2 a page without shelves (Settings) lost everything. |
| Phone player | Presses `control-button-playpause`, `-skip-forward`, `-skip-back`, `-repeat`, and shuffle (`control-button-shuffle`, or live: a `player-controls` button labelled "Enable/Disable Shuffle for …"). State from the labels, which name the next action: "Disable Shuffle" = on; repeat "Enable repeat" = off, "Enable repeat one" = all, "Disable repeat" = one; time from `[data-testid="playback-position"]` / `playback-duration`; seeks through the range `input` in `[data-testid="playback-progressbar"]` | That button hides; without the range input the sheet's bar shows progress but can't seek. Diagnostics list which were found. |
| Heartline Home and Library | The page's own `libraryV3` pathfinder answer (its sidebar list), read as it arrives: any object with a library `uri` (`spotify:playlist:…`, `album`, `artist`, `show`, `spotify:user:<id>:collection`) and a `name` / `profile.name`; images from `sources` under `coverArt`, `images`, `visuals.avatarImage`. Home sections from Spotify's Home shelves named "Recents" / "Jump back in", "Made For <you>", "Your top mixes"; others are left out. Signed in = no `[data-testid="login-button"]`. The Web API (`/v1/me/playlists`) is a last resort only: it answered 429 on Joseph's phone | Home and Library say "Couldn't load … yet". |
| Query hashes from the bundle | Spotify's scripts (`script[src]` and loaded resources on `open.spotifycdn.com`): `"<operation>","query|mutation","<64 hex>"`. Diagnostics show each hash's source (page, bundle, saved, default) | Saving falls back to the saved or built-in hash, then the Web API. |
| Profile menu items (settings) | `[data-testid="user-widget-link"]`, then a `[role="menuitem"]` reading Account / Log out | Those settings buttons do nothing (logged in diagnostics). |
| Home button (phone) | `#global-nav-bar [data-testid="home-button"]`, kept; a tap also closes Library, the player and panels | Home still one Back away. |
| Top bar items hidden on phones | `whats-new-feed-button`, `friend-activity-button`, `user-widget-link`, links to `/download` | They show again. |
| Navigation in place | `history.pushState` + a `popstate` event, which Spotify's router follows (checked on the live site by the emulator self-test, `/?hl-selftest=1`) | Tiles and tabs change the address but not the page. |
| Right-hand panel (queue, devices) | `#Desktop_PanelContainer_Id` (live, 2026-11-29): shown full screen with the boxes around it, after pressing Queue or "Connect to a device" | Falls back to whichever panel or popover changed. |
| Shuffle / repeat state | The player's `player_state.options` (`shuffling_context`, `repeating_context`, `repeating_track`) from the dealer WebSocket and connect-state; else the button labels | Shows off when it's on. |
| Queue, devices, lyrics | `[data-testid="control-button-queue"]`, `lyrics-button`, `button[aria-label="Connect to a device"]` (no test id on the live site). Heartline shows whichever right-hand panel or popover grew after the press (diagnostics log which) | Nothing opens; "nothing opened" in diagnostics. |
| Library API, fallback | `GET/PUT/DELETE https://api.spotify.com/v1/me/library[/contains]?uris=…` (Web API, February 2026) when the pathfinder query fails | Spotify's own button stays. |
| Phone player bar (signed out) | `[data-testid="now-playing-widget"]` and `[data-testid="player-controls"]`; their common parent is the row. Signed in, Heartline's own player replaces the bar | Bar keeps its desktop layout (cramped). |
| Nav home button | `#global-nav-bar [data-testid="home-button"]` (the Library button copies its classes) | No Library button on phones. |
| Sign-in check (diagnostics) | `[data-testid="login-button"]` | "Signed in" reads wrong. |
