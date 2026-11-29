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

function setup({ html = HOME, url = 'https://open.spotify.com/', platform = 'android', storage = {}, saved = true, fail = false } = {}) {
  const dom = new JSDOM(html, { url, runScripts: 'outside-only' });
  const w = dom.window;
  windows.push(w);
  for (const [k, v] of Object.entries(storage)) w.localStorage.setItem(k, v);
  if (platform) w.__HEARTLINE_PLATFORM__ = platform;
  const calls = [];
  w.fetch = async (u, init = {}) => {
    calls.push({ url: String(u), body: init.body ? JSON.parse(init.body) : null, method: init.method });
    if (fail && !String(u).includes('currently-playing')) return { ok: false, status: 500, json: async () => ({}) };
    if (String(u).startsWith('https://api.spotify.com/')) return { ok: true, status: 204, json: async () => null };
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
