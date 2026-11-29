# Spotify page hooks

Everything Heartline relies on in Spotify's web player. When Spotify changes something, it breaks here first. All of these live at the top of `extension/heartline.js` (`SEL`, `NATIVE_LABELS`, `DEFAULT_HASHES`).

| What | Where we find it | If it breaks |
|---|---|---|
| Spotify's own save button | `button[aria-label="Add to Liked Songs"]`, `button[aria-label="Add to playlist"]` | No hearts. Spotify's button stays (safe). English labels only. |
| Song rows | `[data-testid="tracklist-row"]` with a link containing `/track/<id>` | No hearts in lists. |
| Now playing bar | `[data-testid="now-playing-widget"]`, link `a[data-testid="context-link"]` (`?uri=spotify:track:…`) | No heart in the bar. |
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
| Phone player | Presses `control-button-playpause`, `-skip-forward`, `-skip-back`, `-shuffle`, `-repeat` (state from `aria-label`, `aria-checked`); time from `[data-testid="playback-position"]` / `playback-duration`; seeks through the range `input` in `[data-testid="playback-progressbar"]` | That button hides; without the range input the sheet's bar shows progress but can't seek. Diagnostics list which were found. |
| Heartline Home and Library | Web API with the page's token: `/v1/me/playlists`, `/v1/me/player/recently-played`, `/v1/me/albums`, `/v1/me/following?type=artist`, `/v1/me/shows`, plus `/v1/playlists/{id}` and `/v1/artists/{id}` for names of recent items not in your library. Signed in = no `[data-testid="login-button"]` | Home shows "Couldn't load your music" with a button back to Spotify's Home; Library shows "Try again". |
| Navigation in place | `history.pushState` + a `popstate` event, which Spotify's router follows (checked on the live site by the emulator self-test, `/?hl-selftest=1`) | Tiles and tabs change the address but not the page. |
| Queue, devices, lyrics | `[data-testid="control-button-queue"]`, `control-button-connect` / `devices-button`, `lyrics-button` (or their English labels); the queue opens in Spotify's right panel, shown full screen | That button hides in the full player. |
| Library API, fallback | `GET/PUT/DELETE https://api.spotify.com/v1/me/library[/contains]?uris=…` (Web API, February 2026) when the pathfinder query fails | Spotify's own button stays. |
| Phone player bar (signed out) | `[data-testid="now-playing-widget"]` and `[data-testid="player-controls"]`; their common parent is the row. Signed in, Heartline's own player replaces the bar | Bar keeps its desktop layout (cramped). |
| Nav home button | `#global-nav-bar [data-testid="home-button"]` (the Library button copies its classes) | No Library button on phones. |
| Sign-in check (diagnostics) | `[data-testid="login-button"]` | "Signed in" reads wrong. |
