'use strict';
// YouTube Looper — single file, no dependencies besides Obsidian's Plugin class.
const { Plugin, MarkdownView } = require('obsidian');

const RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2];
const ERRORS = {
  2: 'Invalid video id.',
  5: 'Player error.',
  100: 'Video not found or private.',
  101: 'Embedding disabled by the video owner.',
  150: 'Embedding disabled by the video owner.',
  153: 'YouTube rejected the embed (error 153: player configuration / referrer).',
  'api-load': 'Could not download the YouTube player API.',
  'api-timeout': 'The YouTube player API did not respond.',
  'player-timeout': 'The YouTube player did not finish loading.',
};

/* ---------- link <-> state (pure) ---------- */

// A clip link is a normal YouTube link marked with ytl=1, e.g.
// https://youtu.be/ID?t=26&end=30&loop=1&mute=1&speed=0.75&ytl=1
// Without the plugin, YouTube honors only t (start) and ignores the rest.
function parseLink(href) {
  const video = youtubeUrlInfo(href);
  if (!video || !video.hasClip) return null;
  const u = new URL(href);
  const q = u.searchParams;
  const num = (k) => { const v = parseInt(q.get(k), 10); return v >= 0 ? v : null; };
  return {
    id: video.id, start: num('t') != null ? num('t') : num('start'), end: num('end'),
    loop: q.get('loop') === '1', mute: q.get('mute') === '1',
    speed: parseFloat(q.get('speed')) || 1,
  };
}

function youtubeUrlInfo(href) {
  let u;
  try { u = new URL(href); } catch (e) { return null; }
  let id = null;
  if (u.hostname === 'youtu.be') id = u.pathname.match(/^\/([\w-]{11})$/)?.[1] || null;
  else if (/(^|\.)youtube\.com$/.test(u.hostname)) {
    id = u.pathname.match(/^\/(?:shorts|embed|live|v)\/([\w-]{11})$/)?.[1]
      || (u.pathname === '/watch' ? u.searchParams.get('v') : null);
  }
  if (!id || !/^[\w-]{11}$/.test(id)) return null;
  return { id, href: u.href, hasClip: u.searchParams.get('ytl') === '1' };
}

function facebookUrlInfo(href) {
  let u;
  try { u = new URL(href); } catch (e) { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const host = u.hostname.toLowerCase();
  const isShort = host === 'fb.watch' && /^\/[\w-]+\/?$/.test(u.pathname);
  const isFacebook = /(^|\.)facebook\.com$/.test(host);
  if (!isShort && !isFacebook) return null;
  const path = u.pathname;
  const supportedPath = /^\/reel\/[\w.-]+\/?$/.test(path)
    || /^\/(?:[\w.-]+\/)?videos\/[\w.-]+\/?$/.test(path)
    || (/^\/watch\/?$/.test(path) && !!u.searchParams.get('v'))
    || (path === '/video.php' && !!u.searchParams.get('v'))
    || /^\/share\/[rv]\/[^/]+\/?$/.test(path);
  if (!isShort && !supportedPath) return null;
  u.protocol = 'https:';
  return { href: u.href, hasClip: u.searchParams.get('fbl') === '1' };
}

function cleanFacebookVideoUrl(href) {
  const u = new URL(href);
  for (const key of ['fbl', 'fbstart', 'fbend', 'fbloop', 'fbmute']) u.searchParams.delete(key);
  return u.href;
}

function parseFacebookClip(href) {
  const info = facebookUrlInfo(href);
  if (!info || !info.hasClip) return null;
  const u = new URL(info.href);
  const q = u.searchParams;
  const num = (k) => { const v = parseInt(q.get(k), 10); return v >= 0 ? v : null; };
  return {
    provider: 'facebook', id: info.href, href: info.href,
    start: num('fbstart'), end: num('fbend'), loop: q.get('fbloop') === '1',
    mute: q.get('fbmute') === '1', speed: 1, title: '',
  };
}

function mediaUrlInfo(href) {
  const youtube = youtubeUrlInfo(href);
  if (youtube) return { provider: 'youtube', href: youtube.href, hasClip: youtube.hasClip, id: youtube.id };
  const facebook = facebookUrlInfo(href);
  if (facebook) return { provider: 'facebook', href: facebook.href, hasClip: facebook.hasClip, id: facebook.href };
  return null;
}

function parseMediaLink(href) {
  const youtube = parseLink(href);
  if (youtube) return Object.assign({ provider: 'youtube' }, youtube);
  return parseFacebookClip(href);
}

function parseAnyMediaUrl(text) {
  let normalized = String(text || '').trim();
  if (!/^https?:\/\//i.test(normalized)) normalized = 'https://' + normalized.replace(/^\/\//, '');
  const youtube = youtubeUrlInfo(normalized);
  if (youtube) {
    const t = normalized.match(/[?&](?:t|start)=(\d+)/);
    return { provider: 'youtube', id: youtube.id, start: t ? parseInt(t[1], 10) : null };
  }
  const facebook = facebookUrlInfo(normalized);
  return facebook ? (parseFacebookClip(normalized) || { provider: 'facebook', id: facebook.href, href: facebook.href, start: null }) : null;
}

function withMediaClipMarker(href) {
  const info = mediaUrlInfo(href);
  if (!info) return null;
  const u = new URL(href);
  if (info.provider === 'facebook') u.protocol = 'https:';
  u.searchParams.set(info.provider === 'youtube' ? 'ytl' : 'fbl', '1');
  return u.href;
}

function updateMediaClipUrl(href, s) {
  if (s.provider !== 'facebook') return updateClipUrl(href, s);
  const info = facebookUrlInfo(href);
  if (!info || !parseFacebookClip(href)) return null;
  const u = new URL(href);
  for (const key of ['fbstart', 'fbend', 'fbloop', 'fbmute', 'fbl']) u.searchParams.delete(key);
  if (s.start != null) u.searchParams.set('fbstart', String(Math.floor(s.start)));
  if (s.end != null) u.searchParams.set('fbend', String(Math.floor(s.end)));
  if (s.loop) u.searchParams.set('fbloop', '1');
  if (s.mute) u.searchParams.set('fbmute', '1');
  u.searchParams.set('fbl', '1');
  return u.toString();
}

// Any YouTube URL (shorts, youtu.be, watch, embed) -> state
function parseAnyUrl(text) {
  let normalized = String(text || '').trim();
  if (!/^https?:\/\//i.test(normalized)) normalized = 'https://' + normalized.replace(/^\/\//, '');
  const video = youtubeUrlInfo(normalized);
  if (!video) return null;
  const t = normalized.match(/[?&](?:t|start)=(\d+)/);
  return { id: video.id, start: t ? parseInt(t[1], 10) : null };
}

function withClipMarker(href) {
  const info = youtubeUrlInfo(href);
  if (!info) return null;
  const u = new URL(href);
  u.searchParams.set('ytl', '1');
  return u.href;
}

const youtubeTitleCache = new Map();
const youtubeTitleRequests = new Map();

function fetchYouTubeTitle(videoId) {
  if (youtubeTitleCache.has(videoId)) return Promise.resolve(youtubeTitleCache.get(videoId));
  if (youtubeTitleRequests.has(videoId)) return youtubeTitleRequests.get(videoId);
  const endpoint = new URL('https://www.youtube.com/oembed');
  endpoint.searchParams.set('url', `https://www.youtube.com/watch?v=${videoId}`);
  endpoint.searchParams.set('format', 'json');
  const request = Promise.resolve().then(() => fetch(endpoint.href)).then((response) => {
    if (!response.ok) throw new Error('Could not retrieve the video title.');
    return response.json();
  }).then((data) => {
    const title = typeof data.title === 'string' ? data.title : '';
    if (title) youtubeTitleCache.set(videoId, title);
    return title;
  }).finally(() => youtubeTitleRequests.delete(videoId));
  youtubeTitleRequests.set(videoId, request);
  return request;
}

function buildLink(s) {
  if (s.provider === 'facebook') {
    const base = new URL(s.href || s.id);
    base.searchParams.set('fbl', '1');
    return updateMediaClipUrl(base.href, s) || base.href;
  }
  const p = new URLSearchParams();
  if (s.start != null) p.set('t', s.start);
  if (s.end != null) p.set('end', s.end);
  if (s.loop) p.set('loop', '1');
  if (s.mute) p.set('mute', '1');
  if (s.speed !== 1) p.set('speed', s.speed);
  p.set('ytl', '1');
  return `https://youtu.be/${s.id}?${p}`;
}

function updateClipUrl(href, s) {
  const u = new URL(href);
  if (parseLink(href)?.id !== s.id) return null;
  for (const key of ['t', 'start', 'end', 'loop', 'mute', 'speed', 'ytl']) u.searchParams.delete(key);
  if (s.start != null) u.searchParams.set('t', String(Math.floor(s.start)));
  if (s.end != null) u.searchParams.set('end', String(Math.floor(s.end)));
  if (s.loop) u.searchParams.set('loop', '1');
  if (s.mute) u.searchParams.set('mute', '1');
  if (s.speed !== 1) u.searchParams.set('speed', String(s.speed));
  u.searchParams.set('ytl', '1');
  return u.toString();
}

const MARKDOWN_LINK_DESTINATION = /\[([^\]\n]*)\]\(\s*(<https?:\/\/[^>\n]+>|https?:\/\/[^\s)\n]+)(?:\s+[^)\n]*)?\)/g;
const MARKDOWN_AUTOLINK = /<(https?:\/\/[^>\n]+)>/g;
const BARE_YOUTUBE_URL = /https?:\/\/[^\s<>()\[\]]+/g;
const TIME_RANGE = /\b(?:\d{1,3}:)?\d{1,3}:\d{2}\s*[–—-]\s*(?:\d{1,3}:)?\d{1,3}:\d{2}\b/;

function ignoredSourceRanges(text) {
  const ranges = [];
  for (const regex of [/(`+)[^`\n]*?\1/g, /<\/?[A-Za-z][A-Za-z0-9-]*(?=[\s>/])[^>\n]*>/g]) {
    regex.lastIndex = 0;
    let match;
    while ((match = regex.exec(text))) ranges.push([match.index, match.index + match[0].length]);
  }
  return ranges;
}

function overlapsRange(ranges, from, to) {
  return ranges.some(([a, b]) => from < b && to > a);
}

function markdownFenceRanges(lineCount, getLine) {
  const ranges = [];
  let fence = null, fenceStart = 0;
  for (let lineNo = 1; lineNo <= lineCount; lineNo++) {
    const text = getLine(lineNo - 1);
    if (!fence) {
      const opening = text.match(/^\s{0,3}(`{3,}|~{3,})([^`]*)?$/);
      if (opening) { fence = { char: opening[1][0], length: opening[1].length }; fenceStart = lineNo - 1; }
    } else {
      const closing = text.match(/^\s{0,3}(`{3,}|~{3,})\s*$/);
      if (closing && closing[1][0] === fence.char && closing[1].length >= fence.length) {
        ranges.push([fenceStart, lineNo]);
        fence = null;
      }
    }
  }
  if (fence) ranges.push([fenceStart, lineCount]);
  return ranges;
}

function makeLinkLabel(base, s, useTime) {
  let label = base || '';
  if (useTime) {
    const range = fmt(s.start) + '-' + fmt(s.end);
    if (TIME_RANGE.test(label)) label = label.replace(TIME_RANGE, range);
    else label = label ? label + ' ' + range : range;
  }
  return label;
}

function markdownLabel(existing, s, title, useTitle, useTime, fallback) {
  const base = useTitle ? title : existing;
  const label = makeLinkLabel(base || fallback || '', s, useTime);
  return useTitle ? label.replace(/([\\[\]])/g, '\\$1') : label;
}

function canonicalUrl(href) {
  try { return new URL(href).href; } catch (e) { return null; }
}

function findSourceDestination(editor, source, href) {
  if (!editor || !source || !href) return null;
  const wanted = canonicalUrl(href);
  if (!wanted) return null;
  const start = Math.max(0, source.lineStart | 0);
  const end = Math.min(editor.lineCount() - 1, source.lineEnd | 0);
  const matches = [];
  for (let lineNo = start; lineNo <= end; lineNo++) {
    const line = editor.getLine(lineNo);
    const markdownRanges = [];
    const autolinkRanges = [];
    const ignored = ignoredSourceRanges(line);
    const markdownRegex = new RegExp(MARKDOWN_LINK_DESTINATION.source, 'g');
    let match;
    while ((match = markdownRegex.exec(line))) {
      markdownRanges.push([match.index, match.index + match[0].length]);
      if (overlapsRange(ignored, match.index, match.index + match[0].length)) continue;
      const label = match[1];
      const captured = match[2];
      const wrapped = captured.startsWith('<') && captured.endsWith('>');
      const raw = wrapped ? captured.slice(1, -1) : captured;
      if (canonicalUrl(raw) !== wanted) continue;
      const openerAt = match[0].indexOf('](');
      const destination = match[0].slice(openerAt + 2);
      const leadingSpace = destination.match(/^\s*/)[0].length;
      const capturedAt = match.index + openerAt + 2 + leadingSpace;
      const ch = capturedAt + (wrapped ? 1 : 0);
      matches.push({
        from: { line: lineNo, ch: match.index },
        to: { line: lineNo, ch: match.index + match[0].length },
        kind: 'markdown', text: match[0], label, labelFrom: 1, labelTo: 1 + label.length,
        urlFrom: ch - match.index, urlTo: ch - match.index + raw.length,
      });
    }
    const autolinkRegex = new RegExp(MARKDOWN_AUTOLINK.source, 'g');
    let autolink;
    while ((autolink = autolinkRegex.exec(line))) {
      const range = [autolink.index, autolink.index + autolink[0].length];
      autolinkRanges.push(range);
      if (overlapsRange(ignored, range[0], range[1]) || overlapsRange(markdownRanges, range[0], range[1]) || canonicalUrl(autolink[1]) !== wanted) continue;
      matches.push({
        kind: 'autolink', text: autolink[0], href: autolink[1],
        from: { line: lineNo, ch: range[0] }, to: { line: lineNo, ch: range[1] },
      });
    }
    const bareRegex = new RegExp(BARE_YOUTUBE_URL.source, 'g');
    let bare;
    while ((bare = bareRegex.exec(line))) {
      let raw = bare[0];
      while (/[.,!?;:]$/.test(raw)) raw = raw.slice(0, -1);
      const from = bare.index, to = from + raw.length;
      if (!raw || overlapsRange(ignored, from, to) || overlapsRange(markdownRanges, from, to) || overlapsRange(autolinkRanges, from, to) || canonicalUrl(raw) !== wanted) continue;
      matches.push({
        kind: 'bare', text: raw,
        from: { line: lineNo, ch: from }, to: { line: lineNo, ch: to },
      });
    }
  }
  matches.sort((a, b) => a.from.line - b.from.line || a.from.ch - b.from.ch);
  if (source.position) {
    const candidates = matches.filter((target) => target.from.line === source.position.line);
    const distance = (target) => source.position.ch < target.from.ch ? target.from.ch - source.position.ch
      : source.position.ch > target.to.ch ? source.position.ch - target.to.ch : 0;
    candidates.sort((a, b) => distance(a) - distance(b));
    if (candidates.length && (candidates.length === 1 || distance(candidates[0]) < distance(candidates[1]))) return candidates[0];
  }
  if (Number.isInteger(source.occurrence)) return matches[source.occurrence] || null;
  return matches.length === 1 ? matches[0] : null;
}

function replaceSourceLink(target, href, label) {
  if (!target || label == null || !href) return null;
  const edits = [
    { from: target.labelFrom, to: target.labelTo, text: label },
    { from: target.urlFrom, to: target.urlTo, text: href },
  ].sort((a, b) => b.from - a.from);
  let text = target.text;
  for (const edit of edits) text = text.slice(0, edit.from) + edit.text + text.slice(edit.to);
  return text;
}

function convertSourceLink(target, href) {
  if (!target || !href) return null;
  if (target.kind === 'markdown') return replaceSourceLink(target, href, target.label);
  if (target.kind === 'autolink') return `[${target.href}](${href})`;
  return `[${target.text}](${href})`;
}

function fmt(t) {
  t = Math.max(0, Math.floor(t || 0));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  const mm = h ? String(m).padStart(2, '0') : String(m);
  return (h ? h + ':' : '') + mm + ':' + String(s).padStart(2, '0');
}

/* ---------- tiny DOM helper ---------- */

function el(tag, cls, text, parent) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  if (parent) parent.appendChild(e);
  return e;
}

/* ---------- YouTube IFrame API loader ---------- */

let ytPromise = null;
function loadYT() {
  if (window.YT && window.YT.Player) return Promise.resolve();
  if (!ytPromise) {
    ytPromise = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        ytPromise = null;
        reject(new Error('YouTube player API timed out.'));
      }, 12000);
      const prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => {
        clearTimeout(timeout);
        try { if (prev) prev(); } finally { resolve(); }
      };
      const s = document.createElement('script');
      s.src = 'https://www.youtube.com/iframe_api';
      s.onerror = () => {
        clearTimeout(timeout);
        ytPromise = null;
        reject(new Error('Could not load the YouTube player API.'));
      };
      document.head.appendChild(s);
    });
  }
  return ytPromise;
}

/* ---------- iOS: YouTube via a hosted https page (Obsidian iOS origin capacitor://localhost gives error 153) ---------- */

// Set to the published GitHub Pages URL for docs/player/index.html.
const HOSTED_PAGE = 'https://hbf.github.io/obsidian-youtube-looper/player/';
const HOSTED_ORIGIN = new URL(HOSTED_PAGE).origin;
const useHosted = () => location.origin.startsWith('capacitor:');

// Minimal stand-in for YT.Player (only the methods this plugin uses), driven by postMessage.
function createHostedPlayer(host, videoId, start, rate, muted, events) {
  const frame = document.createElement('iframe');
  frame.setAttribute('allow', 'autoplay; encrypted-media; picture-in-picture');
  frame.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
  // iOS may require a gesture inside the YouTube frame; let the user tap it immediately.
  frame.style.pointerEvents = 'auto';
  const u = new URL(HOSTED_PAGE);
  u.searchParams.set('v', videoId);
  if (start > 0) u.searchParams.set('t', String(start));
  if (rate !== 1) u.searchParams.set('rate', String(rate));
  if (muted) u.searchParams.set('mute', '1');
  frame.src = u.href;
  host.appendChild(frame);

  const st = { time: 0, duration: 0, state: -1, title: '' };
  let ready = false;
  const send = (d) => frame.contentWindow && frame.contentWindow.postMessage(Object.assign({ source: 'ytl' }, d), HOSTED_ORIGIN);
  const onMsg = (e) => {
    if (e.origin !== HOSTED_ORIGIN || e.source !== frame.contentWindow) return;
    const m = e.data;
    if (!m || m.source !== 'ytl-player') return;
    if (m.type === 'loaded') send({ cmd: 'configure', url: cleanFacebookVideoUrl(videoUrl), start: start, mute: muted });
    else if (m.type === 'ready') { ready = true; if (events.onReady) events.onReady(); }
    else if (m.type === 'status') {
      st.time = m.time; st.duration = m.duration;
      if (m.title) st.title = m.title;
      if (m.state !== st.state) { st.state = m.state; if (events.onStateChange) events.onStateChange({ data: m.state }); }
    } else if (m.type === 'autoplay-blocked' && events.onAutoplayBlocked) events.onAutoplayBlocked();
    else if (m.type === 'error' && events.onError) events.onError({ data: m.code });
  };
  window.addEventListener('message', onMsg);
  const poll = setInterval(() => { if (ready) send({ cmd: 'status' }); }, 100);

  return {
    getCurrentTime: () => st.time,
    getDuration: () => st.duration,
    getTitle: () => st.title,
    getPlayerState: () => st.state,
    playVideo: () => send({ cmd: 'play' }),
    pauseVideo: () => send({ cmd: 'pause' }),
    seekTo: (t) => { st.time = t; send({ cmd: 'seek', time: t }); },
    setPlaybackRate: (r) => send({ cmd: 'rate', rate: r }),
    mute: () => send({ cmd: 'mute' }),
    unMute: () => send({ cmd: 'unmute' }),
    setInteractive: (enabled) => { frame.style.pointerEvents = enabled ? 'auto' : 'none'; },
    destroy() { clearInterval(poll); window.removeEventListener('message', onMsg); frame.remove(); },
  };
}

function createHostedFacebookPlayer(host, videoUrl, start, muted, events) {
  const frame = document.createElement('iframe');
  frame.setAttribute('allow', 'autoplay; encrypted-media; picture-in-picture; web-share');
  frame.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
  frame.style.pointerEvents = 'auto';
  const u = new URL(HOSTED_PAGE);
  u.searchParams.set('provider', 'facebook');
  frame.src = u.href;
  host.appendChild(frame);

  const st = { time: 0, duration: 0, state: -1 };
  let ready = false;
  const send = (d) => frame.contentWindow && frame.contentWindow.postMessage(Object.assign({ source: 'ytl' }, d), HOSTED_ORIGIN);
  const onMsg = (e) => {
    if (e.origin !== HOSTED_ORIGIN || e.source !== frame.contentWindow) return;
    const m = e.data;
    if (!m || m.source !== 'ytl-player') return;
    if (m.type === 'loaded') send({ cmd: 'configure', url: cleanFacebookVideoUrl(videoUrl), start: start, mute: muted });
    else if (m.type === 'ready') { ready = true; if (events.onReady) events.onReady(); }
    else if (m.type === 'status') {
      st.time = Number(m.time) || 0; st.duration = Number(m.duration) || 0;
      if (m.state !== st.state) { st.state = m.state; if (events.onStateChange) events.onStateChange({ data: m.state }); }
    } else if (m.type === 'error' && events.onError) events.onError({ data: m.code });
  };
  window.addEventListener('message', onMsg);
  const poll = setInterval(() => { if (ready) send({ cmd: 'status' }); }, 100);
  return {
    getCurrentTime: () => st.time,
    getDuration: () => st.duration,
    getTitle: () => '',
    getPlayerState: () => st.state,
    playVideo: () => send({ cmd: 'play' }),
    pauseVideo: () => send({ cmd: 'pause' }),
    seekTo: (t) => { st.time = t; send({ cmd: 'seek', time: t }); },
    setPlaybackRate: () => {},
    mute: () => send({ cmd: 'mute' }),
    unMute: () => send({ cmd: 'unmute' }),
    setInteractive: (enabled) => { frame.style.pointerEvents = enabled ? 'auto' : 'none'; },
    destroy() { clearInterval(poll); window.removeEventListener('message', onMsg); frame.remove(); },
  };
}

/* ---------- fullscreen overlay: viewer + editor ---------- */

let current = null; // { close() }

function openOverlay(init, startInEdit, source) {
  if (current) current.close();

  const s = Object.assign({ provider: 'youtube', id: null, href: null, start: null, end: null, loop: true, mute: false, speed: 1, title: '' }, init);
  let edit = !!startInEdit;
  let mode = 'play';          // 'start' | 'end' | 'play' (edit mode)
  let player = null, timer = null;
  let duration = 0, pos = 0, holdUntil = 0, dragging = false;
  let loadWatchdog = null;
  let directTapTimer = null;
  const sourceTarget = source && source.getTarget ? source.getTarget() : null;

  // Links are often opened from an Obsidian editor with its soft keyboard active.
  const focused = document.activeElement;
  if (focused && focused !== document.body && typeof focused.blur === 'function') focused.blur();

  const root = el('div', 'ytl-overlay', null, document.body);

  // top bar
  const top = el('div', 'ytl-top', null, root);
  const editBtn = el('button', 'ytl-btn', '✎', top);
  el('div', 'ytl-spacer', null, top);
  const closeBtn = el('button', 'ytl-btn', '✕', top);

  // url row (only when no video loaded yet)
  const urlRow = el('div', 'ytl-row', null, root);
  const urlIn = el('input', 'ytl-input', null, urlRow);
  urlIn.placeholder = 'Paste a YouTube or Facebook video URL';
  const loadBtn = el('button', 'ytl-btn', 'Load', urlRow);

  const stage = el('div', 'ytl-stage', null, root);
  const msg = el('div', 'ytl-msg', null, root);

  // playback controls
  const bar = el('div', 'ytl-row', null, root);
  const playBtn = el('button', 'ytl-btn', '▶', bar);
  const label = el('span', 'ytl-time', '0:00', bar);
  const range = el('input', 'ytl-range', null, bar);
  range.type = 'range'; range.step = 0.1; range.min = 0; range.max = 100; range.value = 0;

  // nudge and speed (view and edit mode)
  const nudges = el('div', 'ytl-row', null, root);
  [-60, -10, -1, 1, 10, 60].forEach((d) => {
    const b = el('button', 'ytl-btn ytl-grow ytl-small', (d > 0 ? '+' : '−') + Math.abs(d) + 's', nudges);
    b.onclick = () => nudge(d);
  });
  const speedRow = el('div', 'ytl-row', null, root);
  const speedBtns = RATES.map((r) => {
    const b = el('button', 'ytl-btn ytl-grow ytl-small', r + '×', speedRow);
    b.onclick = () => { s.speed = r; if (player) player.setPlaybackRate(r); refresh(); };
    return b;
  });

  // edit panel
  const panel = el('div', 'ytl-panel', null, root);
  let useTitle = false, useTime = true;
  const checkbox = (label, value, parent, onChange) => {
    const wrapper = el('label', 'ytl-toggle', null, parent);
    const input = el('input', null, null, wrapper);
    input.type = 'checkbox'; input.checked = value;
    el('span', null, label, wrapper);
    input.onchange = () => onChange(input.checked);
    return input;
  };
  const modes = el('div', 'ytl-row', null, panel);
  const startBtn = el('button', 'ytl-btn ytl-grow', 'Start', modes);
  const endBtn = el('button', 'ytl-btn ytl-grow', 'End', modes);
  const playModeBtn = el('button', 'ytl-btn ytl-grow', 'Play', modes);
  const actionArea = el('div', 'ytl-actions-area', null, panel);
  const actions = el('div', 'ytl-action-buttons', null, actionArea);
  const copyBtn = el('button', 'ytl-btn', 'Copy Link & Close', actions);
  const updateBtn = el('button', 'ytl-btn', 'Update & Close', actions);
  const actionToggles = el('div', 'ytl-toggles ytl-action-toggles', null, actionArea);
  const titleInput = checkbox('Use Title', useTitle, actionToggles, (value) => { useTitle = value; refresh(); });
  const timeInput = checkbox('Use Time', useTime, actionToggles, (value) => { useTime = value; refresh(); });
  const opts = el('div', 'ytl-toggles', null, panel);
  const loopInput = checkbox('Loop', s.loop, opts, (value) => { s.loop = value; refresh(); });
  const muteInput = checkbox('Mute', s.mute, opts, (value) => { s.mute = value; if (player) (s.mute ? player.mute() : player.unMute()); refresh(); });

  const valid = () => s.start != null && s.end != null && s.start < s.end;

  function bounds() {
    if (!edit && s.start != null && s.end != null && s.end > s.start) return [s.start, s.end];
    return [0, duration || 100];
  }

  function refresh() {
    root.classList.toggle('ytl-edit', edit);
    urlRow.style.display = s.id ? 'none' : '';
    editBtn.classList.toggle('ytl-on', edit);
    const [lo, hi] = bounds();
    range.min = lo; range.max = hi;
    if (!dragging) range.value = Math.min(Math.max(pos, lo), hi);
    label.textContent = fmt(pos) + ' / ' + fmt(hi);
    startBtn.textContent = 'Start ' + (s.start != null ? fmt(s.start) : '–');
    endBtn.textContent = 'End ' + (s.end != null ? fmt(s.end) : '–');
    startBtn.classList.toggle('ytl-on', mode === 'start');
    endBtn.classList.toggle('ytl-on', mode === 'end');
    playModeBtn.classList.toggle('ytl-on', mode === 'play');
    startBtn.setAttribute('aria-pressed', String(mode === 'start'));
    endBtn.setAttribute('aria-pressed', String(mode === 'end'));
    playModeBtn.setAttribute('aria-pressed', String(mode === 'play'));
    playModeBtn.title = 'Play mode: scrubbing moves the playback head without changing Start or End.';
    titleInput.checked = useTitle; timeInput.checked = useTime;
    loopInput.checked = s.loop; muteInput.checked = s.mute;
    titleInput.disabled = !s.title;
    titleInput.title = s.title ? 'Use the video title as the link text.' : (s.provider === 'facebook' ? 'Facebook does not provide a title through this player.' : 'The YouTube title is not available yet.');
    copyBtn.disabled = !valid() || (useTitle && !s.title);
    updateBtn.disabled = !valid() || !sourceTarget || (useTitle && !s.title);
    updateBtn.title = sourceTarget ? 'Update the source Markdown link and close the player.' : 'Update is available when this player was opened from a Markdown link.';
    copyBtn.title = useTitle && !s.title ? 'The video title is not available yet.' : '';
    speedRow.style.display = s.provider === 'facebook' ? 'none' : '';
    speedBtns.forEach((b, i) => b.classList.toggle('ytl-on', RATES[i] === s.speed));
  }

  function seek(t) {
    t = Math.min(Math.max(Math.floor(t), 0), duration || Math.floor(t));
    pos = t; holdUntil = Date.now() + 500;
    if (player) player.seekTo(t, true);
  }

  // user-initiated seek: in edit mode it pauses and assigns the value of the active mode
  function afterUserSeek() {
    if (!edit) return;
    if (player) player.pauseVideo();
    if (mode === 'start') s.start = Math.floor(pos);
    if (mode === 'end') s.end = Math.floor(pos);
  }

  function nudge(d) { seek(pos + d); afterUserSeek(); refresh(); }

  function enterMode(m) {
    if ((m === 'start' || m === 'end') && player && player.getPlayerState() === 1) player.pauseVideo();
    mode = m;
    if (m === 'start' || m === 'end') {
      if (s[m] == null) s[m] = Math.floor(pos);
      else seek(s[m]);
    }
    refresh();
  }

  function tick() {
    if (!player || !player.getCurrentTime) return;
    const title = player.getTitle ? player.getTitle() : '';
    if (title && title !== s.title) { s.title = title; refresh(); }
    if (!duration) duration = player.getDuration() || 0;
    if (Date.now() > holdUntil) pos = player.getCurrentTime();
    const playing = player.getPlayerState() === 1;
    const clipEnd = s.end != null && (!edit || valid());
    if (playing && clipEnd && pos >= s.end) {
      if (s.loop) seek(s.start || 0); else player.pauseVideo();
    }
    refresh();
  }

  function showError(text) {
    console.log('[youtube-looper] player error:', text);
    clearTimeout(loadWatchdog);
    clearTimeout(directTapTimer);
    msg.replaceChildren();
    el('span', null, text, msg);
    el('br', null, null, msg);
    const retry = el('button', 'ytl-btn', 'Retry', msg);
    retry.onclick = () => {
      msg.textContent = 'Retrying…';
      load();
    };
    el('span', null, ' ', msg);
    const a = el('a', null, 'Open on YouTube', msg);
    a.href = s.provider === 'facebook' ? cleanFacebookVideoUrl(s.id) : `https://youtu.be/${s.id}` + (s.start ? `?t=${s.start}` : '');
    a.textContent = s.provider === 'facebook' ? 'Open on Facebook' : 'Open on YouTube';
    a.target = '_blank';
    a.rel = 'noopener';
  }

  function watchLoading() {
    clearTimeout(loadWatchdog);
    loadWatchdog = setTimeout(() => {
      if (!player) return;
      const state = player.getPlayerState();
      if (state === 1 || state === 2 || state === 0) return;
      const time = player.getCurrentTime();
      const length = player.getDuration();
      console.log('[youtube-looper] load timeout', 'state', state, 'time', time, 'duration', length);
      setPlayerInteractive(true);
      if (s.provider === 'facebook') {
        showError(state === 3
          ? 'Facebook is still buffering. Retry, or open the video on Facebook.'
          : 'Facebook did not start. Tap the player controls directly, retry, or open the video on Facebook.');
      } else {
        showError(state === 3
          ? 'YouTube is buffering. Manually scrub its timeline slightly, then tap its Play button directly. Or open the video in YouTube.'
          : 'YouTube did not start (player state ' + state + '). Tap YouTube’s Play button directly or retry.');
      }
    }, 18000);
  }

  function offerDirectTap() {
    clearTimeout(directTapTimer);
    directTapTimer = setTimeout(() => {
      if (!player) return;
      const state = player.getPlayerState();
      if (state === 1 || state === 2 || state === 0) return;
      setPlayerInteractive(true);
      msg.textContent = 'Still loading? Manually scrub YouTube’s timeline slightly, then tap its Play button directly.';
    }, 4500);
  }

  function setPlayerInteractive(enabled) {
    if (!player) return;
    if (player.setInteractive) player.setInteractive(enabled);
    else if (player.getIframe) {
      const frame = player.getIframe();
      if (frame) frame.style.pointerEvents = enabled ? 'auto' : 'none';
    }
  }

  async function load() {
    if (!s.id) { refresh(); return; }
    const titleVideoId = s.id;
    if (s.provider === 'youtube' && !useHosted()) fetchYouTubeTitle(titleVideoId).then((title) => {
      if (s.id === titleVideoId && title) { s.title = title; refresh(); }
    }).catch(() => { /* Title is optional; playback can continue without it. */ });
    clearTimeout(loadWatchdog);
    clearTimeout(directTapTimer);
    if (player) { player.destroy(); player = null; }
    stage.replaceChildren();
    msg.textContent = 'Loading video…';
    const events = {
      onReady: () => {
        console.log('[youtube-looper] player ready');
        msg.textContent = useHosted() ? 'If it stays loading, manually scrub YouTube’s timeline, then tap Play directly.' : '';
        if (s.mute) player.mute(); else player.unMute();
        if (s.provider === 'youtube') {
          player.setPlaybackRate(s.speed);
          duration = player.getDuration() || 0;
          player.playVideo();
        } else {
          duration = player.getDuration() || 0;
          msg.textContent = 'Tap Play below or use the Facebook player controls. Only public videos can be embedded.';
          setPlayerInteractive(true);
        }
        if (s.provider === 'youtube') {
          watchLoading();
          offerDirectTap();
        }
      },
      onStateChange: (e) => {
        console.log('[youtube-looper] player state', e.data);
        playBtn.textContent = e.data === 1 ? '⏸' : '▶';
        if (e.data === 1) {
          clearTimeout(loadWatchdog);
          clearTimeout(directTapTimer);
          msg.textContent = '';
          if (s.provider === 'youtube') setPlayerInteractive(false);
          if (s.provider === 'youtube') player.setPlaybackRate(s.speed);
        } else if (e.data === 3 || (s.provider === 'youtube' && (e.data === -1 || e.data === 5))) {
          watchLoading();
          if (s.provider === 'youtube') offerDirectTap();
        }
        if (e.data === 0 && s.loop) { seek(s.start || 0); player.playVideo(); }
      },
      onError: (e) => showError(s.provider === 'facebook'
        ? ({ 'bad-facebook-url': 'This Facebook video URL is not supported.', 'sdk-load': 'Could not load Facebook’s player. Check the connection and retry.', 'sdk-timeout': 'Facebook’s player SDK did not respond. Retry or open the video on Facebook.', 'sdk-init': 'Facebook could not initialize the player. Retry or open the video on Facebook.', 'player-timeout': 'Facebook did not create a player. Check that the video is public, then retry or open it on Facebook.', 'embed-error': 'Facebook could not embed this video. It may be private or unavailable.', 'player-control': 'Facebook did not accept a playback command. Use the player controls directly.' }[e.data] || ('Facebook player error ' + e.data + '.'))
        : (ERRORS[e.data] || ('YouTube error ' + e.data + '.'))),
      onAutoplayBlocked: () => {
        console.log('[youtube-looper] autoplay blocked');
        clearTimeout(loadWatchdog);
        clearTimeout(directTapTimer);
        setPlayerInteractive(true);
        msg.textContent = 'Autoplay was blocked. Use YouTube’s Play control.';
      },
    };
    if (s.provider === 'facebook') {
      player = createHostedFacebookPlayer(stage, s.id, s.start || 0, s.mute, events);
    } else if (useHosted()) {
      player = createHostedPlayer(stage, s.id, s.start || 0, s.speed, s.mute, events);
    } else {
      try {
        await loadYT();
        const q = new URLSearchParams({ enablejsapi: 1, controls: 1, playsinline: 1, rel: 0, modestbranding: 1, disablekb: 1,
                                        fs: 0, iv_load_policy: 3, autoplay: 0, start: s.start || 0 });
        const h = el('iframe', null, null, stage);
        h.setAttribute('allow', 'autoplay; encrypted-media; picture-in-picture');
        h.src = `https://www.youtube.com/embed/${s.id}?${q}`;
        player = new window.YT.Player(h, { events });
      } catch (e) {
        showError('Could not start the YouTube player. Check your connection and retry.');
        return;
      }
    }
    if (s.provider === 'youtube') watchLoading();
    refresh();
  }

  // wiring
  editBtn.onclick = () => { edit = !edit; mode = 'play'; seek(pos); refresh(); };
  closeBtn.onclick = () => close();
  loadBtn.onclick = () => {
    const p = parseAnyMediaUrl(urlIn.value);
    if (!p) { msg.textContent = 'Not a supported YouTube or Facebook video URL.'; return; }
    Object.assign(s, p, { end: p.end ?? null, title: p.title || '' }); mode = 'play'; load();
  };
  playBtn.onclick = () => {
    if (!player) return;
    if (player.getPlayerState() === 1) player.pauseVideo(); else player.playVideo();
  };
  range.oninput = () => { dragging = true; label.textContent = fmt(range.value) + ' / ' + fmt(range.max); };
  range.onchange = () => { dragging = false; seek(+range.value); afterUserSeek(); refresh(); };
  startBtn.onclick = () => enterMode('start');
  endBtn.onclick = () => enterMode('end');
  playModeBtn.onclick = () => enterMode('play');
  copyBtn.onclick = async () => {
    const providerName = s.provider === 'facebook' ? 'Facebook' : 'YouTube';
    const label = markdownLabel('', s, s.title, useTitle, useTime, providerName);
    const link = `[${label}](${buildLink(s)})`;
    try { await navigator.clipboard.writeText(link); }
    catch (e) {
      const ta = el('textarea', null, link, document.body);
      ta.select(); document.execCommand('copy'); ta.remove();
    }
    close();
  };
  updateBtn.onclick = () => {
    const target = source && source.getTarget ? source.getTarget() : null;
    const href = source && source.href;
    const replacement = href && updateMediaClipUrl(href, s);
    const label = target && markdownLabel(target.label, s, s.title, useTitle, useTime, target.label);
    if (!target || !replacement || !source.replace) return;
    const linkText = replaceSourceLink(target, replacement, label);
    if (!source.replace(target, linkText)) return;
    source.href = replacement;
    close();
  };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);

  function close() {
    clearInterval(timer); clearTimeout(loadWatchdog); clearTimeout(directTapTimer);
    document.removeEventListener('keydown', onKey);
    if (player && player.destroy) player.destroy();
    root.remove();
    if (current && current.root === root) current = null;
  }

  current = { root, close };
  timer = setInterval(tick, 100);
  refresh();
  load();
}

/* ---------- Live Preview thumbnails and link conversion buttons ---------- */

const liveEditorViews = new Set();
const readingSources = new WeakMap();

function livePreviewDecorations() {
  const { ViewPlugin, Decoration, WidgetType } = require('@codemirror/view');

  class Thumb extends WidgetType {
    constructor(href, id) { super(); this.href = href; this.id = id; }
    eq(o) { return o.href === this.href; }
    toDOM() {
      const thumb = el('span', 'ytl-thumb');
      thumb.setAttribute('data-ytl-href', this.href);
      const img = el('img', null, null, thumb);
      img.src = `https://i.ytimg.com/vi/${this.id}/hqdefault.jpg`;
      return thumb;
    }
    ignoreEvent() { return false; }
  }

  class FacebookBadge extends WidgetType {
    constructor(href) { super(); this.href = href; }
    eq(other) { return other.href === this.href; }
    toDOM() {
      const badge = el('span', 'ytl-facebook-badge', '▶ Facebook clip');
      badge.setAttribute('data-ytl-href', this.href);
      return badge;
    }
    ignoreEvent() { return false; }
  }

  class ConvertButton extends WidgetType {
    constructor(href) { super(); this.href = href; }
    eq(other) { return other.href === this.href; }
    toDOM() {
      const button = el('button', 'ytl-convert-btn', '+');
      button.type = 'button';
      button.title = 'Convert to a video clip link';
      button.setAttribute('aria-label', 'Convert to a video clip link');
      button.setAttribute('data-ytl-convert-href', this.href);
      return button;
    }
    ignoreEvent() { return false; }
  }

  function build(view, codeRanges) {
    const ranges = [];
    for (const { from, to } of view.visibleRanges) {
      const text = view.state.doc.sliceString(from, to);
      const markdownRanges = [];
      const autolinkRanges = [];
      const ignored = ignoredSourceRanges(text);
      const editor = {
        lineCount: () => view.state.doc.lines,
        getLine: (lineNo) => view.state.doc.line(lineNo + 1).text,
      };
      MARKDOWN_LINK_DESTINATION.lastIndex = 0;
      let m;
      while ((m = MARKDOWN_LINK_DESTINATION.exec(text))) {
        const lineNo = view.state.doc.lineAt(from + m.index).number - 1;
        if (overlapsRange(codeRanges, lineNo, lineNo + 1)) continue;
        markdownRanges.push([m.index, m.index + m[0].length]);
        if (overlapsRange(ignored, m.index, m.index + m[0].length)) continue;
        const captured = m[2];
        const href = captured.startsWith('<') && captured.endsWith('>') ? captured.slice(1, -1) : captured;
        const video = mediaUrlInfo(href);
        if (!video) continue;
        const clip = parseMediaLink(href);
        const sourceLine = view.state.doc.lineAt(from + m.index).number - 1;
        const docPosition = from + m.index + m[0].length;
        const sourceDocLine = view.state.doc.lineAt(docPosition);
        const source = { lineStart: sourceLine, lineEnd: sourceLine, position: { line: sourceLine, ch: docPosition - sourceDocLine.from } };
        if (!clip && !findSourceDestination(editor, source, href)) continue;
        const widget = clip ? (clip.provider === 'facebook' ? new FacebookBadge(href) : new Thumb(href, clip.id)) : new ConvertButton(href);
        ranges.push(Decoration.widget({ widget, side: 1 }).range(from + m.index + m[0].length));
      }
      MARKDOWN_AUTOLINK.lastIndex = 0;
      while ((m = MARKDOWN_AUTOLINK.exec(text))) {
        const lineNo = view.state.doc.lineAt(from + m.index).number - 1;
        if (overlapsRange(codeRanges, lineNo, lineNo + 1)) continue;
        const range = [m.index, m.index + m[0].length];
        autolinkRanges.push(range);
        if (overlapsRange(ignored, range[0], range[1]) || overlapsRange(markdownRanges, range[0], range[1])) continue;
        const video = mediaUrlInfo(m[1]);
        if (!video) continue;
        const sourceLine = lineNo;
        const docPosition = from + m.index + m[0].length;
        const position = view.state.doc.lineAt(docPosition);
        const target = findSourceDestination(editor, {
          lineStart: sourceLine, lineEnd: sourceLine,
          position: { line: sourceLine, ch: docPosition - position.from },
        }, m[1]);
        if (video.hasClip) ranges.push(Decoration.widget({ widget: video.provider === 'facebook' ? new FacebookBadge(m[1]) : new Thumb(m[1], video.id), side: 1 }).range(from + m.index + m[0].length));
        else if (target) ranges.push(Decoration.widget({ widget: new ConvertButton(m[1]), side: 1 }).range(from + m.index + m[0].length));
      }
      BARE_YOUTUBE_URL.lastIndex = 0;
      while ((m = BARE_YOUTUBE_URL.exec(text))) {
        const lineNo = view.state.doc.lineAt(from + m.index).number - 1;
        if (overlapsRange(codeRanges, lineNo, lineNo + 1)) continue;
        let href = m[0];
        while (/[.,!?;:]$/.test(href)) href = href.slice(0, -1);
        if (!href || overlapsRange(ignored, m.index, m.index + href.length) || overlapsRange(markdownRanges, m.index, m.index + href.length) || overlapsRange(autolinkRanges, m.index, m.index + href.length)) continue;
        if (!mediaUrlInfo(href)) continue;
        const sourceLine = view.state.doc.lineAt(from + m.index).number - 1;
        const docPosition = from + m.index + href.length;
        const sourceDocLine = view.state.doc.lineAt(docPosition);
        const source = { lineStart: sourceLine, lineEnd: sourceLine, position: { line: sourceLine, ch: docPosition - sourceDocLine.from } };
        if (!findSourceDestination(editor, source, href)) continue;
        ranges.push(Decoration.widget({ widget: new ConvertButton(href), side: 1 }).range(from + m.index + href.length));
      }
    }
    return Decoration.set(ranges, true);
  }

  return ViewPlugin.fromClass(class {
    constructor(view) {
      this.editorView = view;
      liveEditorViews.add(view);
      this.codeRanges = markdownFenceRanges(view.state.doc.lines, (i) => view.state.doc.line(i + 1).text);
      this.decorations = build(view, this.codeRanges);
    }
    update(u) {
      if (u.docChanged) this.codeRanges = markdownFenceRanges(u.view.state.doc.lines, (i) => u.view.state.doc.line(i + 1).text);
      if (u.docChanged || u.viewportChanged) this.decorations = build(u.view, this.codeRanges);
    }
    destroy() { liveEditorViews.delete(this.editorView); }
  }, { decorations: (v) => v.decorations });
}

/* ---------- plugin glue ---------- */

module.exports = class YouTubeLooper extends Plugin {
  onload() {
    console.log('[youtube-looper] loaded');
    // Reading view: show clip previews and conversion buttons for ordinary video URLs.
    const sourceFor = (path, lineStart, lineEnd, href, cmView, position, occurrence) => {
      if (!path || lineStart == null || lineEnd == null) return null;
      const source = { path, lineStart, lineEnd, href, position, occurrence };
      const findEditor = () => {
        const leaves = this.app.workspace.getLeavesOfType('markdown')
          .filter((leaf) => leaf.view.file && leaf.view.file.path === path);
        const leaf = cmView
          ? leaves.find((item) => item.view.editor && item.view.editor.cm === cmView)
          : leaves.find((item) => item.view === this.app.workspace.getActiveViewOfType(MarkdownView)) || (leaves.length === 1 ? leaves[0] : null);
        return leaf && leaf.view.editor;
      };
      source.getTarget = () => findSourceDestination(findEditor(), source, source.href);
      source.replace = (target, replacement) => {
        const editor = findEditor();
        if (!editor) return false;
        editor.replaceRange(replacement, target.from, target.to);
        return true;
      };
      return source;
    };

    const sourceAtElement = (element, href) => {
      const view = [...liveEditorViews].find((candidate) => candidate.dom.contains(element));
      if (!view) return null;
      try {
        const pos = view.posAtDOM(element);
        const docLine = view.state.doc.lineAt(pos);
        const line = docLine.number - 1;
        const leaf = this.app.workspace.getLeavesOfType('markdown').find((item) => item.view.editor && item.view.editor.cm === view);
        return leaf && sourceFor(leaf.view.file.path, line, line, href, view, { line, ch: pos - docLine.from });
      } catch (e) { return null; }
    };

    this.registerMarkdownPostProcessor((container, context) => {
      const occurrences = new Map();
      container.querySelectorAll('a').forEach((a) => {
        const href = a.getAttribute('href') || '';
        const video = mediaUrlInfo(href);
        if (!video) return;
        const key = canonicalUrl(a.href) || a.href;
        const occurrence = occurrences.get(key) || 0;
        occurrences.set(key, occurrence + 1);
        const p = parseMediaLink(href);
        let source = null;
        try {
          const section = context.getSectionInfo(a);
          if (section) source = sourceFor(context.sourcePath, section.lineStart, section.lineEnd, a.href, null, null, occurrence);
        } catch (e) { /* Rendered link can still be played and copied. */ }
        const target = source && source.getTarget();
        if (source) readingSources.set(a, source);
        if (p && (!target || target.kind === 'markdown')) {
          if (a.classList.contains('ytl-link')) return;
          a.classList.add('ytl-link');
          const thumb = p.provider === 'facebook'
            ? el('span', 'ytl-facebook-badge', '▶ Facebook clip')
            : el('span', 'ytl-thumb');
          if (p.provider !== 'facebook') {
            const img = el('img', null, null, thumb);
            img.loading = 'lazy';
            img.src = `https://i.ytimg.com/vi/${p.id}/hqdefault.jpg`;
          }
          a.prepend(thumb);
          if (source) readingSources.set(thumb, source);
          return;
        }
        if (!target || a.nextElementSibling?.classList.contains('ytl-convert-btn')) return;
        const button = el('button', 'ytl-convert-btn', '+');
        button.type = 'button';
        button.title = 'Convert to a video clip link';
        button.setAttribute('aria-label', 'Convert to a video clip link');
        button.setAttribute('data-ytl-convert-href', a.href);
        readingSources.set(button, source);
        a.after(button);
      });
    });

    // Live Preview: clip previews and conversion buttons in CodeMirror 6.
    this.registerEditorExtension(livePreviewDecorations());

    // Convert plain/unmarked video URLs, or open an existing clip link.
    this.registerDomEvent(document, 'click', (e) => {
      const convert = e.target.closest && e.target.closest('[data-ytl-convert-href]');
      if (convert) {
        e.preventDefault(); e.stopPropagation();
        const href = convert.getAttribute('data-ytl-convert-href');
        const source = readingSources.get(convert) || sourceAtElement(convert, href);
        const target = source && source.getTarget();
        const replacement = withMediaClipMarker(href);
        const linkText = convertSourceLink(target, replacement);
        if (target && linkText && source.replace(target, linkText)) return;
      }

      const a = e.target.closest && e.target.closest('a, [data-ytl-href]');
      const href = a && (a.getAttribute('href') || a.getAttribute('data-ytl-href') || '');
      const p = href && parseMediaLink(href);
      if (!p) return;
      const source = readingSources.get(a) || sourceAtElement(a, href);
      const target = source && source.getTarget();
      if (target && target.kind !== 'markdown') return;
      e.preventDefault(); e.stopPropagation();
      openOverlay(p, false, source);
    }, true);

    this.addCommand({
      id: 'new-from-url',
      name: 'New clip from video URL',
      callback: () => openOverlay({}, true),
    });
  }

  onunload() { if (current) current.close(); }
};
