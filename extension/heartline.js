/*
 * Heartline page script. Runs in the page's main world on open.spotify.com,
 * at document start, either from the Chrome extension (manifest "world": "MAIN")
 * or injected by the Heartline desktop app's preload.
 *
 * What it does:
 *  - Puts the heart back: one click saves to / removes from Liked Songs.
 *  - Optional UI tweaks and custom CSS.
 *  - In the desktop app, reports now-playing state and takes media commands.
 *
 * Tokens Spotify's own page uses are read from its outgoing requests and kept
 * in memory only. Nothing is stored except settings and learned query hashes.
 */
(() => {
  'use strict';
  if (window.__heartline) return;

  const VERSION = '0.3.42';
  const LOG = '[Heartline]';
  const SETTINGS_KEY = 'heartline.settings';
  const HASHES_KEY = 'heartline.queryHashes';
  const PATHFINDER_PREFIX = 'https://api-partner.spotify.com/pathfinder/';
  const PATHFINDER_URL = 'https://api-partner.spotify.com/pathfinder/v2/query';
  const IN_APP = window.__HEARTLINE_APP__ === true;
  const ANDROID = window.__HEARTLINE_PLATFORM__ === 'android';

  const BIG_CARDS = 'Big recommendation cards';
  const DEFAULT_SETTINGS = Object.freeze({
    restyle: true,
    hearts: true,
    keepAddButton: false,
    hideUpsell: false,
    phoneLayout: true, // Android only: lay the desktop site out at the phone's width
    homeFilters: false, // the All / Music / Podcasts chips on Home
    heartlineHome: true, // Android: Heartline's own Home (your music only) instead of Spotify's
    hiddenShelves: ['New release from…', 'Promoted', BIG_CARDS], // Home shelves turned off, by shelf name
    customCss: '',
    defaultsVersion: 2, // bumped when a new default needs adding to saved settings
  });

  // Persisted query hashes the web player used for these operations (Heartify 1.0.15).
  // The page's own requests replace these as soon as it sends one (learnHash).
  const DEFAULT_HASHES = Object.freeze({
    areEntitiesInLibrary: '134337999233cc6fdd6b1e6dbf94841409f04a946c5c7b744b09ba0dfe5a85ed',
    addToLibrary: 'a3c1ff58e6a36fec5fe1e3a193dc95d9071d96b9ba53c5ba9c1494fb1ee73915',
    removeFromLibrary: 'a3c1ff58e6a36fec5fe1e3a193dc95d9071d96b9ba53c5ba9c1494fb1ee73915',
  });
  const LIBRARY_OPS = Object.keys(DEFAULT_HASHES);

  // Spotify's own "+" / check button. English labels; see docs/SELECTORS.md.
  const NATIVE_LABELS = ['Add to Liked Songs', 'Add to playlist'];
  const SEL = {
    native: NATIVE_LABELS.map((l) => `button[aria-label="${l}"]`).join(', '),
    row: '[data-testid="tracklist-row"]',
    rowTrackLink: 'a[href*="/track/"]',
    // The live site moved to now-playing-widget-v2 (Joseph's diagnostics, 2026-11-29).
    nowPlaying: '[data-testid="now-playing-widget"], [data-testid="now-playing-widget-v2"], [data-testid="NPV_Panel_OpenDiv"], [data-testid="now-playing-bar"], [data-hl-np="track"]',
    nowPlayingLink: ':is([data-testid="now-playing-widget"], [data-testid="now-playing-widget-v2"]) a[data-testid="context-link"]',
    nowPlayingWidget: '[data-testid="now-playing-widget"], [data-testid="now-playing-widget-v2"]',
    playPause: '[data-testid="control-button-playpause"]',
    next: '[data-testid="control-button-skip-forward"]',
    previous: '[data-testid="control-button-skip-back"]',
    upsell: [
      '[data-testid="upgrade-button"]',
      'a[href*="/premium"]',
      'a[href="/download"]',
      'a[href*="/download?"]',
    ].join(', '),
  };

  const BATCH = 50;
  const CONFIRM_MS = 2500;
  const LOOKUP_TIMEOUT_MS = 10000;

  // ------------------------------------------------------------ diagnostics

  // Recent errors and playback problems, for "Copy diagnostic info". Tokens are redacted.
  const diagLog = [];
  function redact(text) {
    return String(text)
      .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/g, 'Bearer [redacted]')
      .replace(/[A-Za-z0-9_-]{40,}/g, '[long value]')
      .slice(0, 300);
  }
  function note(kind, ...parts) {
    diagLog.push(`${new Date().toISOString().slice(11, 19)} ${kind}: ${redact(parts.map((p) => (p && p.message) || p).join(' '))}`);
    if (diagLog.length > 40) diagLog.shift();
  }
  for (const level of ['error', 'warn']) {
    const original = console[level];
    if (typeof original !== 'function') continue;
    console[level] = function (...args) {
      try {
        note(`console.${level}`, ...args);
      } catch (err) {
        // never let logging break the page's own logging
      }
      return original.apply(this, args);
    };
  }
  window.addEventListener('error', (e) => {
    const t = e.target;
    if (t && (t.tagName === 'AUDIO' || t.tagName === 'VIDEO')) note('media error', t.error && t.error.code, t.error && t.error.message);
    else note('error', e.message || (t && t.tagName));
  }, true);
  window.addEventListener('unhandledrejection', (e) => {
    note('rejection', e.reason);
    recoverPlayer(e.reason);
  });

  // "No such device": Spotify dropped this page as a player (after a night in the background on
  // Joseph's phone) and play went to the official app. Reloading Spotify's page signs it back in
  // as a player; at most once every 5 minutes, so it can't loop.
  const RELOADED_KEY = 'heartline.reloadedAt';

  // The app was opened again after a while (10 minutes or more): refresh Spotify's page so it's
  // signed in as a player before you press play, unless music is playing here right now.
  function refreshOnReturn(awayMs) {
    const minutes = Math.round(awayMs / 60000);
    // Refreshed in the background while you were away: already fresh.
    if (pageAgeMs() < awayMs) {
      note('player', `back after ${minutes} min: refreshed while you were away`);
      return false;
    }
    // The message can take a couple of seconds to arrive; if you've started using the app by
    // then, a loading screen would cut in (Joseph). "No such device" still recovers a lost player.
    if (lastInputAt > visibleAt) {
      note('player', `back after ${minutes} min: you're already using it, no refresh`);
      return false;
    }
    if (ddHooks.busy()) {
      note('player', `back after ${minutes} min: a DeepDive job is running, no refresh`);
      return false;
    }
    if (readPlayer().playing && !playingElsewhere()) {
      note('player', `back after ${minutes} min: music playing here, no refresh`);
      return false;
    }
    try {
      sessionStorage.setItem(RELOADED_KEY, String(Date.now()));
    } catch (err) {
      // still refresh: this is one tap of yours, not a loop
    }
    note('player', `back after ${minutes} min: refreshing Spotify's page`);
    reloading = true;
    flag('hl-booting', true); // the loading screen at once, not after the reload starts
    setTimeout(() => location.reload(), 50);
    return true;
  }

  /** In the background, ten minutes after leaving the app: refresh unless something's going on. */
  function refreshWhileAway() {
    if (document.visibilityState === 'visible') return note('player', 'idle refresh: the app is open, skipped');
    if (ddHooks.busy()) return note('player', 'idle refresh: a DeepDive job is running, skipped');
    if (readPlayer().playing && !playingElsewhere()) return note('player', 'idle refresh: music playing here, skipped');
    try {
      sessionStorage.setItem(RELOADED_KEY, String(Date.now()));
    } catch (err) { /* one reload, from the app's timer */ }
    location.reload();
  }

  let reloading = false;
  const pageStart = Date.now();
  const pageAgeMs = () => Date.now() - pageStart;
  // When the page last became visible, and when you last touched it.
  let visibleAt = Date.now();
  let lastInputAt = 0;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') visibleAt = Date.now();
  });
  // Not 'scroll': Spotify scrolls the page itself at times.
  for (const type of ['pointerdown', 'touchstart', 'wheel', 'keydown']) {
    window.addEventListener(type, () => {
      lastInputAt = Date.now();
    }, { capture: true, passive: true });
  }
  function recoverPlayer(reason) {
    const text = String((reason && reason.message) || reason || '');
    if (!/no such device/i.test(text)) return;
    let last = 0;
    try {
      last = Number(sessionStorage.getItem(RELOADED_KEY)) || 0;
      if (Date.now() - last < 5 * 60 * 1000) return;
      sessionStorage.setItem(RELOADED_KEY, String(Date.now()));
    } catch (err) {
      return; // can't remember the last reload: don't risk a loop
    }
    note('player', 'Spotify lost this player ("No such device"): reloading the page');
    setTimeout(() => location.reload(), 300);
  }
  let drmResult = 'not asked yet';
  if (navigator.requestMediaKeySystemAccess) {
    const ask = navigator.requestMediaKeySystemAccess.bind(navigator);
    navigator.requestMediaKeySystemAccess = function (keySystem, configs) {
      return ask(keySystem, configs).then(
        (access) => {
          drmResult = `${keySystem}: granted`;
          return access;
        },
        (err) => {
          // Spotify probes PlayReady, FairPlay and others on every load; only Widevine matters here.
          if (/widevine/i.test(String(keySystem))) {
            drmResult = `${keySystem}: ${(err && err.name) || err}`;
            note('drm', drmResult);
          }
          throw err;
        },
      );
    };
  }

  // ---------------------------------------------------------------- utilities

  // Heartline's state classes on <html> (hl-phone, hl-mini-on, hl-side-open…). Spotify rewrites
  // <html>'s class list at times, which dropped the queue panel the moment it opened (0x0 in
  // Joseph's diagnostics); ensureRootClasses() puts these back, on every rescan and as soon as
  // the class list changes.
  const rootFlags = new Map();
  function flag(name, on) {
    rootFlags.set(name, !!on);
    const root = document.documentElement;
    if (root && root.classList.contains(name) !== !!on) root.classList.toggle(name, !!on);
  }
  function hasFlag(name) {
    return rootFlags.get(name) === true;
  }

  const warned = new Set();
  function warnOnce(key, ...args) {
    if (warned.has(key)) return;
    warned.add(key);
    console.warn(LOG, ...args);
  }

  function readJson(key, fallback) {
    let raw;
    try {
      raw = window.localStorage.getItem(key);
    } catch (err) {
      warnOnce('storage-read', 'localStorage unavailable, using defaults:', err);
      return fallback;
    }
    if (raw == null) return fallback;
    try {
      return JSON.parse(raw);
    } catch (err) {
      warnOnce(`bad-json-${key}`, `Ignoring unreadable ${key}:`, err);
      return fallback;
    }
  }

  function writeJson(key, value) {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (err) {
      warnOnce(`storage-write-${key}`, `Could not save ${key}:`, err);
      return false;
    }
  }

  /** Returns a spotify:track: URI from a link href, or null. */
  function trackUriFromHref(href) {
    if (typeof href !== 'string') return null;
    const direct = href.match(/\/track\/([A-Za-z0-9]{22})(?:[/?#]|$)/);
    if (direct) return `spotify:track:${direct[1]}`;
    const param = href.match(/[?&]uri=([^&#]+)/);
    if (param) {
      let uri;
      try {
        uri = decodeURIComponent(param[1]);
      } catch (err) {
        return null;
      }
      return isTrackUri(uri) ? uri : null;
    }
    // Other params name the track too (e.g. ?highlight=spotify:track:ID), encoded or not.
    const anywhere = href.match(/[?&][a-z]+=spotify(?::|%3A)track(?::|%3A)([A-Za-z0-9]{22})(?:[&#]|$)/i);
    return anywhere ? `spotify:track:${anywhere[1]}` : null;
  }

  function isTrackUri(uri) {
    return typeof uri === 'string' && /^spotify:track:[A-Za-z0-9]{22}$/.test(uri);
  }

  function readHeader(headers, name) {
    if (!headers) return null;
    const lower = name.toLowerCase();
    if (typeof headers.get === 'function') return headers.get(name);
    if (Array.isArray(headers)) {
      const hit = headers.find((pair) => String(pair[0]).toLowerCase() === lower);
      return hit ? hit[1] : null;
    }
    if (typeof headers === 'object') {
      for (const key of Object.keys(headers)) {
        if (key.toLowerCase() === lower) return headers[key];
      }
    }
    return null;
  }

  // ----------------------------------------------------------------- settings

  let settings = { ...DEFAULT_SETTINGS, ...sanitizeSettings(readJson(SETTINGS_KEY, {})) };
  (function migrate() {
    const stored = readJson(SETTINGS_KEY, null);
    if (!stored || typeof stored !== 'object' || stored.defaultsVersion >= 2) return;
    // Saved before 0.4.2: big recommendation cards start hidden like the other promo shelves.
    const hidden = new Set(settings.hiddenShelves);
    hidden.add(BIG_CARDS);
    settings = { ...settings, hiddenShelves: [...hidden], defaultsVersion: 2 };
    writeJson(SETTINGS_KEY, settings);
  })();

  function sanitizeSettings(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object') return out;
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
      if (!(key in raw) || key === 'hiddenShelves') continue;
      const want = typeof DEFAULT_SETTINGS[key];
      if (typeof raw[key] === want) out[key] = raw[key];
    }
    if ('hiddenShelves' in raw) {
      out.hiddenShelves = Array.isArray(raw.hiddenShelves)
        ? raw.hiddenShelves.filter((x) => typeof x === 'string').map((x) => x.slice(0, 80)).slice(0, 100)
        : DEFAULT_SETTINGS.hiddenShelves.slice();
    }
    if (typeof out.customCss === 'string' && out.customCss.length > 100000) {
      out.customCss = out.customCss.slice(0, 100000);
    }
    return out;
  }

  function updateSettings(patch) {
    settings = { ...settings, ...sanitizeSettings(patch) };
    writeJson(SETTINGS_KEY, settings);
    applySettings();
    scheduleScan();
  }

  // ------------------------------------------------------------ auth + hashes

  const auth = { headers: {}, seenAt: 0 };
  const COPY_HEADERS = ['authorization', 'client-token', 'app-platform', 'spotify-app-version', 'accept-language'];
  let hashes = { ...DEFAULT_HASHES, ...sanitizeHashes(readJson(HASHES_KEY, {})) };

  function sanitizeHashes(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object') return out;
    for (const op of LIBRARY_OPS) {
      if (typeof raw[op] === 'string' && /^[0-9a-f]{64}$/.test(raw[op])) out[op] = raw[op];
    }
    return out;
  }

  // Where each hash came from, for diagnostics: default, saved, page (seen in the page's own
  // request: best), or bundle (read from Spotify's scripts at start-up).
  const hashSource = Object.fromEntries(LIBRARY_OPS.map((op) => [op, hashes[op] === DEFAULT_HASHES[op] ? 'default' : 'saved']));

  function learnHash(op, hash, source = 'page') {
    if (!LIBRARY_OPS.includes(op) || typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) return;
    if (source === 'bundle' && hashSource[op] === 'page') return; // the page's own request wins
    hashSource[op] = source;
    if (hashes[op] === hash) return;
    hashes = { ...hashes, [op]: hash };
    writeJson(HASHES_KEY, sanitizeHashes(hashes));
  }

  // Spotify's scripts name each query with its current hash ("addToLibrary","mutation","<hash>").
  // Read them once at start-up so saving works before the page has saved anything itself; the
  // built-in defaults go stale when Spotify updates.
  let bundleScan = 'not run';
  async function discoverHashes() {
    const urls = new Set();
    document.querySelectorAll('script[src]').forEach((el) => urls.add(el.src));
    try {
      performance.getEntriesByType('resource').forEach((e) => urls.add(e.name));
    } catch (err) {
      // no resource timing; script tags are enough
    }
    const scripts = [...urls].filter((u) => /^https:\/\/(open\.spotifycdn\.com|open\.spotify\.com|[a-z0-9-]+\.scdn\.co)\/.*\.js(\?|$)/.test(u)).slice(0, 40);
    const found = {};
    const wanted = [...LIBRARY_OPS, 'libraryV3'];
    for (const url of scripts) {
      if (wanted.every((op) => found[op])) break;
      try {
        const res = await pageFetch.call(window, url, { credentials: 'omit' });
        if (!res.ok) continue;
        const text = await res.text();
        if (text.length > 20000000) continue;
        for (const op of wanted) {
          if (found[op]) continue;
          const m = text.match(new RegExp(`"${op}"\\s*,\\s*"(?:query|mutation)"\\s*,\\s*"([0-9a-f]{64})"`));
          if (m) found[op] = m[1];
        }
      } catch (err) {
        note('hash scan', url.replace(/^https:\/\/[^/]+/, ''), err);
      }
    }
    for (const [op, hash] of Object.entries(found)) {
      if (op === 'libraryV3') hashes = { ...hashes, libraryV3: hash }; // used, not saved
      else learnHash(op, hash, 'bundle');
    }
    if (found.libraryV3) scheduleScan();
    bundleScan = `${scripts.length} scripts, found ${Object.keys(found).join(', ') || 'none'}`;
  }

  function captureHeaders(headers) {
    const auth0 = readHeader(headers, 'authorization');
    if (typeof auth0 !== 'string' || !auth0.startsWith('Bearer ')) return;
    const next = {};
    for (const name of COPY_HEADERS) {
      const value = readHeader(headers, name);
      if (typeof value === 'string' && value) next[name] = value;
    }
    const hadToken = !!auth.headers.authorization;
    auth.headers = next;
    auth.seenAt = Date.now();
    if (!hadToken) {
      status.auth = 'ready';
      scheduleScan();
    }
  }

  /** Looks at a request the page itself is sending. Never throws. */
  function inspectOutgoing(url, headers, body) {
    try {
      if (typeof url !== 'string' || !url.startsWith(PATHFINDER_PREFIX)) return;
      captureHeaders(headers);
      if (typeof body !== 'string' || body.length > 200000) return;
      let parsed;
      try {
        parsed = JSON.parse(body);
      } catch (err) {
        return; // not JSON (GET-style query); nothing to learn
      }
      const op = parsed && parsed.operationName;
      learnHash(op, parsed?.extensions?.persistedQuery?.sha256Hash);
      if (op === 'addToLibrary' || op === 'removeFromLibrary') {
        const vars = parsed?.variables || {};
        const key = LIST_KEYS.find((k) => Array.isArray(vars[k]));
        if (key) listKey[op] = key;
        const uris = key ? vars[key] : null;
        if (Array.isArray(uris)) {
          const tracks = uris.filter(isTrackUri);
          tracks.forEach((uri) => setSaved(uri, op === 'addToLibrary'));
          // The page's request could still fail; confirm with Spotify shortly after.
          if (tracks.length) setTimeout(() => lookup(tracks, true), CONFIRM_MS);
        }
      }
    } catch (err) {
      warnOnce('inspect', 'Could not read an outgoing request:', err);
    }
  }

  // Responses the page script reads as they arrive (no extra requests): Spotify's own library
  // list, fetched for its sidebar, feeds Heartline's Library and Home.
  const WATCH_OPS = new Set(['libraryV3']);
  const opsSeen = new Map(); // operation -> count, for diagnostics

  function pathfinderOp(url, body) {
    if (typeof url !== 'string' || !url.startsWith(PATHFINDER_PREFIX)) return null;
    if (typeof body === 'string' && body.includes('operationName')) {
      try {
        return JSON.parse(body).operationName || null;
      } catch (err) {
        return null;
      }
    }
    try {
      return new URL(url).searchParams.get('operationName');
    } catch (err) {
      return null;
    }
  }

  // The player's state when the page starts (before anything plays): Spotify's connect-state
  // answer names the current track, so the heart is right before you press play.
  const CONNECT_STATE = /^https:\/\/[a-z0-9-]+\.spotify\.com\/connect-state\/v1\//;
  const CONNECT_DEVICE = /\/connect-state\/v1\/devices\/([A-Za-z0-9_-]{8,80})(?:[/?]|$)/;

  // Spotify Connect: which player is this page, and which one is playing. When another one is
  // (the official app on the same phone, Joseph 2026-11-30), Heartline's play moves playback here
  // instead of remote-controlling it.
  const connect = { self: null, active: null, names: {} };
  const bareId = (id) => String(id || '').replace(/^hobs_/, '');
  const isSelf = (id) => !!id && !!connect.self && bareId(id) === bareId(connect.self);

  function noteDevice(url) {
    const m = typeof url === 'string' && CONNECT_STATE.test(url) ? CONNECT_DEVICE.exec(url) : null;
    if (m) connect.self = m[1];
  }

  function noteCluster(cluster) {
    if (!cluster || typeof cluster !== 'object') return;
    if (typeof cluster.active_device_id === 'string') connect.active = cluster.active_device_id || null;
    if (cluster.devices && typeof cluster.devices === 'object') {
      for (const [id, d] of Object.entries(cluster.devices)) {
        if (d && typeof d.name === 'string') connect.names[id] = d.name.slice(0, 60);
      }
    }
  }

  /** Another Spotify player (not this page) is the one playing. */
  function playingElsewhere() {
    // Only when Spotify's own device list names this page too, so its ids and ours are the same
    // kind; otherwise every press would go through the (slower) transfer.
    const listed = Object.keys(connect.names).some(isSelf);
    return listed && !!connect.active && !isSelf(connect.active);
  }

  function connectText() {
    if (!connect.self) return 'this player not registered yet';
    if (!connect.active) return 'nothing active';
    return isSelf(connect.active) ? 'playing here' : `playing on "${connect.names[connect.active] || 'another device'}"`;
  }

  function trackFromCluster(json) {
    const ps = json && (json.player_state || (json.cluster && json.cluster.player_state));
    if (ps && ps.options && typeof ps.options === 'object') playerOptions = ps.options;
    noteCluster(json && json.cluster ? json.cluster : json);
    notePlayerState(ps);
    if (ps && ps.track && typeof ps.track === 'object' && isTrackUri(ps.track.uri)) playerTrack = ps.track;
    const uri = json && (json.player_state || (json.cluster && json.cluster.player_state) || {}).track;
    const value = uri && uri.uri;
    if (isTrackUri(value) && value !== dealerTrackUri) {
      dealerTrackUri = value;
      scheduleScan();
      scheduleState();
    }
  }

  function onWatchedResponse(op, json, request) {
    try {
      if (op === 'connect-state') trackFromCluster(json);
      if (op === 'libraryV3') captureLibrary(json, request);
    } catch (err) {
      note('read response', err);
    }
  }

  // Wrap fetch and XHR so we see the page's own Spotify API calls.
  const pageFetch = window.fetch;
  if (typeof pageFetch === 'function') {
    const wrapped = function fetch(input, init) {
      const url = typeof input === 'string' ? input : input && input.url;
      const headers = (init && init.headers) || (input && typeof input === 'object' && input.headers);
      const body = init && init.body;
      const href = url instanceof URL ? url.href : url;
      inspectOutgoing(href, headers, typeof body === 'string' ? body : null);
      noteDevice(href);
      const result = pageFetch.apply(this, arguments);
      const op = pathfinderOp(href, typeof body === 'string' ? body : null) || (typeof href === 'string' && CONNECT_STATE.test(href) ? 'connect-state' : null);
      if (op) opsSeen.set(op, (opsSeen.get(op) || 0) + 1);
      if (op && (WATCH_OPS.has(op) || op === 'connect-state') && result && typeof result.then === 'function') {
        result.then((res) => {
          if (res && res.ok && typeof res.clone === 'function') {
            res.clone().json().then((json) => onWatchedResponse(op, json, { url: href, body: typeof body === 'string' ? body : null, method: (init && init.method) || 'GET' }), () => {});
          }
        }, () => {});
      }
      return result;
    };
    window.fetch = wrapped;
  }

  if (window.XMLHttpRequest) {
    const proto = window.XMLHttpRequest.prototype;
    const open = proto.open;
    const setHeader = proto.setRequestHeader;
    const send = proto.send;
    const META = Symbol('heartline');
    proto.open = function (method, url) {
      this[META] = { url: String(url), headers: {} };
      return open.apply(this, arguments);
    };
    proto.setRequestHeader = function (name, value) {
      if (this[META]) this[META].headers[String(name).toLowerCase()] = String(value);
      return setHeader.apply(this, arguments);
    };
    proto.send = function (body) {
      const meta = this[META];
      if (meta) {
        inspectOutgoing(meta.url, meta.headers, typeof body === 'string' ? body : null);
        noteDevice(meta.url);
        const op = pathfinderOp(meta.url, typeof body === 'string' ? body : null) || (CONNECT_STATE.test(meta.url) ? 'connect-state' : null);
        if (op) opsSeen.set(op, (opsSeen.get(op) || 0) + 1);
        if (op && (WATCH_OPS.has(op) || op === 'connect-state')) {
          this.addEventListener('load', () => {
            try {
              if (this.status < 200 || this.status >= 300) return;
              const json = this.responseType === 'json' ? this.response : JSON.parse(this.responseText);
              onWatchedResponse(op, json, { url: meta.url, body: typeof body === 'string' ? body : null, method: 'POST' });
            } catch (err) {
              note('read response', err);
            }
          });
        }
      }
      return send.apply(this, arguments);
    };
  }

  // The player's live state arrives over the "dealer" WebSocket.
  let dealerTrackUri = null;
  // Shuffle and repeat as the player reports them (the live shuffle button is just "Shuffle").
  let playerOptions = null;
  // The current track as the player describes it: metadata has album_uri, artist_uri and the
  // cover (image_large_url = spotify:image:<id>), the song's own, not the playlist's.
  let playerTrack = null;
  // Playing or paused as the player describes it (player_state.is_playing / is_paused): used
  // when Spotify's play button can't be read.
  let playerPlaying = null;
  // What it's playing from (a playlist, album, Liked Songs…): player_state.context_uri, with
  // the name Spotify gives it in context_metadata when there is one.
  let playerContext = null;
  // Where the song was, as the player last said (position_as_of_timestamp at timestamp).
  let playerPosition = null;
  function notePlayerState(ps) {
    if (ps && typeof ps.is_paused === 'boolean') playerPlaying = !ps.is_paused && ps.is_playing !== false;
    const pos = ps ? Number(ps.position_as_of_timestamp) : NaN;
    const at = ps ? Number(ps.timestamp) : NaN;
    if (Number.isFinite(pos) && pos >= 0) {
      playerPosition = { ms: pos, at: Number.isFinite(at) ? at : Date.now(), paused: ps.is_paused === true, dur: Number(ps.duration) || 0 };
    }
    if (ps && typeof ps.context_uri === 'string' && /^spotify:[a-z]+:/.test(ps.context_uri)) {
      const md = ps.context_metadata && typeof ps.context_metadata === 'object' ? ps.context_metadata : {};
      const name = [md.context_description, md.title].find((v) => typeof v === 'string' && v.trim());
      playerContext = { uri: ps.context_uri, name: name ? name.trim().slice(0, 120) : '' };
    }
  }

  // Spotify's own play / pause / next / previous, as it hands them to the media session (the
  // phone's media controls, media keys). Kept so Heartline can still play and skip if Spotify
  // renames or moves its buttons.
  const mediaHandlers = new Map();
  try {
    const ms = navigator.mediaSession;
    if (ms && typeof ms.setActionHandler === 'function') {
      const setActionHandler = ms.setActionHandler.bind(ms);
      ms.setActionHandler = function (action, handler) {
        if (typeof action === 'string') {
          if (typeof handler === 'function') mediaHandlers.set(action, handler);
          else mediaHandlers.delete(action);
        }
        return setActionHandler(action, handler);
      };
    }
  } catch (err) {
    // No media session here: Spotify's buttons only.
  }

  /** Spotify's media-session action (play, pause, nexttrack, previoustrack); true if it ran. */
  function pageMedia(action) {
    const handler = mediaHandlers.get(action);
    if (!handler) return false;
    try {
      handler({ action });
      return true;
    } catch (err) {
      return false;
    }
  }

  if (typeof window.WebSocket === 'function') {
    const PageWebSocket = window.WebSocket;
    const HeartlineWebSocket = function WebSocket(...args) {
      const ws = new PageWebSocket(...args);
      ws.addEventListener('message', onDealerMessage);
      return ws;
    };
    HeartlineWebSocket.prototype = PageWebSocket.prototype;
    Object.setPrototypeOf(HeartlineWebSocket, PageWebSocket);
    window.WebSocket = HeartlineWebSocket;
  }

  function onDealerMessage(event) {
    if (typeof event.data !== 'string' || event.data.length > 2000000) return;
    if (!event.data.includes('player_state')) return;
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch (err) {
      return;
    }
    const payloads = Array.isArray(msg?.payloads) ? msg.payloads : [];
    for (const p of payloads) {
      const opts = p?.cluster?.player_state?.options;
      if (opts && typeof opts === 'object') playerOptions = opts;
      notePlayerState(p?.cluster?.player_state);
      noteCluster(p?.cluster);
      const tr = p?.cluster?.player_state?.track;
      if (tr && typeof tr === 'object' && isTrackUri(tr.uri)) playerTrack = tr;
      const uri = p?.cluster?.player_state?.track?.uri;
      if (typeof uri === 'string') {
        const next = isTrackUri(uri) ? uri : null;
        if (next !== dealerTrackUri) {
          dealerTrackUri = next;
          scheduleScan();
          scheduleState();
        }
        return;
      }
    }
  }

  /** The player bar's track area: Spotify's widget if it has its test id, else found by layout. */
  function nowPlayingTrackArea() {
    return document.querySelector(SEL.nowPlayingWidget) || document.querySelector('[data-hl-np="track"]');
  }

  /** The player bar: the footer/aside around the play button. */
  function playerBar() {
    const play = document.querySelector(SEL.playPause);
    return play ? play.closest('[data-testid="now-playing-bar"], footer, aside, [data-hl-slot="bar"]') : null;
  }

  /** The bar's track area when there is no test id: the bar's part with the cover art. */
  function findTrackArea() {
    const known = document.querySelector(SEL.nowPlayingWidget);
    if (known) return known;
    const bar = playerBar();
    const play = document.querySelector(SEL.playPause);
    if (!bar || !play) return null;
    const art = [...bar.querySelectorAll('img')].find((img) => !play.contains(img));
    return art || null;
  }

  let apiTrackUri = null;
  function currentTrackUri() {
    if (dealerTrackUri) return dealerTrackUri;
    const link = document.querySelector(SEL.nowPlayingLink);
    const fromLink = link ? trackUriFromHref(link.getAttribute('href')) : null;
    if (fromLink) return fromLink;
    // Spotify's bar markup changes; any link in the bar's track area (or the bar, whose
    // controls have no track links) that names a track will do.
    const area = nowPlayingTrackArea() || playerBar();
    if (area) {
      for (const a of area.querySelectorAll('a[href]')) {
        const uri = trackUriFromHref(a.getAttribute('href'));
        if (uri) return uri;
      }
    }
    return apiTrackUri;
  }

  // Last resort: ask Spotify's Web API what's playing, with the token the page already uses.
  // Runs only when the song changes (media session title) and nothing else named the track.
  let lastAskedTitle = null;
  async function refreshNowPlayingFromApi() {
    const title = navigator.mediaSession && navigator.mediaSession.metadata ? navigator.mediaSession.metadata.title : null;
    if (!title || title === lastAskedTitle || !auth.headers.authorization) return;
    if (dealerTrackUri || (currentTrackUri() && currentTrackUri() !== apiTrackUri)) return;
    lastAskedTitle = title;
    if (apiTrackUri) {
      apiTrackUri = null; // the old song's answer no longer applies
      scheduleScan();
    }
    try {
      // Through webApi(): it stops while Spotify says 429 (this ran in a loop on Joseph's phone).
      const res = await webApi('https://api.spotify.com/v1/me/player/currently-playing');
      if (res.status === 204) return;
      const json = await res.json();
      const uri = json && json.item && json.item.uri;
      if (isTrackUri(uri) && uri !== apiTrackUri) {
        apiTrackUri = uri;
        scheduleScan();
        scheduleState();
      }
    } catch (err) {
      // Try again on a later song change, not on every rescan.
      if (!/429/.test(String(err && err.message))) lastAskedTitle = null;
      warnOnce(`np-${String(err && err.message)}`, 'Now playing lookup failed:', String(err && err.message));
      note('now playing lookup', err);
    }
  }

  // ------------------------------------------------------------ library state

  const saved = new Map(); // uri -> boolean (known truth)
  const inFlight = new Set();
  const retryAfter = new Map(); // uri -> time a failed lookup may run again
  const toggling = new Set();
  const RETRY_MS = 60000;
  const status = { auth: 'waiting', lookup: 'idle', lastError: null };

  function setSaved(uri, value) {
    if (saved.get(uri) === value) return;
    saved.set(uri, value);
    scheduleScan();
    if (uri === currentTrackUri()) scheduleState();
  }

  // Saves have taken their list as "uris" and, in newer builds, "libraryItemUris" (a 400 with
  // the bundle's hash on Joseph's phone). Learned from the page's own save when it sends one;
  // otherwise tried in turn and remembered.
  const listKey = { areEntitiesInLibrary: 'uris', addToLibrary: null, removeFromLibrary: null };
  const LIST_KEYS = ['libraryItemUris', 'uris'];

  async function pathfinder(op, uris) {
    if (op === 'addToLibrary' || op === 'removeFromLibrary') {
      const keys = listKey[op] ? [listKey[op]] : LIST_KEYS;
      let last = null;
      for (const key of keys) {
        try {
          const json = await pathfinderQuery(op, { [key]: uris });
          listKey[op] = key;
          return json;
        } catch (err) {
          last = err;
          if (!/http-400|api-/.test(String(err && err.message))) throw err; // only a shape error tries the other key
        }
      }
      throw last;
    }
    return pathfinderQuery(op, { uris });
  }

  async function pathfinderQuery(op, variables) {
    if (!auth.headers.authorization) throw new Error('no-token');
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), LOOKUP_TIMEOUT_MS) : null;
    try {
      const res = await pageFetch.call(window, PATHFINDER_URL, {
        method: 'POST',
        mode: 'cors',
        credentials: 'include',
        signal: controller ? controller.signal : undefined,
        headers: { ...auth.headers, 'content-type': 'application/json;charset=UTF-8' },
        body: JSON.stringify({
          variables,
          operationName: op,
          extensions: { persistedQuery: { version: 1, sha256Hash: hashes[op] } },
        }),
      });
      if (!res.ok) throw new Error(`http-${res.status}`);
      const json = await res.json();
      if (Array.isArray(json?.errors) && json.errors.length) {
        throw new Error(`api-${String(json.errors[0]?.message || 'error').slice(0, 80)}`);
      }
      return json;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  // Public Web API (February 2026 library endpoints): URIs in, at most 40 a call.
  const WEB_API_LIBRARY = 'https://api.spotify.com/v1/me/library';

  // Spotify rate-limits the Web API for the web player hard (429 on the first calls from
  // Joseph's phone): after a 429, nothing goes out until Retry-After has passed.
  let webApiBlockedUntil = 0;

  async function webApi(url, method = 'GET', body = null) {
    if (!auth.headers.authorization) throw new Error('no-token');
    if (Date.now() < webApiBlockedUntil) throw new Error('webapi-http-429');
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), LOOKUP_TIMEOUT_MS) : null;
    try {
      const res = await pageFetch.call(window, url, {
        method,
        signal: controller ? controller.signal : undefined,
        headers: body ? { authorization: auth.headers.authorization, 'content-type': 'application/json' } : { authorization: auth.headers.authorization },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (res.status === 429) {
        const after = Number(res.headers && typeof res.headers.get === 'function' ? res.headers.get('retry-after') : NaN);
        webApiBlockedUntil = Date.now() + (Number.isFinite(after) && after > 0 ? Math.min(after, 3600) : 60) * 1000;
      }
      if (!res.ok) throw new Error(`webapi-http-${res.status}`);
      return res;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  // Moves playback to this page's player and plays (Web API "transfer playback"). The Web API
  // names devices its own way, so this page's player is found in its device list by id, else
  // by the name Spotify Connect gave it.
  /** Where the song should be now (ms), from the player's last word. */
  function expectedPositionMs() {
    const p = playerPosition;
    if (!p) return 0;
    let ms = p.paused ? p.ms : p.ms + Math.max(0, Date.now() - p.at);
    if (p.dur > 0) ms = Math.min(ms, p.dur - 1000);
    return Math.max(0, Math.round(ms));
  }

  let movingHere = false;
  async function playHere(reason) {
    if (movingHere) return false;
    movingHere = true;
    const from = connect.names[connect.active] || 'another device';
    try {
      const res = await webApi('https://api.spotify.com/v1/me/player/devices');
      const json = await res.json();
      const list = Array.isArray(json && json.devices) ? json.devices : [];
      const myName = connect.names[connect.self] || Object.entries(connect.names).find(([id]) => isSelf(id))?.[1];
      const me = list.find((d) => d && isSelf(d.id)) ||
        list.find((d) => d && !d.is_active && myName && d.name === myName);
      if (!me) throw new Error(`this player not in the device list (${list.length} devices)`);
      // Moving away from a player that's gone (the last Heartline, before an update) started the
      // song over (Joseph: "40 seconds in from the beginning"), so go back to where it was.
      const resumeAt = expectedPositionMs();
      await webApi('https://api.spotify.com/v1/me/player', 'PUT', { device_ids: [me.id], play: true });
      connect.active = connect.self;
      if (resumeAt > 3000) {
        await new Promise((r) => setTimeout(r, 1200));
        await webApi(`https://api.spotify.com/v1/me/player/seek?position_ms=${resumeAt}&device_id=${encodeURIComponent(me.id)}`, 'PUT').catch(() => {});
      }
      note('control', `${reason}: moved playback here from "${from}"${resumeAt > 3000 ? ` at ${clock(resumeAt / 1000)}` : ''}`);
      return true;
    } catch (err) {
      note('control', `${reason}: couldn't move playback here from "${from}" (${err && err.message})`);
      return false;
    } finally {
      movingHere = false;
    }
  }

  async function webApiContains(uris) {
    const out = [];
    for (let i = 0; i < uris.length; i += 40) {
      const part = uris.slice(i, i + 40);
      const res = await webApi(`${WEB_API_LIBRARY}/contains?uris=${encodeURIComponent(part.join(','))}`);
      const json = await res.json();
      if (!Array.isArray(json) || json.length !== part.length) throw new Error('webapi-unexpected-shape');
      out.push(...json);
    }
    return out;
  }

  async function webApiLibrary(method, uris) {
    await webApi(`${WEB_API_LIBRARY}?uris=${encodeURIComponent(uris.join(','))}`, method);
  }

  async function lookup(uris, force = false) {
    const now = Date.now();
    const todo = [...new Set(uris)].filter(
      (u) => isTrackUri(u) && (force || !saved.has(u)) && !inFlight.has(u) && (force || !(retryAfter.get(u) > now)),
    );
    if (!todo.length || !auth.headers.authorization) return;
    for (let i = 0; i < todo.length; i += BATCH) {
      const chunk = todo.slice(i, i + BATCH);
      chunk.forEach((u) => inFlight.add(u));
      status.lookup = 'running';
      try {
        let values;
        try {
          const json = await pathfinder('areEntitiesInLibrary', chunk);
          const items = json?.data?.lookup;
          if (!Array.isArray(items) || items.length !== chunk.length) throw new Error('unexpected-shape');
          values = items.map((it) => it?.data?.saved);
        } catch (err) {
          // Spotify's public Web API answers the same question (GET /me/library/contains).
          note('pathfinder lookup', err);
          values = await webApiContains(chunk);
        }
        chunk.forEach((uri, n) => {
          const value = values[n];
          if (typeof value === 'boolean') {
            saved.set(uri, value);
            retryAfter.delete(uri);
          }
        });
        status.lookup = 'ok';
        status.lastError = null;
      } catch (err) {
        // Leave Spotify's own button in place for these tracks (degrade, don't guess).
        status.lookup = 'failed';
        chunk.forEach((u) => retryAfter.set(u, Date.now() + RETRY_MS));
        status.lastError = String(err && err.message ? err.message : err);
        warnOnce(`lookup-${status.lastError}`, 'Liked Songs lookup failed, showing Spotify\'s button instead:', status.lastError);
      } finally {
        chunk.forEach((u) => inFlight.delete(u));
      }
    }
    scheduleScan();
    scheduleState();
  }

  async function toggle(uri) {
    if (!saved.has(uri) || toggling.has(uri)) return false;
    toggling.add(uri);
    const was = saved.get(uri);
    setSaved(uri, !was); // optimistic
    try {
      try {
        await pathfinder(was ? 'removeFromLibrary' : 'addToLibrary', [uri]);
      } catch (err) {
        note('pathfinder change', err);
        await webApiLibrary(was ? 'DELETE' : 'PUT', [uri]);
      }
      return true;
    } catch (err) {
      setSaved(uri, was);
      status.lastError = String(err && err.message ? err.message : err);
      warnOnce(`toggle-${status.lastError}`, 'Could not change Liked Songs:', status.lastError);
      return false;
    } finally {
      toggling.delete(uri);
    }
  }

  // ------------------------------------------------------------------- hearts

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const HEART_PATH = 'M8 13.6C4.4 11.1 1.75 8.7 1.75 5.9A3.15 3.15 0 0 1 4.9 2.75c1.25 0 2.4.7 3.1 1.8.7-1.1 1.85-1.8 3.1-1.8a3.15 3.15 0 0 1 3.15 3.15c0 2.8-2.65 5.2-6.25 7.7z';

  function makeHeart() {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'hl-heart';
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', HEART_PATH);
    svg.appendChild(path);
    btn.appendChild(svg);
    btn.addEventListener('click', onHeartClick, true);
    btn.addEventListener('dblclick', stop, true);
    btn.addEventListener('mousedown', stop, true);
    return btn;
  }

  function stop(event) {
    event.stopPropagation();
  }

  function onHeartClick(event) {
    event.preventDefault();
    event.stopPropagation();
    const uri = event.currentTarget.dataset.hlUri;
    if (isTrackUri(uri)) toggle(uri);
  }

  function paintHeart(heart, uri, isSaved, kind) {
    heart.dataset.hlUri = uri;
    heart.dataset.hlKind = kind;
    heart.setAttribute('aria-pressed', isSaved ? 'true' : 'false');
    const label = isSaved ? 'Remove from Liked Songs' : 'Save to Liked Songs';
    if (heart.getAttribute('aria-label') !== label) {
      heart.setAttribute('aria-label', label);
      heart.title = label;
    }
  }

  /** Works out which track a native "+" button belongs to. */
  function contextFor(btn) {
    const row = btn.closest(SEL.row);
    if (row) {
      const link = row.querySelector(SEL.rowTrackLink);
      return { kind: 'row', uri: link ? trackUriFromHref(link.getAttribute('href')) : null };
    }
    if (btn.closest(SEL.nowPlaying)) return { kind: 'now', uri: currentTrackUri() };
    const bar = playerBar();
    if (bar && bar.contains(btn)) return { kind: 'now', uri: currentTrackUri() };
    return null;
  }

  function restoreNative(btn) {
    btn.classList.remove('hl-native-hidden');
    const prev = btn.previousElementSibling;
    if (prev && prev.classList.contains('hl-heart')) prev.remove();
  }

  let scanTimer = null;
  function scheduleScan() {
    if (scanTimer) return;
    scanTimer = setTimeout(() => {
      scanTimer = null;
      scan();
    }, 40);
  }

  function scan() {
    ensureRootClasses();
    checkBoot();
    if (ANDROID) watchSidePanel();
    if (PHONE()) layoutPhone();
    applyShelves();
    markBloat();
    if (PHONE()) markKeyboardBits();
    refreshNowPlayingFromApi();
    const natives = document.querySelectorAll(SEL.native);
    // Hearts whose Spotify button is gone (React re-rendered) go too.
    document.querySelectorAll('.hl-heart').forEach((heart) => {
      const next = heart.nextElementSibling;
      if (!next || !next.matches(SEL.native)) heart.remove();
    });
    if (!settings.hearts) {
      natives.forEach(restoreNative);
      return;
    }
    const wanted = [];
    natives.forEach((btn) => {
      const ctx = contextFor(btn);
      if (!ctx || !ctx.uri || !saved.has(ctx.uri)) {
        if (ctx && ctx.uri) wanted.push(ctx.uri);
        restoreNative(btn);
        return;
      }
      let heart = btn.previousElementSibling;
      if (!heart || !heart.classList.contains('hl-heart')) {
        heart = makeHeart();
        btn.parentElement.insertBefore(heart, btn);
      }
      paintHeart(heart, ctx.uri, saved.get(ctx.uri), ctx.kind);
      btn.classList.toggle('hl-native-hidden', !settings.keepAddButton);
    });
    if (wanted.length) lookup(wanted);
  }

  // ---------------------------------------------------------- settings panel

  let panel = null;

  function switchRow(key, text) {
    const label = document.createElement('label');
    label.className = 'hl-row';
    const span = document.createElement('span');
    span.textContent = text;
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.setAttribute('role', 'switch');
    input.dataset.key = key;
    input.className = 'hl-switch';
    input.addEventListener('change', () => updateSettings({ [key]: input.checked }));
    label.append(span, input);
    return label;
  }

  function panelButton(text, onClick, cls = 'hl-btn') {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = cls;
    b.textContent = text;
    b.addEventListener('click', onClick);
    return b;
  }

  function subHead(text) {
    const h = document.createElement('h3');
    h.className = 'hl-panel-sub';
    h.textContent = text;
    return h;
  }

  // Spotify's profile menu is gone from the phone's top bar; its useful items live here.
  function spotifyMenuItem(pattern) {
    const avatar = document.querySelector('[data-testid="user-widget-link"]');
    if (!avatar) return false;
    avatar.click();
    setTimeout(() => {
      const item = [...document.querySelectorAll('[role="menuitem"], [role="menu"] button, [role="menu"] a')].find((el) => pattern.test(textOf(el)));
      if (item) item.click();
      else note('profile menu', `no item matching ${pattern}`);
    }, 300);
    return true;
  }

  function buildPanel() {
    const dialog = document.createElement('dialog');
    dialog.className = 'hl-panel';
    dialog.setAttribute('aria-labelledby', 'hl-panel-title');

    const head = document.createElement('div');
    head.className = 'hl-panel-head';
    const title = document.createElement('h2');
    title.id = 'hl-panel-title';
    title.textContent = 'Heartline';
    head.append(title, panelButton('Close', () => dialog.close()));

    const list = document.createElement('div');
    list.className = 'hl-panel-list';
    if (ANDROID) list.append(switchRow('heartlineHome', 'Home: only your music'));
    list.append(switchRow('hearts', 'Heart buttons'), switchRow('restyle', 'Restyle Spotify'));

    const state = document.createElement('p');
    state.className = 'hl-status';
    state.setAttribute('role', 'status');

    const updates = document.createElement('div');
    updates.className = 'hl-updates';
    updates.hidden = !ANDROID;

    const account = document.createElement('div');
    account.className = 'hl-actions hl-account';
    account.hidden = !ANDROID;
    account.append(
      panelButton('Spotify settings', () => {
        dialog.close();
        navigate('/preferences');
      }),
      panelButton('Account', () => {
        dialog.close();
        spotifyMenuItem(/^account$/i);
      }),
      panelButton('Log out', () => {
        dialog.close();
        spotifyMenuItem(/^log ?out$/i);
      }),
    );

    const copy = panelButton('Copy diagnostic info', () => {
      const text = diagnosticText();
      const shown = () => {
        copyOut.hidden = false;
        copyOut.value = text;
        copyOut.select();
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(
          () => {
            copy.textContent = 'Copied';
            setTimeout(() => (copy.textContent = 'Copy diagnostic info'), 2000);
          },
          shown,
        );
      } else {
        shown();
      }
    }, 'hl-btn hl-copy');
    const copyOut = document.createElement('textarea');
    copyOut.className = 'hl-diag';
    copyOut.readOnly = true;
    copyOut.hidden = true;
    copyOut.setAttribute('aria-label', 'Diagnostic info');

    // Everything else, folded away.
    const more = document.createElement('details');
    more.className = 'hl-more';
    const summary = document.createElement('summary');
    summary.textContent = 'More';
    const moreList = document.createElement('div');
    moreList.className = 'hl-panel-list';
    moreList.append(
      switchRow('keepAddButton', 'Keep Spotify\'s + button too'),
      switchRow('hideUpsell', 'Hide Premium and app download buttons'),
    );
    if (ANDROID) moreList.append(switchRow('phoneLayout', 'Phone layout'), switchRow('homeFilters', 'Spotify\'s Home: filter chips'));
    const cssLabel = document.createElement('label');
    cssLabel.className = 'hl-css';
    const cssText = document.createElement('span');
    cssText.textContent = 'Custom CSS';
    const css = document.createElement('textarea');
    css.spellcheck = false;
    css.rows = 6;
    css.dataset.key = 'customCss';
    let cssTimer = null;
    css.addEventListener('input', () => {
      clearTimeout(cssTimer);
      cssTimer = setTimeout(() => updateSettings({ customCss: css.value }), 300);
    });
    cssLabel.append(cssText, css);
    more.append(summary, moreList, cssLabel);

    const ver = document.createElement('p');
    ver.className = 'hl-version';
    ver.textContent = `v${VERSION}`;

    const deepdive = document.createElement('div');
    deepdive.className = 'hl-deepdive';
    deepdive.hidden = !ANDROID;

    dialog.append(head, list, state, updates);
    if (ANDROID) dialog.append(deepdive, subHead('Spotify'), account);
    dialog.append(copy, copyOut, more, ver);
    dialog.addEventListener('keydown', (e) => e.stopPropagation()); // keep Spotify's shortcuts out of the panel
    return dialog;
  }

  function statusText() {
    if (!settings.hearts) return 'Hearts off';
    if (status.auth !== 'ready') return 'Hearts: waiting for Spotify to sign in';
    if (status.lookup === 'failed') return `Hearts: lookup failed (${status.lastError}). Showing Spotify's button instead.`;
    return 'Hearts: working';
  }

  // ------------------------------------------------------------- DeepDive
  // Dips and Dives in Heartline, on the user's own Spotify app (their Client ID), never on the
  // web player's sign-in. The app keeps the keys and the sign-in (encrypted); the page asks it
  // for a short-lived access token and keeps that in memory only. Step 1: setup and sign-in.

  let deepdiveState = null;
  let deepdiveToken = null; // { token, expiresAt }, memory only
  let deepdiveLastfm = null; // the Last.fm key, memory only, from the app with a token
  const tokenWaiters = new Map();

  function askDeepDive(action, extra = {}) {
    window.postMessage({ source: 'heartline-page', type: 'deepdive', action, ...extra }, window.location.origin);
  }

  /** A DeepDive access token (from the app), or null when not connected. */
  function deepDiveAccess() {
    if (deepdiveToken && Date.now() < deepdiveToken.expiresAt - 60000) return Promise.resolve(deepdiveToken.token);
    if (!ANDROID || !IN_APP) return Promise.resolve(null);
    const id = Math.random().toString(36).slice(2, 12);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        tokenWaiters.delete(id);
        resolve(null);
      }, 20000);
      tokenWaiters.set(id, (token) => {
        clearTimeout(timer);
        resolve(token);
      });
      askDeepDive('token', { id });
    });
  }

  function gotDeepDiveToken(msg) {
    const done = tokenWaiters.get(msg.id);
    if (!done) return;
    tokenWaiters.delete(msg.id);
    if (typeof msg.lastfm === 'string') deepdiveLastfm = msg.lastfm || null;
    if (typeof msg.token === 'string' && msg.token) {
      deepdiveToken = { token: msg.token, expiresAt: Number(msg.expiresAt) || Date.now() + 30 * 60000 };
      done(msg.token);
    } else {
      if (msg.error) note('deepdive', `no token (${msg.error})`);
      done(null);
    }
  }

  // What heartline-deepdive.js (Android) plugs into: Back, Home, the refresh on return, the
  // notification's "open", and the app's DeepDive state. Defaults do nothing.
  const ddHooks = { busy: () => false, back: () => false, home: () => {}, open: () => {}, state: () => {} };

  /** Plays a playlist or album page: open it, then press its play button once it's drawn. */
  function playPath(path) {
    if (!navigate(path)) return Promise.resolve(false);
    return new Promise((resolve) => {
      const started = Date.now();
      const tick = () => {
        const btn = document.querySelector('[data-testid="action-bar-row"] [data-testid="play-button"], [data-testid="action-bar"] [data-testid="play-button"]');
        if (btn && location.pathname === path) {
          if (!/pause/i.test(btn.getAttribute('aria-label') || '')) btn.click();
          resolve(true);
        } else if (Date.now() - started > 10000) {
          note('deepdive', `play ${path}: no play button`);
          resolve(false);
        } else {
          setTimeout(tick, 250);
        }
      };
      setTimeout(tick, 300);
    });
  }

  const deepdiveApi = Object.freeze({
    access: async () => ({ token: await deepDiveAccess(), lastfm: deepdiveLastfm }),
    dropToken: () => { deepdiveToken = null; },
    state: () => deepdiveState,
    ask: (action, extra) => askDeepDive(action, extra || {}),
    navigate: (path) => navigate(path),
    playPath,
    note: (kind, text) => note(kind, text),
    openSettings: () => openPanel(),
    closeOverlays: () => {
      if (panel && panel.open) panel.close();
      closePanels();
      setSheetOpen(false);
      setLibraryShown(false);
    },
    on: (name, fn) => {
      if (name in ddHooks && typeof fn === 'function') ddHooks[name] = fn;
    },
    phone: () => PHONE(),
  });

  function renderDeepDive() {
    const box = panel && panel.querySelector('.hl-deepdive');
    if (!box) return;
    box.textContent = '';
    box.append(subHead('DeepDive'));
    const st = deepdiveState;
    const para = (text, cls = 'hl-note') => {
      const p = document.createElement('p');
      p.className = cls;
      p.textContent = text;
      return p;
    };
    if (!st) {
      box.append(para('Waiting for the app…', 'hl-status'));
      return;
    }
    // A key field: typed here, sent to the app, never shown back (only whether one is saved).
    const field = (key, label, hint) => {
      const wrap = document.createElement('label');
      wrap.className = 'hl-field';
      const span = document.createElement('span');
      span.textContent = label;
      const input = document.createElement('input');
      input.type = key === 'lastfm' ? 'password' : 'text';
      input.autocomplete = 'off';
      input.spellcheck = false;
      input.placeholder = hint;
      input.dataset.ddKey = key;
      wrap.append(span, input);
      return { wrap, input };
    };
    const link = (text, href) => {
      const a = document.createElement('a');
      a.className = 'hl-btn';
      a.href = href;
      a.target = '_blank';
      a.rel = 'noopener';
      a.textContent = text;
      return a;
    };
    const row = (...items) => {
      const d = document.createElement('div');
      d.className = 'hl-actions';
      d.append(...items);
      return d;
    };
    const status = () => {
      const line = para(String(st.status || '').slice(0, 240), 'hl-status');
      line.setAttribute('role', 'status');
      return line;
    };

    if (st.connected) {
      // Connected: who, and the optional Last.fm key for Dips.
      box.append(para(`Connected as ${st.user || 'you'}. Dip and Dive buttons are on artist pages, and everything else is under DeepDive in the top bar.`));
      if (st.lastfm) {
        box.append(para('Last.fm key saved: Dips are on.'), row(
          panelButton('Remove Last.fm key', () => askDeepDive('set', { lastfm: '' })),
          panelButton('Disconnect', () => {
            deepdiveToken = null;
            askDeepDive('disconnect');
          }),
        ));
      } else {
        const lf = field('lastfm', 'Last.fm API key, for Dips', '32 letters and numbers');
        box.append(lf.wrap, row(
          panelButton('Add key', () => {
            if (lf.input.value.trim()) askDeepDive('set', { lastfm: lf.input.value.trim() });
            lf.input.value = '';
          }, 'hl-btn hl-btn-primary'),
          link('Get a Last.fm key', 'https://www.last.fm/api/account/create'),
          panelButton('Disconnect', () => {
            deepdiveToken = null;
            askDeepDive('disconnect');
          }),
        ));
      }
      if (st.status && !/^Connected/.test(st.status)) box.append(status());
      return;
    }

    // Not connected: one thing to do in Spotify's dashboard, one field, one button.
    const redirect = String(st.redirect || 'heartline://deepdive');
    box.append(para('Dips and Dives run on your own Spotify app, never on the web player\'s sign-in. Your DeepDive app works.'));
    const step = document.createElement('div');
    step.className = 'hl-dd-step';
    const stepText = document.createElement('p');
    stepText.append('In your app\'s settings on Spotify\'s dashboard, add this Redirect URI: ');
    const code = document.createElement('code');
    code.textContent = redirect;
    stepText.append(code);
    const copy = panelButton('Copy', () => {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(redirect).then(() => {
          copy.textContent = 'Copied';
          setTimeout(() => (copy.textContent = 'Copy'), 2000);
        }, () => {});
      }
    });
    step.append(stepText, row(copy, link('Open the dashboard', 'https://developer.spotify.com/dashboard')));
    box.append(step);
    const id = field('clientId', 'Client ID', st.clientId ? 'Saved (type to change)' : '32 letters and numbers');
    const lf = field('lastfm', 'Last.fm API key (optional, for Dips)', st.lastfm ? 'Saved' : 'optional');
    const connect = panelButton(st.busy ? 'Connecting…' : 'Connect', () => {
      const extra = {};
      if (id.input.value.trim()) extra.clientId = id.input.value.trim();
      if (lf.input.value.trim()) extra.lastfm = lf.input.value.trim();
      id.input.value = '';
      lf.input.value = '';
      askDeepDive('connect', extra);
    }, 'hl-btn hl-btn-primary');
    const valid = () => /^[0-9a-f]{32}$/i.test(id.input.value.trim()) || (!!st.clientId && !id.input.value.trim());
    connect.disabled = !!st.busy || !valid();
    id.input.addEventListener('input', () => {
      connect.disabled = !!st.busy || !valid();
    });
    box.append(id.wrap, lf.wrap, row(connect));
    if (st.status) box.append(status());
  }

  // ------------------------------------------------------- Android updates

  let updateState = null;

  function askApp(request) {
    window.postMessage({ source: 'heartline-page', type: 'update', request }, window.location.origin);
  }

  function renderUpdates() {
    const box = panel && panel.querySelector('.hl-updates');
    if (!box) return;
    box.textContent = '';
    const headEl = document.createElement('h3');
    headEl.className = 'hl-panel-sub';
    headEl.textContent = 'Updates';
    box.append(headEl);
    const st = updateState;
    if (!st) {
      const p = document.createElement('p');
      p.className = 'hl-status';
      p.textContent = 'Waiting for the app…';
      box.append(p);
      return;
    }
    for (const [key, text] of [['auto', 'Check once a day'], ['test', 'Include test builds']]) {
      const label = document.createElement('label');
      label.className = 'hl-row';
      const span = document.createElement('span');
      span.textContent = text;
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.className = 'hl-switch';
      input.setAttribute('role', 'switch');
      input.checked = !!st[key];
      input.addEventListener('change', () => askApp({ action: 'set', key, value: input.checked }));
      label.append(span, input);
      box.append(label);
    }
    const line = document.createElement('p');
    line.className = 'hl-status';
    line.setAttribute('role', 'status');
    line.textContent = `${String(st.installed || '').slice(0, 20)} installed. ${String(st.status || '').slice(0, 160)}`;
    box.append(line);
    const actions = document.createElement('div');
    actions.className = 'hl-actions';
    const check = document.createElement('button');
    check.type = 'button';
    check.className = 'hl-btn';
    check.textContent = 'Check now';
    check.disabled = !!st.busy;
    check.addEventListener('click', () => askApp({ action: 'check' }));
    actions.append(check);
    if (typeof st.available === 'string' && st.available) {
      const install = document.createElement('button');
      install.type = 'button';
      install.className = 'hl-btn hl-btn-primary';
      install.textContent = `Update to ${st.available.slice(0, 20)}`;
      install.disabled = !!st.busy;
      install.addEventListener('click', () => askApp({ action: 'install' }));
      actions.append(install);
    }
    box.append(actions);
    // Spotify links from other apps (Joseph: "Can we make it so Spotify playlist links open in
    // heartline?"). Android lets Spotify's own app keep open.spotify.com until you add it here.
    const linksHead = document.createElement('h3');
    linksHead.className = 'hl-panel-sub';
    linksHead.textContent = 'Spotify links';
    const linksLine = document.createElement('p');
    linksLine.className = 'hl-status hl-links-status';
    linksLine.textContent = {
      heartline: 'Spotify links open in Heartline.',
      elsewhere: 'Spotify links open in another app, usually Spotify\'s. To open them here: turn off "Open supported links" in the Spotify app\'s settings, then add open.spotify.com to Heartline.',
    }[st.links] || 'Android doesn\'t say where Spotify links open. Heartline\'s link settings can change it.';
    const linksNote = document.createElement('p');
    linksNote.className = 'hl-note';
    linksNote.textContent = 'A link from an email or a shortened one: Share it to Heartline.';
    const linksActions = document.createElement('div');
    linksActions.className = 'hl-actions';
    const linksBtn = document.createElement('button');
    linksBtn.type = 'button';
    linksBtn.className = st.links === 'heartline' ? 'hl-btn' : 'hl-btn hl-btn-primary';
    linksBtn.textContent = 'Open link settings';
    linksBtn.addEventListener('click', () => askApp({ action: 'link-settings' }));
    linksActions.append(linksBtn);
    box.append(linksHead, linksLine, linksActions, linksNote);
  }

  function barOutline() {
    const bar = playerBar();
    if (!bar) return 'no player bar';
    const out = [];
    const walk = (el, depth) => {
      for (const c of el.children) {
        if (out.length >= 60 || depth > 6) return;
        const tid = c.getAttribute('data-testid');
        const aria = c.getAttribute('aria-label');
        const href = c.getAttribute('href');
        out.push(`${depth}:${c.tagName.toLowerCase()}${tid ? `[${tid}]` : ''}${aria ? `(${aria.slice(0, 30)})` : ''}${href ? `{${href.replace(/[?#].*$/, (q) => q.slice(0, 40))}}` : ''}${c.hasAttribute('data-hl-np') ? `<${c.getAttribute('data-hl-np')}>` : ''}`);
        walk(c, depth + 1);
      }
    };
    walk(bar, 0);
    return out.join(' ');
  }

  function outlineOf(root, max = 70, maxDepth = 5) {
    if (!root) return 'none';
    const out = [];
    const walk = (el, depth) => {
      for (const c of el.children) {
        if (out.length >= max || depth > maxDepth) return;
        const tid = c.getAttribute('data-testid');
        const aria = c.getAttribute('aria-label');
        const own = [...c.childNodes].filter((n) => n.nodeType === 3).map((n) => n.nodeValue.trim()).join(' ').slice(0, 24);
        out.push(`${depth}:${c.tagName.toLowerCase()}${c.id ? `#${c.id}` : ''}${tid ? `[${tid}]` : ''}${aria ? `(${aria.slice(0, 24)})` : ''}${own ? `"${own}"` : ''}${c.getAttribute('data-hl-shelf') ? `<shelf:${c.getAttribute('data-hl-shelf').slice(0, 20)}>` : ''}`);
        walk(c, depth + 1);
      }
    };
    walk(root, 0);
    return out.join(' ');
  }

  function diagnosticText() {
    const dialogs = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], [role="alert"]')]
      .filter((d) => !d.classList.contains('hl-panel') && d.offsetParent !== null)
      .map((d) => redact((d.innerText || '').replace(/\s+/g, ' ').trim()).slice(0, 200))
      .filter(Boolean);
    const shell = document.querySelector('[data-hl-shell]');
    const slots = shell ? [...shell.children].map((c) => `${c.getAttribute('data-hl-slot')}:${c.id || c.tagName.toLowerCase()}`).join(' ') : 'none';
    const audio = [...document.querySelectorAll('audio, video')].map((m) =>
      `${m.tagName.toLowerCase()} paused=${m.paused} ready=${m.readyState} err=${m.error ? m.error.code : 'none'}`);
    return [
      `Heartline ${VERSION} ${ANDROID ? 'android' : IN_APP ? 'desktop app' : 'browser'}`,
      `UA: ${navigator.userAgent}`,
      `Page: ${location.pathname}  width: ${window.innerWidth}px (screen ${window.screen ? screen.width : '?'}px, viewport tag fixed ${viewportFixes}×)`,
      `Signed in: ${document.querySelector('[data-testid="login-button"]') ? 'no' : 'yes'}`,
      `Spotify hooks: ${hookText()}`,
      `Connect: ${connectText()}`,
      `Top bar: ${topBarText()}`,
      `Search: ${searchText()}`,
      `Keyboard bits hidden: ${[...document.querySelectorAll('[data-hl-keys]')].map((e) => `${e.getAttribute('data-hl-keys')} ${e.tagName.toLowerCase()}"${textOf(e).slice(0, 24)}"`).join(', ') || 'none'}`,
      `Artist liked songs: ${artistLikedText()}`,
      `DeepDive: ${deepdiveState ? `${deepdiveState.connected ? 'connected' : deepdiveState.clientId ? 'not connected' : 'not set up'}, Last.fm ${deepdiveState.lastfm ? 'yes' : 'no'}` : 'no word from the app'}${window.__hlDeepDive ? `, jobs ${window.__hlDeepDive.jobs().map((j) => `${j.kind}:${j.status}`).join(' ') || 'none'}` : ''}`,
      `DRM: ${drmResult}`,
      `Media: ${audio.join('; ') || 'none'}`,
      `Hearts: ${statusText()}`,
      `Layout: ${slots}`,
      `Now playing: ${currentTrackUri() || 'unknown'} (dealer ${dealerTrackUri ? 'yes' : 'no'}, api ${apiTrackUri ? 'yes' : 'no'})`,
      `Player bar: ${barOutline()}`,
      `Phone player: ${document.documentElement.classList.contains('hl-mini-on') ? 'on' : 'off'} (shuffle ${document.querySelector(CTRL.shuffle) ? 'yes' : 'no'}, repeat ${document.querySelector(CTRL.repeat) ? 'yes' : 'no'}, position ${document.querySelector(CTRL.position) ? 'yes' : 'no'}, seek ${document.querySelector(CTRL.seek) ? 'yes' : 'no'})`,
      `Hidden: ${[...document.querySelectorAll('[data-hl-bloat]')].map((e) => e.getAttribute('data-hl-bloat')).join(', ') || 'none'}`,
      `Hashes: ${LIBRARY_OPS.map((op) => `${op}=${hashSource[op]}`).join(' ')} (scan: ${bundleScan})`,
      `Library: ${data.library ? `${data.library.length} items` : 'none'}${data.libraryRequest ? ' from the page' : ''}, home ${HOME_SECTIONS.map(([k]) => `${k} ${data.sections && data.sections[k] ? data.sections[k].length : 0}`).join(', ')}${data.libraryError ? `, error ${data.libraryError}` : ''}`,
      `Pathfinder ops seen: ${[...opsSeen].map(([op, n]) => `${op}×${n}`).join(' ').slice(0, 600) || 'none'}; save list key ${listKey.addToLibrary || '?'}/${listKey.removeFromLibrary || '?'}; libraryV3 hash ${hashes.libraryV3 ? 'yes' : 'no'}`,
      `Web API: ${Date.now() < webApiBlockedUntil ? `paused ${Math.round((webApiBlockedUntil - Date.now()) / 1000)} s (429)` : 'ok'}`,
      `Nav: ${outlineOf(document.getElementById('global-nav-bar'), 30, 3)}`,
      `Shelves: ${[...document.querySelectorAll('[data-hl-shelf]')].map((s) => `${s.getAttribute('data-hl-shelf')}${s.hasAttribute('data-hl-hidden') ? ' (off)' : ''}`).join(' | ') || 'none'}`,
      `Page: ${outlineOf(document.querySelector('#main-view .main-view-container__scroll-node') || document.getElementById('main-view'), 90, 6)}`,
      `Dialogs: ${dialogs.join(' | ') || 'none'}`,
      'Recent problems:',
      ...(diagLog.length ? diagLog : ['none']),
    ].join('\n');
  }

  function openPanel() {
    if (!document.body) return;
    if (!panel) {
      panel = buildPanel();
      document.body.appendChild(panel);
    }
    panel.querySelectorAll('[data-key]').forEach((el) => {
      const key = el.dataset.key;
      if (el.type === 'checkbox') el.checked = !!settings[key];
      else el.value = settings[key];
    });
    panel.querySelector('.hl-status').textContent = statusText();
    if (ANDROID) {
      renderUpdates();
      askApp({ action: 'state' });
      renderDeepDive();
      askDeepDive('state');
    }
    if (!panel.open) panel.showModal();
  }

  document.addEventListener(
    'keydown',
    (e) => {
      if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyH') {
        e.preventDefault();
        e.stopPropagation();
        openPanel();
      }
    },
    true,
  );

  // ----------------------------------------------------------- apply settings

  // ------------------------------------------------------------ Home shelves

  // Each shelf on Spotify's pages gets a name. Promo shelves ("New release from…", promoted)
  // and single big recommendation cards are hidden by name; there are no per-shelf switches
  // (Spotify names shelves after you: "More like J. Cole"). Older versions saved the names seen.
  try {
    window.localStorage.removeItem('heartline.shelvesSeen');
  } catch (err) {
    // storage off; nothing to clean
  }

  // Shelves are found by their header text, not Spotify's markup: every shelf has a
  // "Show all" link, promo shelves say "New release from" or "Promoted". A shelf is the
  // biggest box around one of those that holds no other.
  const SHELF_MARKERS = new Map([
    ['show all', null],
    ['new release from', 'New release from…'],
    ['promoted', 'Promoted'],
    ['sponsored', 'Promoted'],
  ]);

  function textOf(el) {
    return ((el.innerText || el.textContent || '') + '').replace(/\s+/g, ' ').trim();
  }

  function shelfMarkers(root) {
    const out = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const t = node.nodeValue.trim().toLowerCase();
      if (SHELF_MARKERS.has(t) && node.parentElement) out.push({ el: node.parentElement, fixed: SHELF_MARKERS.get(t), text: node.nodeValue.trim() });
      if (out.length > 80) break;
    }
    return out;
  }

  function shelfFor(marker, markers, root) {
    let el = marker.el;
    while (el.parentElement && el.parentElement !== root) {
      const parent = el.parentElement;
      if (markers.some((m) => m !== marker && parent.contains(m.el))) break;
      el = parent;
    }
    return el;
  }

  function shelfNameFor(marker, shelf) {
    if (marker.fixed) return marker.fixed;
    // The header: the smallest box around "Show all" that has more text than it.
    for (let el = marker.el.parentElement; el && el !== shelf.parentElement; el = el.parentElement) {
      const t = textOf(el);
      if (t.length > marker.text.length + 1) {
        const name = t.replace(/show all/gi, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
        return name || null;
      }
    }
    return null;
  }

  /** Sets attr=value on exactly these elements; clears it from any other (Spotify reuses elements across pages). */
  function markOnly(attr, entries) {
    const want = new Map(entries);
    document.querySelectorAll(`[${attr}]`).forEach((el) => {
      if (!want.has(el)) el.removeAttribute(attr);
    });
    for (const [el, value] of want) if (el.getAttribute(attr) !== value) el.setAttribute(attr, value);
  }

  const CARD_LINK = 'a[href^="/playlist/"], a[href^="/album/"], a[href^="/artist/"], a[href^="/show/"], a[href^="/episode/"], a[href^="/track/"], a[href^="/station/"], a[href^="/collection/"], a[href^="/audiobook/"]';

  function firstText(el) {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const t = node.nodeValue.replace(/\s+/g, ' ').trim();
      if (t) return t;
    }
    return '';
  }

  // The row of cards in a shelf: the box whose children are the most cards (image + link).
  const rowCache = new WeakMap();
  function cardRowIn(shelf) {
    const cached = rowCache.get(shelf);
    if (cached && cached.isConnected && shelf.contains(cached)) return cached;
    const row = findCardRow(shelf);
    if (row) rowCache.set(shelf, row);
    return row;
  }

  function findCardRow(shelf) {
    let best = null;
    let bestCount = 1;
    for (const el of shelf.querySelectorAll('*')) {
      if (el.childElementCount < 2) continue;
      let count = 0;
      for (const c of el.children) if (c.querySelector('img') && (c.matches(CARD_LINK) || c.querySelector(CARD_LINK))) count++;
      if (count > bestCount) {
        best = el;
        bestCount = count;
      }
    }
    return best;
  }

  function applyShelves() {
    const main = document.getElementById('main-view') || document.querySelector('main');
    if (!main) return;
    const hidden = new Set(settings.hiddenShelves || []);
    const markers = shelfMarkers(main);
    const found = new Map(); // shelf element -> name
    const panelEl = document.querySelector('.hl-panel');
    for (const marker of markers) {
      const shelf = shelfFor(marker, markers, main);
      if (shelf === main || (panelEl && shelf.contains(panelEl))) continue;
      const name = shelfNameFor(marker, shelf);
      if (name) found.set(shelf, name);
    }
    // Home: the other boxes beside those shelves are shelves too. The ones holding a single
    // big card ("Made for you", "More like …") are Spotify's pushed picks: one switch for all.
    if (location.pathname === '/' && found.size >= 2) {
      const parents = new Map();
      for (const shelf of found.keys()) parents.set(shelf.parentElement, (parents.get(shelf.parentElement) || 0) + 1);
      const [list, count] = [...parents].sort((x, y) => y[1] - x[1])[0];
      if (list && count >= 2 && list !== main.parentElement) {
        for (const child of list.children) {
          if (found.has(child) || !child.querySelector('img')) continue;
          const links = new Set([...child.querySelectorAll(CARD_LINK)].map((l) => l.getAttribute('href')));
          if (links.size >= 1 && links.size <= 2) found.set(child, BIG_CARDS);
        }
      }
    }
    const rows = [];
    const sections = {};
    for (const [shelf, name] of found) {
      // Spotify's shelves of your own music feed Heartline Home: your history, what's made
      // for you, your mixes. Everything else (recommendations, new releases) stays out.
      const kind = HOME_SECTIONS.find(([, re]) => re.test(name));
      if (kind && location.pathname === '/') (sections[kind[0]] = sections[kind[0]] || []).push(...cardsIn(shelf));
      if (name !== BIG_CARDS && PHONE()) {
        const row = cardRowIn(shelf);
        if (row) rows.push([row, '']);
      }
    }
    if (PHONE()) alignShelves(main, found, rows.map(([r]) => r));
    markOnly('data-hl-shelf', [...found]);
    markOnly('data-hl-hidden', [...found].filter(([, name]) => hidden.has(name)).map(([el]) => [el, '']));
    markOnly('data-hl-row', rows);
    if (Object.keys(sections).length) noteSections(sections);
  }

  // Heartline Home, in order: [key, Spotify shelf name, Heartline's heading, how many tiles].
  const HOME_SECTIONS = [
    ['recents', /^(recents|jump back in|recently played)$/i, 'Jump back in', 8],
    ['madeFor', /^made for/i, 'Made for you', 6],
    ['mixes', /^your (top )?mixes$/i, 'Your mixes', 6],
  ];

  /** The cards in a shelf as tiles: link, title, cover. */
  function cardsIn(shelf) {
    const row = findCardRow(shelf);
    if (!row) return [];
    const out = [];
    for (const card of row.children) {
      const link = card.matches(CARD_LINK) ? card : card.querySelector(CARD_LINK);
      if (!link) continue;
      const path = (link.getAttribute('href') || '').replace(/[?#].*$/, '');
      if (!/^\/[a-z]+\/[A-Za-z0-9]+/.test(path)) continue;
      const title = textOf(link) || card.getAttribute('aria-label') || firstText(card);
      const img = card.querySelector('img');
      const src = img ? img.currentSrc || img.src || '' : '';
      out.push({ path, title: title.slice(0, 120), img: /^https:\/\//.test(src) ? src : '', round: /^\/artist\//.test(path) });
    }
    return out;
  }

  /** Left edge of the first text in el, or null. */
  function textLeft(el) {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.nodeValue.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const rect = range.getBoundingClientRect();
      if (rect.width > 0) return rect.left;
    }
    return null;
  }

  // Phone margins: Spotify insets its pages from styles we can't name reliably, so measure.
  // The list of shelves moves so the first header starts 16 px in; each row of cards gets
  // the padding that lines its first cover up with the header. Converges in one or two scans.
  function alignShelves(main, found, rows) {
    const mainRect = main.getBoundingClientRect();
    if (!mainRect.width) return;
    const want = mainRect.left + 16;
    let moved = false;
    const shelves = [...found.keys()].filter((el) => !el.hasAttribute('data-hl-hidden') && el.getBoundingClientRect().width);
    if (!shelves.length) return;
    const counts = new Map();
    for (const el of shelves) counts.set(el.parentElement, (counts.get(el.parentElement) || 0) + 1);
    const list = [...counts].sort((x, y) => y[1] - x[1])[0][0];
    if (list && list !== main) {
      const left = textLeft(shelves.find((el) => el.parentElement === list));
      if (left !== null && Math.abs(left - want) > 1) {
        const old = parseFloat(list.style.getPropertyValue('--hl-shift')) || 0;
        const shift = Math.max(-40, Math.min(80, old + (left - want)));
        list.style.setProperty('--hl-shift', `${Math.round(shift)}px`);
        moved = true;
        if (!list.hasAttribute('data-hl-list')) list.setAttribute('data-hl-list', '');
      }
    }
    for (const row of rows.slice(0, 40)) {
      const shelf = row.closest('[data-hl-shelf]') || shelves.find((el) => el.contains(row));
      const head = shelf ? textLeft(shelf) : null;
      const img = row.firstElementChild && row.firstElementChild.querySelector('img');
      if (head === null || !img) continue;
      const imgLeft = img.getBoundingClientRect().left + row.scrollLeft;
      if (Math.abs(imgLeft - head) <= 1) continue;
      const old = parseFloat(row.style.getPropertyValue('--hl-row-pad'));
      const pad = Math.max(0, Math.min(80, (Number.isFinite(old) ? old : 16) + (head - imgLeft)));
      row.style.setProperty('--hl-row-pad', `${Math.round(pad)}px`);
      moved = true;
    }
    // Our own style changes don't trigger a rescan; check again once they've applied.
    if (moved) setTimeout(scheduleScan, 300);
  }

  // Website leftovers with no place in an app, marked for heartline.css:
  // - the site footer (company, social and legal links) at the bottom of every page;
  // - Home's filter chips (All, Music, Podcasts, Audiobooks), unless turned on in settings.
  const SOCIAL_LINKS = 'a[href*="instagram.com/spotify"], a[href*="facebook.com/Spotify"], a[href*="twitter.com/spotify"], a[href*="x.com/spotify"]';
  // Buttons are allowed (a footer can hold a language picker); controls you set are not.
  const NOT_FOOTER = '[data-hl-shelf], [data-testid="tracklist-row"], section, main, input, select, textarea, img, h1, [role="row"], [role="grid"], [role="switch"], [role="checkbox"], [role="slider"], [contenteditable]';
  const FILTER_CHIPS = new Set(['all', 'music', 'podcasts', 'audiobooks', 'podcasts & shows']);

  /** True when the box holds only footer things: links to other sites and plain text. */
  function footerOnly(el) {
    if (el.querySelector(NOT_FOOTER)) return false;
    for (const a of el.querySelectorAll('a[href]')) {
      const href = a.getAttribute('href') || '';
      if (!/^https?:\/\//i.test(href) || /^https?:\/\/open\.spotify\.com\//i.test(href)) return false;
    }
    return textOf(el).length < 3000;
  }

  function footerBox(main) {
    const social = main.querySelector(SOCIAL_LINKS);
    if (!social) return null;
    let el = social;
    // Climb while the bigger box is still only footer. Pages without shelves (Settings) once
    // lost everything here when the climb stopped only at shelves.
    while (el.parentElement && el.parentElement !== main && footerOnly(el.parentElement)) el = el.parentElement;
    return el === social || footerOnly(el) ? el : null;
  }

  function filterBox(main) {
    if (location.pathname !== '/') return null;
    const chips = [...main.querySelectorAll('button, a, [role="checkbox"], [role="tab"], [role="option"]')]
      .filter((el) => FILTER_CHIPS.has(textOf(el).toLowerCase()));
    if (chips.length < 2) return null;
    let box = commonAncestor(chips[0], chips[chips.length - 1]);
    if (!box || box === main) return null;
    const text = textOf(box);
    // Take the band they sit in (Spotify's sticky header), as long as it holds nothing else.
    while (box.parentElement && box.parentElement !== main && textOf(box.parentElement) === text &&
      !box.parentElement.querySelector('img, section, [data-hl-shelf]')) box = box.parentElement;
    return box;
  }

  // Spotify's ad for its desktop app ("Fine-tune your sound with the Linux app", with a dummy
  // equalizer) in Settings. It shows because the app tells Spotify it's a Linux computer, which
  // playback needs (Joseph: "acts like a Linux computer"). Found from its button, then the
  // biggest box around it that holds no settings you can change and no other section.
  const APP_AD_BUTTON = /^(download|get) the (free )?app$/i;
  const APP_AD_STOP = '[role="switch"], select, input:not([type="range"]), textarea, [data-testid="tracklist-row"], [data-hl-shelf], h1, main';
  const HEADINGS = 'h2, h3, h4, [role="heading"]';

  function appAdBoxes(main) {
    const boxes = [];
    for (const button of main.querySelectorAll('a, button')) {
      if (!APP_AD_BUTTON.test(textOf(button))) continue;
      let el = button;
      for (;;) {
        const up = el.parentElement;
        if (!up || up === main || up.querySelector(APP_AD_STOP)) break;
        const others = [...up.querySelectorAll(HEADINGS)].filter((h) => !el.contains(h));
        if (others.length > 1 || textOf(up).length > 600) break;
        el = up;
      }
      if (el !== button && !boxes.some((b) => b.contains(el))) boxes.push(el);
    }
    return boxes;
  }

  function markBloat() {
    const main = document.getElementById('main-view');
    if (!main) return;
    const marks = [];
    const footer = footerBox(main);
    if (footer) marks.push([footer, 'footer']);
    if (ANDROID || settings.hideUpsell) for (const box of appAdBoxes(main)) marks.push([box, 'app-ad']);
    if (ANDROID && !settings.homeFilters) {
      const filters = filterBox(main);
      if (filters) marks.push([filters, 'filters']);
    }
    markOnly('data-hl-bloat', marks);
  }



  // ----------------------------------------------------------- phone layout

  // Spotify's desktop player won't go below ~810px wide. On a phone we turn its grid into
  // one column: nav on top, the page, the player bar at the bottom. The library opens as a
  // full-screen panel from a button in the nav. Hooks: docs/SELECTORS.md.
  const PHONE = () => ANDROID && settings.phoneLayout;
  
  function slotFor(child) {
    if (child.id === 'global-nav-bar') return 'nav';
    if (child.id === 'Desktop_LeftSidebar_Id') return 'library';
    if (child.id === 'main-view') return 'main';
    if (child.id === 'lyrics-cinema') return 'overlay';
    if (child.matches('[data-testid="now-playing-bar"]') || child.querySelector(`[data-testid="now-playing-bar"], ${SEL.playPause}`)) return 'bar';
    // Decide by content, never by size: our own hiding makes hidden panels measure zero,
    // and a size test would flip them back and forth.
    if (child.querySelector('#floating-ui-popover-layer, [class*="modal"], [role="dialog"]')) return 'overlay';
    if (child.childElementCount === 0 && !child.textContent.trim()) return 'overlay';
    const pos = getComputedStyle(child).position;
    if (pos === 'absolute' || pos === 'fixed') return 'overlay';
    return 'side';
  }

  function commonAncestor(a, b) {
    for (let el = a; el; el = el.parentElement) if (el.contains(b)) return el;
    return null;
  }

  function layoutPhone() {
    const root = document.documentElement;
    // Only rearrange the desktop player's markup; leave anything else (e.g. Spotify's phone site) alone.
    const on = PHONE() && !!document.getElementById('main-view');
    flag('hl-phone', on);
    if (!on) {
      root.classList.remove('hl-library-open');
      renderPlayer();
      renderScreens();
      return;
    }
    const shell = document.querySelector('[data-testid="root"] > div');
    if (shell) {
      if (!shell.hasAttribute('data-hl-shell')) shell.setAttribute('data-hl-shell', '');
      for (const child of shell.children) {
        const slot = slotFor(child);
        if (child.getAttribute('data-hl-slot') !== slot) child.setAttribute('data-hl-slot', slot);
      }
      const nav = shell.querySelector(':scope > [data-hl-slot="nav"]');
      const bar = shell.querySelector(':scope > [data-hl-slot="bar"]');
      if (nav) alignTopBar(nav);
      const navH = `${nav ? Math.ceil(nav.getBoundingClientRect().bottom) : 0}px`;
      if (root.style.getPropertyValue('--hl-nav-h') !== navH) root.style.setProperty('--hl-nav-h', navH);
      if (!hasFlag('hl-mini-on')) {
        const barH = `${bar ? Math.ceil(window.innerHeight - bar.getBoundingClientRect().top) : 0}px`;
        if (root.style.getPropertyValue('--hl-bar-h') !== barH) root.style.setProperty('--hl-bar-h', barH);
      }
    }
    // Player bar: track on one row, controls on the next, extras (volume, devices) hidden.
    const widget = findTrackArea();
    // Anchor on the play button: it's always there, unlike the controls wrapper's test id.
    const controls = document.querySelector('[data-testid="player-controls"]') ||
      document.querySelector(`[data-testid="now-playing-bar"] ${SEL.playPause}, ${SEL.playPause}`);
    if (widget && controls) {
      const row = commonAncestor(widget, controls);
      if (row && row !== document.body) {
        if (!row.hasAttribute('data-hl-np-row')) row.setAttribute('data-hl-np-row', '');
        for (const c of row.children) {
          const part = c.contains(widget) ? 'track' : c.contains(controls) ? 'controls' : 'extra';
          if (c.getAttribute('data-hl-np') !== part) c.setAttribute('data-hl-np', part);
        }
      }
    }
    renderPlayer();
    renderScreens();
  }

  function setLibraryOpen(open) {
    document.documentElement.classList.toggle('hl-library-open', open);
    const btn = document.getElementById('hl-library-button');
    if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  // Picking something in the library navigates; close the panel when that happens.
  for (const fn of ['pushState', 'replaceState']) {
    const original = history[fn];
    history[fn] = function (...args) {
      const result = original.apply(this, args);
      if (fn === 'pushState') {
        setLibraryOpen(false);
        setSheetOpen(false);
        closePanels();
        libraryShown = false;
        scheduleScan();
      }
      return result;
    };
  }
  window.addEventListener('popstate', () => {
    setLibraryOpen(false);
    setSheetOpen(false);
    closePanels();
    libraryShown = false;
    scheduleScan();
  });

  // ------------------------------------------------------------ phone player

  // On a phone Spotify's desktop bar is moved out of sight and Heartline draws its own: a
  // mini player at the bottom, and a full player sheet when you tap it. Every button presses
  // Spotify's own control, so playback, queue and state stay Spotify's.
  const ICON = {
    play: 'M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z',
    pause: 'M7 5h3.5v14H7zM13.5 5H17v14h-3.5z',
    next: 'M5 6.2v11.6a.8.8 0 0 0 1.25.66L14.5 12.7V18h2.5V6h-2.5v5.3L6.25 5.54A.8.8 0 0 0 5 6.2z',
    previous: 'M19 6.2v11.6a.8.8 0 0 1-1.25.66L9.5 12.7V18H7V6h2.5v5.3l8.25-5.76A.8.8 0 0 1 19 6.2z',
    shuffle: 'M16.5 4l3.5 3.5-3.5 3.5V8.75h-1.4a2.5 2.5 0 0 0-2.04 1.06L8.9 15.66A4 4 0 0 1 5.65 17.25H3v-1.5h2.65a2.5 2.5 0 0 0 2.03-1.05l4.17-5.86A4 4 0 0 1 15.1 7.25h1.4zM3 6.75h2.65A4 4 0 0 1 8.9 8.34l.9 1.27-.92 1.3-1.2-1.7a2.5 2.5 0 0 0-2.03-1.06H3zm9.2 7.34.92-1.3 1.94 2.4a2.5 2.5 0 0 0 2.04 1.06h-1.6v-2.25l3.5 3.5-3.5 3.5v-2.25h-.4a4 4 0 0 1-3.25-1.6z',
    repeat: 'M7 6.25h10A3.75 3.75 0 0 1 20.75 10v2h-1.5v-2A2.25 2.25 0 0 0 17 7.75H7v2.5L3.5 7 7 3.75zm10 11.5H7A3.75 3.75 0 0 1 3.25 14v-2h1.5v2A2.25 2.25 0 0 0 7 16.25h10v-2.5L20.5 17 17 20.25z',
    down: 'M5.3 8.8a1 1 0 0 1 1.4 0L12 14.1l5.3-5.3a1 1 0 1 1 1.4 1.4l-6 6a1 1 0 0 1-1.4 0l-6-6a1 1 0 0 1 0-1.4z',
    queue: 'M3 5h13v2H3zm0 5h13v2H3zm0 5h8v2H3zm11 0 7 3.5-7 3.5z',
    devices: 'M4 4h12a1 1 0 0 1 1 1v3h-2V6H5v10h7v2H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zm11 6h5a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1zm1 2v7h3v-7zm1.5 5.2a.8.8 0 1 1 0 1.6.8.8 0 0 1 0-1.6z',
    lyrics: 'M12 2.5a3.5 3.5 0 0 1 3.5 3.5v5a3.5 3.5 0 0 1-7 0V6A3.5 3.5 0 0 1 12 2.5zM5.5 11h2a4.5 4.5 0 0 0 9 0h2a6.5 6.5 0 0 1-5.5 6.42V20h3v2h-8v-2h3v-2.58A6.5 6.5 0 0 1 5.5 11z',
    home: 'M12 3.2 21 11h-2.5v9h-5v-6h-3v6h-5v-9H3z',
    search: 'M10.5 3a7.5 7.5 0 0 1 5.92 12.1l4.79 4.8-1.41 1.4-4.8-4.78A7.5 7.5 0 1 1 10.5 3zm0 2a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11z',
    library: 'M4 3h2.2v18H4zm4.6 0h2.2v18H8.6zm4.9.7 2.1-.6 5.4 17.2-2.1.7z',
    settings: 'M3 6.25h9.6a2.75 2.75 0 0 1 5.3 0H21v1.5h-3.1a2.75 2.75 0 0 1-5.3 0H3zm12.25-.75a1.25 1.25 0 1 0 0 2.5 1.25 1.25 0 0 0 0-2.5zM3 11.25h3.1a2.75 2.75 0 0 1 5.3 0H21v1.5h-9.6a2.75 2.75 0 0 1-5.3 0H3zm5.75-.5a1.25 1.25 0 1 0 0 2.5 1.25 1.25 0 0 0 0-2.5zM3 16.25h10.6a2.75 2.75 0 0 1 5.3 0H21v1.5h-2.1a2.75 2.75 0 0 1-5.3 0H3zm13.25-.5a1.25 1.25 0 1 0 0 2.5 1.25 1.25 0 0 0 0-2.5z',
    close: 'M6.4 5 12 10.6 17.6 5 19 6.4 13.4 12l5.6 5.6-1.4 1.4-5.6-5.6L6.4 19 5 17.6l5.6-5.6L5 6.4z',
    heart: 'M12 20.4C6.6 16.7 2.6 13 2.6 8.9a4.7 4.7 0 0 1 4.7-4.7c1.9 0 3.6 1 4.7 2.7 1.1-1.7 2.8-2.7 4.7-2.7a4.7 4.7 0 0 1 4.7 4.7c0 4.1-4 7.8-9.4 11.5z',
  };
  const CTRL = {
    // Live (2026-11-29): no test id, labelled "Enable/Disable Shuffle for <context>".
    shuffle: '[data-testid="control-button-shuffle"], [data-testid="player-controls"] button[aria-label*="huffle"]',
    repeat: '[data-testid="control-button-repeat"]',
    position: '[data-testid="playback-position"]',
    duration: '[data-testid="playback-duration"]',
    seek: '[data-testid="playback-progressbar"] input[type="range"], [data-testid="progress-bar"] input[type="range"]',
    queue: '[data-testid="control-button-queue"], button[aria-label="Queue"]',
    devices: '[data-testid="control-button-connect"], [data-testid="devices-button"], button[aria-label="Connect to a device"]',
    lyrics: '[data-testid="lyrics-button"]',
  };

  // Everything Heartline needs from Spotify's page and data while you're signed in, checked
  // for "Copy diagnostic info" so one paste says what Spotify changed (docs/SELECTORS.md).
  // Each one has a fallback; this list is how we find out we're on it.
  const HOOKS = [
    ['layout grid', () => document.querySelector('[data-testid="root"]')],
    ['nav bar', () => document.getElementById('global-nav-bar')],
    ['home button', () => document.querySelector('#global-nav-bar [data-testid="home-button"]')],
    ['page', () => document.getElementById('main-view')],
    ['play button', () => document.querySelector(SEL.playPause)],
    ['next button', () => document.querySelector(SEL.next)],
    ['previous button', () => document.querySelector(SEL.previous)],
    ['now playing', () => document.querySelector(SEL.nowPlayingWidget)],
    ['shuffle', () => document.querySelector(CTRL.shuffle)],
    ['repeat', () => document.querySelector(CTRL.repeat)],
    ['position', () => document.querySelector(CTRL.position)],
    ['seek', () => document.querySelector(CTRL.seek)],
    ['queue button', () => document.querySelector(CTRL.queue)],
    ['devices button', () => document.querySelector(CTRL.devices)],
    ['media controls', () => mediaHandlers.has('play') && mediaHandlers.has('nexttrack')],
    ['player data', () => playerTrack],
    ['library data', () => data.library],
    ['save hashes', () => hashes.areEntitiesInLibrary && hashes.addToLibrary && hashes.removeFromLibrary],
  ];

  function hookReport() {
    const missing = HOOKS.filter(([, found]) => {
      try {
        return !found();
      } catch (err) {
        return true;
      }
    }).map(([name]) => name);
    return { total: HOOKS.length, missing };
  }

  function hookText() {
    if (document.querySelector('[data-testid="login-button"]')) return 'not checked (signed out)';
    const { total, missing } = hookReport();
    return `${total - missing.length}/${total} found${missing.length ? `; missing: ${missing.join(', ')}` : ''}`;
  }

  function svgIcon(name) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', ICON[name]);
    if (name === 'settings') path.setAttribute('fill-rule', 'evenodd'); // knobs are rings
    svg.appendChild(path);
    return svg;
  }

  function setIcon(btn, name) {
    if (btn.dataset.icon === name) return;
    btn.dataset.icon = name;
    btn.replaceChildren(svgIcon(name));
  }

  function makeButton(cls, label, iconName, onClick) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `hl-pbtn ${cls}`;
    btn.setAttribute('aria-label', label);
    if (iconName) setIcon(btn, iconName);
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      onClick(e);
    });
    return btn;
  }

  function setText(el, text) {
    if (el.textContent !== text) el.textContent = text;
  }

  function setAttr(el, name, value) {
    if (value === null) {
      if (el.hasAttribute(name)) el.removeAttribute(name);
    } else if (el.getAttribute(name) !== value) el.setAttribute(name, value);
  }

  function parseClock(text) {
    const m = String(text || '').trim().match(/^-?(?:(\d+):)?(\d+):(\d{2})$/);
    if (!m) return null;
    return (Number(m[1] || 0) * 3600) + Number(m[2]) * 60 + Number(m[3]);
  }

  function clock(sec) {
    if (sec === null || !Number.isFinite(sec)) return '';
    const s = Math.max(0, Math.round(sec));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const ss = String(s % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
  }

  // Spotify's labels say what the button does next: "Disable Shuffle" means shuffle is on.
  // Repeat cycles "Enable repeat" (off) -> "Enable repeat one" (all) -> "Disable repeat" (one).
  function shuffleState(btn) {
    const label = btn.getAttribute('aria-label') || '';
    const checked = btn.getAttribute('aria-checked');
    const on = playerOptions && typeof playerOptions.shuffling_context === 'boolean' ? playerOptions.shuffling_context :
      checked === 'true' || (checked === null && /^disable/i.test(label));
    return { on, label: on ? 'Shuffle on' : 'Shuffle off', disabled: !!btn.disabled };
  }

  function repeatState(btn) {
    const label = btn.getAttribute('aria-label') || '';
    const checked = btn.getAttribute('aria-checked');
    const known = playerOptions && typeof playerOptions.repeating_track === 'boolean';
    const one = known ? playerOptions.repeating_track : checked === 'mixed' || /^disable repeat/i.test(label);
    const all = known ? !one && !!playerOptions.repeating_context : !one && (checked === 'true' || /repeat one/i.test(label));
    return { on: one || all, one, label: one ? 'Repeat one' : all ? 'Repeat all' : 'Repeat off', disabled: !!btn.disabled };
  }

  /** What Spotify's own bar shows right now. */
  function readPlayer() {
    const bar = playerBar();
    const play = document.querySelector(SEL.playPause);
    const ms = navigator.mediaSession;
    const meta = ms && ms.metadata;
    let title = meta && meta.title ? String(meta.title) : '';
    let artist = meta && meta.artist ? String(meta.artist) : '';
    // The song's own cover: the player's metadata first, then the bar's cover image, then the
    // media session (a playlist's mosaic showed for blink-182 on Joseph's phone).
    const md = nowMeta();
    let art = imageUrl(md.image_xlarge_url || md.image_large_url || md.image_url);
    if (!art) {
      const cover = document.querySelector('[data-testid="cover-art-container"] img, [data-testid="now-playing-widget"] img, [data-testid="now-playing-widget-v2"] img');
      if (cover) art = cover.currentSrc || cover.src || '';
    }
    if (!art && meta && Array.isArray(meta.artwork) && meta.artwork.length) art = String(meta.artwork[meta.artwork.length - 1].src || '');
    if (bar) {
      const area = nowPlayingTrackArea() || bar;
      if (!title) {
        const link = [...area.querySelectorAll('a[href]')].find((a) => /\/(track|album|episode)\//.test(a.getAttribute('href')) && textOf(a));
        if (link) title = textOf(link);
      }
      if (!artist) artist = [...area.querySelectorAll('a[href^="/artist/"], a[href^="/show/"]')].map(textOf).filter(Boolean).join(', ');
      if (!art) {
        const img = [...bar.querySelectorAll('img')].find((i) => !play || !play.contains(i));
        if (img) art = img.currentSrc || img.src || '';
      }
    }
    const posEl = document.querySelector(CTRL.position);
    const durEl = document.querySelector(CTRL.duration);
    const pos = posEl ? parseClock(posEl.textContent) : null;
    let dur = durEl ? parseClock(durEl.textContent) : null;
    if (durEl && /^\s*-/.test(durEl.textContent) && pos !== null && dur !== null) dur += pos; // "remaining" mode
    const label = play ? play.getAttribute('aria-label') || '' : '';
    const sh = document.querySelector(CTRL.shuffle);
    const rp = document.querySelector(CTRL.repeat);
    return {
      title: title.slice(0, 200),
      artist: artist.slice(0, 200),
      art: /^https:\/\//.test(art) ? bigCover(art) : '',
      // Spotify's button first (what you see), then the player's own state, then the media session.
      playing: label ? /pause/i.test(label) : playerPlaying !== null ? playerPlaying : !!(ms && ms.playbackState === 'playing'),
      pos,
      dur,
      shuffle: sh ? withExpected('shuffle', shuffleState(sh)) : null,
      repeat: rp ? withExpected('repeat', repeatState(rp)) : null,
      prevDisabled: !!(document.querySelector(SEL.previous) || {}).disabled,
      nextDisabled: !!(document.querySelector(SEL.next) || {}).disabled,
    };
  }

  /** The heart for what's playing: ours when the lookup knows, else Spotify's own button. */
  function nowHeart() {
    const uri = currentTrackUri();
    if (settings.hearts && uri && saved.has(uri)) return { kind: 'ours', uri, on: saved.get(uri) };
    if (settings.hearts && uri) lookup([uri]);
    const bar = playerBar();
    const native = bar && bar.querySelector(SEL.native);
    return native ? { kind: 'native', native } : { kind: 'none' };
  }

  function paintNowHeart(btn, h) {
    const key = h.kind === 'ours' ? `ours:${h.on}` : h.kind === 'native' ? `native:${h.native.getAttribute('aria-label')}:${h.native.getAttribute('aria-checked')}` : 'none';
    btn.hidden = h.kind === 'none';
    btn._target = h;
    if (btn.dataset.key === key) return;
    btn.dataset.key = key;
    if (h.kind === 'ours') {
      setIcon(btn, 'heart');
      btn.classList.add('hl-pbtn-heart');
      btn.setAttribute('aria-pressed', h.on ? 'true' : 'false');
      btn.setAttribute('aria-label', h.on ? 'Remove from Liked Songs' : 'Save to Liked Songs');
    } else if (h.kind === 'native') {
      // Spotify's own icon and label, pressed through to Spotify's button.
      const svg = h.native.querySelector('svg');
      btn.dataset.icon = '';
      btn.replaceChildren(svg ? svg.cloneNode(true) : document.createTextNode('+'));
      btn.classList.remove('hl-pbtn-heart');
      btn.removeAttribute('aria-pressed');
      btn.setAttribute('aria-label', h.native.getAttribute('aria-label') || 'Add to Liked Songs');
    }
  }

  function pressHeart(btn) {
    const h = btn._target;
    if (!h) return;
    if (h.kind === 'ours') toggle(h.uri).then(renderPlayer);
    else if (h.kind === 'native') h.native.click();
  }

  function seekTo(fraction) {
    const input = document.querySelector(CTRL.seek);
    if (!input) return false;
    const min = Number(input.min) || 0;
    const max = Number(input.max) || 100;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, String(Math.round(min + (max - min) * fraction)));
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }

  /** The player's metadata for what's playing now, or {}. */
  function nowMeta() {
    const t = playerTrack;
    return t && t.uri === currentTrackUri() && t.metadata && typeof t.metadata === 'object' ? t.metadata : {};
  }

  /** Spotify's covers come at 64, 300 and 640 px under one name; the player sheet fills the
   *  screen, so it asks for 640 (Joseph: "low res image"). Other pictures are left alone. */
  function bigCover(url) {
    return String(url || '').replace(/^(https:\/\/i\.scdn\.co\/image\/ab67616d0000)(?:4851|1e02)([0-9a-f]{24})$/, '$1b273$2');
  }

  function imageUrl(spotifyImage) {
    const m = /^spotify:image:([0-9a-f]{20,64})$/.exec(String(spotifyImage || ''));
    return m ? `https://i.scdn.co/image/${m[1]}` : '';
  }

  function openArtistPage() {
    const path = uriToPath(nowMeta().artist_uri);
    const link = [...((nowPlayingTrackArea() || playerBar() || document.createElement('div')).querySelectorAll('a[href^="/artist/"]'))][0];
    if (!path && !link) {
      openTrackPage();
      return;
    }
    setSheetOpen(false);
    if (path) navigate(path);
    else link.click();
  }

  function openTrackPage() {
    const album = uriToPath(nowMeta().album_uri);
    if (album) {
      setSheetOpen(false);
      navigate(album);
      return;
    }
    const link = document.querySelector(SEL.nowPlayingLink) ||
      [...((nowPlayingTrackArea() || playerBar() || document.createElement('div')).querySelectorAll('a[href]'))].find((a) => /\/(track|album|episode)\//.test(a.getAttribute('href')));
    if (link) {
      setSheetOpen(false);
      link.click();
    }
  }

  // Shuffle / repeat show the new state at once; Spotify's player confirms about a second
  // later (Joseph: "a weird delay"). If it doesn't within 3 s, the real state shows again.
  const expected = {}; // what -> { on, one, until }
  const REPEAT_NEXT = { off: 'all', all: 'one', one: 'off' };

  function withExpected(what, state) {
    const e = expected[what];
    if (!e || !state) return state;
    if (Date.now() > e.until || (state.on === e.on && !!state.one === !!e.one)) {
      delete expected[what];
      return state;
    }
    const label = what === 'shuffle' ? (e.on ? 'Shuffle on' : 'Shuffle off') : e.one ? 'Repeat one' : e.on ? 'Repeat all' : 'Repeat off';
    return { ...state, on: e.on, one: e.one, label };
  }

  /** Shuffle / repeat: press Spotify's button and log what changed (label, player state). */
  function pressToggle(selector, what) {
    const now = readPlayer()[what];
    if (now) {
      if (what === 'shuffle') expected.shuffle = { on: !now.on, one: false, until: Date.now() + 3000 };
      else {
        const next = REPEAT_NEXT[now.one ? 'one' : now.on ? 'all' : 'off'];
        expected.repeat = { on: next !== 'off', one: next === 'one', until: Date.now() + 3000 };
      }
    }
    const btn = document.querySelector(selector);
    const before = `${btn ? btn.getAttribute('aria-label') : 'none'} ${JSON.stringify(playerOptions || {})}`;
    const pressed = clickControl(selector);
    renderPlayer(); // show the new state now
    setTimeout(() => {
      const b = document.querySelector(selector);
      note('control', `${what}: ${pressed ? 'pressed' : 'no button'}; before ${before.slice(0, 160)}; after ${b ? b.getAttribute('aria-label') : 'none'} ${JSON.stringify(playerOptions || {}).slice(0, 160)}`);
      renderPlayer();
    }, 900);
  }

  // Play / next / previous in the Android app go through Android's media controls (the
  // notification's path, GeckoView's media session); the app presses Spotify's button if
  // there's no media session yet. Elsewhere: Spotify's button. Each press is logged.
  const MEDIA_ACTION = { play: 'play', pause: 'pause', next: 'nexttrack', previous: 'previoustrack' };

  function transport(action) {
    const before = readPlayer().playing;
    const selector = action === 'toggle' ? SEL.playPause : action === 'next' ? SEL.next : SEL.previous;
    // Play / pause is decided here, from what Spotify's button shows. The app used to guess from
    // its own copy of the state, and when that drifted every tap asked for what was already
    // happening ("The play buttons are broken again", Joseph).
    const sent = action === 'toggle' ? (before ? 'pause' : 'play') : action;
    // Another Spotify player is playing (the official app, say): play here instead of pressing
    // its buttons by remote. Pause still pauses it: the music stops either way.
    if (sent !== 'pause' && playingElsewhere()) {
      playHere(sent).then((moved) => {
        if (!moved) clickControl(selector);
        setTimeout(renderPlayer, 800);
      });
      return;
    }
    if (ANDROID && IN_APP) {
      window.postMessage({ source: 'heartline-page', type: 'media', action: sent }, window.location.origin);
    } else if (!clickControl(selector)) {
      pageMedia(MEDIA_ACTION[sent]);
    }
    setTimeout(() => {
      let fallback = '';
      // Nothing changed through the app's media controls: press Spotify's own button once.
      if (ANDROID && IN_APP && action === 'toggle' && readPlayer().playing === before) {
        fallback = clickControl(selector) ? ', pressed Spotify\'s button' :
          pageMedia(MEDIA_ACTION[sent]) ? ', used Spotify\'s media controls' : ', Spotify\'s button not pressable';
      }
      const btn = document.querySelector(SEL.playPause);
      note('control', `${sent}: ${ANDROID && IN_APP ? 'app' : 'page'}; playing ${before} -> ${readPlayer().playing}${fallback} (Spotify's button ${btn ? `"${btn.getAttribute('aria-label')}"${btn.disabled ? ' disabled' : ''}` : 'missing'}, media ${navigator.mediaSession ? navigator.mediaSession.playbackState : 'none'})`);
      renderPlayer();
    }, 1200);
  }

  let player = null; // { mini, sheet, parts }
  let hadTrack = false;

  function buildPlayer() {
    const parts = {};
    const mini = document.createElement('div');
    mini.id = 'hl-mini';
    mini.setAttribute('role', 'region');
    mini.setAttribute('aria-label', 'Now playing');
    const line = document.createElement('div');
    line.className = 'hl-mini-line';
    parts.miniFill = document.createElement('div');
    parts.miniFill.className = 'hl-mini-fill';
    line.append(parts.miniFill);
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'hl-mini-open';
    open.setAttribute('aria-label', 'Open player');
    parts.miniArt = document.createElement('img');
    parts.miniArt.className = 'hl-art';
    parts.miniArt.alt = '';
    const text = document.createElement('span');
    text.className = 'hl-mini-text';
    parts.miniTitle = document.createElement('span');
    parts.miniTitle.className = 'hl-title';
    parts.miniArtist = document.createElement('span');
    parts.miniArtist.className = 'hl-artist';
    text.append(parts.miniTitle, parts.miniArtist);
    open.append(parts.miniArt, text);
    open.addEventListener('click', () => setSheetOpen(true));
    parts.miniHeart = makeButton('hl-pbtn-like', 'Save to Liked Songs', null, () => pressHeart(parts.miniHeart));
    parts.miniPlay = makeButton('hl-pbtn-play', 'Play', 'play', () => transport('toggle'));
    parts.miniNext = makeButton('', 'Next', 'next', () => transport('next'));
    mini.append(line, open, parts.miniHeart, parts.miniPlay, parts.miniNext);

    const sheet = document.createElement('div');
    sheet.id = 'hl-sheet';
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-modal', 'true');
    sheet.setAttribute('aria-label', 'Player');
    sheet.tabIndex = -1;
    sheet.hidden = true;
    const head = document.createElement('div');
    head.className = 'hl-sheet-head';
    const close = makeButton('', 'Close player', 'down', () => setSheetOpen(false));
    // "Now playing", and under it what it's playing from (Joseph: "My playlist name isn't
    // there"); tapping the name opens it.
    const headText = document.createElement('div');
    headText.className = 'hl-sheet-headtext';
    const headLabel = document.createElement('span');
    headLabel.textContent = 'Now playing';
    parts.sheetFrom = document.createElement('button');
    parts.sheetFrom.type = 'button';
    parts.sheetFrom.className = 'hl-sheet-from hl-link';
    parts.sheetFrom.hidden = true;
    parts.sheetFrom.addEventListener('click', () => {
      const path = parts.sheetFrom.dataset.path;
      if (!path) return;
      setSheetOpen(false);
      navigate(path);
    });
    headText.append(headLabel, parts.sheetFrom);
    head.append(close, headText);
    parts.sheetArt = document.createElement('img');
    parts.sheetArt.className = 'hl-art hl-sheet-art';
    parts.sheetArt.alt = '';
    const info = document.createElement('div');
    info.className = 'hl-sheet-info';
    // The song's name opens its album; the artist opens the artist (Joseph: tapping the artist
    // "took me to the release and not the artist page").
    const infoText = document.createElement('div');
    infoText.className = 'hl-sheet-text';
    parts.sheetTitle = document.createElement('button');
    parts.sheetTitle.type = 'button';
    parts.sheetTitle.className = 'hl-title hl-link';
    parts.sheetTitle.addEventListener('click', openTrackPage);
    parts.sheetArtist = document.createElement('button');
    parts.sheetArtist.type = 'button';
    parts.sheetArtist.className = 'hl-artist hl-link';
    parts.sheetArtist.addEventListener('click', openArtistPage);
    infoText.append(parts.sheetTitle, parts.sheetArtist);
    parts.sheetHeart = makeButton('hl-pbtn-like', 'Save to Liked Songs', null, () => pressHeart(parts.sheetHeart));
    info.append(infoText, parts.sheetHeart);
    const seek = document.createElement('div');
    seek.className = 'hl-seek';
    parts.range = document.createElement('input');
    parts.range.type = 'range';
    parts.range.min = '0';
    parts.range.max = '1000';
    parts.range.value = '0';
    parts.range.setAttribute('aria-label', 'Position');
    parts.dragging = false;
    parts.range.addEventListener('pointerdown', () => (parts.dragging = true));
    parts.range.addEventListener('input', () => {
      parts.dragging = true;
      const st = readPlayer();
      if (st.dur) setText(parts.pos, clock((Number(parts.range.value) / 1000) * st.dur));
    });
    parts.range.addEventListener('change', () => {
      seekTo(Number(parts.range.value) / 1000);
      setTimeout(() => (parts.dragging = false), 600);
    });
    const times = document.createElement('div');
    times.className = 'hl-times';
    parts.pos = document.createElement('span');
    parts.dur = document.createElement('span');
    times.append(parts.pos, parts.dur);
    seek.append(parts.range, times);
    const ctrls = document.createElement('div');
    ctrls.className = 'hl-sheet-controls';
    parts.shuffle = makeButton('hl-pbtn-toggle', 'Shuffle', 'shuffle', () => pressToggle(CTRL.shuffle, 'shuffle'));
    parts.prev = makeButton('', 'Previous', 'previous', () => transport('previous'));
    parts.play = makeButton('hl-pbtn-play hl-pbtn-big', 'Play', 'play', () => transport('toggle'));
    parts.next = makeButton('', 'Next', 'next', () => transport('next'));
    parts.repeat = makeButton('hl-pbtn-toggle', 'Repeat', 'repeat', () => pressToggle(CTRL.repeat, 'repeat'));
    ctrls.append(parts.shuffle, parts.prev, parts.play, parts.next, parts.repeat);
    const extras = document.createElement('div');
    extras.className = 'hl-sheet-extras';
    parts.devices = makeButton('hl-pbtn-small', 'Devices', 'devices', () => openSpotifyPanel(CTRL.devices, 'devices'));

    parts.queue = makeButton('hl-pbtn-small', 'Queue', 'queue', () => openSpotifyPanel(CTRL.queue, 'queue'));
    extras.append(parts.devices, parts.queue);
    sheet.append(head, parts.sheetArt, info, seek, ctrls, extras);
    sheet.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') setSheetOpen(false);
    });
    return { mini, sheet, parts };
  }

  function setSheetOpen(open) {
    if (!player) return;
    if (player.sheet.hidden === !open) return;
    player.sheet.hidden = !open;
    flag('hl-sheet-open', open);
    if (open) {
      renderPlayer();
      player.sheet.focus({ preventScroll: true });
    }
  }

  function setArt(img, src) {
    if (img.getAttribute('src') !== (src || null)) {
      if (src) img.setAttribute('src', src);
      else img.removeAttribute('src');
    }
    img.classList.toggle('hl-art-empty', !src);
  }

  function renderPlayer() {
    const root = document.documentElement;
    const ready = PHONE() && !!document.getElementById('main-view') && !!document.querySelector(SEL.playPause) && !!document.body;
    const st = ready ? readPlayer() : null;
    // Take over from Spotify's bar once it shows a track (signed out it's a sign-up banner),
    // and keep it while the play button is there so a song change doesn't flicker.
    if (!ready) hadTrack = false;
    else if (st.title) hadTrack = true;
    const on = ready && hadTrack;
    flag('hl-mini-on', on);
    if (!on) {
      if (player) setSheetOpen(false);
      return;
    }
    if (!player) player = buildPlayer();
    if (!player.mini.isConnected) document.body.append(player.mini);
    if (!player.sheet.isConnected) document.body.append(player.sheet);
    const p = player.parts;
    setText(p.miniTitle, st.title || 'Nothing playing');
    setText(p.miniArtist, st.artist);
    setText(p.sheetTitle, st.title || 'Nothing playing');
    const from = playingFrom();
    p.sheetFrom.hidden = !from;
    setText(p.sheetFrom, from ? from.name : '');
    if (from) p.sheetFrom.dataset.path = from.path;
    setAttr(p.sheetFrom, 'aria-label', from ? `Playing from ${from.name}: open it` : null);
    setText(p.sheetArtist, st.artist);
    setAttr(p.sheetTitle, 'aria-label', st.title ? `${st.title}: go to the album` : null);
    setAttr(p.sheetArtist, 'aria-label', st.artist ? `${st.artist}: go to the artist` : null);
    setArt(p.miniArt, st.art);
    setArt(p.sheetArt, st.art);
    const fraction = st.dur ? Math.min(1, Math.max(0, (st.pos || 0) / st.dur)) : 0;
    p.miniFill.style.transform = `scaleX(${fraction})`;
    if (!p.dragging) {
      p.range.value = String(Math.round(fraction * 1000));
      setText(p.pos, clock(st.pos));
    }
    setText(p.dur, clock(st.dur));
    p.range.disabled = !document.querySelector(CTRL.seek);
    p.range.style.setProperty('--hl-fill', `${fraction * 100}%`);
    for (const btn of [p.miniPlay, p.play]) {
      setIcon(btn, st.playing ? 'pause' : 'play');
      setAttr(btn, 'aria-label', st.playing ? 'Pause' : 'Play');
    }
    p.prev.disabled = st.prevDisabled;
    p.next.disabled = st.nextDisabled;
    p.miniNext.disabled = st.nextDisabled;
    for (const [btn, t] of [[p.shuffle, st.shuffle], [p.repeat, st.repeat]]) {
      btn.classList.toggle('hl-pbtn-absent', !t); // keeps its slot, so play stays in the middle
      if (!t) continue;
      setAttr(btn, 'aria-pressed', t.on ? 'true' : 'false');
      setAttr(btn, 'aria-label', t.label);
      btn.disabled = t.disabled;
      btn.classList.toggle('hl-pbtn-one', !!t.one);
    }
    p.devices.hidden = !document.querySelector(CTRL.devices);
    p.queue.hidden = !document.querySelector(CTRL.queue);
    const heart = nowHeart();
    paintNowHeart(p.miniHeart, heart);
    paintNowHeart(p.sheetHeart, heart);
    // The page ends 8 px above the mini player (which floats 8 px above the bottom).
    const top = player.mini.getBoundingClientRect().top;
    const h = `${top > 0 ? Math.ceil(window.innerHeight - top) + 8 : 80}px`;
    if (root.style.getPropertyValue('--hl-bar-h') !== h) root.style.setProperty('--hl-bar-h', h);
  }

  // ------------------------------------------------------------ phone screens

  // Heartline's own screens over the page: Home (your music only) and Library, opened from
  // Library and Settings buttons at the top right. No bottom bar; Home is one Back away.
  // Their data is what Spotify's page already loads: its library list (fetched for its
  // sidebar, read as it arrives) and your Recents / Jump back in from its Home. No extra
  // requests: Spotify's public Web API rate-limits the web player (429 on Joseph's phone).
  // Opening something navigates Spotify's page in place (no reload, music keeps playing).

  /** Moves Spotify's page to path the way its own links do: history entry + popstate. */
  function navigate(path) {
    if (typeof path !== 'string' || !/^\/[A-Za-z0-9/_\-%.:]*$/.test(path)) return false;
    if (location.pathname === path) return true;
    const old = history.state && typeof history.state === 'object' ? history.state : {};
    const state = { ...old, key: Math.random().toString(36).slice(2, 10), idx: (typeof old.idx === 'number' ? old.idx : 0) + 1 };
    history.pushState(state, '', path);
    window.dispatchEvent(new PopStateEvent('popstate', { state }));
    return true;
  }

  function uriToPath(uri) {
    const u = String(uri || '');
    const m = /^spotify:(playlist|album|artist|show|episode|track|audiobook):([A-Za-z0-9]+)$/.exec(u);
    if (m) return `/${m[1]}/${m[2]}`;
    if (/^spotify:user:[^:]+:collection$/.test(u)) return '/collection/tracks';
    if (/^spotify:user:[^:]+:collection:your-episodes$/.test(u)) return '/collection/your-episodes';
    return null;
  }

  const ENTITY_URI = /^spotify:(playlist|album|artist|show|audiobook):[A-Za-z0-9]+$|^spotify:user:[^:]+:collection(:your-episodes)?$/;

  function bestSource(sources) {
    const list = (Array.isArray(sources) ? sources : []).filter((x) => x && typeof x.url === 'string' && /^https:\/\//.test(x.url));
    if (!list.length) return '';
    list.sort((x, y) => (x.width || 9999) - (y.width || 9999));
    return (list.find((x) => (x.width || 9999) >= 120) || list[list.length - 1]).url;
  }

  function imageOf(obj, depth = 0) {
    if (!obj || typeof obj !== 'object' || depth > 6) return '';
    if (Array.isArray(obj.sources)) {
      const url = bestSource(obj.sources);
      if (url) return url;
    }
    // Known places first (an album's artists have avatars too), then anywhere.
    for (const key of ['coverArt', 'images', 'image', 'visuals', 'avatarImage', 'items']) {
      const v = obj[key];
      const url = Array.isArray(v) ? v.map((x) => imageOf(x, depth + 1)).find(Boolean) : imageOf(v, depth + 1);
      if (url) return url;
    }
    return '';
  }

  /** The playlist, album… it's playing from, named: your Library first, then Spotify's name. */
  function playingFrom() {
    const ctx = playerContext;
    if (!ctx) return null;
    const path = uriToPath(ctx.uri);
    if (!path) return null;
    const lists = [data.library || [], ...Object.values(data.sections || {})];
    for (const list of lists) {
      const hit = Array.isArray(list) && list.find((e) => e && (e.uri === ctx.uri || e.path === path));
      if (hit && hit.title) return { name: hit.title, path };
    }
    if (/^spotify:user:[^:]+:collection$/.test(ctx.uri)) return { name: 'Liked Songs', path };
    return ctx.name ? { name: ctx.name, path } : null;
  }

  function entryFromEntity(obj) {
    const uri = obj.uri;
    const name = typeof obj.name === 'string' ? obj.name : obj.profile && typeof obj.profile.name === 'string' ? obj.profile.name : '';
    const path = uriToPath(uri);
    if (!name || !path) return null;
    const type = uri.split(':')[1] === 'user' ? (uri.endsWith('your-episodes') ? 'show' : 'collection') : uri.split(':')[1];
    const artists = obj.artists && Array.isArray(obj.artists.items) ? obj.artists.items.map((a) => a && a.profile && a.profile.name).filter(Boolean).join(', ') : '';
    const owner = obj.ownerV2 && obj.ownerV2.data && obj.ownerV2.data.name;
    const sub = type === 'playlist' ? `Playlist${owner ? ` · ${owner}` : ''}` : type === 'album' ? `Album${artists ? ` · ${artists}` : ''}` :
      type === 'artist' ? 'Artist' : type === 'collection' ? 'Playlist' : 'Podcast';
    return { uri, path, title: name.slice(0, 120), sub, img: type === 'collection' ? '' : imageOf(obj), type, round: type === 'artist', liked: path === '/collection/tracks' };
  }

  /** Every library item in a pathfinder response, in order; nested references are skipped. */
  function extractEntries(json) {
    const out = [];
    const seen = new Set();
    const walk = (node, depth) => {
      if (!node || typeof node !== 'object' || depth > 14 || out.length > 2000) return;
      if (Array.isArray(node)) {
        node.forEach((n) => walk(n, depth + 1));
        return;
      }
      if (typeof node.uri === 'string' && ENTITY_URI.test(node.uri) && (node.name || (node.profile && node.profile.name))) {
        const e = entryFromEntity(node);
        if (e && !seen.has(e.uri)) {
          seen.add(e.uri);
          out.push(e);
        }
        return;
      }
      for (const v of Object.values(node)) if (v && typeof v === 'object') walk(v, depth + 1);
    };
    walk(json, 0);
    return out;
  }

  function requestVariables(request) {
    try {
      if (request.body) return JSON.parse(request.body).variables || {};
      return JSON.parse(new URL(request.url).searchParams.get('variables') || '{}');
    } catch (err) {
      return {};
    }
  }

  const data = { library: null, libraryAt: 0, libraryRequest: null, libraryError: null, sections: null, sectionsKey: '', since: Date.now(), replaying: false, querying: false, fallbackAt: 0 };
  const LIKED = { path: '/collection/tracks', title: 'Liked Songs', sub: 'Playlist', liked: true, type: 'collection' };

  function captureLibrary(json, request) {
    const entries = extractEntries(json);
    if (!entries.length) return;
    const offset = Number(requestVariables(request).offset) || 0;
    if (offset === 0 || !data.library) {
      data.library = entries;
      data.libraryRequest = request;
    } else {
      const have = new Set(data.library.map((e) => e.uri));
      data.library = [...data.library, ...entries.filter((e) => !have.has(e.uri))];
    }
    data.libraryAt = Date.now();
    data.libraryError = null;
    renderScreens();
  }

  function noteSections(found) {
    const next = { ...(data.sections || {}) };
    for (const [key, list] of Object.entries(found)) {
      const seen = new Set([LIKED.path]);
      next[key] = list.filter((e) => e.title && !seen.has(e.path) && seen.add(e.path));
    }
    const sig = HOME_SECTIONS.map(([k]) => (next[k] || []).map((e) => e.path).join(',')).join('|');
    if (sig === data.sectionsKey) return;
    data.sections = next;
    data.sectionsKey = sig;
    renderScreens();
  }

  /** Asks for the library again the way the page did, with a bigger page size. */
  async function replayLibrary() {
    const req = data.libraryRequest;
    if (!req || data.replaying || !auth.headers.authorization) return;
    data.replaying = true;
    try {
      let url = req.url;
      let body = req.body;
      if (body) {
        const parsed = JSON.parse(body);
        if (parsed.variables && typeof parsed.variables.limit === 'number') parsed.variables = { ...parsed.variables, offset: 0, limit: Math.max(parsed.variables.limit, 500) };
        body = JSON.stringify(parsed);
      }
      const res = await pageFetch.call(window, url, {
        method: req.method || (body ? 'POST' : 'GET'),
        headers: { ...auth.headers, 'content-type': 'application/json;charset=UTF-8' },
        body: body || undefined,
      });
      if (!res.ok) throw new Error(`http-${res.status}`);
      captureLibrary(await res.json(), { ...req, body });
    } catch (err) {
      note('library replay', err);
    } finally {
      data.replaying = false;
    }
  }

  // The page loads its library for its sidebar, which is hidden on a phone and may never ask.
  // Then Heartline asks the same way, with the hash from Spotify's scripts.
  const LIBRARY_VARIABLES = { filters: [], order: null, textFilter: '', features: ['LIKED_SONGS', 'YOUR_EPISODES'], limit: 50, offset: 0, flatten: false, expandedFolders: [], folderUri: null, includeFoldersWhenFlattening: true };

  async function queryLibrary() {
    if (!hashes.libraryV3 || data.querying) return false;
    data.querying = true;
    try {
      for (const limit of [500, 50]) {
        const variables = { ...LIBRARY_VARIABLES, limit };
        try {
          const json = await pathfinderQuery('libraryV3', variables);
          captureLibrary(json, { url: PATHFINDER_URL, method: 'POST', body: JSON.stringify({ variables, operationName: 'libraryV3', extensions: { persistedQuery: { version: 1, sha256Hash: hashes.libraryV3 } } }) });
          if (data.library) return true;
        } catch (err) {
          note('library query', `limit ${limit}`, err);
        }
      }
      return false;
    } finally {
      data.querying = false;
    }
  }

  /** When the page never loaded its library: ask as the page would, else the Web API (once a minute at most). */
  async function libraryFallback() {
    if (data.library || Date.now() - data.fallbackAt < RETRY_MS || !auth.headers.authorization) return;
    data.fallbackAt = Date.now();
    if (await queryLibrary()) return;
    try {
      const res = await webApi('https://api.spotify.com/v1/me/playlists?limit=50');
      const json = await res.json();
      const entries = ((json && json.items) || []).map((p) => p && p.uri && ({
        uri: p.uri, path: uriToPath(p.uri), title: String(p.name || '').slice(0, 120), type: 'playlist',
        sub: `Playlist${p.owner && p.owner.display_name ? ` · ${p.owner.display_name}` : ''}`,
        img: bestSource((p.images || []).map((i) => ({ url: i.url, width: i.width }))),
      })).filter((e) => e && e.path && e.title);
      if (entries.length) {
        data.library = entries;
        data.libraryAt = Date.now();
      }
      data.libraryError = null;
    } catch (err) {
      data.libraryError = String(err && err.message ? err.message : err);
      note('library', err);
    }
    renderScreens();
  }

  let screens = null; // { top, home, library, sideBar }
  let libraryKind = 'playlists';
  let libraryShown = false;
  const LIBRARY_KINDS = [['playlists', 'Playlists', ['playlist', 'collection']], ['albums', 'Albums', ['album']], ['artists', 'Artists', ['artist']], ['podcasts', 'Podcasts', ['show', 'audiobook']]];

  function openEntry(entry) {
    const path = entry.path || uriToPath(entry.uri);
    if (!path) return;
    setLibraryShown(false);
    navigate(path);
  }

  function tileFor(entry, cls) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = cls;
    const art = document.createElement(entry.liked ? 'span' : 'img');
    art.className = `hl-tile-art${entry.round ? ' hl-tile-round' : ''}${entry.liked ? ' hl-tile-liked' : ''}`;
    if (entry.liked) art.append(svgIcon('heart'));
    else {
      art.alt = '';
      art.loading = 'lazy';
      if (entry.img) art.src = entry.img;
    }
    const text = document.createElement('span');
    text.className = 'hl-tile-text';
    const title = document.createElement('span');
    title.className = 'hl-title';
    title.textContent = entry.title;
    const sub = document.createElement('span');
    sub.className = 'hl-artist';
    sub.textContent = entry.sub || '';
    text.append(title, sub);
    btn.append(art, text);
    btn.addEventListener('click', () => openEntry(entry));
    return btn;
  }

  function sectionHead(text) {
    const h = document.createElement('h2');
    h.className = 'hl-screen-head';
    h.textContent = text;
    return h;
  }

  function messageBox(text, actionText, action) {
    const box = document.createElement('div');
    box.className = 'hl-screen-msg';
    const p = document.createElement('p');
    p.textContent = text;
    box.append(p);
    if (actionText) box.append(panelButton(actionText, action));
    return box;
  }

  function placeholders(count, cls) {
    const frag = document.createDocumentFragment();
    for (let i = 0; i < count; i++) {
      const ph = document.createElement('div');
      ph.className = `${cls} hl-tile-placeholder`;
      frag.append(ph);
    }
    return frag;
  }

  // Your music from Spotify's Home, a fixed set of sections: no endless feed underneath.
  function renderHome(el) {
    const waited = Date.now() - data.since > 15000;
    const key = `${data.libraryAt}|${data.sectionsKey}|${waited}|${data.libraryError}`;
    if (el.dataset.key === key) return;
    el.dataset.key = key;
    el.textContent = '';
    const sections = data.sections || {};
    const playlistsAll = (data.library || []).filter((e) => e.type === 'playlist');
    if (!data.library && !data.sections) {
      if (waited) {
        el.append(messageBox(`Couldn't load your music yet${data.libraryError ? ` (${data.libraryError.slice(0, 40)})` : ''}.`, 'Show Spotify\'s Home', () => updateSettings({ heartlineHome: false })));
      } else {
        el.append(sectionHead('Jump back in'));
        const grid = document.createElement('div');
        grid.className = 'hl-grid';
        grid.append(placeholders(8, 'hl-tile'));
        el.append(grid);
      }
      return;
    }
    const shown = new Set();
    const addSection = (heading, entries, max) => {
      const items = entries.filter((e) => !shown.has(e.path)).slice(0, max);
      if (!items.length) return;
      items.forEach((e) => shown.add(e.path));
      el.append(sectionHead(heading));
      const grid = document.createElement('div');
      grid.className = 'hl-grid';
      items.forEach((e) => grid.append(tileFor(e, 'hl-tile')));
      el.append(grid);
    };
    for (const [k, , heading, max] of HOME_SECTIONS) {
      addSection(heading, k === 'recents' ? [LIKED, ...(sections.recents || [])] : sections[k] || [], max);
    }
    addSection('Your playlists', playlistsAll, 6);
  }

  function renderLibrary(el) {
    const kind = libraryKind;
    const waited = Date.now() - data.since > 15000;
    const key = `${kind}|${data.libraryAt}|${data.libraryError}|${waited}`;
    if (el.dataset.key === key) return;
    el.dataset.key = key;
    el.textContent = '';
    const head = document.createElement('div');
    head.className = 'hl-lib-head';
    const title = document.createElement('h1');
    title.textContent = 'Your Library';
    const chips = document.createElement('div');
    chips.className = 'hl-chips';
    chips.setAttribute('role', 'tablist');
    for (const [k, label] of LIBRARY_KINDS) {
      const c = document.createElement('button');
      c.type = 'button';
      c.className = 'hl-chip';
      c.setAttribute('role', 'tab');
      c.setAttribute('aria-selected', k === kind ? 'true' : 'false');
      c.textContent = label;
      c.addEventListener('click', () => {
        libraryKind = k;
        renderScreens();
      });
      chips.append(c);
    }
    head.append(title, chips);
    el.append(head);
    const list = document.createElement('div');
    list.className = 'hl-list';
    const types = LIBRARY_KINDS.find(([k]) => k === kind)[2];
    if (data.library) {
      const items = data.library.filter((e) => types.includes(e.type));
      if (kind === 'playlists' && !items.some((e) => e.liked)) list.append(tileFor(LIKED, 'hl-row-item'));
      items.sort((x, y) => (y.liked ? 1 : 0) - (x.liked ? 1 : 0)).forEach((e) => list.append(tileFor(e, 'hl-row-item')));
      if (!items.length && kind !== 'playlists') list.append(messageBox(`No ${kind} in your library.`));
    } else if (waited) {
      list.append(messageBox(`Couldn't load your library yet${data.libraryError ? ` (${data.libraryError.slice(0, 40)})` : ''}.`, 'Try again', () => {
        data.fallbackAt = 0;
        replayLibrary();
        libraryFallback();
      }));
    } else {
      list.append(placeholders(6, 'hl-row-item'));
    }
    el.append(list);
  }

  // The top bar's left pair (Spotify's Home and search) mirrors the right pair (Library,
  // Settings): same distance from the edge, same gap. Measured, since Spotify's own padding
  // around them isn't ours to know (Joseph: "Top left buttons look off").
  function alignTopBar(nav) {
    const root = document.documentElement;
    const home = nav.querySelector('[data-testid="home-button"]');
    const top = document.getElementById('hl-top');
    if (!hasFlag('hl-screens') || !home || !top || !top.isConnected) return;
    const buttons = top.querySelectorAll('.hl-top-btn');
    if (buttons.length < 2) return;
    const right = buttons[buttons.length - 1].getBoundingClientRect();
    const before = buttons[buttons.length - 2].getBoundingClientRect();
    if (!right.width) return;
    const edge = Math.round(window.innerWidth - right.right);
    const gap = Math.round(right.left - before.right);
    const h = home.getBoundingClientRect();
    if (!h.width) return;
    const px = (name) => parseFloat(root.style.getPropertyValue(name)) || 0;
    const shift = Math.round(px('--hl-nav-shift') + (edge - h.left));
    if (Math.abs(edge - h.left) > 1) root.style.setProperty('--hl-nav-shift', `${shift}px`);
    const search = home.nextElementSibling;
    const s = search ? search.getBoundingClientRect() : null;
    if (s && s.width) {
      const fix = Math.round(px('--hl-nav-gap') + (gap - (s.left - h.right)));
      if (Math.abs(gap - (s.left - h.right)) > 1) root.style.setProperty('--hl-nav-gap', `${fix}px`);
    }
  }

  // ---- Search on a phone (Joseph: "Search is unusable like this")
  // While you type, Spotify's search box takes the whole top bar instead of the gap between Home
  // and the buttons on the right, its suggestions span the screen instead of the box's width, and
  // the desktop keyboard hints ("Navigate", "Enter") and the browse button go.
  function searchInput() {
    return document.querySelector('#global-nav-bar input[data-testid="search-input"], #global-nav-bar input[type="search"], #global-nav-bar form input');
  }

  /** The search pill: the box around the form, up to (not including) the one with Home in it. */
  function searchBox(input) {
    let box = input.closest('form') || input.parentElement;
    while (box.parentElement && box.parentElement.id !== 'global-nav-bar' &&
      !box.parentElement.querySelector('[data-testid="home-button"]')) box = box.parentElement;
    return box;
  }

  /** Spotify's suggestions: the visible list of options outside the page, as its own box. */
  function searchPopover(input) {
    const lists = [...document.querySelectorAll('[role="listbox"], [role="dialog"] [role="option"], [data-testid*="search-suggest"]')]
      .map((n) => (n.getAttribute('role') === 'option' ? n.closest('[role="dialog"]') : n))
      .filter((n) => n && !n.closest('#main-view') && !n.closest('.hl-panel') && !n.closest('#hl-dd'));
    const list = lists.find((n) => n.getBoundingClientRect().height > 0) || lists[0];
    if (!list) return null;
    let pop = list;
    while (pop.parentElement && pop.parentElement !== document.body && !pop.parentElement.contains(input) &&
      pop.parentElement.id !== 'global-nav-bar') pop = pop.parentElement;
    return pop.contains(input) ? list : pop;
  }

  function markSearch() {
    const input = searchInput();
    const on = PHONE() && hasFlag('hl-screens') && !!input && document.activeElement === input;
    flag('hl-search-focus', on);
    const box = on ? searchBox(input) : null;
    markOnly('data-hl-search-box', box ? [[box, '']] : []);
    const pop = on ? searchPopover(input) : null;
    markOnly('data-hl-search-pop', pop ? [[pop, '']] : []);
    const hints = [];
    if (pop) {
      // The keyboard hints row: "Navigate" with arrow keys, and "Enter".
      for (const n of pop.querySelectorAll('div, li, footer, section')) {
        const text = textOf(n).replace(/\s+/g, ' ').trim();
        // Words only ("↑↓ Navigate Enter" → "navigate enter"): every word a keyboard hint.
        const words = text.toLowerCase().replace(/[^a-z]+/g, ' ').trim();
        if (/\bnavigate\b/.test(words) && /^((navigate|enter|select|open|close|esc|to|and|tab)( |$))+$/.test(words)) {
          let row = n;
          while (row.parentElement && row.parentElement !== pop && textOf(row.parentElement).replace(/\s+/g, ' ').trim() === text) row = row.parentElement;
          hints.push([row, '']);
          break;
        }
      }
    }
    markOnly('data-hl-search-hint', hints);
  }

  // Desktop-only bits on a phone (Joseph: "can we also remove keyboard shortcuts for mobile?"):
  // keyboard hints anywhere (rows of "Navigate" / "Enter" with keys, any <kbd>), the "Keyboard
  // shortcuts" menu item and dialog, and the browse button in the search box, which squeezed the
  // words you typed on the results page ("Search crunched on results").
  const KEY_WORDS = /^((navigate|enter|select|open|close|esc|escape|to|and|tab|shift|ctrl|alt|cmd|space|or|then)( |$))+$/;

  // Never hide a box that holds these: 0.5.31 hid Spotify's whole suggestion list, empty but for
  // its "Navigate / Enter" row as it opened (Joseph: "no results show while typing in search").
  const KEEP_VISIBLE = 'input, textarea, [role="listbox"], [role="option"], [role="menu"], ul, ol, a[href], img';

  function markKeyboardBits() {
    const marks = [];
    const add = (el, why) => {
      if (el && !marks.some(([m]) => m === el || m.contains(el))) marks.push([el, why]);
    };
    for (const kbd of document.querySelectorAll('kbd')) {
      if (kbd.closest('.hl-panel, #hl-dd')) continue;
      // The hint row ("↑↓ Navigate Enter"): up to three boxes up, while every word is a key name
      // and nothing else is inside: no list, no link, no other button.
      let row = kbd;
      for (let up = kbd.parentElement, depth = 0; up && up !== document.body && depth < 3; up = up.parentElement, depth++) {
        if (up.matches(KEEP_VISIBLE) || up.querySelector(KEEP_VISIBLE) || up.querySelectorAll('button').length > 0) break;
        const words = textOf(up).toLowerCase().replace(/[^a-z]+/g, ' ').trim();
        if (!words || !KEY_WORDS.test(words)) break;
        row = up;
      }
      add(row, 'hint');
    }
    for (const el of document.querySelectorAll('[role="menuitem"], [role="menu"] button, [role="menu"] a, [role="dialog"][aria-label]')) {
      const label = `${el.getAttribute('aria-label') || ''} ${el.matches('[role="dialog"]') ? '' : textOf(el)}`.trim();
      if (!/^keyboard shortcuts?\b/i.test(label)) continue;
      const li = el.matches('[role="dialog"]') ? null : el.closest('li');
      add(li && li.querySelectorAll('button, a').length === 1 ? li : el, 'shortcuts');
    }
    const browse = document.querySelector('#global-nav-bar [data-testid="browse-button"], #global-nav-bar button[aria-label="Browse"]');
    if (browse) {
      // The button, and its wrapper only when the wrapper holds nothing else (the divider).
      const up = browse.parentElement;
      add(up && up.childElementCount === 1 && !up.querySelector(KEEP_VISIBLE) && up.id !== 'global-nav-bar' ? up : browse, 'browse');
    }
    markOnly('data-hl-keys', marks);
    // Spotify's hint, "What do you want to play?", showed as "Wh" in the phone's box.
    const input = searchInput();
    if (input && input.placeholder !== 'Search') input.placeholder = 'Search';
  }

  // ---- Liked songs on an artist page (Joseph: "Where are my liked songs for artists")
  // Spotify's box ("Liked Songs", "You've liked 4 songs", "By Purity Ring") sits beside Popular on
  // a wide screen. Diagnostics say whether it's on the page and where, before anything moves it.
  function artistLikedBox() {
    const page = document.querySelector('[data-testid="artist-page"]');
    if (!page) return null;
    const hit = [...page.querySelectorAll('span, p, div, a, h2')].find((n) =>
      n.childElementCount === 0 && /you['’]ve liked \d+ songs?|liked songs/i.test(n.textContent || ''));
    if (!hit) return null;
    let box = hit;
    for (let i = 0; i < 6 && box.parentElement && box.parentElement !== page; i++) {
      if (box.parentElement.querySelector('[data-testid="tracklist-row"]')) break;
      box = box.parentElement;
    }
    return box;
  }

  function artistLikedText() {
    if (!document.querySelector('[data-testid="artist-page"]')) return 'not an artist page';
    const box = artistLikedBox();
    if (!box) return 'not on the page';
    const r = box.getBoundingClientRect();
    const cs = getComputedStyle(box);
    const link = box.querySelector('a[href]') || box.closest('a[href]');
    const up = box.parentElement;
    const ucs = up ? getComputedStyle(up) : null;
    return `found "${textOf(box).slice(0, 50)}" at x ${Math.round(r.left)} w ${Math.round(r.width)} h ${Math.round(r.height)}, ${cs.display}/${cs.visibility}` +
      `${link ? `, link ${String(link.getAttribute('href')).slice(0, 60)}` : ''}; parent ${up ? `${up.tagName.toLowerCase()} ${ucs.display} cols "${ucs.gridTemplateColumns}" ${up.childElementCount} children` : 'none'}; ` +
      `outline ${outlineOf(up || box, 20, 4)}`;
  }

  let searchTimer = null;
  function scheduleSearch() {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(markSearch, 30);
  }
  document.addEventListener('focusin', (e) => {
    if (e.target && e.target.closest && e.target.closest('#global-nav-bar')) scheduleSearch();
  }, true);
  // Leaving the box brings the buttons back at once (Joseph: "there is a delay before the button
  // comes back"). Only a tap that went down on a suggestion or in the box waits, so the list
  // doesn't jump back to its narrow place under your finger before the tap lands.
  let searchTapAt = 0;
  document.addEventListener('pointerdown', (e) => {
    const t = e.target;
    if (t && t.closest && t.closest('[data-hl-search-pop], [data-hl-search-box]')) searchTapAt = Date.now();
  }, true);
  document.addEventListener('focusout', () => {
    if (!hasFlag('hl-search-focus')) return;
    setTimeout(markSearch, Date.now() - searchTapAt < 1000 ? 300 : 0);
  }, true);
  document.addEventListener('input', (e) => {
    if (e.target && e.target.closest && e.target.closest('#global-nav-bar')) {
      scheduleSearch();
      setTimeout(markSearch, 400); // suggestions arrive after the request
    }
  }, true);

  function searchText() {
    const input = searchInput();
    if (!input) return 'no search box';
    const pop = document.querySelector('[data-hl-search-pop]');
    return `${hasFlag('hl-search-focus') ? 'typing' : 'closed'}; box ${document.querySelector('[data-hl-search-box]') ? 'yes' : 'no'}; ` +
      `suggestions ${pop ? outlineOf(pop, 14, 3) : 'none'}; hints hidden ${document.querySelector('[data-hl-search-hint]') ? 'yes' : 'no'}`;
  }

  /** Left pair vs right pair: distance from the edge and the gap, in px. */
  function topBarText() {
    const home = document.querySelector('#global-nav-bar [data-testid="home-button"]');
    const btns = document.querySelectorAll('#hl-top .hl-top-btn');
    if (!home || btns.length < 2) return 'not shown';
    const h = home.getBoundingClientRect();
    const s = home.nextElementSibling ? home.nextElementSibling.getBoundingClientRect() : null;
    const r = btns[btns.length - 1].getBoundingClientRect();
    const b = btns[btns.length - 2].getBoundingClientRect();
    return `left edge ${Math.round(h.left)} gap ${s ? Math.round(s.left - h.right) : '?'} size ${Math.round(h.width)}/${s ? Math.round(s.width) : '?'}; ` +
      `right edge ${Math.round(window.innerWidth - r.right)} gap ${Math.round(r.left - b.right)} size ${Math.round(r.width)}`;
  }

  function buildScreens() {
    const top = document.createElement('div');
    top.id = 'hl-top';
    const libraryBtn = makeButton('hl-top-btn', 'Your Library', 'library', () => setLibraryShown(!libraryShown));
    libraryBtn.dataset.top = 'library';
    libraryBtn.setAttribute('aria-pressed', 'false');
    const settingsBtn = makeButton('hl-top-btn', 'Heartline settings', 'settings', () => openPanel());
    settingsBtn.dataset.top = 'settings';
    top.append(libraryBtn, settingsBtn);
    const home = document.createElement('div');
    home.id = 'hl-home';
    home.className = 'hl-screen';
    home.setAttribute('role', 'region');
    home.setAttribute('aria-label', 'Home');
    const library = document.createElement('div');
    library.id = 'hl-library';
    library.className = 'hl-screen';
    library.setAttribute('role', 'region');
    library.setAttribute('aria-label', 'Your Library');
    const sideBar = document.createElement('div');
    sideBar.id = 'hl-side-bar';
    const sideTitle = document.createElement('span');
    sideTitle.className = 'hl-side-title';
    sideBar.append(makeButton('', 'Back to player', 'down', closePanels), sideTitle);
    return { top, home, library, sideBar };
  }

  function setLibraryShown(shown) {
    if (libraryShown === shown) return;
    libraryShown = shown;
    if (shown) ddHooks.home(); // DeepDive's screen sits at the same level
    // The page's sidebar list is often only the first 50; ask for the rest when you look.
    if (shown && data.library && data.library.length >= 50 && Date.now() - data.libraryAt > 5000) replayLibrary();
    renderScreens();
  }

  function signedIn() {
    return !!auth.headers.authorization && !document.querySelector('[data-testid="login-button"]');
  }

  function renderScreens() {
    const root = document.documentElement;
    const on = PHONE() && !!document.getElementById('main-view') && !!document.body;
    flag('hl-screens', on);
    if (!on) return;
    if (!screens) screens = buildScreens();
    for (const el of [screens.top, screens.home, screens.library, screens.sideBar]) if (!el.isConnected) document.body.append(el);
    // Spotify's Home button (left of search) also closes whatever Heartline has open; on
    // Home already, Spotify doesn't navigate, so nothing else would.
    const homeBtn = document.querySelector('#global-nav-bar [data-testid="home-button"]');
    if (homeBtn && !homeBtn.hasAttribute('data-hl-home')) {
      homeBtn.setAttribute('data-hl-home', '');
      homeBtn.addEventListener('click', () => {
        if (panel && panel.open) panel.close();
        closePanels();
        setSheetOpen(false);
        setLibraryShown(false);
        ddHooks.home();
      }, true);
    }
    const me = signedIn();
    screens.top.querySelector('[data-top="library"]').hidden = !me;
    if (!me) libraryShown = false;
    // Signed out, Spotify's page still has an anonymous token; there's no library to show.
    const showHome = me && settings.heartlineHome && location.pathname === '/' && !libraryShown;
    screens.home.hidden = !showHome;
    screens.library.hidden = !libraryShown;
    if (me && !data.library && (Date.now() - data.since > 5000 || libraryShown)) libraryFallback();
    if (showHome) renderHome(screens.home);
    if (libraryShown) renderLibrary(screens.library);
    setAttr(screens.top.querySelector('[data-top="library"]'), 'aria-pressed', libraryShown ? 'true' : 'false');
  }

  // Queue, devices and lyrics: Spotify shows them in its right-hand panel, a popover, or as a
  // page. On a phone, Heartline shows whichever of those changed after the press.
  function panelCandidates() {
    return [...document.querySelectorAll('[data-hl-shell] > [data-hl-slot="side"], [data-hl-shell] > [data-hl-slot="overlay"]')];
  }

  function sizeOf(el) {
    return (el.textContent || '').length + el.getElementsByTagName('*').length * 4;
  }

  function closePanels() {
    const root = document.documentElement;
    sideWhat = null;
    if (sideObserver) {
      sideObserver.disconnect();
      sideObserver = null;
    }
    if (hasFlag('hl-popover-open')) {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
    }
    flag('hl-side-open', false);
    flag('hl-popover-open', false);
    markOnly('data-hl-side-active', []);
    markOnly('data-hl-panel-path', []);
    markOnly('data-hl-popover-host', []);
    markOnly('data-hl-popover', []);
  }

  /** The biggest element added inside host since `known` was taken (a popover's root). */
  function newestRoot(host, known) {
    let best = null;
    let bestSize = 0;
    for (const el of host.querySelectorAll('*')) {
      if (known.has(el) || (el.parentElement && !known.has(el.parentElement) && el.parentElement !== host)) continue;
      const size = sizeOf(el);
      if (size > bestSize) {
        best = el;
        bestSize = size;
      }
    }
    return best;
  }

  // Spotify's right-hand panel (Now Playing view, Queue, Connect to a device) is one element,
  // #Desktop_PanelContainer_Id, wherever Spotify mounts it. On a phone it's shown full screen;
  // the boxes around it are forced to the screen's size too (they're laid out for a column).
  const PANEL_ID = 'Desktop_PanelContainer_Id';

  const PANEL_LABEL = { queue: /queue/i, devices: /connect|device/i };
  const PANEL_TITLE = { queue: 'Queue', devices: 'Devices' };

  function panelShowing(what) {
    const el = document.getElementById(PANEL_ID);
    return !!el && !!PANEL_LABEL[what] && PANEL_LABEL[what].test(el.getAttribute('aria-label') || '') && !!(el.textContent || '').trim();
  }

  // Shown inside the player: the player stays open underneath, the panel covers it under a
  // header with its name and a way back (Joseph: "pops up but not in the player").
  // What the panel was opened for, and when: when Spotify's own close button turns it back into
  // the Now Playing view, Heartline goes back to its player (Joseph: after "close" it showed a
  // lyrics screen instead of the player).
  let sideWhat = null;
  let sideAt = 0;

  // Watched with a MutationObserver on the panel, so the switch is caught before the screen
  // redraws (with only the half-second check, the lyrics flashed for a moment). Only a label
  // that no longer matches counts: Spotify empties the panel for a moment when it re-renders.
  let sideObserver = null;

  function watchSidePanel() {
    if (!sideWhat || !hasFlag('hl-side-open')) return;
    const el = document.getElementById(PANEL_ID);
    const label = el ? el.getAttribute('aria-label') || '' : '';
    if (!el || (label && !PANEL_LABEL[sideWhat].test(label))) {
      note('panel', `${sideWhat}: Spotify closed it ("${((document.getElementById(PANEL_ID) || {}).getAttribute ? document.getElementById(PANEL_ID).getAttribute('aria-label') : 'gone') || ''}"); back to the player`);
      closePanels();
    }
  }

  function showSpotifyPanel(what) {
    const panelEl = document.getElementById(PANEL_ID);
    if (!panelEl || !(panelEl.textContent || '').trim()) return false;

    if (screens) {
      const title = screens.sideBar.querySelector('.hl-side-title');
      if (title) title.textContent = PANEL_TITLE[what] || '';
    }
    const shell = document.querySelector('[data-hl-shell]');
    let host = panelEl;
    while (host.parentElement && host.parentElement !== shell && host.parentElement !== document.body) host = host.parentElement;
    const path = [];
    for (let el = panelEl.parentElement; el && el !== host; el = el.parentElement) path.push([el, '']);
    closePanels();
    sideWhat = PANEL_LABEL[what] ? what : null; // after closePanels(), which clears it
    sideAt = Date.now();
    if (sideWhat && typeof MutationObserver === 'function') {
      sideObserver = new MutationObserver(watchSidePanel);
      sideObserver.observe(panelEl, { attributes: true, attributeFilter: ['aria-label'], childList: true, subtree: true });
      // Spotify may swap the panel element itself; watch its parent too.
      if (panelEl.parentElement) sideObserver.observe(panelEl.parentElement, { childList: true });
    }
    markOnly('data-hl-side-active', [[host, '']]);
    markOnly('data-hl-panel-path', [...path, [panelEl, '']]);
    flag('hl-side-open', true);
    setTimeout(() => {
      const r = panelEl.getBoundingClientRect();
      note('panel', `${what}: #${PANEL_ID} "${(panelEl.getAttribute('aria-label') || '').slice(0, 30)}" in ${host.getAttribute('data-hl-slot') || host.tagName.toLowerCase()}` +
        ` shown ${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)} html ${document.documentElement.classList.contains('hl-side-open') ? 'ok' : 'lost class'}`);
    }, 400);
    return true;
  }

  function openSpotifyPanel(selector, what, retried = false) {
    const panelNow = document.getElementById(PANEL_ID);
    note('panel', `${what}: pressed; button ${document.querySelector(selector) ? 'found' : 'missing'}, panel ${panelNow ? `"${(panelNow.getAttribute('aria-label') || '').slice(0, 30)}"` : 'none'}`);
    // Spotify's buttons toggle its panel: if it's already on this, pressing would close it.
    if (PANEL_LABEL[what] && panelShowing(what)) {
      showSpotifyPanel(what);
      return;
    }
    const before = new Map(panelCandidates().map((el) => [el, sizeOf(el)]));
    const known = new WeakSet();
    for (const el of panelCandidates()) {
      known.add(el);
      el.querySelectorAll('*').forEach((c) => known.add(c));
    }
    const path = location.pathname;
    if (!clickControl(selector)) {
      note('panel', `${what}: no button`);
      return;
    }
    // Wait (up to 1.8 s) until the panel really shows this, not the Now Playing view it had.
    const started = Date.now();
    const wait = () => {
      if (PANEL_LABEL[what] && panelShowing(what)) {
        showSpotifyPanel(what);
        return;
      }
      if (PANEL_LABEL[what] && Date.now() - started < 1800) {
        setTimeout(wait, 150);
        return;
      }
      fallback();
    };
    setTimeout(wait, 150);
    const fallback = () => {
      if (location.pathname !== path) {
        note('panel', `${what}: page ${location.pathname} from ${path}`); // opened as a page; the page shows it
        return;
      }
      let best = null;
      let gain = 40;
      let shrank = false;
      for (const el of panelCandidates()) {
        const g = sizeOf(el) - (before.get(el) || 0);
        if (g > gain) {
          best = el;
          gain = g;
        }
        if (g < -40) shrank = true;
      }
      if (!best) {
        // The panel was already open on this, and the press closed it: press again.
        if (shrank && !retried) openSpotifyPanel(selector, what, true);
        else note('panel', `${what}: nothing opened`);
        return;
      }
      const root = document.documentElement;
      closePanels();
      if (best.getAttribute('data-hl-slot') === 'side' || best.id === 'lyrics-cinema') {
        markOnly('data-hl-side-active', [[best, '']]);
        flag('hl-side-open', true);
      } else {
        // A popover (devices): Spotify places it beside the hidden bar, off screen. Show its
        // root as a sheet at the bottom.
        markOnly('data-hl-popover-host', [[best, '']]);
        const pop = newestRoot(best, known);
        if (pop) markOnly('data-hl-popover', [[pop, '']]);
        flag('hl-popover-open', true);
      }
      setTimeout(() => {
        const shown = document.querySelector('[data-hl-popover], [data-hl-side-active]');
        const r = shown ? shown.getBoundingClientRect() : null;
        note('panel', `${what}: ${best.getAttribute('data-hl-slot')}${best.id ? `#${best.id}` : ''} (+${gain}) path ${location.pathname}` +
          ` shown ${r ? `${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}` : 'none'}` +
          ` outline ${outlineOf(shown || best, 24, 4)}`);
      }, 300);
    };
  }

  /** The Back button (from the app): close what's open, else back a page; at Home, say so. */
  // Phone: one tap on a song plays it, like the official app. Spotify's site selects on a tap
  // and plays on a double tap (Joseph: "I have to double tap to select a song"). The heart, the
  // ••• menu and other buttons keep their own taps; links in the row (title, artist) play too.
  const ROW_PLAY = 'button[aria-label^="Play "], button[aria-label^="Pause "]';
  function onRowTap(e) {
    if (!PHONE() || e.defaultPrevented || e.button > 0) return;
    const target = e.target && e.target.nodeType === 1 ? e.target : e.target && e.target.parentElement;
    const row = target && target.closest(SEL.row);
    if (!row) return;
    if (target.closest('button, [role="button"], input, label, [contenteditable]')) return;
    e.preventDefault();
    e.stopPropagation();
    const play = row.querySelector(ROW_PLAY);
    if (play && /^pause /i.test(play.getAttribute('aria-label') || '')) return; // already this song
    if (play) {
      play.click();
    } else {
      // No play button found: Spotify's own double tap.
      row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, view: window }));
    }
    note('control', `row tap: ${play ? 'pressed the row\'s play' : 'double tap'}`);
  }
  document.addEventListener('click', onRowTap, true);

  function goBack() {
    const root = document.documentElement;
    const reply = (atRoot) => window.postMessage({ source: 'heartline-page', type: 'back', root: atRoot }, window.location.origin);
    if (panel && panel.open) {
      panel.close();
      return reply(false);
    }
    if (hasFlag('hl-popover-open') || hasFlag('hl-side-open')) {
      closePanels();
      return reply(false);
    }
    if (player && !player.sheet.hidden) {
      setSheetOpen(false);
      return reply(false);
    }
    if (libraryShown) {
      setLibraryShown(false);
      return reply(false);
    }
    if (ddHooks.back()) return reply(false);
    if (location.pathname !== '/') {
      if (history.length > 1) history.back();
      else navigate('/');
      return reply(false);
    }
    return reply(true);
  }

  /** Spotify can rewrite <html>'s classes; put ours back. */
  function ensureRootClasses() {
    const root = document.documentElement;
    if (!root) return;
    for (const [name, on] of rootFlags) if (root.classList.contains(name) !== on) root.classList.toggle(name, on);
    if (root.classList.contains('hl-qp') !== !!settings.restyle) root.classList.toggle('hl-qp', !!settings.restyle);
    if (root.classList.contains('hl-android') !== ANDROID) root.classList.toggle('hl-android', ANDROID);
    if (root.classList.contains('hl-hide-upsell') !== !!settings.hideUpsell) root.classList.toggle('hl-hide-upsell', !!settings.hideUpsell);
  }

  function applyViewport() {
    if (!ANDROID) return;
    const head = document.head;
    if (!head) return;
    let meta = document.getElementById('hl-viewport');
    if (!settings.phoneLayout) {
      if (meta) meta.remove();
      return;
    }
    if (!meta) {
      meta = document.createElement('meta');
      meta.id = 'hl-viewport';
      meta.name = 'viewport';
    }
    // The last viewport tag wins: ours stays last, and any other one says the same, so a tag
    // Spotify adds or redraws later can't put the page back at desktop width (Joseph: "scaling
    // was broken on launch").
    for (const other of head.querySelectorAll('meta[name="viewport"]')) {
      if (other !== meta && other.content !== VIEWPORT) other.content = VIEWPORT;
    }
    if (meta.content !== VIEWPORT) meta.content = VIEWPORT;
    if (meta.parentNode !== head || head.lastElementChild !== meta) head.appendChild(meta);
    if (!viewportWatch) {
      viewportWatch = new MutationObserver(() => {
        const m = document.getElementById('hl-viewport');
        const others = [...head.querySelectorAll('meta[name="viewport"]')].some((o) => o !== m && o.content !== VIEWPORT);
        if (!m || !m.isConnected || others || m.content !== VIEWPORT) {
          viewportFixes += 1;
          applyViewport();
        }
      });
      viewportWatch.observe(head, { childList: true, subtree: true, attributes: true, attributeFilter: ['content'] });
    }
  }

  const VIEWPORT = 'width=device-width, initial-scale=1';
  let viewportWatch = null;
  let viewportFixes = 0;

  /** The page is laid out at the phone's width (not Spotify's desktop width). */
  function phoneWidth() {
    // Spotify's desktop width is 800 px and up; a phone is under 600 whatever screen.width says
    // (it differs between browsers and zoom levels).
    const sw = window.screen && screen.width;
    return !sw || window.innerWidth <= Math.max(600, sw + 2);
  }

  function applySettings() {
    const root = document.documentElement;
    if (!root) return;
    applyViewport();
    root.classList.toggle('hl-android', ANDROID);
    layoutPhone();
    root.classList.toggle('hl-hide-upsell', !!settings.hideUpsell);
    root.classList.toggle('hl-qp', !!settings.restyle);
    let style = document.getElementById('hl-custom-css');
    if (!settings.customCss) {
      if (style) style.remove();
      return;
    }
    if (!style) {
      style = document.createElement('style');
      style.id = 'hl-custom-css';
      (document.head || root).appendChild(style);
    }
    if (style.textContent !== settings.customCss) style.textContent = settings.customCss;
  }

  // ------------------------------------------------------- desktop app bridge

  let lastStateJson = '';
  let stateTimer = null;
  function scheduleState() {
    if (!IN_APP || stateTimer) return;
    stateTimer = setTimeout(() => {
      stateTimer = null;
      postState();
    }, 100);
  }

  function readState() {
    const ms = navigator.mediaSession;
    const meta = ms && ms.metadata;
    const uri = currentTrackUri();
    const art = meta && Array.isArray(meta.artwork) && meta.artwork.length
      ? meta.artwork[meta.artwork.length - 1].src
      : '';
    // Playing / paused and the position come from what Heartline's own player shows (Spotify's
    // button, then the player's data). The media session's playbackState went stale after a
    // refresh or a move from the official app: the notification said paused at 0:00 while the
    // song played (Joseph, 2026-11-30).
    const p = readPlayer();
    return {
      title: meta && meta.title ? String(meta.title) : p.title,
      artist: meta && meta.artist ? String(meta.artist) : p.artist,
      album: meta ? String(meta.album || '') : '',
      artwork: typeof art === 'string' && art.startsWith('https://') ? art : '',
      playing: !!p.playing,
      positionMs: p.pos !== null && Number.isFinite(p.pos) ? Math.round(p.pos * 1000) : -1,
      durationMs: p.dur !== null && Number.isFinite(p.dur) ? Math.round(p.dur * 1000) : -1,
      uri: uri || '',
      liked: uri && saved.has(uri) ? saved.get(uri) : null,
    };
  }

  // Sent when something changes. The position alone ticks every second, and the notification
  // runs its own clock, so it's only resent when it jumps (a seek) by more than 3 s.
  let lastSent = null;
  function postState() {
    const state = readState();
    const { positionMs, ...rest } = state;
    const json = JSON.stringify(rest);
    const now = Date.now();
    let jumped = false;
    if (lastSent && positionMs >= 0 && lastSent.positionMs >= 0) {
      const expected = lastSent.positionMs + (lastSent.playing ? now - lastSent.at : 0);
      jumped = Math.abs(positionMs - expected) > 3000;
    }
    if (json === lastStateJson && !jumped) return;
    lastStateJson = json;
    lastSent = { positionMs, playing: state.playing, at: now };
    window.postMessage({ source: 'heartline-page', type: 'state', state }, window.location.origin);
  }

  function clickControl(selector) {
    const el = document.querySelector(selector);
    if (el && !el.disabled) {
      el.click();
      return true;
    }
    return false;
  }

  async function runCommand(command) {
    if (/^resume:\d+$/.test(command)) return refreshOnReturn(Number(command.slice(7)));
    if (command === 'idle-refresh') return refreshWhileAway();
    if (/^deepdive-open:[A-Za-z0-9_-]{1,40}$/.test(command)) return ddHooks.open(command.slice(14));
    switch (command) {
      case 'playpause':
        // From the notification: same rule as Heartline's own button.
        if (!readPlayer().playing && playingElsewhere()) return playHere('play (notification)');
        return clickControl(SEL.playPause) || pageMedia(readPlayer().playing ? 'pause' : 'play');
      case 'next':
        return clickControl(SEL.next) || pageMedia('nexttrack');
      case 'previous':
        return clickControl(SEL.previous) || pageMedia('previoustrack');
      case 'like': {
        const uri = currentTrackUri();
        if (!uri) return false;
        if (!saved.has(uri)) await lookup([uri]);
        return saved.has(uri) ? toggle(uri) : false;
      }
      case 'open-settings':
        openPanel();
        return true;
      case 'back':
        goBack();
        return true;
      default:
        return false;
    }
  }

  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.source !== 'heartline-app') return;
    if (e.data.type === 'command' && typeof e.data.command === 'string') runCommand(e.data.command);
    if (e.data.type === 'update-state' && e.data.state && typeof e.data.state === 'object') {
      updateState = e.data.state;
      renderUpdates();
    }
    if (e.data.type === 'deepdive-state' && e.data.state && typeof e.data.state === 'object') {
      deepdiveState = e.data.state;
      if (!deepdiveState.connected) deepdiveToken = null;
      if (!deepdiveState.lastfm) deepdiveLastfm = null;
      renderDeepDive();
      try {
        ddHooks.state(deepdiveState);
      } catch (err) {
        note('deepdive', err);
      }
    }
    if (e.data.type === 'deepdive-token') gotDeepDiveToken(e.data);
  });

  // ------------------------------------------------------------------- start

  // Changes inside Heartline's own UI (the phone player ticking, the panel) need no rescan.
  const OWN_UI = '#hl-mini, #hl-sheet, .hl-panel, #hl-top, #hl-home, #hl-library, #hl-side-bar';
  const observer = new MutationObserver((records) => {
    if (records.every((r) => {
      const el = r.target.nodeType === 1 ? r.target : r.target.parentElement;
      return el && el.closest(OWN_UI);
    })) return;
    scheduleScan();
    scheduleState();
  });

  // Start-up: a loading screen (canvas + heart) until Heartline's player and Home are up, so
  // Spotify's own bar and Home don't flash first (Joseph, 2026-11-29). At most 10 s.
  const bootAt = Date.now();
  function checkBoot() {
    if (!hasFlag('hl-booting') || reloading) return; // covering a reload: stays until the page goes
    const elapsed = Date.now() - bootAt;
    const main = document.getElementById('main-view');
    const signedOut = !!document.querySelector('[data-testid="login-button"]');
    const homeReady = !(settings.heartlineHome && location.pathname === '/') ||
      !!(screens && !screens.home.hidden && screens.home.querySelector('.hl-tile:not(.hl-tile-placeholder)'));
    // Also wait for the phone's width: Heartline's screens drawn at desktop width showed at half
    // size in the corner (Joseph, 2026-11-30).
    const ready = main && phoneWidth() && (signedOut || (hasFlag('hl-mini-on') && homeReady));
    if (ready || elapsed > 10000 || !PHONE()) flag('hl-booting', false);
  }

  function start() {
    if (ANDROID && settings.phoneLayout) {
      flag('hl-booting', true);
      // On <html>, not <body>: it's there from the very start, before Spotify draws anything.
      const boot = document.createElement('div');
      boot.id = 'hl-boot';
      boot.setAttribute('aria-hidden', 'true');
      // Sized to the screen, not the page: until Spotify's page gets its phone viewport, it's
      // laid out wider than the screen and "centred" landed in the bottom right (Joseph).
      if (window.screen && screen.width && screen.height) {
        boot.style.setProperty('--hl-boot-w', `${screen.width}px`);
        boot.style.setProperty('--hl-boot-h', `${screen.height}px`);
      }
      document.documentElement.appendChild(boot);
    }
    applySettings();
    if (ANDROID && IN_APP) setTimeout(() => askDeepDive('state'), 1500);
    // Once the page has settled: anything Heartline needs that Spotify no longer has goes in
    // "Recent problems", so the next diagnostics paste says what changed.
    setTimeout(() => {
      if (document.querySelector('[data-testid="login-button"]')) return;
      const { missing } = hookReport();
      if (missing.length) note('hooks', `Spotify page or data missing: ${missing.join(', ')} (fallbacks in use; see SELECTORS.md)`);
    }, 20000);
    if (ANDROID && !document.head) document.addEventListener('DOMContentLoaded', applyViewport, { once: true });
    // Spotify rewriting <html>'s class list drops Heartline's state classes: restore at once.
    let fixes = 0;
    let fixWindow = 0;
    new MutationObserver(() => {
      const now = Date.now();
      if (now - fixWindow > 1000) {
        fixWindow = now;
        fixes = 0;
      }
      if (fixes++ < 30) ensureRootClasses(); // never a tug of war with Spotify
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['aria-label', 'href'],
    });
    scheduleScan();
    if (IN_APP) setInterval(postState, 1000);
    if (ANDROID) window.addEventListener('resize', scheduleScan);
    const later = () => setTimeout(() => discoverHashes().catch((err) => note('hash scan', err)), 3000);
    if (document.readyState === 'complete') later();
    else window.addEventListener('load', later, { once: true });
    if (ANDROID) setInterval(() => {
      if (hasFlag('hl-mini-on')) renderPlayer();
      checkBoot();
      watchSidePanel();
    }, 500);
  }

  if (document.documentElement) start();
  else document.addEventListener('readystatechange', start, { once: true });

  Object.defineProperty(window, '__heartline', {
    value: Object.freeze({
      version: VERSION,
      status: () => ({ ...status, text: statusText() }),
      settings: () => ({ ...settings }),
      updateSettings,
      openPanel,
      runCommand,
      diagnosticText,
      _layoutPhone: layoutPhone,
      _navigate: navigate,
      isSaved: (uri) => (saved.has(uri) ? saved.get(uri) : null),
      _scanNow: scan,
      _trackUriFromHref: trackUriFromHref,
      _deepdive: deepdiveApi,
    }),
    configurable: false,
    enumerable: false,
    writable: false,
  });
})();
