'use strict';

// When Spotify changes its page: the fallbacks keep play / next working, and diagnostics say
// which hooks went missing.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const SCRIPT = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'heartline.js'), 'utf8');
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const windows = [];
test.after(() => windows.forEach((w) => w.close()));

// Signed in, but Spotify renamed its player buttons: none of the test ids match.
const RENAMED = `<!doctype html><html><body><div data-testid="root"><div>
  <div id="global-nav-bar"><button data-testid="home-button">H</button></div>
  <div id="main-view"><div class="page"><h1>Home</h1></div></div>
  <footer><button data-testid="new-play-button" aria-label="Play">▶</button></footer>
</div></div></body></html>`;

function setup({ playing = null, cluster = null, devices = null } = {}) {
  const dom = new JSDOM(RENAMED, { url: 'https://open.spotify.com/', runScripts: 'outside-only' });
  const w = dom.window;
  windows.push(w);
  w.__HEARTLINE_PLATFORM__ = 'linux';
  w.__HEARTLINE_APP__ = true;
  Object.defineProperty(w.navigator, 'mediaSession', {
    value: { metadata: null, playbackState: 'none', setActionHandler() {} },
    configurable: true,
  });
  const calls = [];
  w.__calls = calls;
  w.fetch = async (u, init = {}) => {
    const href = String(u);
    calls.push({ url: href, method: init.method || 'GET', body: init.body || null });
    let body = { data: {} };
    if (href.includes('/connect-state/v1/') && cluster) body = cluster;
    else if (href.includes('/connect-state/v1/') && playing !== null) body = { player_state: { is_playing: true, is_paused: !playing, track: { uri: 'spotify:track:4uLU6hMCjMI75M1A2tKUQC', metadata: {} } } };
    else if (href === 'https://api.spotify.com/v1/me/player/devices' && devices) body = { devices };
    else if (href === 'https://api.spotify.com/v1/me/player') body = {};
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body), clone() { return this; } };
  };
  w.eval(SCRIPT);
  // Spotify registers its media controls after Heartline's script has run.
  const ran = [];
  for (const action of ['play', 'pause', 'nexttrack', 'previoustrack']) {
    w.navigator.mediaSession.setActionHandler(action, () => ran.push(action));
  }
  // As the app's preload sends it: a message from the page's own window.
  const command = (c) => w.dispatchEvent(new w.MessageEvent('message', { data: { source: 'heartline-app', type: 'command', command: c }, source: w }));
  return { w, ran, command };
}

test('Spotify\'s buttons renamed: next and previous go through Spotify\'s own media controls', async () => {
  const { ran, command } = setup();
  command('next');
  command('previous');
  await tick(20);
  assert.deepEqual(ran, ['nexttrack', 'previoustrack']);
});

test('play button renamed: play / pause follows the player\'s own state', async () => {
  const { w, ran, command } = setup({ playing: true });
  await w.fetch('https://gew4-spclient.spotify.com/connect-state/v1/devices/hobs_x', { method: 'PUT', body: '{}' });
  await tick(20);
  command('playpause');
  await tick(20);
  assert.deepEqual(ran, ['pause'], 'playing, so pause');

  const paused = setup({ playing: false });
  await paused.w.fetch('https://gew4-spclient.spotify.com/connect-state/v1/devices/hobs_x', { method: 'PUT', body: '{}' });
  await tick(20);
  paused.command('playpause');
  await tick(20);
  assert.deepEqual(paused.ran, ['play'], 'paused, so play');
});

test('diagnostics list the Spotify hooks that went missing', async () => {
  const { w } = setup();
  await tick(20);
  const text = w.__heartline.diagnosticText();
  const line = text.split('\n').find((l) => l.startsWith('Spotify hooks:'));
  assert.ok(line, text);
  assert.match(line, /missing: .*play button/);
  assert.match(line, /next button/);
  assert.doesNotMatch(line, /missing: .*nav bar/, 'what is there is not listed');
  assert.doesNotMatch(line, /media controls/, 'Spotify\'s media controls were kept');
});

const SELF = 'hobs_0123456789abcdef0123456789abcdef';
const PHONE_APP = {
  active_device_id: 'phoneapp1',
  devices: { phoneapp1: { name: 'Pixel 9' }, [SELF]: { name: 'Web Player (Firefox)' } },
  player_state: { is_playing: true, is_paused: true, position_as_of_timestamp: '40000', timestamp: String(Date.now()), duration: '175000', track: { uri: 'spotify:track:4uLU6hMCjMI75M1A2tKUQC', metadata: {} } },
};

async function signedInWith(w) {
  // The page's own requests: a pathfinder call (its token) and its player registration.
  await w.fetch('https://api-partner.spotify.com/pathfinder/v2/query', { method: 'POST', headers: { authorization: 'Bearer test' }, body: '{}' });
  await w.fetch(`https://gew4-spclient.spotify.com/connect-state/v1/devices/${SELF}`, { method: 'PUT', body: '{}' });
  await tick(20);
}

test('the official app is playing: play in Heartline moves playback here instead of remote-controlling it', async () => {
  const { w, ran, command } = setup({
    cluster: PHONE_APP,
    devices: [{ id: 'app-id', name: 'Pixel 9', is_active: true }, { id: 'web-id', name: 'Web Player (Firefox)', is_active: false }],
  });
  await signedInWith(w);
  assert.match(w.__heartline.diagnosticText(), /Connect: playing on "Pixel 9"/);
  command('playpause');
  await tick(50);
  const put = w.__calls.find((c) => c.url === 'https://api.spotify.com/v1/me/player' && c.method === 'PUT');
  assert.ok(put, 'transfer sent');
  assert.deepEqual(JSON.parse(put.body), { device_ids: ['web-id'], play: true });
  assert.deepEqual(ran, [], 'the official app was not pressed by remote');
  await tick(1400);
  const seek = w.__calls.find((c) => c.url.startsWith('https://api.spotify.com/v1/me/player/seek'));
  assert.ok(seek, 'goes back to where the song was');
  assert.match(seek.url, /position_ms=40000&device_id=web-id/);
  assert.match(w.__heartline.diagnosticText(), /moved playback here from "Pixel 9" at 0:40/);
  assert.match(w.__heartline.diagnosticText(), /Connect: playing here/);
});

test('"No such device": the page reloads once to sign back in as a player, never in a loop', async () => {
  const { w } = setup();
  const reject = () => {
    const e = new w.Event('unhandledrejection');
    e.reason = new Error('No such device.');
    w.dispatchEvent(e);
  };
  reject();
  reject();
  await tick(20);
  const reloads = w.__heartline.diagnosticText().split('\n').filter((l) => /reloading the page/.test(l));
  assert.equal(reloads.length, 1);
  assert.ok(Number(w.sessionStorage.getItem('heartline.reloadedAt')) > 0);
});

test('when Spotify\'s device list doesn\'t name this page, play stays on the normal path', async () => {
  const { w, ran, command } = setup({ cluster: { ...PHONE_APP, devices: { phoneapp1: { name: 'Pixel 9' } } }, devices: [] });
  await signedInWith(w);
  command('playpause');
  await tick(50);
  assert.ok(!w.__calls.some((c) => c.url.startsWith('https://api.spotify.com/v1/me/player')), 'no transfer');
  assert.deepEqual(ran, ['play'], 'the normal play path');
});

test('the notification gets Heartline\'s playing state and position, not the media session\'s stale one', async () => {
  const dom = new JSDOM(`<!doctype html><html><body><div data-testid="root"><div>
    <div id="global-nav-bar"><button data-testid="home-button">H</button></div><div id="main-view"></div>
    <footer><button data-testid="control-button-playpause" aria-label="Pause">II</button>
    <div data-testid="playback-position">0:49</div><div data-testid="playback-duration">2:55</div></footer>
  </div></div></body></html>`, { url: 'https://open.spotify.com/', runScripts: 'outside-only' });
  const w = dom.window;
  windows.push(w);
  w.__HEARTLINE_PLATFORM__ = 'android';
  w.__HEARTLINE_APP__ = true;
  // What Joseph's phone had after the refresh: the media session still said paused.
  Object.defineProperty(w.navigator, 'mediaSession', {
    value: { metadata: { title: 'Get Over It', artist: 'People R Ugly', album: '', artwork: [] }, playbackState: 'paused', setActionHandler() {} },
    configurable: true,
  });
  w.fetch = async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({}), clone() { return this; } });
  const states = [];
  w.addEventListener('message', (e) => {
    if (e.data && e.data.source === 'heartline-page' && e.data.type === 'state') states.push(e.data.state);
  });
  w.eval(SCRIPT);
  await tick(1300);
  const last = states[states.length - 1];
  assert.ok(last, 'state sent');
  assert.equal(last.playing, true);
  assert.equal(last.positionMs, 49000);
  assert.equal(last.durationMs, 175000);
  assert.equal(last.title, 'Get Over It');
  const count = states.length;
  await tick(1100);
  assert.equal(states.length, count, 'not resent every second for the clock alone');
});

test('opening the app after a while refreshes the page, unless music is playing here', async () => {
  // resume:1 = away 1 ms, so this page counts as older than the time away (not refreshed meanwhile).
  const { w, command } = setup({ playing: false });
  await w.fetch('https://gew4-spclient.spotify.com/connect-state/v1/devices/hobs_x', { method: 'PUT', body: '{}' });
  await tick(20);
  command('resume:1');
  await tick(100);
  assert.match(w.__heartline.diagnosticText(), /back after 0 min: refreshing Spotify's page/);
  assert.ok(w.document.documentElement.classList.contains('hl-booting'), 'the loading screen at once');

  const playing = setup({ playing: true });
  await playing.w.fetch('https://gew4-spclient.spotify.com/connect-state/v1/devices/hobs_x', { method: 'PUT', body: '{}' });
  await tick(20);
  playing.command('resume:1');
  await tick(100);
  assert.match(playing.w.__heartline.diagnosticText(), /back after 0 min: music playing here, no refresh/);
});

test('the refresh on return never cuts in once you\'ve started using the app (Joseph: it interrupted scrolling)', async () => {
  const { w, command } = setup({ playing: false });
  await tick(20);
  w.dispatchEvent(new w.Event('touchstart'));
  command('resume:1');
  await tick(100);
  assert.match(w.__heartline.diagnosticText(), /you're already using it, no refresh/);
  assert.ok(!w.document.documentElement.classList.contains('hl-booting'));
});

test('a page refreshed while you were away isn\'t refreshed again when you come back', async () => {
  const { w, command } = setup({ playing: false });
  await tick(20);
  command('resume:1200000'); // away 20 min; this page is seconds old: refreshed meanwhile
  await tick(100);
  assert.match(w.__heartline.diagnosticText(), /refreshed while you were away/);
});

test('the background refresh only runs while the app is out of sight and nothing is playing here', async () => {
  const shown = setup({ playing: false });
  Object.defineProperty(shown.w.document, 'visibilityState', { value: 'visible', configurable: true });
  await tick(20);
  shown.command('idle-refresh');
  await tick(50);
  assert.match(shown.w.__heartline.diagnosticText(), /idle refresh: the app is open, skipped/);

  const away = setup({ playing: true });
  Object.defineProperty(away.w.document, 'visibilityState', { value: 'hidden', configurable: true });
  await away.w.fetch('https://gew4-spclient.spotify.com/connect-state/v1/devices/hobs_x', { method: 'PUT', body: '{}' });
  await tick(20);
  away.command('idle-refresh');
  await tick(50);
  assert.match(away.w.__heartline.diagnosticText(), /idle refresh: music playing here, skipped/);

  const idle = setup({ playing: false });
  Object.defineProperty(idle.w.document, 'visibilityState', { value: 'hidden', configurable: true });
  await tick(20);
  idle.command('idle-refresh');
  await tick(50);
  assert.ok(Number(idle.w.sessionStorage.getItem('heartline.reloadedAt')) > 0, 'reloaded in the background');
});
