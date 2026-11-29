'use strict';
/* Now-playing detection without Spotify's widget test id, the Web API fallback, Home shelves. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const windows = [];
test.after(() => windows.forEach((w) => w.close()));

const SCRIPT = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'heartline.js'), 'utf8');
const A = 'spotify:track:AAAAAAAAAAAAAAAAAAAAAA';
const B = 'spotify:track:BBBBBBBBBBBBBBBBBBBBBB';
const tick = (ms = 120) => new Promise((r) => setTimeout(r, ms));

function setup(html, { library = {}, nowPlayingApi = null, title = null, platform = null } = {}) {
  const dom = new JSDOM(`<!doctype html><html><head></head><body>${html}</body></html>`, {
    url: 'https://open.spotify.com/', runScripts: 'outside-only',
  });
  const w = dom.window;
  windows.push(w);
  if (platform) w.__HEARTLINE_PLATFORM__ = platform;
  if (title) Object.defineProperty(w.navigator, 'mediaSession', { value: { metadata: { title, artist: 'x', album: 'y', artwork: [] }, playbackState: 'playing' } });
  const calls = [];
  w.fetch = async (url, init = {}) => {
    calls.push(url);
    if (String(url).startsWith('https://api.spotify.com/v1/me/player/currently-playing')) {
      if (!nowPlayingApi) return { ok: true, status: 204, json: async () => null };
      return { ok: true, status: 200, json: async () => ({ item: { uri: nowPlayingApi } }) };
    }
    const body = JSON.parse(init.body || '{}');
    const uris = (body.variables && body.variables.uris) || [];
    return { ok: true, status: 200, json: async () => ({ data: { lookup: uris.map((u) => ({ data: { saved: library[u] === true } })) } }) };
  };
  w.eval(SCRIPT);
  return { w, d: w.document, calls };
}

async function signIn(w) {
  await w.fetch('https://api-partner.spotify.com/pathfinder/v2/query', { method: 'POST', headers: { authorization: 'Bearer T' }, body: '{}' });
  await tick();
}

const BAR = (link) => `<footer><div class="row">
  <div class="left"><img src="https://i.scdn.co/x"><div>${link}</div><button aria-label="Add to Liked Songs"></button></div>
  <div class="center"><button data-testid="control-button-playpause">P</button></div>
  <div class="right">vol</div></div></footer>`;

test('track links: highlight= and other params name the track too', () => {
  const { w } = setup('');
  const f = w.__heartline._trackUriFromHref;
  assert.equal(f('/album/x?highlight=spotify:track:AAAAAAAAAAAAAAAAAAAAAA'), A);
  assert.equal(f('/album/x?highlight=spotify%3Atrack%3AAAAAAAAAAAAAAAAAAAAAAA&si=1'), A);
  assert.equal(f('/album/x?highlight=spotify:episode:AAAAAAAAAAAAAAAAAAAAAA'), null);
});

test('bar heart without Spotify\'s widget test id, from the album link', async () => {
  const { w, d } = setup(BAR('<a href="/album/Z?highlight=spotify:track:AAAAAAAAAAAAAAAAAAAAAA">Song</a>'), { library: { [A]: true } });
  await signIn(w);
  const heart = d.querySelector('.left .hl-heart');
  assert.ok(heart, 'heart in the bar');
  assert.equal(heart.dataset.hlUri, A);
  assert.equal(heart.getAttribute('aria-pressed'), 'true');
});

test('bar heart from Spotify\'s Web API when no link names the track', async () => {
  const { w, d, calls } = setup(BAR('<a href="/artist/Q">Artist</a>'), { library: { [B]: false }, nowPlayingApi: B, title: 'Ugly' });
  await signIn(w);
  await tick();
  assert.ok(calls.some((u) => String(u).includes('/v1/me/player/currently-playing')));
  const heart = d.querySelector('.left .hl-heart');
  assert.ok(heart, 'heart in the bar');
  assert.equal(heart.dataset.hlUri, B);
  assert.equal(heart.getAttribute('aria-pressed'), 'false');
  // Asked once per song, not on every rescan.
  d.body.appendChild(d.createElement('div'));
  await tick();
  assert.equal(calls.filter((u) => String(u).includes('currently-playing')).length, 1);
});

test('Like from the notification works without the widget test id', async () => {
  const lib = { [B]: false };
  const { w } = setup(BAR('<a href="/track/BBBBBBBBBBBBBBBBBBBBBB">Song</a>'), { library: lib });
  await signIn(w);
  const ok = await w.__heartline.runCommand('like');
  assert.equal(ok, true);
});

test('Android: bar splits into track and controls by cover art and play button', async () => {
  const shell = `<div id="main"><div data-testid="root"><div>
    <div id="global-nav-bar"><button data-testid="home-button">H</button></div>
    <div id="main-view">page</div>${BAR('<a href="/track/AAAAAAAAAAAAAAAAAAAAAA">S</a>')}</div></div></div>`;
  const { d } = setup(shell, { platform: 'android' });
  await tick();
  assert.equal(d.querySelector('.left').getAttribute('data-hl-np'), 'track');
  assert.equal(d.querySelector('.center').getAttribute('data-hl-np'), 'controls');
  assert.equal(d.querySelector('.right').getAttribute('data-hl-np'), 'extra');
});

const HOME = `<div id="main-view"><div class="list">
  <div class="shelf a"><div class="head"><span>Made For</span> <a href="/section/1">Joseph</a><a href="/section/1"><span>Show all</span></a></div>
    <div class="cards"><div><h3>Daily Mix 1</h3></div><div><h3>Daily Mix 2</h3></div></div></div>
  <div class="shelf b"><div class="head"><span>New release from</span><h2>Kanye West</h2></div><div>OUT OF MY MIND</div></div>
  <div class="shelf c"><div class="head"><h2>Trending songs</h2><a href="/section/2">Show all</a></div><div>cards</div></div>
  <div class="footer"><a href="https://www.instagram.com/spotify">ig</a><a href="https://www.spotify.com/legal/">Legal</a></div>
</div></div>`;

test('Home shelves: promo cards hidden by default, others shown, no shelf names saved', async () => {
  const { w, d } = setup(HOME);
  await tick();
  const by = (name) => d.querySelector(`[data-hl-shelf="${name}"]`);
  assert.ok(by('New release from…').hasAttribute('data-hl-hidden'));
  assert.ok(!by('Made For Joseph').hasAttribute('data-hl-hidden'));
  assert.ok(!by('Trending songs').hasAttribute('data-hl-hidden'));
  assert.ok(d.querySelector('.shelf.a').getAttribute('data-hl-shelf'), 'the whole shelf box is marked');
  assert.equal(d.querySelector('.shelf.b').getAttribute('data-hl-shelf'), 'New release from…');
  assert.equal(w.localStorage.getItem('heartline.shelvesSeen'), null, 'no per-shelf names (they were Spotify\'s personal headers)');
  try {
    w.__heartline.openPanel();
  } catch (err) {
    // jsdom has no dialog.showModal; the panel is built before that
  }
  assert.ok(d.querySelector('.hl-panel'), 'settings built');
  assert.equal(d.querySelector('.hl-panel .hl-shelves'), null, 'no shelf switches in settings');
  assert.equal(d.querySelector('.footer').getAttribute('data-hl-bloat'), 'footer', 'site footer marked');
  assert.equal(d.querySelector('.list').getAttribute('data-hl-bloat'), null, 'not the whole page');
});

test('Home shelves: switching one off hides it and is saved', async () => {
  const { w, d } = setup(HOME);
  await tick();
  w.__heartline.updateSettings({ hiddenShelves: ['Trending songs'] });
  await tick();
  assert.ok(d.querySelector('[data-hl-shelf="Trending songs"]').hasAttribute('data-hl-hidden'));
  assert.ok(!d.querySelector('[data-hl-shelf="New release from…"]').hasAttribute('data-hl-hidden'));
  assert.deepEqual([...JSON.parse(w.localStorage.getItem('heartline.settings')).hiddenShelves], ['Trending songs']);
});

test('Home shelves: bad stored value falls back to the defaults', async () => {
  const dom = new JSDOM(`<!doctype html><body>${HOME}</body>`, { url: 'https://open.spotify.com/', runScripts: 'outside-only' });
  dom.window.localStorage.setItem('heartline.settings', JSON.stringify({ hiddenShelves: 'nope' }));
  dom.window.fetch = async () => ({ ok: true, status: 200, json: async () => ({ data: {} }) });
  dom.window.eval(SCRIPT);
  assert.deepEqual([...dom.window.__heartline.settings().hiddenShelves], ['New release from…', 'Promoted', 'Big recommendation cards']);
});

test('diagnostics name the current track and outline the bar', async () => {
  const { w } = setup(BAR('<a href="/track/AAAAAAAAAAAAAAAAAAAAAA">S</a>'));
  await signIn(w);
  const text = w.__heartline.diagnosticText();
  assert.match(text, /Now playing: spotify:track:AAAAAAAAAAAAAAAAAAAAAA/);
  assert.match(text, /Player bar: .*control-button-playpause/);
});
