/*
 * Isolated-world content script. Carries messages between heartline.js (page main world,
 * window.postMessage) and the Android app (native messaging port "heartline").
 */
(() => {
  'use strict';
  const LOG = '[Heartline bridge]';
  let port = null;
  let retryMs = 500;
  let pending = null; // latest state while disconnected
  let pendingDiag = null;
  const DEEPDIVE_ACTIONS = ['state', 'set', 'connect', 'disconnect', 'token', 'notify'];

  function clone(value) {
    try {
      return JSON.parse(JSON.stringify(value));
    } catch (err) {
      console.warn(LOG, 'Unreadable message from page:', err);
      return undefined;
    }
  }

  function connect() {
    try {
      port = browser.runtime.connectNative('heartline');
    } catch (err) {
      console.warn(LOG, 'connectNative failed, retrying:', err);
      port = null;
      retry();
      return;
    }
    port.onMessage.addListener((msg) => {
      // DeepDive's status for the settings panel, and short-lived tokens for Heartline's DeepDive.
      if (msg && msg.type === 'deepdive-state' && msg.state && typeof msg.state === 'object') {
        window.postMessage({ source: 'heartline-app', type: 'deepdive-state', state: clone(msg.state) }, window.location.origin);
        return;
      }
      if (msg && msg.type === 'deepdive-token') {
        window.postMessage({
          source: 'heartline-app',
          type: 'deepdive-token',
          id: String(msg.id || '').slice(0, 40),
          token: typeof msg.token === 'string' ? msg.token : null,
          expiresAt: Number(msg.expiresAt) || 0,
          error: typeof msg.error === 'string' ? msg.error.slice(0, 40) : null,
          lastfm: typeof msg.lastfm === 'string' ? msg.lastfm.slice(0, 64) : null,
        }, window.location.origin);
        return;
      }
      if (msg && msg.type === 'update-state' && msg.state && typeof msg.state === 'object') {
        window.postMessage({ source: 'heartline-app', type: 'update-state', state: clone(msg.state) }, window.location.origin);
        return;
      }
      if (msg && typeof msg.command === 'string') {
        window.postMessage({ source: 'heartline-app', type: 'command', command: msg.command }, window.location.origin);
      }
    });
    port.onDisconnect.addListener(() => {
      port = null;
      retry();
    });
    retryMs = 500;
    port.postMessage({ type: 'hello', url: window.location.href });
    if (pending) {
      port.postMessage({ type: 'state', state: pending });
      pending = null;
    }
    if (pendingDiag) {
      port.postMessage({ type: 'diag', diag: pendingDiag });
      pendingDiag = null;
    }
  }

  function retry() {
    setTimeout(connect, retryMs);
    retryMs = Math.min(retryMs * 2, 10000);
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.source !== 'heartline-page') return;
    if (data.type === 'update' && data.request && typeof data.request.action === 'string') {
      const req = clone(data.request);
      if (port && req) port.postMessage({ type: 'update', ...req });
      return;
    }
    if (data.type === 'deepdive' && DEEPDIVE_ACTIONS.includes(data.action)) {
      const out = { type: 'deepdive', action: data.action };
      for (const key of ['clientId', 'lastfm', 'id', 'title', 'text', 'job']) {
        if (typeof data[key] === 'string') out[key] = data[key].slice(0, 100);
      }
      if (port) port.postMessage(out);
      return;
    }
    if (data.type === 'media' && ['play', 'pause', 'toggle', 'next', 'previous'].includes(data.action)) {
      if (port) port.postMessage({ type: 'media', action: data.action });
      return;
    }
    if (data.type === 'back') {
      if (port) port.postMessage({ type: 'back', root: data.root === true });
      return;
    }
    if (data.type === 'diag') {
      if (port) port.postMessage({ type: 'diag', diag: clone(data.diag) });
      else pendingDiag = clone(data.diag);
      return;
    }
    if (data.type !== 'state') return;
    const state = clone(data.state);
    if (state === undefined) return;
    if (port) port.postMessage({ type: 'state', state });
    else pending = state;
  });

  connect();
})();
