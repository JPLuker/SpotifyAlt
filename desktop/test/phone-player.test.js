'use strict';
/* Android 0.4.2: Heartline's phone player, Home clean-up (chips, big cards, card rows), the
   footer fix for pages without shelves, and the saved-settings migration. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const SCRIPT = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'heartline.js'), 'utf8');
const HOME = fs.readFileSync(path.join(__dirname, 'fixtures', 'phone-home.html'), 'utf8')
  .replace(/<script>[\s\S]*?<\/script>/g, '')
  .replace(/<link[^>]*>/g, '');
const A = 'spotify:track:AAAAAAAAAAAAAAAAAAAAAA';
const BIG = 'Big recommendation cards';
const tick = (ms = 120) => new Promise((r) => setTimeout(r, ms));
const windows = [];
test.after(() => windows.forEach((w) => w.close()));

const IMG = (n) => ({ sources: [{ url: `https://i.scdn.co/image/${n}`, width: 300, height: 300 }] });
// The shape of Spotify's libraryV3 answer (the page fetches it for its sidebar).
const LIBRARY = { data: { me: { libraryV3: { totalCount: 12, items: [
  { item: { _uri: 'spotify:user:joseph:collection', data: { __typename: 'PseudoPlaylist', uri: 'spotify:user:joseph:collection', name: 'Liked Songs', count: 900 } } },
  ...Array.from({ length: 8 }, (_, i) => ({ item: { data: { __typename: 'Playlist', uri: `spotify:playlist:P${i}`, name: `Playlist ${i}`, images: { items: [IMG(`p${i}`)] }, ownerV2: { data: { name: 'Joseph' } } } } })),
  { item: { data: { __typename: 'Album', uri: 'spotify:album:AL9', name: 'Saved Album', coverArt: IMG('a9'), artists: { items: [{ uri: 'spotify:artist:NESTED', profile: { name: 'Band' } }] } } } },
  { item: { data: { __typename: 'Artist', uri: 'spotify:artist:AR1', profile: { name: 'Some Artist' }, visuals: { avatarImage: IMG('ar1') } } } },
  { item: { data: { __typename: 'Folder', uri: 'spotify:user:joseph:folder:F1', name: 'A folder' } } },
] } } } };

function response(status, json, headers = {}) {
  const res = { ok: status >= 200 && status < 300, status, json: async () => json, text: async () => (typeof json === 'string' ? json : JSON.stringify(json)), headers: { get: (k) => headers[k.toLowerCase()] ?? null } };
  res.clone = () => res;
  return res;
}

function setup({ html = HOME, url = 'https://open.spotify.com/', platform = 'android', storage = {}, saved = true, fail = false, webApi = () => undefined, failOps = [], scripts = {}, saveKey = null, connectTrack = null, connectOptions = null, connectMeta = null, connectContext = null } = {}) {
  const dom = new JSDOM(html, { url, runScripts: 'outside-only' });
  const w = dom.window;
  windows.push(w);
  for (const [k, v] of Object.entries(storage)) w.localStorage.setItem(k, v);
  if (platform) w.__HEARTLINE_PLATFORM__ = platform;
  const calls = [];
  w.fetch = async (u, init = {}) => {
    const href = String(u);
    let body = null;
    try {
      body = init.body ? JSON.parse(init.body) : null;
    } catch (err) {
      body = null;
    }
    calls.push({ url: href, body, method: init.method });
    if (scripts[href]) return response(200, scripts[href]);
    if ((connectTrack || connectOptions || connectMeta || connectContext) && href.includes('/connect-state/v1/')) return response(200, { player_state: { track: { uri: connectTrack || A, metadata: connectMeta || {} }, options: connectOptions || {}, ...(connectContext || {}) } });
    if (fail && !href.includes('currently-playing')) return response(500, {});
    if (href.startsWith('https://api.spotify.com/')) {
      const api = webApi(href);
      if (api === undefined) return response(204, null);
      if (typeof api === 'number') return response(api, {}, api === 429 ? { 'retry-after': '120' } : {});
      return response(200, api);
    }
    const op = body && body.operationName;
    if (failOps.includes(op)) return response(500, {});
    if (saveKey && /^(add|remove)/.test(op || '') && !body.variables[saveKey]) return response(400, {});
    if (op === 'libraryV3') return response(200, LIBRARY);
    const uris = (body && body.variables && (body.variables.uris || body.variables.libraryItemUris)) || [];
    return response(200, { data: { lookup: uris.map(() => ({ data: { saved } })) } });
  };
  w.eval(SCRIPT);
  return { w, d: w.document, calls };
}

/** The page loading its own library list, as Spotify does for its sidebar. */
async function pageLoadsLibrary(w) {
  await w.fetch('https://api-partner.spotify.com/pathfinder/v2/query', {
    method: 'POST',
    headers: { authorization: 'Bearer T' },
    body: JSON.stringify({ operationName: 'libraryV3', variables: { offset: 0, limit: 50 }, extensions: { persistedQuery: { version: 1, sha256Hash: 'f'.repeat(64) } } }),
  });
  await tick(150);
}

const RECENTS_SHELF = `<section id="recents"><div class="head"><h2>Jump back in</h2><a href="/section/recents">Show all</a></div><div class="grid">
  <div class="card"><img alt="" src="https://i.scdn.co/image/r1"><a href="/album/R1">Recent Album</a><p>Band</p></div>
  <div class="card"><img alt="" src="https://i.scdn.co/image/p2"><a href="/playlist/P2">Playlist 2</a><p>Joseph</p></div>
  <div class="card"><img alt="" src="https://i.scdn.co/image/ar2"><a href="/artist/AR2">Another Artist</a><p>Artist</p></div>
  <div class="card"><img alt="" src="https://i.scdn.co/image/liked"><a href="/collection/tracks">Liked Songs</a><p>Playlist</p></div>
</div></section>`;
const HOME_WITH_RECENTS = HOME.replace('<section id="big"', `${RECENTS_SHELF}<section id="big"`);

async function signIn(w) {
  await w.fetch('https://api-partner.spotify.com/pathfinder/v2/query', { method: 'POST', headers: { authorization: 'Bearer T' }, body: '{}' });
  await tick();
}

test('Home on a phone: chips, big card and footer go; shortcuts stay; shelves get card rows', async () => {
  const { d } = setup();
  await tick();
  assert.equal(d.querySelector('.sticky').getAttribute('data-hl-bloat'), 'filters');
  assert.equal(d.getElementById('site-footer').getAttribute('data-hl-bloat'), 'footer');
  assert.equal(d.getElementById('big').getAttribute('data-hl-shelf'), BIG);
  assert.ok(d.getElementById('big').hasAttribute('data-hl-hidden'), 'big card hidden by default');
  assert.ok(!d.getElementById('shortcuts').hasAttribute('data-hl-shelf'), 'shortcut grid is not a shelf');
  assert.match(d.getElementById('made-for').getAttribute('data-hl-shelf'), /^Made For/);
  assert.ok(!d.getElementById('made-for').hasAttribute('data-hl-hidden'));
  assert.ok(d.getElementById('made-for-row').hasAttribute('data-hl-row'));
  assert.equal(d.querySelectorAll('[data-hl-bloat]').length, 2);
});

test('Home filter chips stay when turned on, and on desktop', async () => {
  const on = setup();
  on.w.__heartline.updateSettings({ homeFilters: true });
  await tick();
  assert.ok(!on.d.querySelector('.sticky').hasAttribute('data-hl-bloat'));
  const desk = setup({ platform: null });
  await tick();
  assert.ok(!desk.d.querySelector('.sticky').hasAttribute('data-hl-bloat'));
  assert.ok(!desk.d.querySelector('[data-hl-row]'), 'no card rows off the phone');
});

const SETTINGS_PAGE = `<!doctype html><html><body><div data-testid="root"><div>
  <div id="global-nav-bar"><button data-testid="home-button">H</button></div>
  <div id="main-view"><div class="scroll"><div class="page">
    <h1>Settings</h1>
    <div class="group"><h2>Language</h2><select><option>English</option></select></div>
    <div class="group"><h2>Your Library</h2><label>Compact <input type="checkbox" role="switch"></label></div>
    <div class="group"><p>Read the <a href="https://www.spotify.com/us/legal/">terms</a></p></div>
    <div class="footer"><div><a href="https://www.spotify.com/us/about-us/">About</a></div>
      <div><a href="https://instagram.com/spotify">Instagram</a><a href="https://twitter.com/spotify">Twitter</a></div></div>
  </div></div></div>
</div></div></body></html>`;

const SETTINGS_WITH_AD = `<!doctype html><html><body><div data-testid="root"><div>
  <div id="global-nav-bar"><button data-testid="home-button">H</button></div>
  <div id="main-view"><div class="scroll"><div class="page">
    <h1>Settings</h1>
    <div class="group"><h2>Audio quality</h2><label>Normalize volume <input type="checkbox" role="switch"></label></div>
    <div class="group eq-section">
      <div class="eq"><span>+12dB</span><input type="range" disabled><span>-12dB</span><span>60Hz</span><span>15KHz</span></div>
      <div class="card"><h2>Fine-tune your sound with the Linux app</h2><p>Improve streaming quality, adjust the equalizer.</p><button>Download the free app</button></div>
    </div>
    <div class="group"><h2>Listening activity and insights</h2><label>Share <input type="checkbox" role="switch"></label></div>
  </div></div></div>
</div></div></body></html>`;

test('Settings: Spotify\'s desktop-app ad (shown because the app says it\'s Linux) goes, the settings stay', async () => {
  const { d } = setup({ html: SETTINGS_WITH_AD, url: 'https://open.spotify.com/preferences' });
  await tick();
  const marked = [...d.querySelectorAll('[data-hl-bloat="app-ad"]')];
  assert.equal(marked.length, 1);
  assert.ok(marked[0].classList.contains('eq-section'), `marked ${marked[0].className}`);
  assert.equal(d.querySelectorAll('[role="switch"]').length, 2);
  for (const sw of d.querySelectorAll('[role="switch"]')) assert.ok(!sw.closest('[data-hl-bloat]'), 'settings stay');
});

test('Settings page (no shelves): only the footer goes, not the page', async () => {
  const { d } = setup({ html: SETTINGS_PAGE, url: 'https://open.spotify.com/preferences' });
  await tick();
  const marked = [...d.querySelectorAll('[data-hl-bloat]')];
  assert.equal(marked.length, 1);
  assert.ok(marked[0].classList.contains('footer'), `marked ${marked[0].className}`);
  assert.ok(!d.querySelector('.page').closest('[data-hl-bloat]'));
});

test('a stale footer mark on a reused element is cleared on the next scan', async () => {
  const { w, d } = setup({ html: SETTINGS_PAGE, url: 'https://open.spotify.com/preferences' });
  await tick();
  d.querySelector('.page').setAttribute('data-hl-bloat', 'footer'); // what 0.4.1 did
  w.__heartline._scanNow();
  assert.ok(!d.querySelector('.page').hasAttribute('data-hl-bloat'));
  assert.ok(d.querySelector('.footer').hasAttribute('data-hl-bloat'));
});

test('saved settings from before 0.4.2 get big cards hidden once; later choices stick', async () => {
  const old = setup({ storage: { 'heartline.settings': JSON.stringify({ hiddenShelves: ['Promoted'] }) } });
  assert.deepEqual([...old.w.__heartline.settings().hiddenShelves], ['Promoted', BIG]);
  assert.equal(JSON.parse(old.w.localStorage.getItem('heartline.settings')).defaultsVersion, 2);
  const chose = setup({ storage: { 'heartline.settings': JSON.stringify({ hiddenShelves: [], defaultsVersion: 2 }) } });
  assert.deepEqual([...chose.w.__heartline.settings().hiddenShelves], []);
});

test('phone player: shows the track and presses Spotify\'s own controls', async () => {
  const { d } = setup();
  await tick();
  assert.ok(d.documentElement.classList.contains('hl-mini-on'));
  const mini = d.getElementById('hl-mini');
  assert.equal(mini.querySelector('.hl-title').textContent, 'Ugly');
  assert.equal(mini.querySelector('.hl-artist').textContent, 'Bubba Sparxxx');
  const play = mini.querySelector('.hl-pbtn-play');
  assert.equal(play.getAttribute('aria-label'), 'Pause'); // Spotify's button says Pause: playing
  const pressed = [];
  for (const id of ['playpause', 'skip-forward', 'skip-back', 'shuffle', 'repeat']) {
    d.querySelector(`[data-testid="control-button-${id}"]`).addEventListener('click', () => pressed.push(id));
  }
  play.click();
  mini.querySelector('[aria-label="Next"]').click();
  mini.querySelector('.hl-mini-open').click();
  const sheet = d.getElementById('hl-sheet');
  assert.equal(sheet.hidden, false);
  sheet.querySelector('[aria-label="Previous"]').click();
  sheet.querySelector('.hl-pbtn-toggle[aria-label="Shuffle off"]').click();
  sheet.querySelector('.hl-pbtn-toggle[aria-label="Repeat off"]').click();
  assert.deepEqual(pressed, ['playpause', 'skip-forward', 'skip-back', 'shuffle', 'repeat']);
  const times = [...sheet.querySelectorAll('.hl-times span')].map((s) => s.textContent);
  assert.deepEqual(times, ['1:14', '4:25']);
  d.defaultView.dispatchEvent(new d.defaultView.PopStateEvent('popstate'));
  assert.equal(sheet.hidden, true, 'back closes the sheet');
});

test('phone player: seeking sets Spotify\'s own progress input', async () => {
  const { d } = setup();
  await tick();
  const spotify = d.querySelector('[data-testid="playback-progressbar"] input');
  let changed = 0;
  spotify.addEventListener('change', () => changed++);
  const range = d.querySelector('#hl-sheet input[type="range"]');
  assert.equal(range.disabled, false);
  range.value = '500';
  range.dispatchEvent(new d.defaultView.Event('change'));
  assert.equal(spotify.value, '128'); // half of 255, rounded
  assert.equal(changed, 1);
});

test('phone player heart: ours when the lookup knows, toggles Liked Songs', async () => {
  const { w, d, calls } = setup({ saved: true });
  await signIn(w);
  await tick();
  const heart = d.querySelector('#hl-mini .hl-pbtn-like');
  assert.ok(heart.classList.contains('hl-pbtn-heart'));
  assert.equal(heart.getAttribute('aria-pressed'), 'true');
  heart.click();
  await tick();
  assert.ok(calls.some((c) => c.body && c.body.operationName === 'removeFromLibrary' && (c.body.variables.libraryItemUris || c.body.variables.uris)[0] === A));
  assert.equal(d.querySelector('#hl-mini .hl-pbtn-like').getAttribute('aria-pressed'), 'false');
});

test('phone player heart: lookup fails, so it is Spotify\'s own + and presses it', async () => {
  const { w, d } = setup({ fail: true });
  await signIn(w);
  await tick(200);
  const heart = d.querySelector('#hl-mini .hl-pbtn-like');
  assert.ok(!heart.hidden);
  assert.ok(!heart.classList.contains('hl-pbtn-heart'));
  assert.equal(heart.getAttribute('aria-label'), 'Add to Liked Songs');
  let native = 0;
  d.querySelector('[data-testid="now-playing-widget"] button[aria-label="Add to Liked Songs"]').addEventListener('click', () => native++);
  heart.click();
  assert.equal(native, 1);
});

test('signed out (no play button): no Heartline player, Spotify\'s bar stays', async () => {
  const { d } = setup({ html: HOME.replace(/<button data-testid="control-button-playpause"[^<]*<\/button>/, '') });
  await tick();
  assert.ok(!d.documentElement.classList.contains('hl-mini-on'));
  assert.ok(!d.getElementById('hl-mini') || !d.getElementById('hl-mini').isConnected);
});

test('signed out with a play button but no track: Spotify\'s bar stays', async () => {
  const html = HOME.replace(/<a data-testid="context-link"[^>]*>Ugly<\/a><br><a href="\/artist\/BUBBA">Bubba Sparxxx<\/a>/, '');
  const { d } = setup({ html });
  await tick();
  assert.ok(!d.documentElement.classList.contains('hl-mini-on'));
});

test('Heartline Home: Jump back in, Made for you, your playlists; recommendation shelves stay out', async () => {
  const html = HOME_WITH_RECENTS.replace('<section id="big"', `<section id="more"><div class="head"><h2>More like J. Cole</h2><a href="/section/m">Show all</a></div><div class="grid">
    <div class="card"><img alt="" src="https://i.scdn.co/image/m1"><a href="/playlist/M1">This Is J. Cole</a></div>
    <div class="card"><img alt="" src="https://i.scdn.co/image/m2"><a href="/playlist/M2">Dreamville Radio</a></div></div></section><section id="big"`);
  const { w, d, calls } = setup({ html });
  await signIn(w);
  await pageLoadsLibrary(w);
  const home = d.getElementById('hl-home');
  assert.ok(home && !home.hidden, 'Home shows');
  const heads = [...home.querySelectorAll('.hl-screen-head')].map((h) => h.textContent);
  assert.deepEqual(heads, ['Jump back in', 'Made for you', 'Your playlists']);
  const titles = [...home.querySelectorAll('.hl-tile .hl-title')].map((t) => t.textContent);
  assert.deepEqual(titles.slice(0, 4), ['Liked Songs', 'Recent Album', 'Playlist 2', 'Another Artist']);
  assert.ok(titles.includes('Daily Mix 1'), 'your Made For mixes are in');
  assert.ok(titles.includes('Playlist 0'), 'your playlists follow');
  assert.equal(titles.filter((t) => t === 'Playlist 2').length, 1, 'nothing listed twice');
  assert.ok(!titles.some((t) => /J\. Cole|Dreamville|Band|folder/i.test(t)), '"More like …" stays out; no nested artists, no folders');
  assert.ok(!calls.some((c) => c.url.startsWith('https://api.spotify.com/v1/me/')), 'no Web API calls: the page\'s own data');
});

test('opening a tile moves Spotify\'s page in place (history entry + popstate), no reload', async () => {
  const { w, d } = setup({ html: HOME_WITH_RECENTS });
  await signIn(w);
  await pageLoadsLibrary(w);
  let pops = 0;
  w.addEventListener('popstate', () => pops++);
  w.__marker = 1;
  [...d.querySelectorAll('#hl-home .hl-tile')].find((t) => t.textContent.includes('Recent Album')).click();
  assert.equal(w.location.pathname, '/album/R1');
  assert.equal(pops, 1);
  assert.equal(w.__marker, 1, 'same page, not a reload');
  await tick();
  assert.ok(d.getElementById('hl-home').hidden, 'Home steps aside on other pages');
});

test('Library (top right): your library from the page\'s own list, by kind', async () => {
  const { w, d } = setup();
  await signIn(w);
  await pageLoadsLibrary(w);
  const btn = d.querySelector('#hl-top [data-top="library"]');
  assert.ok(!btn.hidden, 'Library button once signed in');
  btn.click();
  const lib = d.getElementById('hl-library');
  assert.ok(!lib.hidden);
  assert.equal(btn.getAttribute('aria-pressed'), 'true');
  const rows = () => [...lib.querySelectorAll('.hl-row-item .hl-title')].map((t) => t.textContent);
  assert.equal(rows()[0], 'Liked Songs');
  assert.equal(rows().length, 9);
  const chip = (label) => [...lib.querySelectorAll('.hl-chip')].find((c) => c.textContent === label).click();
  chip('Albums');
  assert.deepEqual(rows(), ['Saved Album']);
  assert.equal(lib.querySelector('.hl-artist').textContent, 'Album · Band');
  chip('Artists');
  assert.deepEqual(rows(), ['Some Artist']);
  lib.querySelector('.hl-row-item').click();
  assert.equal(w.location.pathname, '/artist/AR1');
  await tick();
  assert.ok(lib.hidden, 'picking something closes the library');
});

test('Back: closes what\'s open first, then pages, and at Home asks the app to go to the background', async () => {
  const { w, d } = setup();
  await signIn(w);
  await pageLoadsLibrary(w);
  const replies = [];
  w.addEventListener('message', (e) => {
    if (e.data && e.data.source === 'heartline-page' && e.data.type === 'back') replies.push(e.data.root);
  });
  const back = async () => {
    w.__heartline.runCommand('back'); // what the app's Back button sends
    await tick(60);
  };
  d.querySelector('#hl-top [data-top="library"]').click();
  await back();
  assert.ok(d.getElementById('hl-library').hidden, 'Back closes the Library');
  d.querySelector('.hl-mini-open').click();
  await back();
  assert.ok(d.getElementById('hl-sheet').hidden, 'Back closes the player');
  w.__heartline._navigate('/album/R1');
  let wentBack = 0;
  w.history.back = () => wentBack++;
  await back();
  assert.equal(wentBack, 1, 'Back on a page goes back a page');
  w.__heartline._navigate('/');
  await back();
  assert.deepEqual(replies, [false, false, false, true], 'only Home answers "root"');
});

test('Web API 429: Heartline waits out Retry-After instead of asking again', async () => {
  const B = 'spotify:track:BBBBBBBBBBBBBBBBBBBBBB';
  const { w, calls } = setup({ failOps: ['areEntitiesInLibrary'], webApi: () => 429 });
  await signIn(w);
  await tick(200);
  const first = calls.filter((c) => c.url.includes('/v1/me/library/contains')).length;
  assert.equal(first, 1, 'one try');
  await w.__heartline.isSaved(B);
  w.__heartline._scanNow();
  await tick(200);
  assert.equal(calls.filter((c) => c.url.includes('/v1/me/library/contains')).length, 1, 'paused, no second call');
  assert.match(w.__heartline.diagnosticText(), /Web API: paused \d+ s \(429\)/);
});

test('current hashes are read from Spotify\'s scripts at start-up', async () => {
  const js = 'https://open.spotifycdn.com/cdn/build/web-player/web-player.abc123.js';
  const hash = 'b'.repeat(64);
  const html = HOME.replace('</body>', `<script src="${js}"></script></body>`);
  const { w, calls } = setup({ html, scripts: { [js]: `x=new r.l("addToLibrary","mutation","${hash}",null);` } });
  await signIn(w);
  await tick(3300);
  assert.match(w.__heartline.diagnosticText(), /addToLibrary=bundle/);
  w.__heartline.runCommand('like');
  await tick(200);
  const save = calls.find((c) => c.body && /^(add|remove)/.test(c.body.operationName || ''));
  assert.ok(save, 'a save went out');
  if (save.body.operationName === 'addToLibrary') assert.equal(save.body.extensions.persistedQuery.sha256Hash, hash);
});

test('signed out (no token): no Heartline Home, Spotify\'s page stays', async () => {
  const { d } = setup();
  await tick(150);
  assert.ok(d.getElementById('hl-home').hidden);
});

test('a footer with a language button is still the footer', async () => {
  const html = HOME.replace('<p>© 2026 Spotify AB</p>', '<button type="button">English</button><p>© 2026 Spotify AB</p>');
  const { d } = setup({ html });
  await tick();
  assert.equal(d.getElementById('site-footer').getAttribute('data-hl-bloat'), 'footer');
});

test('Queue shows the panel that changed after the press, and Close hides it', async () => {
  const html = HOME
    .replace('<div class="np-right">volume</div>', '<div class="np-right"><button data-testid="control-button-queue" aria-label="Queue">q</button>volume</div>')
    .replace('<div id="Desktop_LeftSidebar_Id">', '<div class="old-panel"><h2>Now playing view</h2><p>Lots of text about the artist that is already there before anything happens</p></div><div class="right-panel"></div><div id="Desktop_LeftSidebar_Id">');
  const { d } = setup({ html });
  await tick();
  let queued = 0;
  d.querySelector('[data-testid="control-button-queue"]').addEventListener('click', () => {
    queued++;
    d.querySelector('.right-panel').innerHTML = '<h2>Queue</h2><ul><li>Next: Song B by Someone</li><li>Song C by Someone Else</li><li>Song D</li></ul>';
  });
  d.querySelector('.hl-mini-open').click();
  const btn = d.querySelector('#hl-sheet [aria-label="Queue"]');
  assert.ok(!btn.hidden);
  btn.click();
  assert.equal(queued, 1);
  await tick(2400); // no #Desktop_PanelContainer_Id here: Heartline waits for it, then falls back
  assert.ok(!d.getElementById('hl-sheet').hidden, 'the player stays open underneath');
  assert.ok(d.documentElement.classList.contains('hl-side-open'));
  assert.ok(d.querySelector('.right-panel').hasAttribute('data-hl-side-active'), 'the panel that changed, not the one with the most text');
  assert.ok(!d.querySelector('.old-panel').hasAttribute('data-hl-side-active'));
  d.querySelector('#hl-side-bar button').click();
  assert.ok(!d.documentElement.classList.contains('hl-side-open'));
});

test('save: a 400 for one list name retries with the other and remembers it', async () => {
  const { w, calls } = setup({ saved: false, saveKey: 'uris' });
  await signIn(w);
  await tick(150);
  assert.equal(await w.__heartline.runCommand('like'), true);
  const saves = calls.filter((c) => c.body && c.body.operationName === 'addToLibrary');
  assert.deepEqual(saves.map((c) => Object.keys(c.body.variables)[0]), ['libraryItemUris', 'uris']);
  assert.match(w.__heartline.diagnosticText(), /save list key uris/);
});

test('start-up: the current song comes from Spotify\'s connect-state answer, before anything plays', async () => {
  const html = HOME.replace('href="/album/UGLY?highlight=spotify:track:AAAAAAAAAAAAAAAAAAAAAA"', 'href="/album/UGLY"'); // the bar names no track
  const C = 'spotify:track:CCCCCCCCCCCCCCCCCCCCCC';
  const { w, d } = setup({ html, saved: true, connectTrack: C });
  await signIn(w);
  await w.fetch('https://gew4-spclient.spotify.com/connect-state/v1/devices/hobs_x', { method: 'PUT', body: '{}' });
  await tick(250);
  assert.match(w.__heartline.diagnosticText(), new RegExp(`Now playing: ${C}`));
  assert.equal(d.querySelector('#hl-mini .hl-pbtn-like').getAttribute('aria-pressed'), 'true', 'our heart, not Spotify\'s +');
});

test('Library: when the page never loaded its list, Heartline asks the way the page would', async () => {
  const js = 'https://open.spotifycdn.com/cdn/build/web-player/web-player.lib.js';
  const html = HOME.replace('</body>', `<script src="${js}"></script></body>`);
  const { w, d, calls } = setup({ html, scripts: { [js]: `a=new r.l("libraryV3","query","${'c'.repeat(64)}",null);` } });
  await signIn(w);
  await tick(3300);
  d.querySelector('#hl-top [data-top="library"]').click();
  await tick(300);
  const ask = calls.find((c) => c.body && c.body.operationName === 'libraryV3');
  assert.ok(ask, 'a libraryV3 query went out');
  assert.equal(ask.body.extensions.persistedQuery.sha256Hash, 'c'.repeat(64));
  assert.ok(Array.isArray(ask.body.variables.features));
  const rows = [...d.querySelectorAll('#hl-library .hl-row-item .hl-title')].map((t) => t.textContent);
  assert.equal(rows[0], 'Liked Songs');
  assert.ok(rows.includes('Playlist 3'));
});

test('now playing lookup: a 429 stops it until Retry-After (it looped on Joseph\'s phone)', async () => {
  const html = HOME.replace('href="/album/UGLY?highlight=spotify:track:AAAAAAAAAAAAAAAAAAAAAA"', 'href="/album/UGLY"');
  const { w, calls } = setup({ html, webApi: (u) => (u.includes('currently-playing') ? 429 : undefined) });
  Object.defineProperty(w.navigator, 'mediaSession', { value: { metadata: { title: 'Ugly', artist: 'x', album: 'y', artwork: [] }, playbackState: 'playing' }, configurable: true });
  await signIn(w);
  for (let i = 0; i < 5; i++) {
    w.__heartline._scanNow();
    await tick(40);
  }
  assert.equal(calls.filter((c) => c.url.includes('currently-playing')).length, 1);
});

test('player sheet: no lyrics button; shuffle and repeat read from Spotify\'s live labels', async () => {
  // The live bar: shuffle has no test id; labels say what the button does next.
  const html = HOME
    .replace('<button data-testid="control-button-shuffle" aria-label="Enable shuffle" aria-checked="false">sh</button>', '<button aria-label="Disable Shuffle for Daily Mix 1">sh</button>')
    .replace('<button data-testid="control-button-repeat" aria-label="Enable repeat" aria-checked="false">rp</button>', '<button data-testid="control-button-repeat" aria-label="Disable repeat">rp</button>')
    .replace('<div class="np-right">volume</div>', '<div class="np-right"><button data-testid="lyrics-button" aria-label="Lyrics">L</button>volume</div>');
  const { d } = setup({ html });
  await tick();
  const sheet = d.getElementById('hl-sheet');
  assert.equal(sheet.querySelector('[data-icon="lyrics"]'), null, 'no lyrics button');
  const [shuffle, repeat] = [...sheet.querySelectorAll('.hl-pbtn-toggle')];
  assert.ok(!shuffle.classList.contains('hl-pbtn-absent'), 'shuffle found without a test id');
  assert.equal(shuffle.getAttribute('aria-pressed'), 'true');
  assert.equal(shuffle.getAttribute('aria-label'), 'Shuffle on');
  assert.equal(repeat.getAttribute('aria-pressed'), 'true');
  assert.equal(repeat.getAttribute('aria-label'), 'Repeat one');
  assert.ok(repeat.classList.contains('hl-pbtn-one'));
});

test('player sheet: repeat labels map to off / all / one', async () => {
  const states = {};
  for (const label of ['Enable repeat', 'Enable repeat one', 'Disable repeat']) {
    const html = HOME.replace('<button data-testid="control-button-repeat" aria-label="Enable repeat" aria-checked="false">rp</button>', `<button data-testid="control-button-repeat" aria-label="${label}">rp</button>`);
    const { d } = setup({ html });
    await tick();
    states[label] = d.querySelectorAll('#hl-sheet .hl-pbtn-toggle')[1].getAttribute('aria-label');
  }
  assert.deepEqual(states, { 'Enable repeat': 'Repeat off', 'Enable repeat one': 'Repeat all', 'Disable repeat': 'Repeat one' });
});

test('devices: the popover Spotify opens is found and shown as a sheet', async () => {
  const html = HOME
    .replace('<div class="np-right">volume</div>', '<div class="np-right"><button aria-label="Connect to a device">D</button>volume</div>')
    .replace('<div id="Desktop_LeftSidebar_Id">', '<div id="layer" style="position:absolute"><div class="existing">x</div></div><div id="Desktop_LeftSidebar_Id">');
  const { d } = setup({ html });
  await tick();
  d.querySelector('button[aria-label="Connect to a device"]').addEventListener('click', () => {
    d.getElementById('layer').insertAdjacentHTML('beforeend', '<div class="pop" style="transform: translate(900px, 2000px)"><h3>Connect to a device</h3><ul><li>This phone</li><li>Living room TV</li><li>Laptop speaker</li></ul></div>');
  });
  d.querySelector('.hl-mini-open').click();
  d.querySelector('#hl-sheet [aria-label="Devices"]').click();
  await tick(2400); // waits for Spotify's panel first, then looks for a popover
  assert.ok(d.documentElement.classList.contains('hl-popover-open'));
  assert.ok(d.querySelector('.pop').hasAttribute('data-hl-popover'), 'the new popover, not the layer');
  assert.ok(!d.querySelector('.existing').hasAttribute('data-hl-popover'));
});

test('Queue: Spotify\'s right panel (#Desktop_PanelContainer_Id) shows full screen, and survives Spotify rewriting <html> classes', async () => {
  const html = HOME
    .replace('<div class="np-right">volume</div>', '<div class="np-right"><button data-testid="control-button-queue" aria-label="Queue">q</button>volume</div>')
    .replace('<div id="Desktop_LeftSidebar_Id">', '<div class="right-col"><div class="inner"><aside id="Desktop_PanelContainer_Id" aria-label="Now playing view"><p>Now playing view</p></aside></div></div><div id="Desktop_LeftSidebar_Id">');
  const { d } = setup({ html });
  await tick();
  d.querySelector('[data-testid="control-button-queue"]').addEventListener('click', () => {
    const p = d.getElementById('Desktop_PanelContainer_Id');
    p.setAttribute('aria-label', 'Queue');
    p.innerHTML = '<h2>Queue</h2><p>Next: Song B</p>';
  });
  d.querySelector('.hl-mini-open').click();
  d.querySelector('#hl-sheet [aria-label="Queue"]').click();
  await tick(600);
  assert.ok(d.querySelector('.right-col').hasAttribute('data-hl-side-active'), 'the shell box holding the panel');
  assert.ok(!d.getElementById('hl-sheet').hidden, 'inside the player: it stays open underneath');
  assert.equal(d.querySelector('#hl-side-bar .hl-side-title').textContent, 'Queue');
  d.querySelector('#hl-sheet [aria-label="Queue"]').click(); // already on the queue: show, don't toggle it shut
  await tick(50);
  assert.ok(d.documentElement.classList.contains('hl-side-open'));
  assert.ok(d.querySelector('.inner').hasAttribute('data-hl-panel-path'));
  assert.ok(d.getElementById('Desktop_PanelContainer_Id').hasAttribute('data-hl-panel-path'));
  d.documentElement.className = 'encore-dark-theme'; // what Spotify does at times
  await tick(20);
  const cls = d.documentElement.classList;
  assert.ok(cls.contains('hl-side-open') && cls.contains('hl-phone') && cls.contains('hl-mini-on'), 'Heartline\'s classes are back');
  await tick(500);
  assert.match(d.defaultView.__heartline.diagnosticText(), /panel: queue: #Desktop_PanelContainer_Id "Queue"/);
});

test('shuffle and repeat state come from the player (the live shuffle button is just "Shuffle")', async () => {
  const html = HOME.replace('<button data-testid="control-button-shuffle" aria-label="Enable shuffle" aria-checked="false">sh</button>', '<button aria-label="Shuffle">sh</button>');
  const { w, d } = setup({ html, connectOptions: { shuffling_context: true, repeating_context: true, repeating_track: false } });
  await signIn(w);
  await w.fetch('https://gew4-spclient.spotify.com/connect-state/v1/devices/hobs_x', { method: 'PUT', body: '{}' });
  await tick(600);
  const [shuffle, repeat] = [...d.querySelectorAll('#hl-sheet .hl-pbtn-toggle')];
  assert.equal(shuffle.getAttribute('aria-label'), 'Shuffle on');
  assert.equal(repeat.getAttribute('aria-label'), 'Repeat all');
  let pressed = 0;
  d.querySelector('button[aria-label="Shuffle"]').addEventListener('click', () => pressed++);
  shuffle.click();
  assert.equal(shuffle.getAttribute('aria-label'), 'Shuffle off', 'the new state shows at once');
  repeat.click();
  assert.equal(repeat.getAttribute('aria-label'), 'Repeat one', 'all -> one at once');
  await tick(1000);
  assert.equal(pressed, 1);
  assert.match(w.__heartline.diagnosticText(), /control: shuffle: pressed/);
});

test('start-up: a loading screen until Heartline\'s player is up; signed out it ends at once', async () => {
  const html = HOME.replace(/<a data-testid="context-link"[^>]*>Ugly<\/a><br><a href="\/artist\/BUBBA">Bubba Sparxxx<\/a>/, '');
  const { w, d } = setup({ html, storage: { 'heartline.settings': JSON.stringify({ heartlineHome: false, defaultsVersion: 2 }) } });
  assert.ok(d.documentElement.classList.contains('hl-booting'), 'loading screen first');
  await tick(150);
  assert.ok(d.documentElement.classList.contains('hl-booting'), 'still loading: Spotify\'s bar has no track yet');
  d.querySelector('[data-testid="now-playing-widget"] div').innerHTML = '<a data-testid="context-link" href="/album/X">Song</a><br><a href="/artist/Y">Band</a>';
  await tick(700);
  assert.ok(!d.documentElement.classList.contains('hl-booting'), 'gone once the player shows a track');
  const out = setup({ html: HOME.replace('<div id="global-nav-bar">', '<div id="global-nav-bar"><button data-testid="login-button">Log in</button>') });
  await tick(150);
  assert.ok(!out.d.documentElement.classList.contains('hl-booting'), 'signed out: no wait');
  void w;
});

test('Home button (Spotify\'s, left of search) closes the Library and goes Home', async () => {
  const { w, d } = setup();
  await signIn(w);
  await pageLoadsLibrary(w);
  d.querySelector('#hl-top [data-top="library"]').click();
  assert.ok(!d.getElementById('hl-library').hidden);
  d.querySelector('#global-nav-bar [data-testid="home-button"]').click();
  assert.ok(d.getElementById('hl-library').hidden, 'Library closes');
  assert.ok(!d.getElementById('hl-home').hidden, 'Home shows');
});

test('in the Android app, play / next go through the app\'s media controls, and are logged', async () => {
  const dom = new JSDOM(HOME, { url: 'https://open.spotify.com/', runScripts: 'outside-only' });
  const w = dom.window;
  windows.push(w);
  w.__HEARTLINE_PLATFORM__ = 'android';
  w.__HEARTLINE_APP__ = true;
  w.fetch = async () => response(200, { data: {} });
  w.eval(SCRIPT);
  const d = w.document;
  await tick();
  const sent = [];
  w.addEventListener('message', (e) => {
    if (e.data && e.data.source === 'heartline-page' && e.data.type === 'media') sent.push(e.data.action);
  });
  let spotifyClicks = 0;
  const spotifyPlay = d.querySelector('[data-testid="control-button-playpause"]');
  spotifyPlay.setAttribute('aria-label', 'Play');
  spotifyPlay.addEventListener('click', () => spotifyClicks++);
  d.querySelector('#hl-mini .hl-pbtn-play').click();
  d.querySelector('#hl-mini [aria-label="Next"]').click();
  await tick(100);
  spotifyPlay.setAttribute('aria-label', 'Pause'); // the app's media controls started it
  await tick(1400);
  assert.deepEqual(sent, ['play', 'next'], 'paused, so the page asks for play, not a toggle');
  assert.equal(spotifyClicks, 0, 'not Spotify\'s hidden button when the app worked');
  assert.match(w.__heartline.diagnosticText(), /control: play: app; playing false -> true/);

  // Playing now, so the next tap asks for pause; if nothing changes, Spotify's button is pressed once.
  d.querySelector('#hl-mini .hl-pbtn-play').click();
  await tick(1400);
  assert.deepEqual(sent, ['play', 'next', 'pause']);
  assert.equal(spotifyClicks, 1, 'fallback: Spotify\'s button');
  assert.match(w.__heartline.diagnosticText(), /control: pause: app; playing true -> true, pressed Spotify's button/);
});

test('player: the song opens its album, the artist opens the artist; the cover is the song\'s own', async () => {
  const meta = { album_uri: 'spotify:album:ENEMA', artist_uri: 'spotify:artist:BLINK', image_large_url: 'spotify:image:ab67616d0000b2736da502e35a7a3e48de2b0f74' };
  const { w, d } = setup({ connectMeta: meta });
  await signIn(w);
  await w.fetch('https://gew4-spclient.spotify.com/connect-state/v1/devices/hobs_x', { method: 'PUT', body: '{}' });
  await tick(600);
  assert.equal(d.querySelector('#hl-sheet .hl-sheet-art').getAttribute('src'), 'https://i.scdn.co/image/ab67616d0000b2736da502e35a7a3e48de2b0f74');
  d.querySelector('.hl-mini-open').click();
  d.querySelector('#hl-sheet .hl-artist.hl-link').click();
  assert.equal(w.location.pathname, '/artist/BLINK');
  d.querySelector('.hl-mini-open').click();
  d.querySelector('#hl-sheet .hl-title.hl-link').click();
  assert.equal(w.location.pathname, '/album/ENEMA');
});

test('the loading screen waits for your Home and the player, then goes', async () => {
  const { w, d } = setup({ html: HOME_WITH_RECENTS });
  assert.ok(d.documentElement.classList.contains('hl-booting'));
  await signIn(w);
  await pageLoadsLibrary(w);
  await tick(700);
  assert.ok(d.getElementById('hl-boot'), 'the loading screen element exists');
  assert.ok(!d.documentElement.classList.contains('hl-booting'), 'and it has been dismissed');
});

test('when Spotify\'s own close turns the panel back to Now Playing view, Heartline returns to its player', async () => {
  const html = HOME
    .replace('<div class="np-right">volume</div>', '<div class="np-right"><button aria-label="Connect to a device">D</button>volume</div>')
    .replace('<div id="Desktop_LeftSidebar_Id">', '<div class="right-col"><aside id="Desktop_PanelContainer_Id" aria-label="Now playing view"><p>Now playing view</p></aside></div><div id="Desktop_LeftSidebar_Id">');
  const { d } = setup({ html });
  await tick();
  const panel = d.getElementById('Desktop_PanelContainer_Id');
  d.querySelector('button[aria-label="Connect to a device"]').addEventListener('click', () => {
    panel.setAttribute('aria-label', 'Connect to a device');
    panel.innerHTML = '<h2>Connect to a device</h2><p>This phone</p><button class="spotify-close">x</button>';
  });
  d.querySelector('.hl-mini-open').click();
  d.querySelector('#hl-sheet [aria-label="Devices"]').click();
  await tick(400);
  assert.ok(d.documentElement.classList.contains('hl-side-open'));
  // Spotify's own close: the panel goes back to the Now Playing view.
  panel.setAttribute('aria-label', 'Now playing view');
  panel.innerHTML = '<p>Now playing view</p><p>Lyrics preview</p>';
  await tick(0); // the same turn: before the screen would redraw
  assert.ok(!d.documentElement.classList.contains('hl-side-open'), 'closed at once, no flash of the lyrics');
  await tick(100);
  assert.ok(!d.documentElement.classList.contains('hl-side-open'), 'panel closed');
  assert.ok(!d.getElementById('hl-sheet').hidden, 'Heartline\'s player shows again');
});

test('player: "Now playing" names the playlist it\'s playing from (from your Library), and opens it', async () => {
  const { w, d } = setup({ connectContext: { context_uri: 'spotify:playlist:P3', context_metadata: {} } });
  await signIn(w);
  await pageLoadsLibrary(w);
  await w.fetch('https://gew4-spclient.spotify.com/connect-state/v1/devices/hobs_x', { method: 'PUT', body: '{}' });
  await tick(600);
  const from = d.querySelector('#hl-sheet .hl-sheet-from');
  assert.ok(from && !from.hidden, 'shown');
  assert.equal(from.textContent, 'Playlist 3');
  d.querySelector('.hl-mini-open').click();
  from.click();
  assert.equal(w.location.pathname, '/playlist/P3');
  assert.ok(d.getElementById('hl-sheet').hidden, 'the player closes');
});

test('player: an album not in your Library uses Spotify\'s name; nothing known, nothing shown', async () => {
  const album = setup({ connectContext: { context_uri: 'spotify:album:AL1', context_metadata: { context_description: 'Life\'s Going Great' } } });
  await signIn(album.w);
  await album.w.fetch('https://gew4-spclient.spotify.com/connect-state/v1/devices/hobs_x', { method: 'PUT', body: '{}' });
  await tick(600);
  assert.equal(album.d.querySelector('#hl-sheet .hl-sheet-from').textContent, 'Life\'s Going Great');

  const none = setup({ connectContext: { context_uri: 'spotify:album:AL2', context_metadata: {} } });
  await signIn(none.w);
  await none.w.fetch('https://gew4-spclient.spotify.com/connect-state/v1/devices/hobs_x', { method: 'PUT', body: '{}' });
  await tick(600);
  assert.ok(none.d.querySelector('#hl-sheet .hl-sheet-from').hidden);
});

test('launch: a viewport tag Spotify adds later can\'t put the page back at desktop width', async () => {
  const { w, d } = setup();
  await tick();
  const spotify = d.createElement('meta');
  spotify.name = 'viewport';
  spotify.content = 'width=1024';
  d.head.appendChild(spotify);
  await tick(20);
  const tags = [...d.head.querySelectorAll('meta[name="viewport"]')];
  assert.equal(tags[tags.length - 1].id, 'hl-viewport', 'ours is last');
  for (const t of tags) assert.equal(t.content, 'width=device-width, initial-scale=1');
  d.getElementById('hl-viewport').remove();
  await tick(20);
  assert.ok(d.getElementById('hl-viewport'), 'put back when removed');
  assert.match(w.__heartline.diagnosticText(), /viewport tag fixed [1-9]\d*×/);
});

const ROWS = HOME.replace('<div class="content" id="home-sections">', `<div id="rows">
  <div data-testid="tracklist-row" role="row" id="row1">
    <div role="gridcell" class="idx"><span>1</span><button aria-label="Play Heartache by J. Cole" class="rowplay">▶</button></div>
    <div role="gridcell"><a href="/track/AAAAAAAAAAAAAAAAAAAAAA" class="title">Heartache</a><a href="/artist/JC" class="artist">J. Cole</a></div>
    <div role="gridcell"><button aria-label="Add to Liked Songs" class="save">+</button><span>3:01</span><button data-testid="more-button" aria-label="More options">…</button></div>
  </div>
  <div data-testid="tracklist-row" role="row" id="row2"><div role="gridcell"><a href="/track/BBBBBBBBBBBBBBBBBBBBBB">No button</a></div></div>
</div><div class="content" id="home-sections">`);

test('phone: one tap on a song plays it (the title, the artist, the row); the heart and ••• keep their taps', async () => {
  const { w, d } = setup({ html: ROWS });
  await tick();
  let plays = 0;
  let dbl = 0;
  let more = 0;
  d.querySelector('#row1 .rowplay').addEventListener('click', () => plays++);
  d.querySelector('#row1 [data-testid="more-button"]').addEventListener('click', () => more++);
  d.getElementById('row2').addEventListener('dblclick', () => dbl++);
  const path = w.location.pathname;
  d.querySelector('#row1 .title').click();
  d.querySelector('#row1 .artist').click();
  d.querySelector('#row1 [role="gridcell"]:nth-child(2)').click();
  assert.equal(plays, 3);
  assert.equal(w.location.pathname, path, 'the links don\'t navigate away');
  d.querySelector('#row1 [data-testid="more-button"]').click();
  assert.equal(more, 1);
  assert.equal(plays, 3, '••• doesn\'t play');
  d.querySelector('#row2 a').click();
  assert.equal(dbl, 1, 'no play button: Spotify\'s double tap');
  d.querySelector('#row1 .rowplay').setAttribute('aria-label', 'Pause Heartache by J. Cole');
  d.querySelector('#row1 .title').click();
  assert.equal(plays, 3, 'the playing song isn\'t restarted');
});

test('desktop: a click on a song row is Spotify\'s own (select)', async () => {
  const { d } = setup({ html: ROWS, platform: 'linux' });
  await tick();
  let plays = 0;
  d.querySelector('#row1 .rowplay').addEventListener('click', () => plays++);
  d.querySelector('#row1 [role="gridcell"]:nth-child(2)').click();
  assert.equal(plays, 0);
});

test('DeepDive setup: one Connect saves and signs in; keys are never shown back', async () => {
  const dom = new JSDOM(HOME, { url: 'https://open.spotify.com/', runScripts: 'outside-only' });
  const w = dom.window;
  windows.push(w);
  w.__HEARTLINE_PLATFORM__ = 'android';
  w.__HEARTLINE_APP__ = true;
  w.fetch = async () => response(200, { data: {} });
  if (!w.HTMLDialogElement.prototype.showModal) w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  w.eval(SCRIPT);
  const d = w.document;
  await tick();
  const sent = [];
  w.addEventListener('message', (e) => {
    if (e.data && e.data.source === 'heartline-page' && e.data.type === 'deepdive') sent.push(e.data);
  });
  const fromApp = (state) => w.dispatchEvent(new w.MessageEvent('message', { data: { source: 'heartline-app', type: 'deepdive-state', state }, source: w }));
  w.__heartline.openPanel();
  await tick(10);
  assert.ok(sent.some((m) => m.action === 'state'), 'asks the app');
  const box = d.querySelector('.hl-deepdive');
  assert.ok(box && !box.hidden);
  fromApp({ clientId: false, lastfm: false, connected: false, user: '', status: '', busy: false, redirect: 'heartline://deepdive' });
  assert.match(box.textContent, /heartline:\/\/deepdive/);
  const buttons = () => [...box.querySelectorAll('button')].map((b) => b.textContent);
  assert.ok(!buttons().includes('Save'), 'no separate Save (Joseph)');
  const connect = () => [...box.querySelectorAll('button')].find((b) => b.textContent === 'Connect');
  assert.ok(connect().disabled, 'no Client ID yet');
  const id = box.querySelector('input[data-dd-key="clientId"]');
  id.value = 'not one';
  id.dispatchEvent(new w.Event('input'));
  assert.ok(connect().disabled, 'not 32 letters and numbers');
  id.value = ' ' + 'a'.repeat(32) + ' ';
  id.dispatchEvent(new w.Event('input'));
  assert.ok(!connect().disabled);
  connect().click();
  await tick(10);
  const c = sent.find((m) => m.action === 'connect');
  assert.ok(c, 'one Connect');
  assert.equal(c.clientId, 'a'.repeat(32), 'with the Client ID typed');
  assert.equal(c.lastfm, undefined, 'an empty field isn\'t sent');
  assert.equal(id.value, '', 'cleared');
  fromApp({ clientId: true, lastfm: false, connected: true, user: 'Joseph', status: 'Connected as Joseph.', busy: false });
  assert.match(box.textContent, /Connected as Joseph/);
  assert.ok(!box.querySelector('.hl-dd-step'), 'no setup step once connected');
  assert.ok(buttons().includes('Add key') && buttons().includes('Disconnect'));
  const lf = box.querySelector('input[data-dd-key="lastfm"]');
  assert.equal(lf.type, 'password');
  lf.value = 'b'.repeat(32);
  [...box.querySelectorAll('button')].find((b) => b.textContent === 'Add key').click();
  await tick(10);
  assert.equal(sent.find((m) => m.action === 'set').lastfm, 'b'.repeat(32));
  fromApp({ clientId: true, lastfm: true, connected: true, user: 'Joseph', status: '', busy: false });
  assert.match(box.textContent, /Dips are on/);
  assert.ok(!box.querySelector('input[data-dd-key="lastfm"]'), 'the key isn\'t shown back');
});

const SEARCHING = HOME
  .replace('<button class="nb e-button" aria-label="Search">S</button>', '<div class="sbox"><form><input data-testid="search-input" type="search" value="dave"><button aria-label="Clear search">x</button></form><button data-testid="browse-button" aria-label="Browse">b</button></div>')
  .replace('</body>', '<div id="portal"><div class="pop"><div role="listbox"><div role="option">unbelievable dave</div></div><div class="hints"><kbd>↑</kbd><kbd>↓</kbd><span> Navigate </span><kbd>Enter</kbd></div></div></div></body>');

test('phone search: typing spreads the box over the top bar and the suggestions over the screen; desktop hints go', async () => {
  const { w, d } = setup({ html: SEARCHING });
  await signIn(w);
  await tick(50);
  const input = d.querySelector('[data-testid="search-input"]');
  input.focus();
  await tick(80);
  const root = d.documentElement;
  assert.ok(root.classList.contains('hl-search-focus'), 'flagged while typing');
  assert.ok(d.querySelector('.sbox').hasAttribute('data-hl-search-box'), 'the pill (form and browse button), not the Home row');
  assert.ok(!d.querySelector('[data-testid="home-button"]').closest('[data-hl-search-box]'));
  const pop = d.querySelector('[data-hl-search-pop]');
  assert.ok(pop && pop.contains(d.querySelector('[role="listbox"]')), 'the suggestions');
  assert.ok(d.querySelector('.hints').hasAttribute('data-hl-search-hint'), '"Navigate … Enter" hidden');
  assert.match(w.__heartline.diagnosticText(), /Search: typing; box yes; suggestions .*; hints hidden yes/);
  input.blur();
  await tick(20);
  assert.ok(!root.classList.contains('hl-search-focus'), 'back to normal at once when you leave the box');
  assert.ok(!d.querySelector('[data-hl-search-box], [data-hl-search-pop]'));
});

test('phone search: a tap on a suggestion keeps the list in place until the tap lands', async () => {
  const { w, d } = setup({ html: SEARCHING });
  await signIn(w);
  await tick(50);
  const input = d.querySelector('[data-testid="search-input"]');
  input.focus();
  await tick(80);
  const option = d.querySelector('[role="option"]');
  option.dispatchEvent(new w.Event('pointerdown', { bubbles: true }));
  input.blur();
  await tick(100);
  assert.ok(d.querySelector('[data-hl-search-pop]'), 'still wide while the tap lands');
  await tick(300);
  assert.ok(!d.documentElement.classList.contains('hl-search-focus'), 'then back to normal');
});

test('phone search: the stylesheet widens the box over Home and the buttons, and the suggestions to the screen', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'heartline.css'), 'utf8');
  const rule = (sel) => {
    const i = css.indexOf(`${sel} {`);
    return i < 0 ? '' : css.slice(i, css.indexOf('}', i));
  };
  const box = rule('html.hl-search-focus [data-hl-search-box]');
  assert.match(box, /left: 12px/);
  assert.match(box, /right: 12px/);
  assert.match(box, /z-index: 47/, 'over Heartline\'s right-hand buttons (46)');
  assert.match(css, /html\.hl-search-focus #hl-top,\s*html\.hl-search-focus #global-nav-bar \[data-testid='home-button'\] \{\s*visibility: hidden/, 'Home and the right-hand buttons step aside');
  const pop = rule('html.hl-search-focus [data-hl-search-pop]');
  assert.match(pop, /left: 12px/);
  assert.match(pop, /right: 12px/);
});

test('player: the sheet asks for Spotify\'s 640 px cover, not the 300 px one (Joseph: "low res image")', async () => {
  const meta = { image_large_url: 'spotify:image:ab67616d00001e026da502e35a7a3e48de2b0f74' };
  const { w, d } = setup({ connectMeta: meta });
  await signIn(w);
  await w.fetch('https://gew4-spclient.spotify.com/connect-state/v1/devices/hobs_x', { method: 'PUT', body: '{}' });
  await tick(600);
  assert.equal(d.querySelector('#hl-sheet .hl-sheet-art').getAttribute('src'), 'https://i.scdn.co/image/ab67616d0000b2736da502e35a7a3e48de2b0f74');
});

test('phone: keyboard hints, the "Keyboard shortcuts" item and the search box\'s browse button are hidden', async () => {
  const html = SEARCHING.replace('</body>', '<div role="menu"><ul><li><button role="menuitem">Account</button></li><li><button role="menuitem">Keyboard shortcuts</button></li></ul></div><p class="tip">Play <span class="k"><kbd>Space</kbd></span></p></body>');
  const { w, d } = setup({ html });
  await signIn(w);
  await tick(300);
  const hidden = (sel) => !!d.querySelector(sel).closest('[data-hl-keys]');
  assert.ok(hidden('.hints'), '"↑↓ Navigate Enter" as a whole');
  assert.ok(d.querySelector('.hints').getAttribute('data-hl-keys') === 'hint');
  assert.ok(hidden('.k') && !hidden('.tip'), 'a key on its own goes, the words around it stay');
  const items = [...d.querySelectorAll('[role="menuitem"]')];
  assert.ok(hidden('[role="menu"] li:nth-child(2)') && !items[0].closest('[data-hl-keys]'), 'only "Keyboard shortcuts"');
  assert.ok(hidden('[data-testid="browse-button"]') && !hidden('[data-testid="search-input"]'), 'browse button, not the box');
  assert.match(w.__heartline.diagnosticText(), /Keyboard bits hidden: .*browse/);
  const css = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'heartline.css'), 'utf8');
  assert.match(css, /html\.hl-screens \[data-hl-keys\] \{\s*display: none/);
});

test('phone: the search hint reads "Search" ("Wh" was "What do you want to play?" cut off)', async () => {
  const { w, d } = setup({ html: SEARCHING.replace('value="dave"', 'value="" placeholder="What do you want to play?"') });
  await signIn(w);
  await tick(300);
  assert.equal(d.querySelector('[data-testid="search-input"]').placeholder, 'Search');
});

test('phone: a suggestion list that holds only its keyboard hints as it opens is not hidden (0.5.31)', async () => {
  const html = SEARCHING.replace('<div role="listbox"><div role="option">unbelievable dave</div></div>', '<div role="listbox"></div>');
  const { w, d } = setup({ html });
  await signIn(w);
  await tick(300);
  assert.ok(d.querySelector('.hints').hasAttribute('data-hl-keys'), 'the hints row goes');
  assert.ok(!d.querySelector('#portal').closest('[data-hl-keys]') && !d.querySelector('.pop').closest('[data-hl-keys]'), 'the list box stays');
  assert.ok(!d.querySelector('[role="listbox"]').closest('[data-hl-keys]'));
});

test('artist page: diagnostics say where Spotify\'s liked-songs box is', async () => {
  const html = HOME.replace('</body>', '<div id="mv"><section data-testid="artist-page"><div class="grid" style="display:grid"><div><h2>Popular</h2><div data-testid="tracklist-row">a</div></div><div class="liked"><a href="/collection/tracks?artist=X"><span>Liked Songs</span><span>You\'ve liked 4 songs</span></a></div></div></section></div></body>');
  const { w } = setup({ html });
  await signIn(w);
  await tick(100);
  assert.match(w.__heartline.diagnosticText(), /Artist liked songs: found ".*liked 4 songs.*link \/collection\/tracks\?artist=X/);
});

test('settings: "Spotify links" says where links open and opens Android\'s link settings', async () => {
  const { w, d } = setup();
  await signIn(w);
  if (!w.HTMLDialogElement.prototype.showModal) w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  const sent = [];
  w.addEventListener('message', (e) => {
    if (e.data && e.data.source === 'heartline-page' && e.data.type === 'update') sent.push(e.data.request);
  });
  w.__heartline.openPanel();
  await tick(10);
  const fromApp = (state) => w.dispatchEvent(new w.MessageEvent('message', { data: { source: 'heartline-app', type: 'update-state', state }, source: w }));
  fromApp({ installed: '0.5.32', auto: true, test: true, busy: false, status: '', available: null, links: 'elsewhere' });
  const box = d.querySelector('.hl-updates');
  assert.match(box.textContent, /Spotify links open in another app/);
  assert.match(box.textContent, /Share it to Heartline/);
  [...box.querySelectorAll('button')].find((b) => b.textContent === 'Open link settings').click();
  await tick(10);
  assert.ok(sent.some((r) => r.action === 'link-settings'));
  fromApp({ installed: '0.5.32', auto: true, test: true, busy: false, status: '', available: null, links: 'heartline' });
  assert.match(d.querySelector('.hl-updates').textContent, /Spotify links open in Heartline\./);
});
