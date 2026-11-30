'use strict';
/* The Android bridge content script with a fake native port (browser.runtime.connectNative). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const BRIDGE = fs.readFileSync(path.join(__dirname, '..', '..', 'app', 'src', 'main', 'heartline-android', 'android-bridge.js'), 'utf8');
// jsdom's postMessage leaves event.source empty; a browser sets it to the window.
const fromPage = (w, data) => w.dispatchEvent(new w.MessageEvent('message', { data, source: w }));
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

function setup({ failFirst = 0 } = {}) {
  const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://open.spotify.com/', runScripts: 'outside-only' });
  const w = dom.window;
  const ports = [];
  let attempts = 0;
  w.browser = {
    runtime: {
      connectNative(name) {
        attempts++;
        if (attempts <= failFirst) throw new Error('not ready');
        const port = {
          name, sent: [], msgListeners: [], discListeners: [],
          postMessage(m) { this.sent.push(m); },
          onMessage: { addListener(fn) { port.msgListeners.push(fn); } },
          onDisconnect: { addListener(fn) { port.discListeners.push(fn); } },
        };
        ports.push(port);
        return port;
      },
    },
  };
  w.eval(BRIDGE);
  return { w, ports, attempts: () => attempts };
}

test('connects to the "heartline" native app and says hello', () => {
  const { ports } = setup();
  assert.equal(ports.length, 1);
  assert.equal(ports[0].name, 'heartline');
  assert.equal(ports[0].sent[0].type, 'hello');
});

test('page state goes to the app; other messages do not', async () => {
  const { w, ports } = setup();
  fromPage(w, { source: 'heartline-page', type: 'state', state: { title: 'Song', liked: true } });
  fromPage(w, { source: 'someone-else', type: 'state', state: { title: 'Nope' } });
  w.dispatchEvent(new w.MessageEvent('message', { data: { source: 'heartline-page', type: 'state', state: {} }, source: null }));
  await tick();
  const states = ports[0].sent.filter((m) => m.type === 'state');
  assert.equal(states.length, 1);
  assert.equal(JSON.stringify(states[0].state), JSON.stringify({ title: 'Song', liked: true }));
});

test('app commands reach the page', async () => {
  const { w, ports } = setup();
  const got = [];
  w.addEventListener('message', (e) => {
    if (e.data && e.data.source === 'heartline-app') got.push(e.data.command);
  });
  ports[0].msgListeners.forEach((fn) => fn({ command: 'like' }));
  ports[0].msgListeners.forEach((fn) => fn({ command: 42 }));
  await tick();
  assert.deepEqual(got, ['like']);
});

test('reconnects after the app drops the port, and keeps the latest state meanwhile', async () => {
  const { w, ports } = setup();
  ports[0].discListeners.forEach((fn) => fn());
  fromPage(w, { source: 'heartline-page', type: 'state', state: { title: 'While away' } });
  await tick(700);
  assert.equal(ports.length, 2);
  assert.equal(JSON.stringify(ports[1].sent.find((m) => m.type === 'state').state), '{"title":"While away"}');
});

test('retries when the app is not ready yet', async () => {
  const { ports, attempts } = setup({ failFirst: 1 });
  assert.equal(ports.length, 0);
  await tick(700);
  assert.equal(attempts(), 2);
  assert.equal(ports.length, 1);
});

test('the Widevine check result reaches the app, even if it arrives before the port', async () => {
  const { w, ports } = setup({ failFirst: 1 });
  fromPage(w, { source: 'heartline-page', type: 'diag', diag: { widevine: true, keySystem: 'com.widevine.alpha' } });
  await tick(700);
  const d = ports[0].sent.find((m) => m.type === 'diag');
  assert.equal(JSON.stringify(d.diag), '{"widevine":true,"keySystem":"com.widevine.alpha"}');
});

test('update requests go to the app and its state comes back to the page', async () => {
  const { w, ports } = setup();
  fromPage(w, { source: 'heartline-page', type: 'update', request: { action: 'check' } });
  await tick();
  assert.ok(ports[0].sent.some((m) => m.type === 'update' && m.action === 'check'));
  const got = [];
  w.addEventListener('message', (e) => {
    if (e.data && e.data.type === 'update-state') got.push(e.data.state);
  });
  ports[0].msgListeners.forEach((fn) => fn({ type: 'update-state', state: { installed: '0.4.1', status: 'Up to date' } }));
  await tick();
  assert.equal(got.length, 1);
  assert.equal(got[0].status, 'Up to date');
});

test('play / next / previous from Heartline\'s player go to the app; nothing else does', async () => {
  const { w, ports } = setup();
  fromPage(w, { source: 'heartline-page', type: 'media', action: 'toggle' });
  fromPage(w, { source: 'heartline-page', type: 'media', action: 'next' });
  fromPage(w, { source: 'heartline-page', type: 'media', action: 'pause' });
  fromPage(w, { source: 'heartline-page', type: 'media', action: 'rm -rf' });
  fromPage(w, { source: 'heartline-page', type: 'back', root: true });
  await tick();
  assert.deepEqual(ports[0].sent.filter((m) => m.type === 'media').map((m) => m.action), ['toggle', 'next', 'pause']);
  assert.deepEqual(ports[0].sent.filter((m) => m.type === 'back').map((m) => m.root), [true]);
});

test('DeepDive: only its own actions and fields reach the app; status and tokens come back to the page', async () => {
  const { w, ports } = setup();
  fromPage(w, { source: 'heartline-page', type: 'deepdive', action: 'set', clientId: 'a'.repeat(32), lastfm: 'b'.repeat(32), extra: 'dropped' });
  fromPage(w, { source: 'heartline-page', type: 'deepdive', action: 'connect' });
  fromPage(w, { source: 'heartline-page', type: 'deepdive', action: 'token', id: 't1' });
  fromPage(w, { source: 'heartline-page', type: 'deepdive', action: 'notify', title: 'J. Cole Dive', text: '41 songs', job: 'j1' });
  fromPage(w, { source: 'heartline-page', type: 'deepdive', action: 'export-refresh-token' });
  await tick();
  const sent = ports[0].sent.filter((m) => m.type === 'deepdive');
  assert.deepEqual(sent.map((m) => m.action), ['set', 'connect', 'token', 'notify']);
  assert.equal(sent[3].title, 'J. Cole Dive');
  assert.equal(sent[3].job, 'j1');
  assert.equal(sent[0].clientId, 'a'.repeat(32));
  assert.equal(sent[0].extra, undefined);
  const got = [];
  w.addEventListener('message', (e) => {
    if (e.data && e.data.source === 'heartline-app' && /^deepdive/.test(e.data.type)) got.push(e.data);
  });
  ports[0].msgListeners.forEach((fn) => fn({ type: 'deepdive-state', state: { connected: true, user: 'Joseph' } }));
  ports[0].msgListeners.forEach((fn) => fn({ type: 'deepdive-token', id: 't1', token: 'tok', expiresAt: 123, lastfm: 'k' }));
  await tick();
  assert.equal(got[0].type, 'deepdive-state');
  assert.equal(got[0].state.user, 'Joseph');
  assert.equal(got[1].token, 'tok');
  assert.equal(got[1].id, 't1');
  assert.equal(got[1].lastfm, 'k');
});
