// Runs first in the page's main world: tells heartline.js it's inside the Android app.
window.__HEARTLINE_APP__ = true;
window.__HEARTLINE_PLATFORM__ = 'android';

// GeckoView's desktop mode changes the user agent only. Spotify's player can still see an
// Android touch phone (platform, touch points) and refuse to play or push its app. Make the
// rest of the browser match the desktop user agent. Touch input keeps working: these only
// change what feature checks report.
(() => {
  const pin = (proto, prop, value) => {
    try {
      Object.defineProperty(proto, prop, { get: () => value, configurable: true, enumerable: true });
    } catch (err) {
      console.warn('[Heartline] Could not set', prop, err);
    }
  };
  pin(Navigator.prototype, 'platform', 'Linux x86_64');
  pin(Navigator.prototype, 'oscpu', 'Linux x86_64');
  pin(Navigator.prototype, 'maxTouchPoints', 0);
  for (const proto of [Window.prototype, Document.prototype, HTMLElement.prototype]) {
    for (const prop of ['ontouchstart', 'ontouchend', 'ontouchmove', 'ontouchcancel']) {
      if (prop in proto) {
        try {
          delete proto[prop];
        } catch (err) {
          console.warn('[Heartline] Could not remove', prop, err);
        }
      }
    }
  }
})();

// One check per page load: can this engine hand Spotify a Widevine key system?
// The answer goes to the app's log ("Heartline diag"), which the emulator test reads.
(() => {
  if (window.top !== window || !navigator.requestMediaKeySystemAccess) return;
  const report = (result) =>
    window.postMessage({ source: 'heartline-page', type: 'diag', diag: result }, window.location.origin);
  const config = [{
    initDataTypes: ['cenc'],
    audioCapabilities: [{ contentType: 'audio/mp4; codecs="mp4a.40.2"' }],
  }];
  navigator.requestMediaKeySystemAccess('com.widevine.alpha', config).then(
    (access) => report({ widevine: true, keySystem: access.keySystem }),
    (err) => report({ widevine: false, error: String((err && err.name) || err).slice(0, 120) }),
  );
})();

// CI's emulator test opens the app at /?hl-selftest=1; nothing else uses this.
const SELFTEST = /[?&]hl-selftest=1\b/.test(location.search);

// Debug layout report, once, after the page settles: is our CSS in, is the restyle on, and
// what does Spotify's live markup look like. Used to keep the restyle and phone layout
// matched to the real site (desktop/docs/SELECTORS.md). Logged as "Heartline diag".
function layoutReport() {
  if (window.top !== window || !document.body) return;
  const probe = document.createElement('div');
  probe.className = 'hl-native-hidden';
  document.body.appendChild(probe);
  const cssLoaded = getComputedStyle(probe).display === 'none';
  probe.remove();
  const bg = (sel) => {
    const el = document.querySelector(sel);
    return el ? getComputedStyle(el).backgroundColor : null;
  };
  const outline = [];
  const walk = (el, depth) => {
    for (const child of el.children) {
      if (outline.length >= 160 || depth > 7) return;
      const id = child.id ? `#${child.id}` : '';
      const cls = [...child.classList].slice(0, 4).map((c) => c.slice(0, 32)).join('.');
      const tid = child.getAttribute('data-testid');
      outline.push(`${depth}:${child.tagName.toLowerCase()}${id}${cls ? `.${cls}` : ''}${tid ? `[${tid}]` : ''}`);
      walk(child, depth + 1);
    }
  };
  walk(document.body, 0);
  const theme = document.querySelector('[class*="encore-"]');
  window.postMessage({
    source: 'heartline-page',
    type: 'diag',
    diag: {
      layout: {
        cssLoaded,
        userAgent: navigator.userAgent,
        title: document.title,
        bodyText: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 600),
        platform: navigator.platform,
        touchPoints: navigator.maxTouchPoints,
        phoneClass: document.documentElement.classList.contains('hl-phone'),
        slots: [...document.querySelectorAll('[data-hl-shell] > *')].map((c) => `${c.getAttribute('data-hl-slot')}:${c.id || c.tagName.toLowerCase()}`).join(' '),
        restyleClass: document.documentElement.classList.contains('hl-qp'),
        innerWidth: window.innerWidth,
        viewport: (document.querySelector('meta[name=viewport]') || {}).content || null,
        encoreClass: theme ? [...theme.classList].filter((c) => c.startsWith('encore-')).join(' ') : null,
        bodyBg: bg('body'),
        rootBg: bg('.Root__top-container'),
        mainBg: bg('#main-view'),
        navBg: bg('#global-nav-bar'),
        mainWidth: (document.getElementById('main-view') || { offsetWidth: null }).offsetWidth,
        // Phone margins: where the first shelf's header text and first cover start (px).
        shelfInset: (() => {
          const shelf = document.querySelector('[data-hl-shelf]:not([data-hl-hidden])');
          if (!shelf) return null;
          const walker = document.createTreeWalker(shelf, NodeFilter.SHOW_TEXT);
          let head = null;
          for (let n = walker.nextNode(); n && head === null; n = walker.nextNode()) {
            if (!n.nodeValue.trim()) continue;
            const r = document.createRange();
            r.selectNodeContents(n);
            const rect = r.getBoundingClientRect();
            if (rect.width) head = Math.round(rect.left);
          }
          const img = shelf.querySelector('[data-hl-row] > * img');
          const list = shelf.parentElement;
          return { head, cover: img ? Math.round(img.getBoundingClientRect().left) : null,
            listRight: list ? Math.round(list.getBoundingClientRect().right) : null, width: window.innerWidth };
        })(),
        miniOn: document.documentElement.classList.contains('hl-mini-on'),
        navBoxes: (() => {
          const nav = document.getElementById('global-nav-bar');
          if (!nav) return null;
          const box = (el) => {
            const r = el.getBoundingClientRect();
            const cs = getComputedStyle(el);
            return `${el.id || el.tagName.toLowerCase()}:${Math.round(r.top)}+${Math.round(r.height)} h=${cs.height} m=${cs.margin} pos=${cs.position}`;
          };
          const main = document.getElementById('main-view');
          const login = nav.querySelector('[data-testid="login-button"], [data-testid="user-widget-link"], button');
          const shell = nav.parentElement;
          const scs = getComputedStyle(shell);
          const shellInfo = `shell display=${scs.display} rows=${scs.gridTemplateRows} hl=${shell.hasAttribute('data-hl-shell')}`;
          return [box(nav), ...[...nav.children].map(box), login ? box(login) : 'no button', shellInfo, main ? box(main) : 'no main'];
        })(),
        baseVar: theme ? getComputedStyle(theme).getPropertyValue('--background-base').trim() : null,
        outline,
      },
    },
  }, window.location.origin);
  if (SELFTEST) setTimeout(navSelfTest, 3000);
}

// Wait for Spotify's shelves (up to 40 s) so the report sees the real page, not a spinner.
let waited = 0;
(function waitForPage() {
  if (document.querySelector('[data-hl-shelf]') || waited >= 40000) {
    setTimeout(layoutReport, 4000); // let Heartline's phone margins settle first
    return;
  }
  waited += 2000;
  setTimeout(waitForPage, 2000);
})();

// Self-test (CI only): Heartline's tabs move Spotify's page without a reload. Opens a search
// and reports whether Spotify's router followed, and anything wider than the screen.
function navSelfTest() {
  const send = (nav) => window.postMessage({ source: 'heartline-page', type: 'diag', diag: { nav } }, window.location.origin);
  const hl = window.__heartline;
  if (!hl || typeof hl._navigate !== 'function') {
    send({ ok: false, why: 'no navigate' });
    return;
  }
  window.__hlSelftestMarker = true;
  const main = document.getElementById('main-view');
  const before = main ? main.textContent.length : 0;
  hl._navigate('/search/nirvana');
  setTimeout(() => {
    const m = document.getElementById('main-view');
    const changed = !!m && m.textContent.length !== before;
    const wide = [...(m ? m.querySelectorAll('*') : [])]
      .map((el) => ({ el, r: el.getBoundingClientRect() }))
      .filter(({ r }) => r.width > 0 && r.right > window.innerWidth + 2 && r.left < window.innerWidth)
      .sort((a, b) => b.r.right - a.r.right)
      .slice(0, 6)
      .map(({ el, r }) => `${el.tagName.toLowerCase()}${el.getAttribute('data-testid') ? `[${el.getAttribute('data-testid')}]` : ''}${el.hasAttribute('data-hl-row') ? '<row>' : ''}.${[...el.classList].slice(0, 2).join('.')}:${Math.round(r.left)}-${Math.round(r.right)}`);
    send({
      ok: location.pathname === '/search/nirvana' && window.__hlSelftestMarker === true && changed,
      path: location.pathname,
      sameDocument: window.__hlSelftestMarker === true,
      contentChanged: changed,
      rows: document.querySelectorAll('[data-testid="tracklist-row"]').length,
      // Song titles must stay visible in phone-width song lists.
      titlesShown: [...document.querySelectorAll('[data-testid="tracklist-row"] a[href*="/track/"]')].filter((a) => a.getBoundingClientRect().width > 0).length,
      tooWide: wide,
    });
  }, 6000);
}
