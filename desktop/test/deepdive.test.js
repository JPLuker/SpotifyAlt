'use strict';

// DeepDive in Heartline (Android): app/src/main/heartline-android/heartline-deepdive*.js on top
// of heartline.js, against a stand-in Spotify Web API and Last.fm.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const root = path.join(__dirname, '..', '..');
const HEARTLINE = fs.readFileSync(path.join(root, 'extension', 'heartline.js'), 'utf8');
const MATCHING = fs.readFileSync(path.join(root, 'app', 'src', 'main', 'heartline-android', 'heartline-deepdive-matching.js'), 'utf8');
const DEEPDIVE = fs.readFileSync(path.join(root, 'app', 'src', 'main', 'heartline-android', 'heartline-deepdive.js'), 'utf8');
const HOME = fs.readFileSync(path.join(__dirname, 'fixtures', 'phone-home.html'), 'utf8')
  .replace(/<script>[\s\S]*?<\/script>/g, '');

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const windows = [];
test.after(() => windows.forEach((w) => w.close()));

const ARTIST = { id: 'A'.repeat(22), name: 'J. Cole', image: '' };
const id22 = (s) => (s + 'x'.repeat(22)).slice(0, 22);
const track = (name, ms, extra = {}) => ({
  id: id22(name.replace(/[^A-Za-z0-9]/g, '')), name, duration_ms: ms,
  artists: [{ id: ARTIST.id, name: ARTIST.name }],
  album: { name: 'Album', release_date: '2014-12-09', images: [{ url: 'https://i.scdn.co/image/a' }] },
  ...extra,
});

function json(status, body, headers = {}) {
  const res = {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => headers[k.toLowerCase()] ?? null },
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
  res.clone = () => res;
  return res;
}

/**
 * The page, signed in, DeepDive connected. `api(url, init)` answers api.spotify.com and Last.fm;
 * unanswered requests fail the test. Returns calls (with the Authorization sent).
 */
function setup({ api, lastfm = true, url = 'https://open.spotify.com/', html = HOME } = {}) {
  const dom = new JSDOM(html, { url, runScripts: 'outside-only' });
  const w = dom.window;
  windows.push(w);
  w.__HEARTLINE_PLATFORM__ = 'android';
  w.__HEARTLINE_APP__ = true;
  const calls = [];
  w.fetch = async (u, init = {}) => {
    const href = String(u);
    calls.push({ url: href, method: init.method || 'GET', auth: init.headers && init.headers.authorization, body: init.body || null });
    if (href.startsWith('https://api.spotify.com/') || href.startsWith('https://ws.audioscrobbler.com/')) {
      const res = api(href, init);
      if (res) return res;
      // The artist by id (checkArtist): Spotify's own name.
      const a = /\/v1\/artists\/([A-Za-z0-9]{22})$/.exec(href);
      if (a) return json(200, { id: a[1], name: a[1] === ARTIST.id ? 'J. Cole' : 'Opener', images: [] });
      throw new Error(`unanswered: ${init.method || 'GET'} ${href}`);
    }
    return json(200, { data: {} });
  };
  // The app's side of the bridge: DeepDive's state, and tokens on request.
  const toApp = [];
  w.addEventListener('message', (e) => {
    const m = e.data;
    if (!m || m.source !== 'heartline-page' || m.type !== 'deepdive') return;
    toApp.push(m);
    if (m.action === 'token') {
      setTimeout(() => w.dispatchEvent(new w.MessageEvent('message', {
        data: { source: 'heartline-app', type: 'deepdive-token', id: m.id, token: 'dd-token', expiresAt: Date.now() + 3600e3, lastfm: lastfm ? 'f'.repeat(32) : '' },
        source: w,
      })), 0);
    }
  });
  w.eval(HEARTLINE);
  w.eval(MATCHING);
  w.eval(DEEPDIVE);
  const state = (s) => w.dispatchEvent(new w.MessageEvent('message', {
    data: { source: 'heartline-app', type: 'deepdive-state', state: { clientId: true, lastfm, connected: true, user: 'Joseph', status: '', busy: false, ...s } },
    source: w,
  }));
  state({});
  return { w, d: w.document, calls, toApp, state, dd: w.__hlDeepDive };
}

async function until(fn, ms = 15000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out');
    await tick(50);
  }
}

const done = (dd) => until(() => dd.jobs().find((j) => j.status === 'done' || j.status === 'failed'));

function lastfmTop(names) {
  return json(200, { toptracks: { track: names.map((name, i) => ({ name, playcount: String(1000 - i) })), '@attr': { artist: ARTIST.name } } });
}

test('Dip: Last.fm ranks, search makes each playable, an hour, on DeepDive\'s own token', async () => {
  const songs = { 'No Role Modelz': track('No Role Modelz', 25 * 60e3), 'Power Trip': track('Power Trip', 25 * 60e3), 'Work Out': track('Work Out', 25 * 60e3) };
  const { dd, calls } = setup({
    api: (u) => {
      if (u.includes('audioscrobbler')) return lastfmTop(['No Role Modelz', 'Power Trip', 'Power Trip - Remastered', 'Work Out', 'Never Reached']);
      if (u.includes('/v1/search')) {
        const q = new URL(u).searchParams.get('q');
        const hit = Object.keys(songs).find((n) => q.includes(`"${n}"`));
        return json(200, { tracks: { items: hit ? [songs[hit]] : [] } });
      }
      if (u.includes('/v1/me/library/contains')) return json(200, [true, false, false]);
      return null;
    },
  });
  dd.start('dip', { artist: ARTIST });
  const job = await done(dd);
  assert.equal(job.status, 'done', job.error);
  assert.deepEqual([...job.result.tracks.map((t) => t.name)], ['No Role Modelz', 'Power Trip', 'Work Out'], 'most played first; stops at the hour');
  assert.equal(job.result.owned.length, 1);
  const spotify = calls.filter((c) => c.url.startsWith('https://api.spotify.com/'));
  assert.ok(spotify.length >= 4);
  for (const c of spotify) assert.equal(c.auth, 'Bearer dd-token', `${c.url} on DeepDive's token`);
  assert.ok(!calls.some((c) => /search.*Never/.test(c.url)), 'no searches past the hour');
  const lfm = calls.find((c) => c.url.includes('audioscrobbler'));
  assert.match(lfm.url, /api_key=f{32}/);
});

test('Dip without a Last.fm key says so instead of starting', async () => {
  const { dd, calls } = setup({ lastfm: false, api: () => null });
  dd.start('dip', { artist: ARTIST });
  const failed = await done(dd);
  assert.equal(failed.status, 'failed');
  assert.match(failed.error, /Last\.fm key/);
  assert.ok(!calls.some((c) => c.url.includes('/v1/search')), 'no searches');
});

function catalogueApi({ quotaOn = null } = {}) {
  const liked = [
    { track: { ...track('Wet Dreamz', 239e3), external_ids: { isrc: 'USISRC1' } } },
    { track: { id: id22('other'), name: 'Other', duration_ms: 1, artists: [{ id: 'B'.repeat(22), name: 'Someone' }] } },
  ];
  const albums = {
    AL1: { id: 'AL1', name: 'Forest Hills Drive', release_date: '2014', album_type: 'album', artists: [{ id: ARTIST.id }], images: [], tracks: { items: [
      track('Wet Dreamz', 239e3), // liked, same id
      track('Love Yourz', 211e3), // new
    ], next: null } },
    AL2: { id: 'AL2', name: 'Wet Dreamz (Single)', release_date: '2015', album_type: 'single', artists: [{ id: ARTIST.id }], images: [], tracks: { items: [
      { ...track('Wet Dreamz', 239e3), id: id22('WetDreamzSingle') }, // same song, another release
    ], next: null } },
  };
  const seen = [];
  const fn = (u) => {
    if (u.includes('/v1/me/tracks')) return json(200, { items: liked, total: liked.length, next: null });
    if (u.includes(`/v1/artists/${ARTIST.id}/albums`)) return json(200, { items: [{ id: 'AL1', album_group: 'album' }, { id: 'AL2', album_group: 'single' }], next: null });
    const m = /\/v1\/albums\/(AL\d)/.exec(u);
    if (m) {
      seen.push(m[1]);
      if (quotaOn && quotaOn() === m[1]) return json(429, { error: { status: 429, reason: 'QUOTA_EXCEEDED' } }, { 'retry-after': '3600' });
      return json(200, albums[m[1]]);
    }
    if (u.includes(`/v1/tracks/${id22('WetDreamzSingle')}`)) return json(200, { ...track('Wet Dreamz', 239e3), id: id22('WetDreamzSingle'), external_ids: { isrc: 'USISRC1' } });
    return null;
  };
  fn.seen = seen;
  return fn;
}

test('Dive: the whole catalogue against Liked Songs; the same recording on another release counts as yours', async () => {
  const api = catalogueApi();
  const { dd } = setup({ api });
  dd.start('dive', { artist: ARTIST });
  const job = await done(dd);
  assert.equal(job.status, 'done', job.error);
  assert.deepEqual([...job.result.tracks.map((t) => t.name)], ['Love Yourz']);
  assert.equal(job.result.alreadyLiked, 1);
  assert.equal(job.result.dupes.length, 1, 'the single\'s copy, matched by ISRC, kept to like');
  assert.equal(job.result.dupes[0].id, id22('WetDreamzSingle'));
  assert.equal(job.result.dupes[0].same, 'Wet Dreamz');
  assert.equal(job.result.releases, 2);
});

test('Dive stopped by the quota keeps its place: Retry doesn\'t read the first release again', async () => {
  let block = 'AL2';
  const api = catalogueApi({ quotaOn: () => block });
  const { dd, d } = setup({ api });
  dd.start('dive', { artist: ARTIST });
  const failed = await done(dd);
  assert.equal(failed.status, 'failed');
  assert.match(failed.error, /quota/);
  assert.deepEqual([...api.seen], ['AL1', 'AL2']);
  block = null;
  dd.open({ name: 'hub' });
  const retry = [...d.querySelectorAll('#hl-dd button')].find((b) => b.textContent === 'Retry');
  retry.click();
  await until(() => dd.jobs()[0].status === 'done');
  assert.deepEqual([...api.seen], ['AL1', 'AL2', 'AL2'], 'carried on from the checkpoint');
});

test('Multi-Dip: everyone on the bill in order, fitted to the night', async () => {
  const B = { id: 'B'.repeat(22), name: 'Opener', image: '' };
  const make = (artist, name) => ({ ...track(name, 10 * 60e3), id: id22(artist.name + name), artists: [{ id: artist.id, name: artist.name }] });
  const { dd } = setup({
    api: (u) => {
      if (u.includes('audioscrobbler')) {
        const who = new URL(u).searchParams.get('artist');
        return json(200, { toptracks: { track: ['One', 'Two', 'Three', 'Four', 'Five', 'Six'].map((n) => ({ name: `${who} ${n}` })) } });
      }
      if (u.includes('/v1/search')) {
        const q = new URL(u).searchParams.get('q');
        const artist = q.includes('artist:"Opener"') ? B : ARTIST;
        const name = /track:"([^"]+)"/.exec(q)[1];
        return json(200, { tracks: { items: [make(artist, name)] } });
      }
      return null;
    },
  });
  dd.start('multi', { artists: [{ ...B, emphasis: 'less' }, { ...ARTIST, emphasis: 'more' }], totalMs: 60 * 60e3 });
  const job = await done(dd);
  assert.equal(job.status, 'done', job.error);
  const names = job.result.tracks.map((t) => t.name);
  const firstCole = names.findIndex((n) => n.startsWith('J. Cole'));
  assert.ok(firstCole > 0 && names.slice(0, firstCole).every((n) => n.startsWith('Opener')), 'opener first');
  assert.ok(job.result.sets[1].count > job.result.sets[0].count, 'More gets more than Less');
});

test('results: Make playlist (reused by name, only what\'s missing) and Like, then Play opens it', async () => {
  const songs = { 'No Role Modelz': track('No Role Modelz', 31 * 60e3), 'Power Trip': track('Power Trip', 31 * 60e3) };
  const posted = [];
  const { dd, d, w } = setup({
    api: (u, init) => {
      if (u.includes('audioscrobbler')) return lastfmTop(Object.keys(songs));
      if (u.includes('/v1/search')) {
        const q = new URL(u).searchParams.get('q');
        return json(200, { tracks: { items: [songs[Object.keys(songs).find((n) => q.includes(n))]] } });
      }
      if (u.includes('/v1/me/library/contains')) return json(200, [false, false]);
      if (u.endsWith('/v1/me')) return json(200, { id: 'joseph' });
      if (u.includes('/v1/me/playlists')) return json(200, { items: [{ id: 'PL1', name: 'DeepDive · J. Cole dip', owner: { id: 'joseph' } }], next: null });
      if (u.includes('/v1/playlists/PL1/items') && (init.method || 'GET') === 'GET') return json(200, { items: [{ item: { id: songs['No Role Modelz'].id } }], next: null });
      if (u.includes('/v1/playlists/PL1/items')) {
        posted.push(JSON.parse(init.body));
        return json(201, { snapshot_id: 's' });
      }
      if (u.includes('/v1/me/library') && init.method === 'PUT') return json(200, null);
      return null;
    },
  });
  dd.start('dip', { artist: ARTIST });
  const job = await done(dd);
  dd.open({ name: 'result', id: job.id });
  const btn = (t) => [...d.querySelectorAll('#hl-dd button')].find((b) => b.textContent.startsWith(t));
  btn('Make playlist').click();
  await until(() => posted.length);
  assert.deepEqual(posted[0].uris, [`spotify:track:${songs['Power Trip'].id}`], 'only the missing song');
  await until(() => btn('Play the playlist'));
  btn('Like').click();
  await until(() => /Liked 2 songs/.test(d.querySelector('#hl-dd [role="status"]').textContent));
  btn('Play the playlist').click();
  await tick(20);
  assert.equal(w.location.pathname, '/playlist/PL1');
  assert.ok(d.getElementById('hl-dd').hidden, 'the screen closes for the player');
});

test('on an artist page, the DeepDive button offers Dip or Dive for that artist; no row on the page', async () => {
  const html = HOME.replace('<div class="content" id="home-sections">', `<div data-testid="entityTitle"><h1>J. Cole</h1></div>
    <div data-testid="action-bar-row"><button data-testid="play-button" aria-label="Play">▶</button><button>Follow</button></div>
    <div class="content" id="home-sections">`);
  const { d, dd } = setup({ html, url: `https://open.spotify.com/artist/${ARTIST.id}`, api: () => null });
  await tick(50);
  dd._ensureUi();
  assert.ok(!d.querySelector('.hl-dd-artist'), 'nothing added to Spotify\'s artist page');
  const top = d.querySelector('#hl-top .hl-dd-top');
  assert.ok(top, 'DeepDive in the top bar');
  top.click();
  const card = d.querySelector('#hl-dd .hl-dd-artist-card');
  assert.ok(card, 'the artist on screen, at the top');
  assert.match(card.textContent, /J\. Cole/);
  [...card.querySelectorAll('button')].find((b) => b.textContent === 'Dive').click();
  await tick(10);
  const job = dd.jobs()[0];
  assert.equal(job.kind, 'dive');
  assert.equal(job.artist.id, ARTIST.id);
  assert.ok(d.getElementById('hl-dd').hidden, 'closes so the chip shows it running');
});

test('elsewhere the DeepDive button opens DeepDive without an artist card', async () => {
  const { d, dd } = setup({ api: () => null });
  await tick(50);
  dd._ensureUi();
  d.querySelector('#hl-top .hl-dd-top').click();
  assert.ok(!d.getElementById('hl-dd').hidden);
  assert.ok(!d.querySelector('#hl-dd .hl-dd-artist-card'));
});

test('Back closes the DeepDive screen; a running job skips the refresh on return', async () => {
  let release = null;
  const { d, dd, w } = setup({ api: (u) => (u.includes('/v1/me/tracks') ? new Promise((r) => { release = () => r(json(200, { items: [], total: 0, next: null })); }) : null) });
  dd.start('dive', { artist: ARTIST });
  await until(() => release);
  w.__heartline.runCommand('resume:1'); // away 1 ms: this page wasn't refreshed meanwhile
  await tick(20);
  assert.match(w.__heartline.diagnosticText(), /a DeepDive job is running, no refresh/);
  dd.open({ name: 'hub' });
  assert.ok(!d.getElementById('hl-dd').hidden);
  w.__heartline.runCommand('back');
  assert.ok(d.getElementById('hl-dd').hidden, 'Back closed it');
  release();
});

test('the notification\'s "open" shows that result', async () => {
  const { dd, d, w, toApp } = setup({ api: catalogueApi() });
  Object.defineProperty(d, 'visibilityState', { value: 'hidden', configurable: true }); // away from the app
  dd.start('dive', { artist: ARTIST });
  const job = await done(dd);
  assert.equal(job.status, 'done', job.error);
  // postMessage delivers later than the job's status changes: wait for it rather than race it.
  const n = await until(() => toApp.find((m) => m.action === 'notify'), 5000).catch(() => null);
  assert.ok(n, 'asks the app for a notification');
  assert.equal(n.title, 'J. Cole Dive');
  assert.equal(n.text, '1 copy to like, 1 new song');
  assert.equal(n.job, job.id);
  w.__heartline.runCommand(`deepdive-open:${job.id}`);
  assert.ok(!d.getElementById('hl-dd').hidden);
  assert.match(d.querySelector('#hl-dd .hl-dd-title').textContent, /J\. Cole Dive/);
});

test('the artist\'s name comes from Spotify by id, not the page\'s "Listen to J. Cole Songs" (Joseph, 0.5.19)', async () => {
  const html = HOME.replace('<div class="content" id="home-sections">', `<main aria-label="Listen to J. Cole Songs | Spotify"><section data-testid="artist-page"><h1>Listen to J. Cole Songs</h1>
    <div data-testid="action-bar-row"><button>Follow</button></div></section></main>
    <div class="content" id="home-sections">`);
  const urls = [];
  const { d, dd } = setup({
    html,
    url: `https://open.spotify.com/artist/${ARTIST.id}`,
    api: (u) => {
      if (u.includes('audioscrobbler')) {
        urls.push(u);
        return lastfmTop(['No Role Modelz']);
      }
      if (u.includes('/v1/search')) return json(200, { tracks: { items: [track('No Role Modelz', 61 * 60e3)] } });
      if (u.includes('/v1/me/library/contains')) return json(200, [false]);
      return null;
    },
  });
  await tick(50);
  dd._ensureUi();
  d.querySelector('#hl-top .hl-dd-top').click();
  [...d.querySelectorAll('#hl-dd .hl-dd-artist-card button')].find((b) => b.textContent === 'Dip').click();
  assert.equal(dd.jobs()[0].artist.name, 'J. Cole', 'the page\'s label cleaned up');
  const job = await done(dd);
  assert.equal(job.status, 'done', job.error);
  assert.equal(job.artist.name, 'J. Cole');
  assert.ok(job.artist.checked, 'checked by id');
  assert.equal(new URL(urls[0]).searchParams.get('artist'), 'J. Cole');
});

test('the DeepDive screen sits above Heartline\'s Home and Library (on Home it was covered)', () => {
  const css = fs.readFileSync(path.join(root, 'extension', 'heartline.css'), 'utf8');
  const z = (re) => Number((css.match(re) || [])[1]);
  const screens = z(/html\.hl-screens \.hl-screen:not\(\[hidden\]\) \{[^}]*z-index: (\d+)/);
  const dd = z(/html\.hl-screens #hl-dd\.hl-screen:not\(\[hidden\]\) \{[^}]*z-index: (\d+)/);
  assert.ok(screens > 0 && dd > screens, `DeepDive ${dd} over Home and Library ${screens}`);
  const mini = z(/html\.hl-mini-on #hl-mini \{[^}]*z-index: (\d+)/) || 40;
  assert.ok(dd < mini, 'still under the mini player');
});

test('the artist card\'s photo: from the page\'s background image, else from Spotify by id; the initial until then', async () => {
  const page = (header) => HOME.replace('<div class="content" id="home-sections">', `<section data-testid="artist-page">${header}<h1>J. Cole</h1>
    <div data-testid="action-bar-row"><button>Follow</button></div></section><div class="content" id="home-sections">`);
  // Spotify paints the photo as a CSS background.
  const a = setup({ html: page('<div data-testid="background-image" style="background-image: url(&quot;https://i.scdn.co/image/hero&quot;)"></div>'), url: `https://open.spotify.com/artist/${ARTIST.id}`, api: () => null });
  await tick(50);
  a.dd._ensureUi();
  a.d.querySelector('#hl-top .hl-dd-top').click();
  const imgA = a.d.querySelector('.hl-dd-artist-card .hl-dd-avatar-img');
  assert.equal(imgA.getAttribute('src'), 'https://i.scdn.co/image/hero');
  assert.equal(a.d.querySelector('.hl-dd-artist-card .hl-dd-avatar-initial').textContent, 'J');

  // Nothing on the page: Spotify's photo by id.
  const b = setup({
    html: page(''),
    url: `https://open.spotify.com/artist/${ARTIST.id}`,
    api: (u) => (u.endsWith(`/v1/artists/${ARTIST.id}`) ? json(200, { id: ARTIST.id, name: 'J. Cole', images: [{ url: 'https://i.scdn.co/image/big' }, { url: 'https://i.scdn.co/image/mid' }] }) : null),
  });
  await tick(50);
  b.dd._ensureUi();
  b.d.querySelector('#hl-top .hl-dd-top').click();
  await until(() => b.d.querySelector('.hl-dd-artist-card .hl-dd-avatar-img').getAttribute('src'));
  assert.equal(b.d.querySelector('.hl-dd-artist-card .hl-dd-avatar-img').getAttribute('src'), 'https://i.scdn.co/image/mid');
  assert.equal(b.calls.filter((c) => c.url.endsWith(`/v1/artists/${ARTIST.id}`))[0].auth, 'Bearer dd-token', 'on DeepDive\'s token');
});

test('Dive results: Like is for copies of songs you have; new songs go to a playlist (as in DeepDive)', async () => {
  const api = catalogueApi();
  const puts = [];
  const posts = [];
  const { dd, d } = setup({
    api: (u, init) => {
      if (u.includes('/v1/me/library') && init.method === 'PUT') {
        puts.push(new URL(u).searchParams.get('uris'));
        return json(200, null);
      }
      if (u.endsWith('/v1/me')) return json(200, { id: 'joseph' });
      if (u.includes('/v1/me/playlists') && (init.method || 'GET') === 'GET') return json(200, { items: [], next: null });
      if (u.includes('/v1/me/playlists')) return json(201, { id: 'NEWPL' });
      if (u.includes('/v1/playlists/NEWPL/items')) {
        posts.push(JSON.parse(init.body).uris);
        return json(201, {});
      }
      return api(u, init);
    },
  });
  dd.start('dive', { artist: ARTIST });
  const job = await done(dd);
  dd.open({ name: 'result', id: job.id });
  const titles = [...d.querySelectorAll('#hl-dd .hl-dd-section-title')].map((h) => h.textContent);
  assert.deepEqual(titles, ['Already yours, elsewhere', 'New to you']);
  const btn = (re) => [...d.querySelectorAll('#hl-dd button')].find((b) => re.test(b.textContent));
  assert.ok(btn(/^Like 1 copy$/), 'Like counts the copies');
  assert.ok(!btn(/^Like \d+$/), 'no Like for new songs');
  btn(/^Like 1 copy$/).click();
  await until(() => puts.length);
  assert.deepEqual(puts, [`spotify:track:${id22('WetDreamzSingle')}`], 'only the copy');
  await until(() => btn(/^All liked$/));
  btn(/^Make a playlist of 1 song$/).click();
  await until(() => posts.length);
  assert.deepEqual(posts[0], [`spotify:track:${id22('LoveYourz')}`], 'the playlist is the new songs');
});
