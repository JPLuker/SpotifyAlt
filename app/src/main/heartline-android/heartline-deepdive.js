/*
 * DeepDive in Heartline (Android): Dip, Dive and Multi-Dip, in the background, in Heartline's
 * own look (Joseph, 2026-11-30: "start dives, dips, etc all within heartline if the user sets
 * it up", "this can look like heartline", "I would want it in the background").
 *
 * - Every request goes out on the user's own Spotify app: a short-lived token from the Android
 *   app (heartline.js `_deepdive.access`), never the web player's sign-in. So a dive can't slow
 *   down the player or the hearts.
 * - The logic follows DeepDive (github.com/JPLuker/DeepDive, build 2.9.58): Last.fm top tracks
 *   made playable by search for Dips, a paced catalogue read checked against Liked Songs for
 *   Dives, buildShow for Multi-Dips. Matching is DeepDive's own (heartline-deepdive-matching.js).
 * - One job at a time, queued; progress is saved so a page refresh carries on; a chip under the
 *   mini player shows it; a notification says when it's done if you're away.
 */
(() => {
  'use strict';
  if (window.__hlDeepDive) return;
  const HL = window.__heartline && window.__heartline._deepdive;
  const M = window.__hlDeepDiveMatching;
  if (!HL || !M) return;

  const API = 'https://api.spotify.com/v1/';
  const LASTFM = 'https://ws.audioscrobbler.com/2.0/';
  const HOUR = 60 * 60 * 1000;
  const DAY = 24 * HOUR;
  const DIP_SEARCHES = 30;
  const KEEP_RESULTS_MS = 7 * DAY;
  const SVG_NS = 'http://www.w3.org/2000/svg';
  // DeepDive's own mark (Joseph's artwork, art/deepdive-logo.png), resized only: 43 x 84.
  const DD_LOGO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACsAAABUCAYAAAAbKc7UAAANIUlEQVR42s1be4wd11n/feecuffu3l3v7l17145re53Eado4aRwTQmhKo1ZxW1KESR+AEFIFKm2QKvpAASEqMKUgUCUUVVCV/EEB9RFCmloBAiShaUhVxbRRndRJBcGOH/Gu4727Xt/n3Dnn+/hj5t47d+7c1+46ZKSjuXPnzMw33/kev/P7zgD/35s2gAgB0IO6EgBgx3Vfwb4D18CKAym6cpIJQKLg10pYPn0Wp55/HsAzAI5DKeCzn1U4ckTCjj2Epbs/+RL99l9cL2vp70cpV1OvO/Y7L9EJB6BaAy68DDz/hJNjR5/Bie/cD+ARKA2w01Gvjs0AABgVlMFUdQylVe8h6H5ux0FiT10dY8femGDvjcC+GzX97G+9U576u3fKg597GMsnPwGlF9MEVq29RI2HaxQ/lh57Trln87ghGmXWWLVAoJje9xGn/vipD9Db3vcM2B2AMi45zirSbPgO/Do2ofDxZACGwrLVmN1l6XeOXk0H73kMbG+G0i6m0PaP11XQtKYMUHYG4jn61Dfm6YZD3wS7eYhIU07VsiN+AzTSQJ01lOfoY1/Zi9k9fwmlBX8g6BCWogvi+35tI326/ndRY4BIAWWraccOpw4f+QCE34/PGQZgOjSbFLhfG9jH9e4z6FoiDawB9PZfBa694z6wI4hw22bdkE7mYnvX4xzHTCutj+txTeuYgMAqZJSogx+6HcB+GI9Nl3P1iovxY4yYIdaV7BShAUfX32VgMu+CDV4wXQ6mEg+WHtmBnQCaQelZtStJtIdQgfQQKZ0AH8DWa4H5t96MV38IE3cwSWiWJHpOmuZymkBh0I6fpsRgJOUGa4g/eEAIBGEQZTzQ7N5d0hIWMYeg/mkWEECT8KN/XpTiqVMgDYgbQlFhP9p67S5112fmYYVABBqEsgSAN5ZtY4O4GQwaICIGQ8lzD31Xzn3/8Mi2uOvWh/Guz9wDhPcZ2J8BgBqd6XbUNjmnIEIQ0dF+UAv7Tc6poZ/RjBSRCteXwRwAZwEiwR9CQDS4Nfs5uz7lNM2AEGYQGcoMNhiqEgL0w+lA5EcdeFbi2aN3iO0QdgMb9RNWQkDWci7XFtx0pVvqFwliwvL6ZzYdCSgl9lF8YpM0g44/h9Ga2mB2Sgo7MBp0Tms6hR2UcvE6C5s0A3JRbFcpKSgt3WzEwdyQZiSdszDTy476psJNcDAZUljq0ixGcLAUW1qPgxGP4Iw9NXsFKY4umx3hxaTDwZqgWL3xhO12sGHtaKMOJusQFr3iLF4nzbp4xIlTOAkH65XBwBgI/CGxVLhOQSnpH0RhmpVEFOJeDuZ6eyglowNvls0KoAjwy3WojEc6oyFRaJRukxkdIgpkw8K2ZrQiAKAuvdyg+uXwriyp8LAlLCExl3cpF7hwQkaViyXyfUAMDUE2trcXH6IuxTTvWV10CCqNBOgWEBStFX3Uiw0A1D1TcBFpluQIOKJwLr0EBD6g1Ggx4h9/yaVgWoIAqr6S08vfr3bKweG50klS9QuJmYKLhhgAlc6UKai5uC0Th1pQl08xlc80QBlKanR6enrP/Px8PgVQ0vT8m/ccBDwIuTbzw6Fg/oqvL37PQiDkmucEEIiqLGpqrBEAidmsgJwABNHFH1g0ahLGXwm1Gr0M1Za0Pv94AGQkCRp1JnOAmSdToI9oLt98AZiEwIIBEhBYhYIFFaWLx4hKSyUhgJgFobBE9eU6/OUAITka3ZcJEKWotOqbxX+tS2aeXPb2qdAJFEBEVC75ZvnpFYaZpcr58NUe+rABYAuFwhZivsspVQZwAYAUCoU3ARCt9ZpDcFc9h0sQOEBAldeqIO1BCqQvveBU9ey4vvCdwO75RYa1BKVBtbqviv9FpLMZAGIAQFXOBeriS9bNvsXo1VfInD+qYaZ9N/fTQvUVpsorNXfVwQm9cor1a09pym3XXrV4lQ/I1te+vd/NzFwUERLgHmJmAE8AUFDqE5roKBPdTiI/JxkKQKTgCN7LX7wk4wuenX/vpC5+V5MtSfZ//7oqE/sNF26YAgAqXxSz/J8aKjvWnjDWznDmx3/aqN/8Jd8sPlaj4FLeLD4SqIWPlck1VPbF3yvVtjwMs/RYDZDtZMvKwB7Ysm3bdmb+FdI6R0SnCdgO4PD03NwDhvmiAL/GQAHMt5HSu6HMIU0KVDpf9s78fU68aabKqSLZy3Mgz1NrP6Dsj+6rNRY+bnnmJ3Pmtccvq9qpbdRoT2yRG88fmxzPHnRjV5eofiZLQA5cE7flYInsGqnKf2c5/+Yq+YvjJEEGINSqVcmNjX2PgIMgyrboCCIlIs+KyBgR3RRLnAQJULH5xtjEbEXVT0+BPMD5PnSoOYAAcVbENWR8wZF/gRSCidLl8nP1ev2gas/SIFDZiOGKHqCyJCoXOgp1nGteVWtFZGlzSAI0Ilotke8kpJFUtuV6QvF7SvgM0hDKgUhLHO4rAOD8fhfMHfartz1pgr2friBYq0p2Z8m/4cvk3/i3xhXuLFZv/7YJFj59GbbSEJAFYI0xvyzAFwW4H8B9AJSInGFr7zXG3C0iF1jkSyJyHESArf4oGN//P7Vb/ikjZmqFs7uWg4VPrUKsH9JJwSU7c8dK/aav1eo/8aj29/1JBbZmBeS3hJWx3SpY+N0svGzezbxnUrzZip077HN+Tx5m1vjXfH4SXnbCFg7lQWpR9KRvxXtuaWnpoib6Opi/4Jz7JoDzAjyyurp6YmlpqQiiB0SprwrwNyLyinDw787y88huywc7f70R7Pmksld9dFbMVB1iS27qtnLj2j8b57lDs8hsHXfTd87w2F4nXsG1NZvd6cnkPk01Fs4tiJv7eWe3Hs6SFRI1Y2TibRNUY0hur3Iz72bO3+SC3L4lAHRx9y+cKBaLi0R0SUQeBvPRJrNAIn+lnDs9nss9AFGPqoY80oRXdue9065w9xbx5g1PvYPFbKFg52/kZfK6CfgNQcAQbw5u+mccXL0WI+aagZ8Z3lTOzrw3J7nr8nDNtCsEJ4A3kXPTby+4mTuVjF2jAQje/2UHQK2srFyGyBNKqZeaxre8vLxYLBYXz507V4P2Hm/UcQIChYAgZmtO9FQGWhs3foPi3ELFTd2hYYUgBrAM6GzWTd4qwkEMG0jE4zMBFuD8LQbIUYvfZwqBjgPEbHc8fShDrk7J6SMz/9AYczmFbSBWk8fXgBIBHjXTuOPwnjovPHEr4M1NwgLEikgIcBDo2Ry8Wa+VFGJIKPTNzJsmEJF1Hb7vAMnsVeJdlQHbLhZhdXX1TC9gs7r04zPRrEC1ALioqDRQyPLkTgsn1MLUEtbAxdvhoGe4pVmSdh2qBd26KjcEsgCPvYWALCAWI0HED35Dd4CmKOCFmi3UefyWcWKK4WYl5ADJXC2S2Ya2Zru4rj5QVW2dDCEKy0gQ8a0fki5KSChkgrwdGjThxRlDhJGfkSlkobdmenNdI846189zEcEB4l2TBTIqpIoSnKtrU4rrIjk2Sh/FhI1uOJFNnds1HV8GMDJ9F0NsEpncIo0hkOgXJQ0qjTdoIvRegtBmVRRjLEsbFfQoMUkamTwq10WbSB/144NTWUReh7AbYRHdCCuE3HpZRNlEzQ5rRpTGz6bZbAxNSnxoNoNMluFWOMX/HIrr6jKtTaiDkQzpGpTiYDQEi5gauo4MKeSRdZiBpGl2VMpzM+pgQwqbTnm6BGd6pUPXKJrdSOi6Ug42lBmoRO1W+qRb2QwHc8PVBlsRKFkObdUUqC9A3JxiDqffi5L22i900SilpU3ABsMkIKJeDtZP2M2s3yYdjPorgrpWeQ6m5zuOFUxzokThflAL+ymYHitD0HshXF88K32MKUq37IrNPOQwfCUB7H6Kh4kGCTEkNSnQ4DXTBAKb7LsPsNrxJKBpOHk1ACfKu/FqcFgxoGHDOUumq4TfhTH7rJLJTX1+N4DdI8dYhEsFaBSHlHoj3QxG8hLFowcDVsMViCNGEQE4OHV2g+VQtc4FKGro1yIiuOAknD1xHKCUdPtG2YQFSilbf8ICjf8ATCLOSuoK/q4w22fKNDDL9QrXnfcXAEbgWAX+PzwL4AUgUCZteUdaaqU+MXyUVEzD/C8OShnx6w/CBU9/AdAMkDHrmhdd2eEHkXFsl3W99vuPAupbgFUAWTMyIF4PFhiQTtvjzwApJmFdqX7krPDJe+NUSOeyE1mnwaHPsqp4Ob7v1NuCyDgI60r9o2vW/vMHAf1qxHRyuw4mMUAcvYf08JbWauUUODcM5u10ouaQGlZkxPEFXW18/Kx13/owYI4BtuP7GtOyWHYMYe5YXJGAaTLAUSgdSiQiS/iZCoUqApFSIlANfhA1+0f/wvLibwL6dFLQWAbTeWKtFGJfLEniq6MYX0DDDn1sOp2ceof15pMI+ElYPnoskH+7H8DXIgyR+okVhRDjwFcNveP62Hr6K/j5WrkqWGswzr3q5PgLQP1pAM+Gj3UUqeSNlJ6Sg6sxzGeB/weCGy8WHc8k6AAAAABJRU5ErkJggg==';
  const ICON_BACK = 'M15.4 5.4 14 4l-8 8 8 8 1.4-1.4L8.8 12z';
  const ICON_HEART = 'M12 20.4C6.6 16.7 2.6 13 2.6 8.9a4.7 4.7 0 0 1 4.7-4.7c1.9 0 3.6 1 4.7 2.7 1.1-1.7 2.8-2.7 4.7-2.7a4.7 4.7 0 0 1 4.7 4.7c0 4.1-4 7.8-9.4 11.5z';
  const ICON_CLOSE = 'M6.4 5 12 10.6 17.6 5 19 6.4 13.4 12l5.6 5.6-1.4 1.4-5.6-5.6L6.4 19 5 17.6l5.6-5.6L5 6.4z';

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many || `${one}s`}`;
  function minutes(ms) {
    const m = Math.round((ms || 0) / 60000);
    if (m < 60) return `${m} min`;
    return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
  }
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }
  function icon(d) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    svg.append(p);
    return svg;
  }
  function button(text, onClick, cls = 'hl-btn') {
    const b = el('button', cls, text);
    b.type = 'button';
    b.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      onClick(e);
    });
    return b;
  }
  const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

  // ------------------------------------------------------------ storage
  // IndexedDB on this page: jobs (with their checkpoints and results), the Last.fm cache its
  // terms ask for (a week), and the Liked Songs list, read at most once a day like DeepDive.
  // No keys or tokens: those stay in the Android app.
  const memoryStore = new Map();
  let dbPromise = null;
  function db() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve) => {
      try {
        if (!window.indexedDB) return resolve(null);
        const req = indexedDB.open('heartline-deepdive', 1);
        req.onupgradeneeded = () => req.result.createObjectStore('kv');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch (err) {
        resolve(null);
      }
    });
    return dbPromise;
  }
  async function kvGet(key) {
    const d = await db();
    if (!d) return memoryStore.get(key);
    return new Promise((resolve) => {
      try {
        const r = d.transaction('kv').objectStore('kv').get(key);
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => resolve(undefined);
      } catch (err) {
        resolve(undefined);
      }
    });
  }
  async function kvSet(key, value) {
    const d = await db();
    if (!d) {
      if (value === undefined) memoryStore.delete(key);
      else memoryStore.set(key, value);
      return;
    }
    await new Promise((resolve) => {
      try {
        const tx = d.transaction('kv', 'readwrite');
        if (value === undefined) tx.objectStore('kv').delete(key);
        else tx.objectStore('kv').put(value, key);
        tx.oncomplete = resolve;
        tx.onerror = resolve;
      } catch (err) {
        resolve();
      }
    });
  }

  // ------------------------------------------------------------ Spotify, on DeepDive's app

  class QuotaError extends Error {
    constructor(seconds) {
      super('quota');
      this.quota = true;
      this.seconds = seconds;
    }
  }
  class Cancelled extends Error {
    constructor() {
      super('cancelled');
      this.cancelled = true;
    }
  }

  let lastCall = 0;
  let runPacing = 0;
  let current = null; // the running job, for cancel checks
  const MIN_GAP_MS = 120;

  async function api(method, path, { params = null, body = null } = {}) {
    let url = /^https:\/\//.test(path) ? path : API + path;
    if (params) url += (url.includes('?') ? '&' : '?') + new URLSearchParams(params).toString();
    if (!url.startsWith(API)) throw new Error('not a Spotify API address');
    for (let attempt = 0; attempt < 6; attempt++) {
      if (current && current.cancel) throw new Cancelled();
      const gap = Math.max(MIN_GAP_MS, runPacing) - (Date.now() - lastCall);
      if (gap > 0) await sleep(gap);
      lastCall = Date.now();
      const { token } = await HL.access();
      if (!token) throw new Error('not-connected');
      let res;
      try {
        res = await fetch(url, {
          method,
          headers: body ? { authorization: `Bearer ${token}`, 'content-type': 'application/json' } : { authorization: `Bearer ${token}` },
          body: body ? JSON.stringify(body) : undefined,
        });
      } catch (err) {
        if (attempt < 3) {
          await sleep(1500 * (attempt + 1));
          continue;
        }
        throw new Error('network');
      }
      if (res.status === 401 && attempt === 0) {
        HL.dropToken();
        continue;
      }
      if (res.status === 429) {
        // QUOTA_EXCEEDED means the app's budget is gone: waiting a few seconds won't help.
        let reason = '';
        try {
          const j = await res.clone().json();
          reason = (j && j.error && j.error.reason) || '';
        } catch (err) { /* no body */ }
        const ra = Number(res.headers && res.headers.get && res.headers.get('retry-after')) || 5;
        if (reason === 'QUOTA_EXCEEDED' || ra > 600) throw new QuotaError(ra);
        runPacing = Math.max(runPacing, 350);
        if (current) progress(current, null, `Spotify asked to slow down: waiting ${ra} s…`);
        await sleep(Math.min(ra, 120) * 1000 + 300);
        continue;
      }
      if (res.status >= 500 && attempt < 3) {
        await sleep(1000 * 2 ** attempt);
        continue;
      }
      if (res.status === 204 || res.status === 202) return null;
      if (!res.ok) {
        const e = new Error(`Spotify said ${res.status}`);
        e.status = res.status;
        throw e;
      }
      try {
        return await res.json();
      } catch (err) {
        return null;
      }
    }
    throw new Error('Spotify kept refusing');
  }

  function pacingForReleaseCount(n) {
    if (n <= 40) return 0;
    if (n <= 120) return 250;
    return 350;
  }

  function normalizeForMatch(v) {
    return String(v || '').toLowerCase().replace(/\(.*?\)|\[.*?\]/g, '').replace(/\s+-\s+.*$/, '').replace(/[^a-z0-9]+/g, ' ').trim();
  }

  function bestImage(images, small) {
    const list = Array.isArray(images) ? images.filter((i) => i && /^https:\/\//.test(i.url)) : [];
    if (!list.length) return '';
    return (small && list.length >= 2 ? list[1] : list[0]).url;
  }

  function compactArtist(a) {
    return a ? { id: a.id, name: String(a.name || '').slice(0, 120), image: bestImage(a.images, true), checked: true } : null;
  }

  /** What a result keeps of a track: enough to show it, play it, like it. */
  function compactTrack(t) {
    const album = t.album || {};
    const year = String(album.release_date || '').slice(0, 4);
    return {
      id: t.id,
      name: String(t.name || '').slice(0, 200),
      artists: (t.artists || []).map((a) => a && a.name).filter(Boolean).slice(0, 4),
      album: String(album.name || '').slice(0, 200),
      year,
      image: album.image_url || bestImage(album.images, true),
      duration_ms: t.duration_ms || 0,
    };
  }

  async function searchArtists(q) {
    const res = await api('GET', 'search', { params: { q: q.trim(), type: 'artist', limit: 10 } });
    return ((res && res.artists && res.artists.items) || []).map(compactArtist).filter(Boolean);
  }

  async function searchTrack(artist, title) {
    if (!title) return null;
    const q = `track:"${title.replace(/"/g, '')}" artist:"${artist.name.replace(/"/g, '')}"`;
    let items = [];
    try {
      const res = await api('GET', 'search', { params: { q, type: 'track', limit: 5 } });
      items = (res && res.tracks && res.tracks.items) || [];
    } catch (err) {
      if (err.quota || err.cancelled || err.message === 'not-connected') throw err;
      return null; // one unfindable song shouldn't end a dip
    }
    // By id: two artists can share a name (DeepDive: Spotify has two called Provoked).
    const pool = items.filter((t) => (t.artists || []).some((a) => a.id === artist.id));
    if (!pool.length) return null;
    const want = normalizeForMatch(title);
    return pool.find((t) => normalizeForMatch(t.name) === want) || pool[0];
  }

  async function albumRefs(artistId, groups) {
    const refs = [];
    const seen = new Set();
    let page = await api('GET', `artists/${encodeURIComponent(artistId)}/albums`, { params: { include_groups: groups, limit: 10 } });
    while (page) {
      for (const a of page.items || []) {
        if (!a || !a.id || seen.has(a.id)) continue;
        seen.add(a.id);
        refs.push({ id: a.id, group: a.album_group || a.album_type || null });
      }
      page = page.next ? await api('GET', page.next) : null;
    }
    return refs;
  }

  function creditedTo(track, artistId) {
    const credits = track && track.artists;
    if (!credits || !credits.length) return true;
    return credits.some((a) => a && a.id === artistId);
  }

  /** Every song on the artist's own releases, one request per release, with a checkpoint. */
  async function readCatalogue(job, onStep) {
    const artist = job.artist;
    const state = job.state || (job.state = {});
    if (!state.refs) {
      state.refs = await albumRefs(artist.id, 'album,single');
      await saveJobs();
    }
    const refs = state.refs;
    runPacing = Math.max(runPacing, pacingForReleaseCount(refs.length));
    const tracks = Array.isArray(state.tracks) ? state.tracks : (state.tracks = []);
    const done = new Set(state.done || []);
    const seen = new Set(tracks.map((t) => t.id));
    for (let i = 0; i < refs.length; i++) {
      const ref = refs[i];
      onStep(i, refs.length);
      if (done.has(ref.id)) continue;
      const album = await api('GET', `albums/${encodeURIComponent(ref.id)}`);
      if (!album) continue;
      const own = (album.artists || []).some((a) => a && a.id === artist.id);
      const creditedOnly = !own || ref.group === 'appears_on';
      const albumRef = {
        id: album.id,
        name: album.name,
        release_date: album.release_date,
        album_type: album.album_type,
        album_group: ref.group,
        own_release: own,
        image_url: bestImage(album.images, true),
      };
      let page = album.tracks || null;
      while (page) {
        for (const t of page.items || []) {
          if (!t || !t.id || seen.has(t.id)) continue;
          if (creditedOnly && !creditedTo(t, artist.id)) continue;
          seen.add(t.id);
          tracks.push({
            id: t.id,
            name: t.name,
            duration_ms: t.duration_ms,
            artists: (t.artists || []).map((a) => ({ id: a.id, name: a.name })),
            track_number: t.track_number || null,
            disc_number: t.disc_number || null,
            album: albumRef,
          });
        }
        page = page.next ? await api('GET', page.next) : null;
      }
      done.add(ref.id);
      state.done = [...done];
      if (done.size % 5 === 0) await saveJobs();
    }
    onStep(refs.length, refs.length);
    await saveJobs();
    return tracks;
  }

  // Liked Songs: the user's own list, kept here for a day so a second dive doesn't reread it.
  // After that only what's new is read, unless the count says something else changed.
  function compactLiked(t) {
    return {
      id: t.id,
      name: t.name,
      duration_ms: t.duration_ms,
      external_ids: t.external_ids && t.external_ids.isrc ? { isrc: t.external_ids.isrc } : {},
      artists: (t.artists || []).map((a) => ({ id: a.id, name: a.name })),
    };
  }

  async function likedSongs(onStep) {
    const cached = await kvGet('liked');
    if (cached && Date.now() - cached.at < DAY && Array.isArray(cached.tracks)) return cached.tracks;
    let page = await api('GET', 'me/tracks', { params: { limit: 50 } });
    const total = (page && page.total) || 0;
    if (cached && Array.isArray(cached.tracks)) {
      const known = new Set(cached.tracks.map((t) => t.id));
      const fresh = [];
      let reachedKnown = false;
      while (page && !reachedKnown) {
        for (const item of page.items || []) {
          const t = item && item.track;
          if (!t || !t.id) continue;
          if (known.has(t.id)) {
            reachedKnown = true;
            break;
          }
          fresh.push(compactLiked(t));
        }
        if (!reachedKnown) page = page.next ? await api('GET', page.next) : null;
      }
      const merged = fresh.concat(cached.tracks);
      if (merged.length === total) {
        await kvSet('liked', { at: Date.now(), tracks: merged });
        return merged;
      }
      page = await api('GET', 'me/tracks', { params: { limit: 50 } });
    }
    const tracks = [];
    while (page) {
      for (const item of page.items || []) if (item && item.track && item.track.id) tracks.push(compactLiked(item.track));
      onStep(tracks.length, total || tracks.length);
      page = page.next ? await api('GET', page.next) : null;
    }
    await kvSet('liked', { at: Date.now(), tracks });
    return tracks;
  }

  async function likedOf(ids) {
    const out = new Set();
    for (let i = 0; i < ids.length; i += 40) {
      const part = ids.slice(i, i + 40);
      const res = await api('GET', 'me/library/contains', { params: { uris: part.map((id) => `spotify:track:${id}`).join(',') } });
      if (Array.isArray(res)) res.forEach((yes, k) => yes && out.add(part[k]));
    }
    return out;
  }

  // ------------------------------------------------------------ Last.fm
  // Its terms ask for top tracks to be kept at least a week; this keeps them two.
  let lastfmAt = 0;
  async function lastfmTop(name) {
    const key = `lfm:${name.toLowerCase()}`;
    const cached = await kvGet(key);
    if (cached && Date.now() - cached.at < 14 * DAY) return cached.tracks;
    const { lastfm } = await HL.access();
    if (!lastfm) return null;
    const call = async (autocorrect) => {
      const gap = 250 - (Date.now() - lastfmAt);
      if (gap > 0) await sleep(gap);
      lastfmAt = Date.now();
      const qs = new URLSearchParams({ method: 'artist.getTopTracks', artist: name, limit: '50', autocorrect: String(autocorrect), api_key: lastfm, format: 'json' });
      const res = await fetch(`${LASTFM}?${qs}`, { headers: { accept: 'application/json' } });
      const body = await res.json().catch(() => null);
      if (!body || body.error) throw new Error(body && body.message ? `Last.fm: ${String(body.message).slice(0, 80)}` : `Last.fm said ${res.status}`);
      return body;
    };
    let body = await call(1);
    // Last.fm's autocorrect can land on its "[unknown]" placeholder (DeepDive #18, the band idk).
    const corrected = body.toptracks && body.toptracks['@attr'] && body.toptracks['@attr'].artist;
    if (corrected && /^\s*\[?\s*unknown\s*\]?\s*$/i.test(corrected) && !/unknown/i.test(name)) body = await call(0);
    const raw = (body.toptracks && body.toptracks.track) || [];
    const tracks = (Array.isArray(raw) ? raw : [raw]).map((t) => ({ name: String(t.name || ''), playcount: Number(t.playcount) || 0 })).filter((t) => t.name);
    await kvSet(key, { at: Date.now(), tracks });
    return tracks;
  }

  // ------------------------------------------------------------ jobs

  let jobs = [];
  let loaded = false;
  let ui = null;

  async function loadJobs() {
    const stored = await kvGet('jobs');
    const now = Date.now();
    const kept = (Array.isArray(stored) ? stored : []).filter((j) => j && j.id && !(j.finished && now - j.finished > KEEP_RESULTS_MS));
    // A job cut off by a refresh starts again from its checkpoint.
    for (const j of kept) if (j.status === 'running') j.status = 'queued';
    // Anything started while this was loading comes after what was saved.
    const ids = new Set(kept.map((j) => j.id));
    jobs = kept.concat(jobs.filter((j) => !ids.has(j.id)));
    loaded = true;
  }

  async function saveJobs() {
    await kvSet('jobs', jobs.slice(-30).map((j) => {
      const copy = { ...j };
      delete copy.cancel;
      return copy;
    }));
  }

  function title(job) {
    if (job.kind === 'multi') return `Multi-Dip: ${job.artists.map((a) => a.name).join(', ')}`;
    return `${job.artist.name} ${job.kind === 'dip' ? 'Dip' : 'Dive'}`;
  }

  function progress(job, pct, text) {
    if (pct !== null && pct !== undefined) job.pct = Math.max(0, Math.min(100, Math.round(pct)));
    if (text) job.text = text;
    render();
  }

  function start(kind, spec) {
    const job = { id: newId(), kind, status: 'queued', pct: 0, text: 'Waiting…', created: Date.now(), ...spec };
    jobs.push(job);
    saveJobs();
    HL.note('deepdive', `queued ${kind}: ${title(job)}`);
    render();
    pump();
    return job;
  }

  let pumping = false;
  async function pump() {
    if (pumping || !loaded) return;
    const st = HL.state();
    if (!st || !st.connected) return;
    pumping = true;
    try {
      for (let job = jobs.find((j) => j.status === 'queued'); job; job = jobs.find((j) => j.status === 'queued')) {
        current = job;
        job.status = 'running';
        job.error = '';
        runPacing = 0;
        render();
        try {
          if (job.kind === 'dip') job.result = await runDip(job);
          else if (job.kind === 'dive') job.result = await runDive(job);
          else job.result = await runMulti(job);
          job.status = 'done';
          job.pct = 100;
          job.state = null;
          job.finished = Date.now();
          finished(job);
        } catch (err) {
          job.finished = Date.now();
          if (err.cancelled) {
            job.status = 'cancelled';
          } else {
            job.status = 'failed';
            job.error = err.quota
              ? 'Your Spotify app has used up its quota for now. It refills on its own; try again later.'
              : err.message === 'not-connected' ? 'DeepDive isn\'t connected. Connect it in Settings.'
                : String(err.message || err).slice(0, 160);
            HL.note('deepdive', `${title(job)} failed: ${job.error}`);
          }
        }
        current = null;
        await saveJobs();
        render();
      }
    } finally {
      pumping = false;
    }
  }

  function summary(job) {
    const r = job.result;
    if (!r) return '';
    if (job.kind === 'dive') {
      const d = (r.dupes || []).length;
      const n = r.tracks.length;
      if (d && n) return `${plural(d, 'copy', 'copies')} to like, ${plural(n, 'new song')}`;
      if (d) return `${plural(d, 'copy', 'copies')} to like`;
      return n ? `${plural(n, 'song')} you don't have` : 'You have everything';
    }
    return `${plural(r.tracks.length, 'song')}, ${minutes(r.totalMs)}`;
  }

  function finished(job) {
    HL.note('deepdive', `done: ${title(job)} (${summary(job)})`);
    if (document.visibilityState === 'hidden') HL.ask('notify', { title: title(job), text: summary(job), job: job.id });
    flash = { id: job.id, until: Date.now() + 8000 };
    setTimeout(render, 8100);
  }

  /**
   * The artist's own name and photo from Spotify, by id. A name read off the page can be wrong:
   * Spotify's hidden heading said "Listen to J. Cole Songs", and Last.fm found no such artist
   * (Joseph, 0.5.19). One request; on failure the page's name is kept.
   */
  async function checkArtist(job) {
    const a = job.artist;
    if (!a || a.checked) return a;
    try {
      const real = await api('GET', `artists/${encodeURIComponent(a.id)}`);
      if (real && real.name) {
        job.artist = { id: a.id, name: String(real.name).slice(0, 120), image: bestImage(real.images, true) || a.image || '', checked: true };
        await saveJobs();
        render();
      }
    } catch (err) {
      if (err.quota || err.cancelled || err.message === 'not-connected') throw err;
    }
    return job.artist;
  }

  // Dip: their best hour, most played first. Last.fm ranks; search makes each one playable.
  async function runDip(job) {
    const artist = await checkArtist(job);
    progress(job, 2, 'Finding their most played songs…');
    const top = await lastfmTop(artist.name);
    if (!top) throw new Error('Dips need a Last.fm key: add one in Settings → DeepDive.');
    const target = HOUR;
    const picked = [];
    const seen = new Set();
    let total = 0;
    let searched = 0;
    for (const t of top) {
      if (total >= target || searched >= DIP_SEARCHES) break;
      searched++;
      progress(job, Math.min(90, (total / target) * 90), `Finding their most played songs… ${plural(picked.length, 'song')} so far`);
      const found = await searchTrack(artist, t.name);
      if (!found || !found.id) continue;
      const key = M.normalizeTitle(found.name);
      if (seen.has(key)) continue; // a remaster and its original are one song
      seen.add(key);
      picked.push(found);
      total += found.duration_ms || 0;
    }
    let tracks = picked;
    // Too few well-known songs for an hour (a smaller band): their whole catalogue, best
    // known first, as DeepDive does.
    if (total < target * 0.7) {
      progress(job, 50, `Only ${minutes(total)} well known. Reading everything…`);
      const catalogue = await readCatalogue(job, (i, n) => progress(job, 50 + (i / Math.max(n, 1)) * 40, `Reading their releases… ${i} of ${n}`));
      const dip = M.buildDip(catalogue, top, { targetMs: target });
      if (dip.tracks.length) {
        tracks = dip.tracks;
        total = dip.totalMs;
      }
    }
    if (!tracks.length) throw new Error(`Couldn't find songs by ${artist.name}.`);
    progress(job, 95, 'Checking what you already have…');
    const owned = await likedOf(tracks.map((t) => t.id)).catch(() => new Set());
    return { tracks: tracks.map(compactTrack), owned: [...owned], totalMs: total };
  }

  // Dive: the whole catalogue against Liked Songs, with DeepDive's matching (the same recording
  // on another release counts as owned).
  async function runDive(job) {
    const artist = await checkArtist(job);
    progress(job, 2, 'Reading your Liked Songs…');
    const liked = await likedSongs((n, total) => progress(job, 2 + (n / Math.max(total, 1)) * 18, `Reading your Liked Songs… ${n} of ${total}`));
    const nameLc = artist.name.toLowerCase();
    const mine = liked.filter((t) => (t.artists || []).some((a) => a.id === artist.id || (a.name || '').toLowerCase() === nameLc));
    const index = M.buildLikedIndexes(mine);
    progress(job, 20, `Reading ${artist.name}'s releases…`);
    const catalogue = await readCatalogue(job, (i, n) => progress(job, 20 + (i / Math.max(n, 1)) * 55, `Reading ${artist.name}'s releases… ${i} of ${n}`));
    progress(job, 76, 'Comparing with your library…');
    const phase1 = M.findCandidates(catalogue, index, {});
    const full = [];
    const ids = phase1.candidates.map((c) => c.track.id);
    for (let i = 0; i < ids.length; i++) {
      progress(job, 76 + (i / Math.max(ids.length, 1)) * 20, `Checking ${plural(ids.length, 'possible match', 'possible matches')}… ${i} of ${ids.length}`);
      const t = await api('GET', `tracks/${encodeURIComponent(ids[i])}`).catch((err) => {
        if (err.quota || err.cancelled) throw err;
        return null;
      });
      if (t) full.push(t);
    }
    const phase2 = M.confirmCandidates(full, phase1.candidates, index, {});
    const collapsed = M.collapseDuplicateRecordings(phase1.new_tracks.concat(phase2.new_tracks));
    return {
      tracks: collapsed.tracks.map(compactTrack),
      // Copies of songs in Liked Songs, on another release: what DeepDive is for. Liking a copy
      // stops it showing up as new.
      dupes: phase2.duplicate_candidates.map((d) => ({
        ...compactTrack(d.track),
        same: d.matched_liked_track ? String(d.matched_liked_track.name || '').slice(0, 200) : '',
      })),
      checked: catalogue.length,
      releases: (job.state && job.state.refs ? job.state.refs.length : 0),
      alreadyLiked: phase1.already_liked.length,
      duplicates: phase2.duplicate_candidates.length + collapsed.collapsedCount,
      totalMs: collapsed.tracks.reduce((n, t) => n + (t.duration_ms || 0), 0),
    };
  }

  // Multi-Dip: everyone on the bill, in the order they play, fitted to the night.
  async function runMulti(job) {
    const WEIGHT = { more: 2, less: 0.5 };
    const weights = job.artists.map((a) => WEIGHT[a.emphasis] || 1);
    const sum = weights.reduce((x, y) => x + y, 0) || 1;
    const entries = [];
    for (let i = 0; i < job.artists.length; i++) {
      const artist = job.artists[i];
      const need = (job.totalMs * weights[i]) / sum * 1.3;
      progress(job, (i / job.artists.length) * 95, `${artist.name}: finding their most played songs…`);
      const top = await lastfmTop(artist.name);
      if (!top) throw new Error('Multi-Dips need a Last.fm key: add one in Settings → DeepDive.');
      const found = [];
      const seen = new Set();
      let total = 0;
      let searched = 0;
      for (const t of top) {
        if (total >= need || searched >= DIP_SEARCHES) break;
        searched++;
        const hit = await searchTrack(artist, t.name);
        if (!hit || !hit.id) continue;
        const key = M.normalizeTitle(hit.name);
        if (seen.has(key)) continue;
        seen.add(key);
        found.push(hit);
        total += hit.duration_ms || 0;
        progress(job, ((i + Math.min(1, total / need)) / job.artists.length) * 95, `${artist.name}: ${plural(found.length, 'song')}`);
      }
      entries.push({ artist, catalog: found, topTracks: top, emphasis: artist.emphasis || null });
    }
    const show = M.buildShow(entries, { totalMs: job.totalMs });
    if (!show.tracks.length) throw new Error('Couldn\'t find songs for this bill.');
    return {
      tracks: show.tracks.map(compactTrack),
      sets: show.sets.map((s) => ({ name: s.artist.name, count: s.tracks.length, ms: s.totalMs })),
      totalMs: show.totalMs,
    };
  }

  // ------------------------------------------------------------ results: like, playlist, play

  let meId = null;
  async function me() {
    if (!meId) {
      const m = await api('GET', 'me');
      meId = m && m.id;
    }
    return meId;
  }

  function playlistName(job) {
    if (job.kind === 'multi') return `DeepDive · ${job.artists.map((a) => a.name).join(', ')}`.slice(0, 100);
    return `DeepDive · ${job.artist.name}${job.kind === 'dip' ? ' dip' : ''}`;
  }

  /** Reuses a playlist of the same name (no pile of duplicates), adding only what's missing. */
  async function makePlaylist(job, ids) {
    const name = playlistName(job);
    const userId = await me();
    let playlist = null;
    let page = await api('GET', 'me/playlists', { params: { limit: 50 } });
    while (page && !playlist) {
      playlist = (page.items || []).find((p) => p && p.owner && p.owner.id === userId && String(p.name).trim().toLowerCase() === name.toLowerCase()) || null;
      page = !playlist && page.next ? await api('GET', page.next) : null;
    }
    const existing = new Set();
    if (playlist) {
      let items = await api('GET', `playlists/${playlist.id}/items`, { params: { limit: 50, fields: 'items.item.id,items.track.id,next' } });
      while (items) {
        for (const entry of items.items || []) {
          const t = entry && (entry.item || entry.track);
          if (t && t.id) existing.add(t.id);
        }
        items = items.next ? await api('GET', items.next) : null;
      }
    } else {
      playlist = await api('POST', 'me/playlists', { body: { name, description: `Made by Heartline's DeepDive: ${title(job)}.`, public: false } });
    }
    if (!playlist || !playlist.id) throw new Error('Spotify didn\'t make the playlist.');
    const add = [...new Set(ids)].filter((id) => !existing.has(id));
    for (let i = 0; i < add.length; i += 100) {
      await api('POST', `playlists/${playlist.id}/items`, { body: { uris: add.slice(i, i + 100).map((id) => `spotify:track:${id}`) } });
    }
    return { id: playlist.id, added: add.length, reused: existing.size > 0 };
  }

  async function likeAll(ids) {
    for (let i = 0; i < ids.length; i += 40) {
      await api('PUT', 'me/library', { params: { uris: ids.slice(i, i + 40).map((id) => `spotify:track:${id}`).join(',') } });
    }
  }

  // ------------------------------------------------------------ the screen, the chip, buttons

  let flash = null; // { id, until }: "done" on the chip for a few seconds
  let view = { name: 'hub' }; // hub | result (id) | multi
  let shown = false;
  const multi = { artists: [], totalMs: 3 * HOUR };
  let searchState = { q: '', results: [], busy: false, error: '', forMulti: false };

  function connected() {
    const st = HL.state();
    return !!(st && st.connected);
  }

  function buildUi() {
    const screen = el('div', 'hl-screen hl-dd');
    screen.id = 'hl-dd';
    screen.hidden = true;
    screen.setAttribute('role', 'region');
    screen.setAttribute('aria-label', 'DeepDive');
    const chip = el('button', 'hl-dd-chip');
    chip.type = 'button';
    chip.id = 'hl-dd-chip';
    chip.hidden = true;
    chip.addEventListener('click', () => {
      const job = flash && Date.now() < flash.until ? jobs.find((j) => j.id === flash.id) : null;
      flash = null;
      open(job ? { name: 'result', id: job.id } : { name: 'hub' });
    });
    const topBtn = el('button', 'hl-pbtn hl-top-btn hl-dd-top');
    topBtn.type = 'button';
    topBtn.setAttribute('aria-label', 'DeepDive');
    topBtn.setAttribute('aria-pressed', 'false');
    // DeepDive's logo, not a drawn icon (Joseph: "make the DeepDive button actually a DeepDive logo").
    const logo = el('img', 'hl-dd-logo');
    logo.src = DD_LOGO;
    logo.alt = '';
    logo.decoding = 'async';
    topBtn.append(logo);
    topBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (shown) close();
      else open({ name: 'hub', artist: pageArtist() });
    });
    return { screen, chip, topBtn };
  }

  function ensureUi() {
    if (!HL.phone() || !document.body) return;
    if (!ui) ui = buildUi();
    const top = document.getElementById('hl-top');
    const on = connected();
    if (top && on && !ui.topBtn.isConnected) top.prepend(ui.topBtn);
    if (!on && ui.topBtn.isConnected) ui.topBtn.remove();
    if (!ui.screen.isConnected) document.body.append(ui.screen);
    if (!ui.chip.isConnected) document.body.append(ui.chip);
    if (!on && shown) close();
    artistButtons();
  }

  function open(next) {
    ensureUi();
    if (!ui) return;
    HL.closeOverlays();
    view = next || view;
    shown = true;
    render();
    ui.screen.scrollTop = 0;
  }

  function close() {
    shown = false;
    render();
  }

  function render() {
    if (!ui) return;
    ui.screen.hidden = !shown;
    ui.topBtn.setAttribute('aria-pressed', String(shown));
    renderChip();
    if (shown) {
      if (view.name === 'result' && jobs.some((j) => j.id === view.id)) renderResult(jobs.find((j) => j.id === view.id));
      else if (view.name === 'multi') renderMulti();
      else renderHub();
    }
  }

  function renderChip() {
    const running = jobs.find((j) => j.status === 'running');
    const waiting = jobs.filter((j) => j.status === 'queued').length;
    const done = flash && Date.now() < flash.until ? jobs.find((j) => j.id === flash.id) : null;
    const chip = ui.chip;
    chip.textContent = '';
    chip.hidden = shown || (!running && !done);
    if (chip.hidden) return;
    const job = running || done;
    const text = el('span', 'hl-dd-chip-text', running
      ? `${title(job)} · ${job.text || ''}${waiting ? ` · ${waiting} waiting` : ''}`
      : `${title(job)}: ${summary(job)} · View`);
    const bar = el('span', 'hl-dd-chip-bar');
    const fill = el('span', 'hl-dd-chip-fill');
    fill.style.width = `${job.pct || 0}%`;
    bar.append(fill);
    chip.append(text, bar);
    chip.setAttribute('aria-label', text.textContent);
  }

  function head(text, onBack) {
    const h = el('div', 'hl-dd-head');
    if (onBack) {
      const b = button('', onBack, 'hl-pbtn hl-dd-back');
      b.setAttribute('aria-label', 'Back');
      b.append(icon(ICON_BACK));
      h.append(b);
    }
    h.append(el('h2', 'hl-dd-title', text));
    return h;
  }

  function artistSearch(forMulti) {
    const wrap = el('div', 'hl-dd-search');
    const input = el('input', 'hl-dd-input');
    input.type = 'search';
    input.placeholder = forMulti ? 'Add an artist' : 'Dip or dive an artist';
    input.setAttribute('aria-label', input.placeholder);
    input.autocomplete = 'off';
    input.spellcheck = false;
    if (searchState.forMulti === forMulti) input.value = searchState.q;
    let timer = null;
    input.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const q = input.value.trim();
        searchState = { q, results: [], busy: !!q, error: '', forMulti };
        renderList();
        if (!q) return;
        try {
          const results = await searchArtists(q);
          if (searchState.q === q) searchState.results = results;
        } catch (err) {
          if (searchState.q === q) searchState.error = err.quota ? 'Your Spotify app has used up its quota for now.' : 'Search didn\'t work. Try again.';
        }
        if (searchState.q === q) {
          searchState.busy = false;
          renderList();
        }
      }, 350);
    });
    input.addEventListener('keydown', (e) => e.stopPropagation()); // keep Spotify's shortcuts out
    const list = el('div', 'hl-dd-list');
    const renderList = () => {
      list.textContent = '';
      if (searchState.forMulti !== forMulti) return;
      if (searchState.busy) list.append(el('p', 'hl-dd-muted', 'Searching…'));
      if (searchState.error) list.append(el('p', 'hl-dd-muted', searchState.error));
      for (const a of searchState.results) {
        const row = el('div', 'hl-dd-row');
        // Search results already carry Spotify's photo; artists without one show their initial.
        row.append(artistAvatar({ ...a, id: a.image ? a.id : '' }), el('span', 'hl-dd-name', a.name));
        if (forMulti) {
          const added = multi.artists.some((x) => x.id === a.id);
          const add = button(added ? 'Added' : 'Add', () => {
            if (!multi.artists.some((x) => x.id === a.id) && multi.artists.length < 8) multi.artists.push({ ...a, emphasis: null });
            render();
          });
          add.disabled = added || multi.artists.length >= 8;
          row.append(add);
        } else {
          row.append(button('Dip', () => startArtist('dip', a)), button('Dive', () => startArtist('dive', a)));
        }
        list.append(row);
      }
    };
    renderList();
    wrap.append(input, list);
    return wrap;
  }

  function jobRow(job) {
    const row = el('div', `hl-dd-job hl-dd-job-${job.status}`);
    const textBox = el('button', 'hl-dd-job-main');
    textBox.type = 'button';
    textBox.append(el('span', 'hl-dd-name', title(job)));
    const sub = job.status === 'done' ? summary(job)
      : job.status === 'running' ? job.text || 'Working…'
        : job.status === 'queued' ? 'Waiting its turn'
          : job.status === 'cancelled' ? 'Stopped' : job.error || 'Didn\'t finish';
    textBox.append(el('span', 'hl-dd-sub', sub));
    if (job.status === 'running') {
      const bar = el('span', 'hl-dd-bar');
      const fill = el('span', 'hl-dd-bar-fill');
      fill.style.width = `${job.pct || 0}%`;
      bar.append(fill);
      textBox.append(bar);
    }
    if (job.status === 'done') textBox.addEventListener('click', () => open({ name: 'result', id: job.id }));
    row.append(textBox);
    if (job.status === 'failed' || job.status === 'cancelled') {
      row.append(button('Retry', () => {
        job.status = 'queued';
        job.error = '';
        saveJobs();
        pump();
        render();
      }));
    }
    if (job.status === 'running' || job.status === 'queued') {
      row.append(button('Stop', () => {
        if (job.status === 'queued') job.status = 'cancelled';
        else job.cancel = true;
        saveJobs();
        render();
      }));
    } else {
      const x = button('', () => {
        jobs = jobs.filter((j) => j !== job);
        saveJobs();
        render();
      }, 'hl-pbtn hl-dd-x');
      x.setAttribute('aria-label', `Remove ${title(job)}`);
      x.append(icon(ICON_CLOSE));
      row.append(x);
    }
    return row;
  }

  function renderHub() {
    const s = ui.screen;
    s.textContent = '';
    s.append(head('DeepDive'));
    if (!connected()) {
      s.append(el('p', 'hl-dd-muted', 'Connect DeepDive in Settings to start Dips and Dives.'), button('Open Settings', () => HL.openSettings(), 'hl-btn hl-btn-primary'));
      return;
    }
    if (view.artist) s.append(artistCard(view.artist));
    s.append(artistSearch(false));
    const mcard = button('', () => open({ name: 'multi' }), 'hl-dd-card');
    mcard.append(el('span', 'hl-dd-name', 'Multi-Dip'), el('span', 'hl-dd-sub', 'Everyone on the bill, in the order they play'));
    s.append(mcard);
    const list = jobs.slice().reverse();
    if (list.length) {
      s.append(el('h3', 'hl-dd-subhead', 'Your Dips and Dives'));
      for (const j of list) s.append(jobRow(j));
    } else {
      s.append(el('p', 'hl-dd-muted', 'Dip: their best hour, most played first. Dive: their whole catalogue, checked against your Liked Songs. Both run in the background: keep listening.'));
    }
  }

  function renderMulti() {
    const s = ui.screen;
    s.textContent = '';
    s.append(head('Multi-Dip', () => open({ name: 'hub' })));
    s.append(el('p', 'hl-dd-muted', 'Add the artists in the order they play. Mark the one you\'re there for More, the one you barely know Less.'));
    multi.artists.forEach((a, i) => {
      const row = el('div', 'hl-dd-row');
      row.append(el('span', 'hl-dd-order', String(i + 1)), artistAvatar({ ...a, id: a.image ? a.id : '' }), el('span', 'hl-dd-name', a.name));
      const emph = button(a.emphasis === 'more' ? 'More' : a.emphasis === 'less' ? 'Less' : 'Even', () => {
        a.emphasis = a.emphasis === null ? 'more' : a.emphasis === 'more' ? 'less' : null;
        render();
      });
      emph.setAttribute('aria-label', `${a.name}: ${emph.textContent}. Tap to change`);
      const up = button('↑', () => {
        if (i > 0) [multi.artists[i - 1], multi.artists[i]] = [multi.artists[i], multi.artists[i - 1]];
        render();
      });
      up.setAttribute('aria-label', `Move ${a.name} earlier`);
      up.disabled = i === 0;
      const rm = button('', () => {
        multi.artists.splice(i, 1);
        render();
      }, 'hl-pbtn hl-dd-x');
      rm.setAttribute('aria-label', `Remove ${a.name}`);
      rm.append(icon(ICON_CLOSE));
      row.append(emph, up, rm);
      s.append(row);
    });
    s.append(artistSearch(true));
    const lengths = el('div', 'hl-dd-seg');
    lengths.setAttribute('role', 'group');
    lengths.setAttribute('aria-label', 'Length of the night');
    for (const h of [1, 2, 3, 4]) {
      const b = button(`${h} h`, () => {
        multi.totalMs = h * HOUR;
        render();
      }, 'hl-btn');
      b.setAttribute('aria-pressed', String(multi.totalMs === h * HOUR));
      lengths.append(b);
    }
    s.append(lengths);
    const go = button('Build the night', () => {
      const job = start('multi', { artists: multi.artists.map((a) => ({ ...a })), totalMs: multi.totalMs });
      multi.artists = [];
      searchState = { q: '', results: [], busy: false, error: '', forMulti: false };
      open({ name: 'hub' });
      return job;
    }, 'hl-btn hl-btn-primary hl-dd-go');
    go.disabled = multi.artists.length < 2;
    s.append(go);
  }

  function renderResult(job) {
    const s = ui.screen;
    const r = job.result;
    s.textContent = '';
    s.append(head(title(job), () => open({ name: 'hub' })));
    const hero = el('div', 'hl-dd-hero');
    const img = el('img', 'hl-dd-hero-art');
    img.alt = '';
    const art = job.kind === 'multi' ? (job.artists[0] && job.artists[0].image) : job.artist.image;
    if (art) img.src = art;
    const meta = el('div', 'hl-dd-hero-meta');
    let detail = '';
    if (job.kind === 'dive') detail = `${plural(r.checked, 'song')} checked on ${plural(r.releases, 'release')}. ${r.alreadyLiked} already liked.`;
    if (job.kind === 'dip') detail = r.owned && r.owned.length ? `Most played first. You already have ${r.owned.length}.` : 'Most played first.';
    if (job.kind === 'multi') detail = r.sets.map((x) => `${x.name}: ${x.count}`).join(' · ');
    meta.append(el('p', 'hl-dd-hero-main', summary(job)), el('p', 'hl-dd-hero-detail', detail));
    hero.append(img, meta);
    s.append(hero);
    if (job.kind === 'dive') {
      renderDive(job, s);
      return;
    }
    if (!r.tracks.length) {
      s.append(el('p', 'hl-dd-muted', 'Nothing to add: you have all of it.'));
      return;
    }
    const picked = job.picked ? new Set(job.picked) : new Set(r.tracks.map((t) => t.id));
    const owned = new Set(r.owned || []);
    const status = el('p', 'hl-dd-muted');
    status.setAttribute('role', 'status');
    const list = el('div', 'hl-dd-tracks');
    const actions = el('div', 'hl-actions hl-dd-actions');
    const count = () => r.tracks.filter((t) => picked.has(t.id)).map((t) => t.id);
    // Like counts only what you don't have yet ("Like 16" with 7 already liked, Joseph).
    const toLike = () => count().filter((id) => !owned.has(id));
    const likeLabel = () => (toLike().length ? `Like ${toLike().length}` : 'All liked');
    const busy = (on) => {
      make.disabled = on || !count().length;
      like.disabled = on || !toLike().length;
      like.textContent = likeLabel();
    };
    const like = button(likeLabel(), async () => {
      busy(true);
      status.textContent = 'Liking…';
      try {
        const ids = toLike();
        await likeAll(ids);
        ids.forEach((id) => owned.add(id));
        r.owned = [...owned];
        saveJobs();
        status.textContent = `Liked ${plural(ids.length, 'song')}.`;
        for (const id of ids) {
          const row = list.querySelector(`[data-id="${id}"]`);
          if (row && !row.querySelector('.hl-dd-owned')) row.append(ownedHeart());
        }
      } catch (err) {
        status.textContent = err.quota ? 'Your Spotify app has used up its quota for now.' : `Couldn't like them (${err.message}).`;
      }
      busy(false);
    });
    const make = button(job.playlist ? 'Play the playlist' : 'Make playlist', async () => {
      if (job.playlist) {
        close();
        HL.playPath(`/playlist/${job.playlist}`);
        return;
      }
      busy(true);
      status.textContent = 'Making the playlist…';
      try {
        const res = await makePlaylist(job, count());
        job.playlist = res.id;
        saveJobs();
        status.textContent = res.reused ? `Added ${plural(res.added, 'song')} to ${playlistName(job)}.` : `Made ${playlistName(job)}.`;
        make.textContent = 'Play the playlist';
      } catch (err) {
        status.textContent = err.quota ? 'Your Spotify app has used up its quota for now.' : `Couldn't make the playlist (${err.message}).`;
      }
      busy(false);
    }, 'hl-btn hl-btn-primary');
    actions.append(make, like);
    busy(false);
    s.append(actions, status);
    for (const t of r.tracks) {
      const row = el('label', 'hl-dd-track');
      const box = el('input', 'hl-dd-check');
      box.type = 'checkbox';
      box.checked = picked.has(t.id);
      box.addEventListener('change', () => {
        if (box.checked) picked.add(t.id);
        else picked.delete(t.id);
        job.picked = [...picked];
        busy(false);
      });
      const timg = el('img', 'hl-dd-art');
      timg.alt = '';
      if (t.image) timg.src = t.image;
      const text = el('span', 'hl-dd-track-text');
      text.append(el('span', 'hl-dd-name', t.name), el('span', 'hl-dd-sub', [t.artists.join(', '), t.album, t.year].filter(Boolean).join(' · ')));
      row.append(box, timg, text);
      row.dataset.id = t.id;
      if (owned.has(t.id)) row.append(ownedHeart());
      list.append(row);
    }
    s.append(list);
  }

  /** A track list with checkboxes; `sub(t)` is the line under the title. */
  function trackRows(tracks, picked, onChange, sub, owned) {
    const list = el('div', 'hl-dd-tracks');
    for (const t of tracks) {
      const row = el('label', 'hl-dd-track');
      const box = el('input', 'hl-dd-check');
      box.type = 'checkbox';
      box.checked = picked.has(t.id);
      box.addEventListener('change', () => {
        if (box.checked) picked.add(t.id);
        else picked.delete(t.id);
        onChange();
      });
      const timg = el('img', 'hl-dd-art');
      timg.alt = '';
      if (t.image) timg.src = t.image;
      const text = el('span', 'hl-dd-track-text');
      text.append(el('span', 'hl-dd-name', t.name), el('span', 'hl-dd-sub', sub(t)));
      row.append(box, timg, text);
      row.dataset.id = t.id;
      if (owned && owned.has(t.id)) row.append(ownedHeart());
      list.append(row);
    }
    return list;
  }

  /**
   * A Dive's results, as DeepDive shows them (Joseph: "Why is it asking me to like non dupes"):
   * copies of songs you have, on other releases, to like; then songs new to you, for a playlist.
   */
  function renderDive(job, s) {
    const r = job.result;
    const dupes = r.dupes || [];
    const status = el('p', 'hl-dd-muted');
    status.setAttribute('role', 'status');
    s.append(status);
    // Dives before 0.5.27 counted the copies but didn't keep them.
    if (!r.dupes && r.duplicates) s.append(el('p', 'hl-dd-warn', `This Dive found ${plural(r.duplicates, 'copy', 'copies')} of songs you have, but it's from an older version that didn't keep them. Dive again to see and like them.`));
    if (!dupes.length && !r.tracks.length) {
      status.textContent = 'Nothing to add: you have all of it.';
      return;
    }
    const fail = (err, what) => (err.quota ? 'Your Spotify app has used up its quota for now.' : `Couldn't ${what} (${err.message}).`);
    const section = (titleText, note) => {
      const h = el('div', 'hl-dd-section');
      h.append(el('h3', 'hl-dd-section-title', titleText), el('p', 'hl-dd-note', note));
      return h;
    };
    const line = (t) => [t.album, t.year].filter(Boolean).join(' · ');

    if (dupes.length) {
      const pickedD = job.pickedDupes ? new Set(job.pickedDupes) : new Set(dupes.map((t) => t.id));
      const liked = new Set(r.likedDupes || []);
      const toLike = () => dupes.filter((t) => pickedD.has(t.id) && !liked.has(t.id)).map((t) => t.id);
      const like = button('', async () => {
        const ids = toLike();
        like.disabled = true;
        status.textContent = 'Liking…';
        try {
          await likeAll(ids);
          ids.forEach((id) => liked.add(id));
          r.likedDupes = [...liked];
          saveJobs();
          status.textContent = `Liked ${plural(ids.length, 'copy', 'copies')}. Future Dives count them as yours.`;
          for (const id of ids) {
            const row = listD.querySelector(`[data-id="${id}"]`);
            if (row && !row.querySelector('.hl-dd-owned')) row.append(ownedHeart());
          }
        } catch (err) {
          status.textContent = fail(err, 'like them');
        }
        update();
      }, 'hl-btn hl-btn-primary');
      const update = () => {
        job.pickedDupes = [...pickedD];
        const n = toLike().length;
        like.textContent = n ? `Like ${plural(n, 'copy', 'copies')}` : 'All liked';
        like.disabled = !n;
      };
      const head = section('Already yours, elsewhere', 'The same recording as a song in your Liked Songs, on another release. Like them so they stop showing up as new.');
      const actions = el('div', 'hl-actions hl-dd-actions');
      actions.append(like);
      const listD = trackRows(dupes, pickedD, update, (t) => [t.same && t.same.toLowerCase() !== t.name.toLowerCase() ? `Same as “${t.same}”` : '', line(t)].filter(Boolean).join(' · '), liked);
      s.append(head, actions, listD);
      update();
    }

    if (r.tracks.length) {
      const pickedN = job.picked ? new Set(job.picked) : new Set(r.tracks.map((t) => t.id));
      const count = () => r.tracks.filter((t) => pickedN.has(t.id)).map((t) => t.id);
      const make = button(job.playlist ? 'Play the playlist' : '', async () => {
        if (job.playlist) {
          close();
          HL.playPath(`/playlist/${job.playlist}`);
          return;
        }
        make.disabled = true;
        status.textContent = 'Making the playlist…';
        try {
          const res = await makePlaylist(job, count());
          job.playlist = res.id;
          saveJobs();
          status.textContent = res.reused ? `Added ${plural(res.added, 'song')} to ${playlistName(job)}.` : `Made ${playlistName(job)}.`;
        } catch (err) {
          status.textContent = fail(err, 'make the playlist');
        }
        update();
      }, dupes.length ? 'hl-btn' : 'hl-btn hl-btn-primary');
      const update = () => {
        job.picked = [...pickedN];
        if (job.playlist) make.textContent = 'Play the playlist';
        else make.textContent = count().length ? `Make a playlist of ${plural(count().length, 'song')}` : 'Make playlist';
        make.disabled = !job.playlist && !count().length;
      };
      const head = section('New to you', 'Songs you don\'t have yet. Put them in a playlist to listen through.');
      const actions = el('div', 'hl-actions hl-dd-actions');
      actions.append(make);
      s.append(head, actions, trackRows(r.tracks, pickedN, update, (t) => [t.artists.join(', '), line(t)].filter(Boolean).join(' · ')));
      update();
    }
  }

  /** Heartline's own filled heart: already in your Liked Songs. */
  function ownedHeart() {
    const h = el('span', 'hl-dd-owned');
    h.setAttribute('role', 'img');
    h.setAttribute('aria-label', 'In your Liked Songs');
    h.append(icon(ICON_HEART));
    return h;
  }

  function startArtist(kind, artist) {
    if (kind !== 'dive' && !HL.state().lastfm) {
      open({ name: 'hub', artist: view.artist || null });
      ui.screen.prepend(el('p', 'hl-dd-warn', 'Dips need a Last.fm key: add one in Settings → DeepDive.'));
      return null;
    }
    const busyAlready = jobs.find((j) => (j.status === 'queued' || j.status === 'running') && j.kind === kind && j.artist && j.artist.id === artist.id);
    if (busyAlready) return busyAlready;
    return start(kind, { artist: { id: artist.id, name: artist.name, image: artist.image || '' } });
  }

  // Dip and Dive beside Follow on artist pages.
  /**
   * The artist whose page is open, or null. The name read off the page is a placeholder: each
   * job checks it by id (Spotify's hidden "Listen to J. Cole Songs" label fooled 0.5.19).
   */
  function pageArtist() {
    const m = /^\/artist\/([A-Za-z0-9]{22})/.exec(location.pathname);
    if (!m) return null;
    const nameEl = document.querySelector('[data-testid="entityTitle"] h1, [data-testid="entityTitle"], [data-testid="artist-page"] [data-testid="entity-header"] h1, [data-testid="artist-page"] h1');
    const raw = (nameEl && nameEl.textContent.trim()) || document.title.replace(/\s*\|.*$/, '').trim();
    const name = raw.replace(/^listen to\s+(.+?)\s+(songs|music)\b.*$/i, '$1').trim() || 'This artist';
    return { id: m[1], name: name.slice(0, 120), image: pageImage() };
  }

  // Spotify's artist header paints the photo as a CSS background, not an <img> (the card's photo
  // didn't load, Joseph 0.5.24). Either is read; the card asks Spotify by id when neither works.
  function pageImage() {
    const img = document.querySelector('[data-testid="background-image"] img, [data-testid="entity-image"] img, [data-testid="artist-page"] img[src^="https://i.scdn.co/"]');
    if (img && /^https:\/\//.test(img.currentSrc || img.src)) return img.currentSrc || img.src;
    for (const elx of document.querySelectorAll('[data-testid="background-image"], [data-testid="artist-page"] [style*="background-image"]')) {
      const m = /url\(["']?(https:\/\/[^"')]+)["']?\)/.exec(elx.style.backgroundImage || getComputedStyle(elx).backgroundImage || '');
      if (m) return m[1];
    }
    return '';
  }

  /** Spotify's own photo for an artist, by id, on DeepDive's token. */
  const photoCache = new Map();
  function artistPhoto(id) {
    if (!photoCache.has(id)) {
      photoCache.set(id, api('GET', `artists/${encodeURIComponent(id)}`)
        .then((a) => bestImage(a && a.images, true))
        .catch(() => ''));
    }
    return photoCache.get(id);
  }

  /**
   * An artist's round photo: their initial until a photo loads, then the photo. A photo that
   * fails (or isn't known) is asked of Spotify by id, once.
   */
  function artistAvatar(a, cls) {
    const box = el('span', `hl-dd-avatar ${cls || ''}`);
    box.append(el('span', 'hl-dd-avatar-initial', (a.name || '?').trim().charAt(0).toUpperCase()));
    const img = el('img', 'hl-dd-avatar-img');
    img.alt = '';
    img.hidden = true;
    let asked = false;
    const fromSpotify = () => {
      if (asked || !a.id || !connected()) return;
      asked = true;
      artistPhoto(a.id).then((url) => {
        if (url && url !== img.src) img.src = url;
      });
    };
    img.addEventListener('load', () => {
      img.hidden = false;
      box.classList.add('hl-dd-avatar-loaded');
    });
    img.addEventListener('error', () => {
      img.hidden = true;
      fromSpotify();
    });
    box.append(img);
    if (a.image) img.src = a.image;
    else fromSpotify();
    return box;
  }

  // Dip and Dive used to sit in a row on artist pages; now the DeepDive button offers them for
  // the artist on screen (Joseph: "when you press the DeepDive button on an artist page it lets
  // you do dip or dive"). Clear out a row left by an older version.
  function artistButtons() {
    const old = document.querySelector('.hl-dd-artist');
    if (old) old.remove();
  }

  /** "Kate Couriel" with Dip and Dive, at the top of DeepDive when opened from their page. */
  function artistCard(a) {
    const card = el('div', 'hl-dd-artist-card');
    const img = artistAvatar(a, 'hl-dd-artist-art');
    const text = el('div', 'hl-dd-artist-text');
    text.append(el('span', 'hl-dd-name', a.name), el('span', 'hl-dd-sub', 'Dip: their best hour. Dive: everything you don\'t have.'));
    const choose = (kind) => {
      const job = startArtist(kind, a);
      // Running: back to the page, with the chip above the player.
      if (job) close();
    };
    const dip = button('Dip', () => choose('dip'), 'hl-btn hl-btn-primary');
    dip.setAttribute('aria-label', `Dip: ${a.name}'s best hour`);
    const dive = button('Dive', () => choose('dive'), 'hl-btn');
    dive.setAttribute('aria-label', `Dive: everything by ${a.name} you don't have`);
    const actions = el('div', 'hl-actions hl-dd-artist-actions');
    actions.append(dip, dive);
    card.append(img, text, actions);
    return card;
  }

  // ------------------------------------------------------------ wiring

  HL.on('busy', () => jobs.some((j) => j.status === 'running' || j.status === 'queued'));
  HL.on('back', () => {
    if (!shown) return false;
    if (view.name !== 'hub') open({ name: 'hub' });
    else close();
    return true;
  });
  HL.on('home', () => {
    if (shown) close();
  });
  HL.on('open', (id) => {
    const job = jobs.find((j) => j.id === id);
    open(job && job.status === 'done' ? { name: 'result', id } : { name: 'hub' });
  });
  HL.on('state', () => {
    ensureUi();
    render();
    pump();
  });

  setInterval(ensureUi, 1000);
  loadJobs().then(() => {
    ensureUi();
    render();
    pump();
  });

  Object.defineProperty(window, '__hlDeepDive', {
    value: Object.freeze({
      jobs: () => jobs.map((j) => ({ ...j })),
      start: (kind, spec) => start(kind, spec),
      open: (v) => open(v),
      _ensureUi: ensureUi,
      _preview: (job) => {
        jobs.push(job);
        render();
      },
    }),
    configurable: false,
    enumerable: false,
    writable: false,
  });
})();
