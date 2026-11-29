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

  const VERSION = '0.3.7';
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
    nowPlaying: '[data-testid="now-playing-widget"], [data-testid="NPV_Panel_OpenDiv"], [data-testid="now-playing-bar"], [data-hl-np="track"]',
    nowPlayingLink: '[data-testid="now-playing-widget"] a[data-testid="context-link"]',
    nowPlayingWidget: '[data-testid="now-playing-widget"]',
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
  window.addEventListener('unhandledrejection', (e) => note('rejection', e.reason));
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
          drmResult = `${keySystem}: ${(err && err.name) || err}`;
          note('drm', drmResult);
          throw err;
        },
      );
    };
  }

  // ---------------------------------------------------------------- utilities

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

  function learnHash(op, hash) {
    if (!LIBRARY_OPS.includes(op) || typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) return;
    if (hashes[op] === hash) return;
    hashes = { ...hashes, [op]: hash };
    writeJson(HASHES_KEY, sanitizeHashes(hashes));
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
        const uris = parsed?.variables?.uris;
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

  // Wrap fetch and XHR so we see the page's own Spotify API calls.
  const pageFetch = window.fetch;
  if (typeof pageFetch === 'function') {
    const wrapped = function fetch(input, init) {
      const url = typeof input === 'string' ? input : input && input.url;
      const headers = (init && init.headers) || (input && typeof input === 'object' && input.headers);
      const body = init && init.body;
      inspectOutgoing(url instanceof URL ? url.href : url, headers, typeof body === 'string' ? body : null);
      return pageFetch.apply(this, arguments);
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
      if (meta) inspectOutgoing(meta.url, meta.headers, typeof body === 'string' ? body : null);
      return send.apply(this, arguments);
    };
  }

  // The player's live state arrives over the "dealer" WebSocket.
  let dealerTrackUri = null;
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
      const res = await pageFetch.call(window, 'https://api.spotify.com/v1/me/player/currently-playing', {
        headers: { authorization: auth.headers.authorization },
      });
      if (res.status === 204) return;
      if (!res.ok) throw new Error(`http-${res.status}`);
      const json = await res.json();
      const uri = json && json.item && json.item.uri;
      if (isTrackUri(uri) && uri !== apiTrackUri) {
        apiTrackUri = uri;
        scheduleScan();
        scheduleState();
      }
    } catch (err) {
      lastAskedTitle = null; // try again on the next change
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

  async function pathfinder(op, uris) {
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
          variables: { uris },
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

  async function webApi(url, method = 'GET') {
    if (!auth.headers.authorization) throw new Error('no-token');
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), LOOKUP_TIMEOUT_MS) : null;
    try {
      const res = await pageFetch.call(window, url, {
        method,
        signal: controller ? controller.signal : undefined,
        headers: { authorization: auth.headers.authorization },
      });
      if (!res.ok) throw new Error(`webapi-http-${res.status}`);
      return res;
    } finally {
      if (timer) clearTimeout(timer);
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
    if (PHONE()) layoutPhone();
    applyShelves();
    markBloat();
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

  function buildPanel() {
    const dialog = document.createElement('dialog');
    dialog.className = 'hl-panel';
    dialog.setAttribute('aria-labelledby', 'hl-panel-title');

    const head = document.createElement('div');
    head.className = 'hl-panel-head';
    const title = document.createElement('h2');
    title.id = 'hl-panel-title';
    title.textContent = 'Heartline';
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'hl-btn';
    close.textContent = 'Close';
    close.addEventListener('click', () => dialog.close());
    head.append(title, close);

    const toggles = [
      ['restyle', 'Restyle Spotify'],
      ['hearts', 'Heart buttons'],
      ['keepAddButton', 'Keep Spotify\'s + button too'],
      ['hideUpsell', 'Hide Premium and app download buttons'],
      ...(ANDROID ? [
        ['phoneLayout', 'Phone layout'],
        ['heartlineHome', 'Heartline Home (only your music, no recommendations)'],
        ['homeFilters', 'Spotify Home: filter chips (All, Music, Podcasts)'],
      ] : []),
    ];
    const list = document.createElement('div');
    list.className = 'hl-panel-list';
    for (const [key, text] of toggles) {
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
      list.append(label);
    }

    const updates = document.createElement('div');
    updates.className = 'hl-updates';
    updates.hidden = !ANDROID;

    const shelfHead = document.createElement('h3');
    shelfHead.className = 'hl-panel-sub';
    shelfHead.textContent = 'Home shelves';
    const shelfList = document.createElement('div');
    shelfList.className = 'hl-panel-list hl-shelves';

    const cssLabel = document.createElement('label');
    cssLabel.className = 'hl-css';
    const cssText = document.createElement('span');
    cssText.textContent = 'Custom CSS';
    const css = document.createElement('textarea');
    css.spellcheck = false;
    css.rows = 8;
    css.dataset.key = 'customCss';
    let cssTimer = null;
    css.addEventListener('input', () => {
      clearTimeout(cssTimer);
      cssTimer = setTimeout(() => updateSettings({ customCss: css.value }), 300);
    });
    cssLabel.append(cssText, css);

    const state = document.createElement('p');
    state.className = 'hl-status';
    state.setAttribute('role', 'status');

    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'hl-btn hl-copy';
    copy.textContent = 'Copy diagnostic info';
    const copyOut = document.createElement('textarea');
    copyOut.className = 'hl-diag';
    copyOut.readOnly = true;
    copyOut.hidden = true;
    copyOut.setAttribute('aria-label', 'Diagnostic info');
    copy.addEventListener('click', () => {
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
    });

    const ver = document.createElement('p');
    ver.className = 'hl-version';
    ver.textContent = `v${VERSION}`;

    dialog.append(head, list, updates, shelfHead, shelfList, cssLabel, state, copy, copyOut, ver);
    dialog.addEventListener('keydown', (e) => e.stopPropagation()); // keep Spotify's shortcuts out of the panel
    return dialog;
  }

  function statusText() {
    if (!settings.hearts) return 'Hearts off';
    if (status.auth !== 'ready') return 'Hearts: waiting for Spotify to sign in';
    if (status.lookup === 'failed') return `Hearts: lookup failed (${status.lastError}). Showing Spotify's button instead.`;
    return 'Hearts: working';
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
  }

  function renderShelfSwitches(container) {
    container.textContent = '';
    const hidden = new Set(settings.hiddenShelves || []);
    const names = [...new Set([...(settings.hiddenShelves || []), ...shelvesSeen])];
    if (!names.length) {
      const empty = document.createElement('p');
      empty.className = 'hl-status';
      empty.textContent = 'Open Home once and its shelves show up here.';
      container.append(empty);
      return;
    }
    for (const name of names) {
      const label = document.createElement('label');
      label.className = 'hl-row';
      const span = document.createElement('span');
      span.textContent = name;
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.className = 'hl-switch';
      input.setAttribute('role', 'switch');
      input.checked = !hidden.has(name);
      input.addEventListener('change', () => setShelfShown(name, input.checked));
      label.append(span, input);
      container.append(label);
    }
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
      `Page: ${location.pathname}  width: ${window.innerWidth}px`,
      `Signed in: ${document.querySelector('[data-testid="login-button"]') ? 'no' : 'yes'}`,
      `DRM: ${drmResult}`,
      `Media: ${audio.join('; ') || 'none'}`,
      `Hearts: ${statusText()}`,
      `Layout: ${slots}`,
      `Now playing: ${currentTrackUri() || 'unknown'} (dealer ${dealerTrackUri ? 'yes' : 'no'}, api ${apiTrackUri ? 'yes' : 'no'})`,
      `Player bar: ${barOutline()}`,
      `Phone player: ${document.documentElement.classList.contains('hl-mini-on') ? 'on' : 'off'} (shuffle ${document.querySelector(CTRL.shuffle) ? 'yes' : 'no'}, repeat ${document.querySelector(CTRL.repeat) ? 'yes' : 'no'}, position ${document.querySelector(CTRL.position) ? 'yes' : 'no'}, seek ${document.querySelector(CTRL.seek) ? 'yes' : 'no'})`,
      `Hidden: ${[...document.querySelectorAll('[data-hl-bloat]')].map((e) => e.getAttribute('data-hl-bloat')).join(', ') || 'none'}`,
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
    renderShelfSwitches(panel.querySelector('.hl-shelves'));
    if (ANDROID) {
      renderUpdates();
      askApp({ action: 'state' });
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

  // Each shelf on Spotify's pages gets a name; settings lists the names seen with a switch.
  // Promo shelves share a name ("New release from…") so one switch covers all of them.
  const SHELVES_SEEN_KEY = 'heartline.shelvesSeen';
  let shelvesSeen = (() => {
    const raw = readJson(SHELVES_SEEN_KEY, []);
    return Array.isArray(raw) ? raw.filter((x) => typeof x === 'string').slice(0, 60) : [];
  })();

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
    let learned = false;
    for (const [shelf, name] of found) {
      if (!shelvesSeen.includes(name)) {
        shelvesSeen = [...shelvesSeen, name].slice(-60);
        learned = true;
      }
      if (name !== BIG_CARDS && PHONE()) {
        const row = cardRowIn(shelf);
        if (row) rows.push([row, '']);
      }
    }
    if (PHONE()) alignShelves(main, found, rows.map(([r]) => r));
    markOnly('data-hl-shelf', [...found]);
    markOnly('data-hl-hidden', [...found].filter(([, name]) => hidden.has(name)).map(([el]) => [el, '']));
    markOnly('data-hl-row', rows);
    if (learned) writeJson(SHELVES_SEEN_KEY, shelvesSeen);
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

  function markBloat() {
    const main = document.getElementById('main-view');
    if (!main) return;
    const marks = [];
    const footer = footerBox(main);
    if (footer) marks.push([footer, 'footer']);
    if (ANDROID && !settings.homeFilters) {
      const filters = filterBox(main);
      if (filters) marks.push([filters, 'filters']);
    }
    markOnly('data-hl-bloat', marks);
  }

  function setShelfShown(name, shown) {
    const hidden = new Set(settings.hiddenShelves || []);
    if (shown) hidden.delete(name);
    else hidden.add(name);
    updateSettings({ hiddenShelves: [...hidden] });
  }

  // ----------------------------------------------------------- phone layout

  // Spotify's desktop player won't go below ~810px wide. On a phone we turn its grid into
  // one column: nav on top, the page, the player bar at the bottom. The library opens as a
  // full-screen panel from a button in the nav. Hooks: docs/SELECTORS.md.
  const PHONE = () => ANDROID && settings.phoneLayout;
  const LIBRARY_PATH = 'M3 3h2v18H3zM8 3h2v18H8zM13.2 3.6l1.9-.6 5.7 17.4-1.9.6z';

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
    root.classList.toggle('hl-phone', on);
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
      const navH = `${nav ? Math.ceil(nav.getBoundingClientRect().bottom) : 0}px`;
      if (root.style.getPropertyValue('--hl-nav-h') !== navH) root.style.setProperty('--hl-nav-h', navH);
      if (!root.classList.contains('hl-mini-on')) {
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

  function ensureLibraryButton() {
    const home = document.querySelector('#global-nav-bar [data-testid="home-button"]');
    if (!home || document.getElementById('hl-library-button')) return;
    const btn = document.createElement('button');
    btn.id = 'hl-library-button';
    btn.type = 'button';
    btn.className = home.className; // look like Spotify's own nav buttons
    btn.setAttribute('aria-label', 'Your Library');
    btn.setAttribute('aria-expanded', 'false');
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('width', '24');
    svg.setAttribute('height', '24');
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', LIBRARY_PATH);
    path.setAttribute('fill', 'currentColor');
    svg.appendChild(path);
    btn.appendChild(svg);
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      setLibraryOpen(!document.documentElement.classList.contains('hl-library-open'));
    });
    home.insertAdjacentElement('afterend', btn);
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
        setSidePanel(false);
        libraryShown = false;
        scheduleScan();
      }
      return result;
    };
  }
  window.addEventListener('popstate', () => {
    setLibraryOpen(false);
    setSheetOpen(false);
    setSidePanel(false);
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
    close: 'M6.4 5 12 10.6 17.6 5 19 6.4 13.4 12l5.6 5.6-1.4 1.4-5.6-5.6L6.4 19 5 17.6l5.6-5.6L5 6.4z',
    heart: 'M12 20.4C6.6 16.7 2.6 13 2.6 8.9a4.7 4.7 0 0 1 4.7-4.7c1.9 0 3.6 1 4.7 2.7 1.1-1.7 2.8-2.7 4.7-2.7a4.7 4.7 0 0 1 4.7 4.7c0 4.1-4 7.8-9.4 11.5z',
  };
  const CTRL = {
    shuffle: '[data-testid="control-button-shuffle"]',
    repeat: '[data-testid="control-button-repeat"]',
    position: '[data-testid="playback-position"]',
    duration: '[data-testid="playback-duration"]',
    seek: '[data-testid="playback-progressbar"] input[type="range"], [data-testid="progress-bar"] input[type="range"]',
    queue: '[data-testid="control-button-queue"], button[aria-label="Queue"]',
    devices: '[data-testid="control-button-connect"], [data-testid="devices-button"], button[aria-label="Connect to a device"]',
    lyrics: '[data-testid="lyrics-button"], button[aria-label="Lyrics"]',
  };

  function svgIcon(name) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', ICON[name]);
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

  /** What Spotify's own bar shows right now. */
  function readPlayer() {
    const bar = playerBar();
    const play = document.querySelector(SEL.playPause);
    const ms = navigator.mediaSession;
    const meta = ms && ms.metadata;
    let title = meta && meta.title ? String(meta.title) : '';
    let artist = meta && meta.artist ? String(meta.artist) : '';
    let art = '';
    if (meta && Array.isArray(meta.artwork) && meta.artwork.length) art = String(meta.artwork[meta.artwork.length - 1].src || '');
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
      art: /^https:\/\//.test(art) ? art : '',
      playing: /pause/i.test(label) || (!label && ms && ms.playbackState === 'playing'),
      pos,
      dur,
      shuffle: sh ? { on: sh.getAttribute('aria-checked') === 'true', label: sh.getAttribute('aria-label') || 'Shuffle', disabled: !!sh.disabled } : null,
      repeat: rp ? { on: ['true', 'mixed'].includes(rp.getAttribute('aria-checked')), one: rp.getAttribute('aria-checked') === 'mixed' || /disable/i.test(rp.getAttribute('aria-label') || ''), label: rp.getAttribute('aria-label') || 'Repeat', disabled: !!rp.disabled } : null,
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

  function openTrackPage() {
    const link = document.querySelector(SEL.nowPlayingLink) ||
      [...((nowPlayingTrackArea() || playerBar() || document.createElement('div')).querySelectorAll('a[href]'))].find((a) => /\/(track|album|episode)\//.test(a.getAttribute('href')));
    if (link) {
      setSheetOpen(false);
      link.click();
    }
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
    parts.miniPlay = makeButton('hl-pbtn-play', 'Play', 'play', () => clickControl(SEL.playPause));
    parts.miniNext = makeButton('', 'Next', 'next', () => clickControl(SEL.next));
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
    const headText = document.createElement('span');
    headText.textContent = 'Now playing';
    head.append(close, headText);
    parts.sheetArt = document.createElement('img');
    parts.sheetArt.className = 'hl-art hl-sheet-art';
    parts.sheetArt.alt = '';
    const info = document.createElement('div');
    info.className = 'hl-sheet-info';
    const infoText = document.createElement('button');
    infoText.type = 'button';
    infoText.className = 'hl-sheet-text';
    infoText.setAttribute('aria-label', 'Go to album');
    parts.sheetTitle = document.createElement('span');
    parts.sheetTitle.className = 'hl-title';
    parts.sheetArtist = document.createElement('span');
    parts.sheetArtist.className = 'hl-artist';
    infoText.append(parts.sheetTitle, parts.sheetArtist);
    infoText.addEventListener('click', openTrackPage);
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
    parts.shuffle = makeButton('hl-pbtn-toggle', 'Shuffle', 'shuffle', () => clickControl(CTRL.shuffle));
    parts.prev = makeButton('', 'Previous', 'previous', () => clickControl(SEL.previous));
    parts.play = makeButton('hl-pbtn-play hl-pbtn-big', 'Play', 'play', () => clickControl(SEL.playPause));
    parts.next = makeButton('', 'Next', 'next', () => clickControl(SEL.next));
    parts.repeat = makeButton('hl-pbtn-toggle', 'Repeat', 'repeat', () => clickControl(CTRL.repeat));
    ctrls.append(parts.shuffle, parts.prev, parts.play, parts.next, parts.repeat);
    const extras = document.createElement('div');
    extras.className = 'hl-sheet-extras';
    parts.devices = makeButton('hl-pbtn-small', 'Devices', 'devices', () => openSpotifyPanel(CTRL.devices));
    parts.lyrics = makeButton('hl-pbtn-small', 'Lyrics', 'lyrics', () => {
      setSheetOpen(false);
      clickControl(CTRL.lyrics);
    });
    parts.queue = makeButton('hl-pbtn-small', 'Queue', 'queue', () => openSpotifyPanel(CTRL.queue));
    extras.append(parts.devices, parts.lyrics, parts.queue);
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
    document.documentElement.classList.toggle('hl-sheet-open', open);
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
    if (root.classList.contains('hl-mini-on') !== on) root.classList.toggle('hl-mini-on', on);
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
    setText(p.sheetArtist, st.artist);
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
      btn.hidden = !t;
      if (!t) continue;
      setAttr(btn, 'aria-pressed', t.on ? 'true' : 'false');
      setAttr(btn, 'aria-label', t.label);
      btn.disabled = t.disabled;
      btn.classList.toggle('hl-pbtn-one', !!t.one);
    }
    p.devices.hidden = !document.querySelector(CTRL.devices);
    p.lyrics.hidden = !document.querySelector(CTRL.lyrics);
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

  // A tab bar at the bottom (Home, Search, Library, Heartline) instead of Spotify's sidebar.
  // Home and Library are Heartline's own screens over the page, built from your own library
  // through Spotify's Web API with the page's token: no recommendations, nothing promoted.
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
    const m = /^spotify:(playlist|album|artist|show|episode|track|audiobook):([A-Za-z0-9]+)$/.exec(String(uri || ''));
    if (m) return `/${m[1]}/${m[2]}`;
    if (/^spotify:user:[^:]+:collection$/.test(String(uri || ''))) return '/collection/tracks';
    return null;
  }

  function pickImage(images) {
    if (!Array.isArray(images) || !images.length) return '';
    const sized = images.filter((i) => i && i.url).sort((a, b) => (a.width || 9999) - (b.width || 9999));
    const img = sized.find((i) => (i.width || 9999) >= 120) || sized[sized.length - 1];
    const url = img ? String(img.url) : '';
    return /^https:\/\//.test(url) ? url : '';
  }

  const names = (list) => (Array.isArray(list) ? list.map((a) => a && a.name).filter(Boolean).join(', ') : '');

  async function apiJson(pathOrUrl) {
    const url = pathOrUrl.startsWith('https://api.spotify.com/') ? pathOrUrl : `https://api.spotify.com/v1${pathOrUrl}`;
    const res = await webApi(url);
    return res.status === 204 ? null : res.json();
  }

  const LIKED = { path: '/collection/tracks', title: 'Liked Songs', sub: 'Your hearts', liked: true };
  const data = { home: null, homeAt: 0, homeError: null, homeErrorAt: 0, lib: {}, libAt: {}, libError: {}, libErrorAt: {}, loading: new Set() };
  const STALE_MS = 5 * 60 * 1000;

  function entryOf(type, item) {
    if (!item || !item.uri) return null;
    if (type === 'playlist') return { uri: item.uri, title: item.name || '', sub: `Playlist${item.owner && item.owner.display_name ? ` · ${item.owner.display_name}` : ''}`, img: pickImage(item.images) };
    if (type === 'album') return { uri: item.uri, title: item.name || '', sub: `Album · ${names(item.artists)}`, img: pickImage(item.images) };
    if (type === 'artist') return { uri: item.uri, title: item.name || '', sub: 'Artist', img: pickImage(item.images), round: true };
    if (type === 'show') return { uri: item.uri, title: item.name || '', sub: `Podcast${item.publisher ? ` · ${item.publisher}` : ''}`, img: pickImage(item.images) };
    return null;
  }

  async function loadPlaylists(max = 200) {
    const out = [];
    let next = '/me/playlists?limit=50';
    while (next && out.length < max) {
      const json = await apiJson(next);
      for (const it of (json && json.items) || []) {
        const e = entryOf('playlist', it);
        if (e) out.push(e);
      }
      next = json && json.next;
    }
    return out;
  }

  async function loadLibrary(kind) {
    if (kind === 'playlists') return loadPlaylists();
    if (kind === 'albums') {
      const json = await apiJson('/me/albums?limit=50');
      return ((json && json.items) || []).map((it) => entryOf('album', it.album)).filter(Boolean);
    }
    if (kind === 'artists') {
      const json = await apiJson('/me/following?type=artist&limit=50');
      return ((json && json.artists && json.artists.items) || []).map((a) => entryOf('artist', a)).filter(Boolean);
    }
    if (kind === 'podcasts') {
      const json = await apiJson('/me/shows?limit=50');
      return ((json && json.items) || []).map((it) => entryOf('show', it.show)).filter(Boolean);
    }
    return [];
  }

  /** What you played lately, one tile per album / playlist / artist, newest first. */
  async function loadRecents(playlists) {
    const json = await apiJson('/me/player/recently-played?limit=50');
    const seen = new Set();
    const out = [];
    for (const it of (json && json.items) || []) {
      const t = it && it.track;
      if (!t) continue;
      const uri = it.context && it.context.uri ? it.context.uri : t.album && t.album.uri;
      if (!uri || seen.has(uri) || /:collection$/.test(uri)) continue; // Liked Songs has its own tile
      seen.add(uri);
      const e = t.album && t.album.uri === uri ? entryOf('album', t.album) : playlists.find((p) => p.uri === uri) || { uri, title: '', sub: '', img: '' };
      out.push({ ...e });
      if (out.length >= 16) break;
    }
    // Names for what isn't in your library (artist pages, playlists you didn't save): a few lookups.
    for (const e of out.filter((x) => !x.title).slice(0, 8)) {
      const [, type, id] = e.uri.split(':');
      try {
        if (type === 'playlist') Object.assign(e, entryOf('playlist', { ...(await apiJson(`/playlists/${id}?fields=name,images,owner(display_name),uri`)), uri: e.uri }));
        else if (type === 'artist') Object.assign(e, entryOf('artist', await apiJson(`/artists/${id}`)));
        else if (type === 'show') Object.assign(e, entryOf('show', await apiJson(`/shows/${id}`)));
      } catch (err) {
        note('home lookup', err);
      }
    }
    return out.filter((e) => e.title);
  }

  async function ensureHome(force = false) {
    if (data.loading.has('home') || (!force && data.home && Date.now() - data.homeAt < STALE_MS)) return;
    if (!force && data.homeError && Date.now() - data.homeErrorAt < RETRY_MS) return; // no request storm on errors
    if (!auth.headers.authorization) return;
    data.loading.add('home');
    try {
      const playlists = await loadPlaylists(100);
      data.lib.playlists = playlists;
      data.libAt.playlists = Date.now();
      let recents = [];
      try {
        recents = await loadRecents(playlists);
      } catch (err) {
        note('recently played', err); // Home still shows your playlists
      }
      data.home = { recents, playlists };
      data.homeAt = Date.now();
      data.homeError = null;
    } catch (err) {
      data.homeError = String(err && err.message ? err.message : err);
      data.homeErrorAt = Date.now();
      note('home', err);
    } finally {
      data.loading.delete('home');
      renderScreens();
    }
  }

  async function ensureLibrary(kind, force = false) {
    if (data.loading.has(kind) || (!force && data.lib[kind] && Date.now() - (data.libAt[kind] || 0) < STALE_MS)) return;
    if (!force && data.libError[kind] && Date.now() - (data.libErrorAt[kind] || 0) < RETRY_MS) return;
    if (!auth.headers.authorization) return;
    data.loading.add(kind);
    try {
      data.lib[kind] = await loadLibrary(kind);
      data.libAt[kind] = Date.now();
      data.libError[kind] = null;
    } catch (err) {
      data.libError[kind] = String(err && err.message ? err.message : err);
      data.libErrorAt[kind] = Date.now();
      note('library', err);
    } finally {
      data.loading.delete(kind);
      renderScreens();
    }
  }

  let screens = null; // { tabs, home, library, sidePanel }
  let libraryKind = 'playlists';
  let libraryShown = false;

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
    if (actionText) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'hl-btn';
      b.textContent = actionText;
      b.addEventListener('click', action);
      box.append(b);
    }
    return box;
  }

  function renderHome(el) {
    const key = `${data.homeAt}|${data.homeError}|${data.loading.has('home')}|${el.clientHeight}`;
    if (el.dataset.key === key) return;
    el.dataset.key = key;
    el.textContent = '';
    if (!data.home) {
      if (data.homeError) {
        el.append(messageBox(`Couldn't load your music (${data.homeError.slice(0, 60)}).`, 'Show Spotify\'s Home', () => updateSettings({ heartlineHome: false })));
      } else {
        el.append(sectionHead('Jump back in'));
        const grid = document.createElement('div');
        grid.className = 'hl-grid';
        for (let i = 0; i < 8; i++) {
          const ph = document.createElement('div');
          ph.className = 'hl-tile hl-tile-placeholder';
          grid.append(ph);
        }
        el.append(grid);
      }
      return;
    }
    // Fit the screen, no scrolling: rows of two 56 px tiles, 8 px apart, under two headers.
    const rowsFit = Math.max(4, Math.floor((el.clientHeight - 2 * 48 - 24) / 64) || 8);
    const playlists = data.home.playlists.filter((p) => !data.home.recents.slice(0, rowsFit * 2).some((r) => r.uri === p.uri));
    const recentRows = playlists.length ? Math.max(2, Math.ceil(rowsFit * 0.6)) : rowsFit;
    const recent = [LIKED, ...data.home.recents].slice(0, recentRows * 2);
    el.append(sectionHead('Jump back in'));
    const g1 = document.createElement('div');
    g1.className = 'hl-grid';
    recent.forEach((e) => g1.append(tileFor(e, 'hl-tile')));
    el.append(g1);
    const listRows = rowsFit - Math.ceil(recent.length / 2);
    if (listRows > 0 && playlists.length) {
      el.append(sectionHead('Your playlists'));
      const g2 = document.createElement('div');
      g2.className = 'hl-grid';
      playlists.slice(0, listRows * 2).forEach((e) => g2.append(tileFor(e, 'hl-tile')));
      el.append(g2);
    }
  }

  const LIBRARY_KINDS = [['playlists', 'Playlists'], ['albums', 'Albums'], ['artists', 'Artists'], ['podcasts', 'Podcasts']];

  function renderLibrary(el) {
    const kind = libraryKind;
    const key = `${kind}|${data.libAt[kind]}|${data.libError[kind]}|${data.loading.has(kind)}`;
    if (el.dataset.key === key) return;
    el.dataset.key = key;
    el.textContent = '';
    const head = document.createElement('div');
    head.className = 'hl-lib-head';
    const title = document.createElement('h1');
    title.textContent = 'Your Library';
    head.append(title);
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
        ensureLibrary(k);
        renderScreens();
      });
      chips.append(c);
    }
    head.append(chips);
    el.append(head);
    const list = document.createElement('div');
    list.className = 'hl-list';
    if (kind === 'playlists') list.append(tileFor(LIKED, 'hl-row-item'));
    const items = data.lib[kind];
    if (items) {
      items.forEach((e) => list.append(tileFor(e, 'hl-row-item')));
      if (!items.length && kind !== 'playlists') list.append(messageBox(`No ${kind} saved yet.`));
    } else if (data.libError[kind]) {
      list.append(messageBox(`Couldn't load your ${kind} (${data.libError[kind].slice(0, 60)}).`, 'Try again', () => ensureLibrary(kind, true)));
    } else {
      for (let i = 0; i < 6; i++) {
        const ph = document.createElement('div');
        ph.className = 'hl-row-item hl-tile-placeholder';
        list.append(ph);
      }
    }
    el.append(list);
  }

  function buildScreens() {
    const tabs = document.createElement('nav');
    tabs.id = 'hl-tabs';
    tabs.setAttribute('aria-label', 'Heartline');
    const tab = (id, label, icon, onClick) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'hl-tab';
      b.dataset.tab = id;
      b.append(svgIcon(icon));
      const span = document.createElement('span');
      span.textContent = label;
      b.append(span);
      b.addEventListener('click', (e) => {
        e.preventDefault();
        onClick();
      });
      tabs.append(b);
    };
    tab('home', 'Home', 'home', () => {
      setLibraryShown(false);
      if (location.pathname !== '/') navigate('/');
      else ensureHome(true);
    });
    tab('search', 'Search', 'search', () => {
      setLibraryShown(false);
      if (!location.pathname.startsWith('/search')) navigate('/search');
      setTimeout(() => {
        const input = document.querySelector('#global-nav-bar input, [data-testid="search-input"]');
        if (input) input.focus();
      }, 250);
    });
    tab('library', 'Library', 'library', () => setLibraryShown(!libraryShown));
    tab('heartline', 'Heartline', 'heart', () => openPanel());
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
    const sideClose = makeButton('', 'Close', 'close', () => setSidePanel(false));
    sideBar.append(sideClose);
    return { tabs, home, library, sideBar };
  }

  function setLibraryShown(shown) {
    if (libraryShown === shown) return;
    libraryShown = shown;
    if (shown) ensureLibrary(libraryKind);
    renderScreens();
  }

  function homeWanted() {
    // Signed out, Spotify's page still has an anonymous token; there's no library to show.
    return PHONE() && settings.heartlineHome && location.pathname === '/' && !!auth.headers.authorization &&
      !document.querySelector('[data-testid="login-button"]');
  }

  function renderScreens() {
    const root = document.documentElement;
    const on = PHONE() && !!document.getElementById('main-view') && !!document.body;
    if (root.classList.contains('hl-tabs') !== on) root.classList.toggle('hl-tabs', on);
    if (!on) return;
    if (!screens) screens = buildScreens();
    for (const el of [screens.tabs, screens.home, screens.library, screens.sideBar]) if (!el.isConnected) document.body.append(el);
    const showHome = homeWanted() && !libraryShown;
    screens.home.hidden = !showHome;
    screens.library.hidden = !libraryShown;
    if (showHome) {
      ensureHome();
      renderHome(screens.home);
    }
    if (libraryShown) renderLibrary(screens.library);
    const active = libraryShown ? 'library' : location.pathname === '/' ? 'home' : location.pathname.startsWith('/search') ? 'search' : '';
    for (const b of screens.tabs.querySelectorAll('.hl-tab')) setAttr(b, 'aria-current', b.dataset.tab === active ? 'page' : null);
  }

  // Queue and devices open in Spotify's right-hand panel; on a phone it's shown full screen.
  function setSidePanel(open) {
    const root = document.documentElement;
    document.querySelectorAll('[data-hl-side-active]').forEach((el) => {
      if (!open) el.removeAttribute('data-hl-side-active');
    });
    if (!open) {
      root.classList.remove('hl-side-open');
      return;
    }
    const sides = [...document.querySelectorAll('[data-hl-shell] > [data-hl-slot="side"]')];
    const panel = sides.sort((a, b) => textOf(b).length - textOf(a).length)[0];
    if (!panel || !textOf(panel)) return false;
    panel.setAttribute('data-hl-side-active', '');
    root.classList.add('hl-side-open');
    return true;
  }

  function openSpotifyPanel(selector) {
    if (!clickControl(selector)) return;
    setSheetOpen(false);
    // Spotify fills its panel after the click; a popover (devices, sometimes) needs nothing from us.
    setTimeout(() => setSidePanel(true), 350);
  }

  /** Spotify can rewrite <html>'s classes; put ours back. */
  function ensureRootClasses() {
    const root = document.documentElement;
    if (!root) return;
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
      head.appendChild(meta);
    }
    meta.content = 'width=device-width, initial-scale=1';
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
    return {
      title: meta ? String(meta.title || '') : '',
      artist: meta ? String(meta.artist || '') : '',
      album: meta ? String(meta.album || '') : '',
      artwork: typeof art === 'string' && art.startsWith('https://') ? art : '',
      playing: ms ? ms.playbackState === 'playing' : false,
      uri: uri || '',
      liked: uri && saved.has(uri) ? saved.get(uri) : null,
    };
  }

  function postState() {
    const state = readState();
    const json = JSON.stringify(state);
    if (json === lastStateJson) return;
    lastStateJson = json;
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
    switch (command) {
      case 'playpause':
        return clickControl(SEL.playPause);
      case 'next':
        return clickControl(SEL.next);
      case 'previous':
        return clickControl(SEL.previous);
      case 'like': {
        const uri = currentTrackUri();
        if (!uri) return false;
        if (!saved.has(uri)) await lookup([uri]);
        return saved.has(uri) ? toggle(uri) : false;
      }
      case 'open-settings':
        openPanel();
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
  });

  // ------------------------------------------------------------------- start

  // Changes inside Heartline's own UI (the phone player ticking, the panel) need no rescan.
  const OWN_UI = '#hl-mini, #hl-sheet, .hl-panel, #hl-tabs, #hl-home, #hl-library, #hl-side-bar';
  const observer = new MutationObserver((records) => {
    if (records.every((r) => {
      const el = r.target.nodeType === 1 ? r.target : r.target.parentElement;
      return el && el.closest(OWN_UI);
    })) return;
    scheduleScan();
    scheduleState();
  });

  function start() {
    applySettings();
    if (ANDROID && !document.head) document.addEventListener('DOMContentLoaded', applyViewport, { once: true });
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['aria-label', 'href'],
    });
    scheduleScan();
    if (IN_APP) setInterval(postState, 1000);
    if (ANDROID) window.addEventListener('resize', scheduleScan);
    if (ANDROID) setInterval(() => {
      if (document.documentElement.classList.contains('hl-mini-on')) renderPlayer();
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
    }),
    configurable: false,
    enumerable: false,
    writable: false,
  });
})();
