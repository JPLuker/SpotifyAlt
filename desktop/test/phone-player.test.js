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

const IMG = (n) => [{ url: `https://i.scdn.co/image/${n}`, width: 300, height: 300 }];
const PLAYLISTS = Array.from({ length: 12 }, (_, i) => ({ uri: `spotify:playlist:P${i}`, name: `Playlist ${i}`, images: IMG(`p${i}`), owner: { display_name: 'Joseph' } }));
function defaultApi(url) {
  const u = new URL(url);
  if (u.pathname === '/v1/me/playlists') return { items: PLAYLISTS, next: null };
  if (u.pathname === '/v1/me/player/recently-played') {
    return { items: [
      { track: { album: { uri: 'spotify:album:AL1', name: 'Album One', images: IMG('a1'), artists: [{ name: 'Band' }] } }, context: { uri: 'spotify:album:AL1' } },
      { track: { album: { uri: 'spotify:album:AL2', name: 'x', images: [] } }, context: { uri: 'spotify:playlist:P3' } },
      { track: { album: { uri: 'spotify:album:AL3', name: 'x', images: [] } }, context: { uri: 'spotify:user:joseph:collection' } },
      { track: { album: { uri: 'spotify:album:AL1', name: 'Album One', images: IMG('a1') } }, context: { uri: 'spotify:album:AL1' } },
      { track: { album: { uri: 'spotify:album:AL4', name: 'x', images: [] } }, context: { uri: 'spotify:artist:AR1' } },
    ] };
  }
  if (u.pathname === '/v1/artists/AR1') return { uri: 'spotify:artist:AR1', name: 'Some Artist', images: IMG('ar1') };
  if (u.pathname === '/v1/me/albums') return { items: [{ album: { uri: 'spotify:album:AL9', name: 'Saved Album', images: IMG('a9'), artists: [{ name: 'X' }] } }] };
  return undefined;
}

function setup({ html = HOME, url = 'https://open.spotify.com/', platform = 'android', storage = {}, saved = true, fail = false, webApi = defaultApi } = {}) {
  const dom = new JSDOM(html, { url, runScripts: 'outside-only' });
  const w = dom.window;
  windows.push(w);
  for (const [k, v] of Object.entries(storage)) w.localStorage.setItem(k, v);
  if (platform) w.__HEARTLINE_PLATFORM__ = platform;
  const calls = [];
  w.fetch = async (u, init = {}) => {
    calls.push({ url: String(u), body: init.body ? JSON.parse(init.body) : null, method: init.method });
    if (fail && !String(u).includes('currently-playing')) return { ok: false, status: 500, json: async () => ({}) };
    if (String(u).startsWith('https://api.spotify.com/')) {
      const api = webApi(String(u));
      if (api === undefined) return { ok: true, status: 204, json: async () => null };
      if (api === 500) return { ok: false, status: 500, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => api };
    }
    const body = JSON.parse(init.body || '{}');
    const uris = (body.variables && body.variables.uris) || [];
    return { ok: true, status: 200, json: async () => ({ data: { lookup: uris.map(() => ({ data: { saved } })) } }) };
  };
  w.eval(SCRIPT);
  return { w, d: w.document, calls };
}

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
  sheet.querySelector('.hl-pbtn-toggle[aria-label="Enable shuffle"]').click();
  sheet.querySelector('.hl-pbtn-toggle[aria-label="Enable repeat"]').click();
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
  assert.ok(calls.some((c) => c.body && c.body.operationName === 'removeFromLibrary' && c.body.variables.uris[0] === A));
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

test('Heartline Home: Liked Songs, what you played, your playlists; nothing from Spotify\'s Home', async () => {
  const { w, d } = setup();
  await signIn(w);
  await tick(200);
  const home = d.getElementById('hl-home');
  assert.ok(home && !home.hidden, 'Home shows');
  const titles = [...home.querySelectorAll('.hl-tile .hl-title')].map((t) => t.textContent);
  assert.deepEqual(titles.slice(0, 4), ['Liked Songs', 'Album One', 'Playlist 3', 'Some Artist']);
  assert.ok(titles.includes('Playlist 0'), 'your playlists follow');
  assert.equal(titles.filter((t) => t === 'Playlist 3').length, 1, 'a recent playlist is not listed twice');
  assert.ok(!titles.some((t) => /Daily Mix|Radio/.test(t)), 'no shelves from Spotify\'s Home');
  assert.equal(d.querySelector('#hl-tabs [aria-current="page"]').dataset.tab, 'home');
});

test('opening a tile moves Spotify\'s page in place (history entry + popstate), no reload', async () => {
  const { w, d } = setup();
  await signIn(w);
  await tick(200);
  let pops = 0;
  w.addEventListener('popstate', () => pops++);
  w.__marker = 1;
  [...d.querySelectorAll('#hl-home .hl-tile')].find((t) => t.textContent.includes('Album One')).click();
  assert.equal(w.location.pathname, '/album/AL1');
  assert.equal(pops, 1);
  assert.equal(w.__marker, 1, 'same page, not a reload');
  await tick();
  assert.ok(d.getElementById('hl-home').hidden, 'Home steps aside on other pages');
});

test('Library tab: your playlists with Liked Songs first; chips switch to albums', async () => {
  const { w, d } = setup();
  await signIn(w);
  await tick(200);
  d.querySelector('#hl-tabs [data-tab="library"]').click();
  await tick(150);
  const lib = d.getElementById('hl-library');
  assert.ok(!lib.hidden);
  const rows = [...lib.querySelectorAll('.hl-row-item .hl-title')].map((t) => t.textContent);
  assert.equal(rows[0], 'Liked Songs');
  assert.equal(rows.length, 13);
  [...lib.querySelectorAll('.hl-chip')].find((c) => c.textContent === 'Albums').click();
  await tick(150);
  assert.deepEqual([...lib.querySelectorAll('.hl-row-item .hl-title')].map((t) => t.textContent), ['Saved Album']);
  lib.querySelector('.hl-row-item').click();
  assert.equal(w.location.pathname, '/album/AL9');
  await tick();
  assert.ok(lib.hidden, 'picking something closes the library');
});

test('Home when the Web API fails: a message and a way back, no request storm', async () => {
  const { w, d, calls } = setup({ webApi: () => 500 });
  await signIn(w);
  await tick(400);
  const home = d.getElementById('hl-home');
  assert.match(home.textContent, /Couldn't load your music/);
  assert.ok(calls.filter((c) => c.url.includes('/me/playlists')).length <= 2, 'retries wait a minute');
  home.querySelector('button').click();
  await tick();
  assert.equal(w.__heartline.settings().heartlineHome, false);
  assert.ok(home.hidden, 'Spotify\'s Home is back');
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

test('Queue in the full player opens Spotify\'s queue panel full screen, and Close hides it', async () => {
  const html = HOME
    .replace('<div class="np-right">volume</div>', '<div class="np-right"><button data-testid="control-button-queue" aria-label="Queue">q</button>volume</div>')
    .replace('<div id="Desktop_LeftSidebar_Id">', '<div class="right-panel"><h2>Queue</h2><p>Next: Song B</p></div><div id="Desktop_LeftSidebar_Id">');
  const { d } = setup({ html });
  await tick();
  let queued = 0;
  d.querySelector('[data-testid="control-button-queue"]').addEventListener('click', () => queued++);
  d.querySelector('.hl-mini-open').click();
  const btn = d.querySelector('#hl-sheet [aria-label="Queue"]');
  assert.ok(!btn.hidden);
  btn.click();
  assert.equal(queued, 1);
  assert.ok(d.getElementById('hl-sheet').hidden, 'sheet steps aside');
  await tick(450);
  assert.ok(d.documentElement.classList.contains('hl-side-open'));
  assert.ok(d.querySelector('.right-panel').hasAttribute('data-hl-side-active'));
  d.querySelector('#hl-side-bar button').click();
  assert.ok(!d.documentElement.classList.contains('hl-side-open'));
});
