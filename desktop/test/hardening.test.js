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

function setup({ playing = null } = {}) {
  const dom = new JSDOM(RENAMED, { url: 'https://open.spotify.com/', runScripts: 'outside-only' });
  const w = dom.window;
  windows.push(w);
  w.__HEARTLINE_PLATFORM__ = 'linux';
  w.__HEARTLINE_APP__ = true;
  Object.defineProperty(w.navigator, 'mediaSession', {
    value: { metadata: null, playbackState: 'none', setActionHandler() {} },
    configurable: true,
  });
  w.fetch = async (u) => {
    const body = String(u).includes('/connect-state/v1/') && playing !== null
      ? { player_state: { is_playing: true, is_paused: !playing, track: { uri: 'spotify:track:4uLU6hMCjMI75M1A2tKUQC', metadata: {} } } }
      : { data: {} };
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
