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
| Home shelves | Top-level `section`s in `#main-view`, named by `aria-label` or heading; "New release from…" and "Promoted"/"Sponsored" text get one shared name each | A shelf can't be switched off. |
| Phone player bar | `[data-testid="now-playing-widget"]` and `[data-testid="player-controls"]`; their common parent is the row | Bar keeps its desktop layout (cramped). Not seen live yet (needs a signed-in account). |
| Nav home button | `#global-nav-bar [data-testid="home-button"]` (the Library button copies its classes) | No Library button on phones. |
| Sign-in check (diagnostics) | `[data-testid="login-button"]` | "Signed in" reads wrong. |
