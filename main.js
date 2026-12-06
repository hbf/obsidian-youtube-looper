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
  let u;
  try { u = new URL(href); } catch (e) { return null; }
  if (u.searchParams.get('ytl') !== '1') return null;
  const m = (u.hostname === 'youtu.be' && u.pathname.match(/^\/([\w-]{11})$/))
         || (/(^|\.)youtube\.com$/.test(u.hostname) && u.pathname.match(/^\/(?:shorts|embed)\/([\w-]{11})$/))
         || (/(^|\.)youtube\.com$/.test(u.hostname) && u.pathname === '/watch' && ['', u.searchParams.get('v')]);
  if (!m || !/^[\w-]{11}$/.test(m[1])) return null;
  const q = u.searchParams;
  const num = (k) => { const v = parseInt(q.get(k), 10); return v >= 0 ? v : null; };
  return {
    id: m[1], start: num('t') != null ? num('t') : num('start'), end: num('end'),
    loop: q.get('loop') === '1', mute: q.get('mute') === '1',
    speed: parseFloat(q.get('speed')) || 1,
  };
}

// Any YouTube URL (shorts, youtu.be, watch, embed) -> state
function parseAnyUrl(text) {
  const m = text.match(/(?:youtu\.be\/|shorts\/|embed\/|[?&]v=)([\w-]{11})/);
  if (!m) return null;
  const t = text.match(/[?&](?:t|start)=(\d+)/);
  return { id: m[1], start: t ? parseInt(t[1], 10) : null };
}

function buildLink(s) {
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

const MARKDOWN_LINK_DESTINATION = /\[([^\]\n]*)\]\(\s*(<[^>\n]+>|[^\s)]+)(?:\s+[^)\n]*)?\)/g;

function parseLabelTime(text) {
  const pieces = text.split(/[:.]/).map(Number);
  if (pieces.some((part) => !Number.isFinite(part))) return null;
  if (pieces.length === 2) return pieces[0] * 60 + pieces[1];
  if (pieces.length === 3) return pieces[0] * 3600 + pieces[1] * 60 + pieces[2];
  return null;
}

function formatLabelTime(seconds, sample) {
  const parts = sample.split(/[:.]/);
  const separators = sample.match(/[:.]/g) || [];
  const total = Math.max(0, Math.floor(seconds));
  const values = parts.length === 3
    ? [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60]
    : [Math.floor(total / 60), total % 60];
  if (values.length === 2 && total >= 3600) return fmt(total);
  return values.map((value, i) => String(value).padStart(parts[i].length, '0'))
    .reduce((out, value, i) => i ? out + separators[i - 1] + value : value, '');
}

function updateLinkLabel(label, oldState, newState) {
  const pattern = /\b((?:\d{1,3}:)?\d{1,3}[:.]\d{2})\s*([–—-])\s*((?:\d{1,3}:)?\d{1,3}[:.]\d{2})\b/g;
  const matches = [...label.matchAll(pattern)];
  if (!matches.length) return label;
  if (matches.length !== 1) return null;
  const match = matches[0];
  const oldStart = oldState.start == null ? 0 : oldState.start;
  if (parseLabelTime(match[1]) !== oldStart || parseLabelTime(match[3]) !== oldState.end) return null;
  const firstAt = match[0].indexOf(match[1]);
  const secondAt = match[0].lastIndexOf(match[3]);
  const separator = match[0].slice(firstAt + match[1].length, secondAt);
  const replacement = formatLabelTime(newState.start, match[1]) + separator + formatLabelTime(newState.end, match[3]);
  return label.slice(0, match.index) + replacement + label.slice(match.index + match[0].length);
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
    MARKDOWN_LINK_DESTINATION.lastIndex = 0;
    let match;
    while ((match = MARKDOWN_LINK_DESTINATION.exec(line))) {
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
        text: match[0], label, labelFrom: 1, labelTo: 1 + label.length,
        urlFrom: ch - match.index, urlTo: ch - match.index + raw.length,
      });
    }
  }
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

  const st = { time: 0, duration: 0, state: -1 };
  let ready = false;
  const send = (d) => frame.contentWindow && frame.contentWindow.postMessage(Object.assign({ source: 'ytl' }, d), HOSTED_ORIGIN);
  const onMsg = (e) => {
    if (e.origin !== HOSTED_ORIGIN || e.source !== frame.contentWindow) return;
    const m = e.data;
    if (!m || m.source !== 'ytl-player') return;
    if (m.type === 'ready') { ready = true; if (events.onReady) events.onReady(); }
    else if (m.type === 'status') {
      st.time = m.time; st.duration = m.duration;
      if (m.state !== st.state) { st.state = m.state; if (events.onStateChange) events.onStateChange({ data: m.state }); }
    } else if (m.type === 'autoplay-blocked' && events.onAutoplayBlocked) events.onAutoplayBlocked();
    else if (m.type === 'error' && events.onError) events.onError({ data: m.code });
  };
  window.addEventListener('message', onMsg);
  const poll = setInterval(() => { if (ready) send({ cmd: 'status' }); }, 100);

  return {
    getCurrentTime: () => st.time,
    getDuration: () => st.duration,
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

/* ---------- fullscreen overlay: viewer + editor ---------- */

let current = null; // { close() }

function openOverlay(init, startInEdit, source) {
  if (current) current.close();

  const s = Object.assign({ id: null, start: null, end: null, loop: true, mute: false, speed: 1 }, init);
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
  urlIn.placeholder = 'Paste a YouTube URL';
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
  const modes = el('div', 'ytl-row', null, panel);
  const startBtn = el('button', 'ytl-btn ytl-grow', 'Start', modes);
  const endBtn = el('button', 'ytl-btn ytl-grow', 'End', modes);
  const playModeBtn = el('button', 'ytl-btn ytl-grow', 'Play', modes);
  const actions = el('div', 'ytl-row', null, panel);
  const copyBtn = el('button', 'ytl-btn ytl-grow', 'Copy Link & Close', actions);
  const updateBtn = el('button', 'ytl-btn ytl-grow', 'Update & Close', actions);
  const opts = el('div', 'ytl-row', null, panel);
  const loopBtn = el('button', 'ytl-btn ytl-grow', '', opts);
  const muteBtn = el('button', 'ytl-btn ytl-grow', '', opts);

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
    copyBtn.disabled = !valid();
    const labelCanUpdate = sourceTarget && updateLinkLabel(sourceTarget.label, parseLink(source.href), s) != null;
    updateBtn.disabled = !valid() || !sourceTarget || !labelCanUpdate;
    updateBtn.title = labelCanUpdate ? 'Update the source Markdown link (undo with Cmd/Ctrl+Z).' : 'Source link or time range cannot be matched safely; use Copy Link instead.';
    updateBtn.textContent = 'Update & Close';
    copyBtn.textContent = 'Copy Link & Close';
    loopBtn.textContent = 'Loop ' + (s.loop ? 'on' : 'off');
    muteBtn.textContent = s.mute ? 'Muted' : 'Sound on';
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
    a.href = `https://youtu.be/${s.id}` + (s.start ? `?t=${s.start}` : '');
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
      showError(state === 3
        ? 'YouTube is buffering. Manually scrub its timeline slightly, then tap its Play button directly. Or open the video in YouTube.'
        : 'YouTube did not start (player state ' + state + '). Tap YouTube’s Play button directly or retry.');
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
    clearTimeout(loadWatchdog);
    clearTimeout(directTapTimer);
    if (player) { player.destroy(); player = null; }
    stage.replaceChildren();
    msg.textContent = 'Loading video…';
    const events = {
      onReady: () => {
        console.log('[youtube-looper] player ready');
        msg.textContent = useHosted() ? 'If it stays loading, scrub YouTube’s timeline slightly, then tap its bottom Play control.' : '';
        if (s.mute) player.mute(); else player.unMute();
        player.setPlaybackRate(s.speed);
        duration = player.getDuration() || 0;
        player.playVideo();
        watchLoading();
        offerDirectTap();
      },
      onStateChange: (e) => {
        console.log('[youtube-looper] player state', e.data);
        playBtn.textContent = e.data === 1 ? '⏸' : '▶';
        if (e.data === 1) {
          clearTimeout(loadWatchdog);
          clearTimeout(directTapTimer);
          msg.textContent = '';
          setPlayerInteractive(false);
          player.setPlaybackRate(s.speed);
        } else if (e.data === 3 || e.data === -1 || e.data === 5) {
          watchLoading();
          offerDirectTap();
        }
        if (e.data === 0 && s.loop) { seek(s.start || 0); player.playVideo(); }
      },
      onError: (e) => showError(ERRORS[e.data] || ('YouTube error ' + e.data + '.')),
      onAutoplayBlocked: () => {
        console.log('[youtube-looper] autoplay blocked');
        clearTimeout(loadWatchdog);
        clearTimeout(directTapTimer);
        setPlayerInteractive(true);
        msg.textContent = 'Autoplay was blocked. Use YouTube’s Play control.';
      },
    };
    if (useHosted()) {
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
    watchLoading();
    refresh();
  }

  // wiring
  editBtn.onclick = () => { edit = !edit; mode = 'play'; seek(pos); refresh(); };
  closeBtn.onclick = () => close();
  loadBtn.onclick = () => {
    const p = parseAnyUrl(urlIn.value);
    if (!p) { msg.textContent = 'Not a YouTube URL.'; return; }
    s.id = p.id; s.start = p.start; s.end = null; mode = 'play'; load();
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
    const link = `[YouTube ${fmt(s.start)}–${fmt(s.end)}](${buildLink(s)})`;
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
    const replacement = href && updateClipUrl(href, s);
    const label = target && updateLinkLabel(target.label, parseLink(href), s);
    if (!target || label == null || !replacement || !source.replace) return;
    const linkText = replaceSourceLink(target, replacement, label);
    if (!source.replace(target, linkText)) return;
    source.href = replacement;
    close();
  };
  loopBtn.onclick = () => { s.loop = !s.loop; refresh(); };
  muteBtn.onclick = () => { s.mute = !s.mute; if (player) (s.mute ? player.mute() : player.unMute()); refresh(); };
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

/* ---------- Live Preview thumbnails ---------- */

const LINK_RE = /\[[^\]]*\]\((https:\/\/(?:youtu\.be|www\.youtube\.com)\/[^)\s]*[?&]ytl=1[^)\s]*)\)/g;
const liveEditorViews = new Set();
const readingSources = new WeakMap();

function livePreviewThumbs() {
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

  function build(view) {
    const ranges = [];
    for (const { from, to } of view.visibleRanges) {
      const text = view.state.doc.sliceString(from, to);
      LINK_RE.lastIndex = 0;
      let m;
      while ((m = LINK_RE.exec(text))) {
        const p = parseLink(m[1]);
        if (p) ranges.push(Decoration.widget({ widget: new Thumb(m[1], p.id), side: 1 }).range(from + m.index + m[0].length));
      }
    }
    return Decoration.set(ranges, true);
  }

  return ViewPlugin.fromClass(class {
    constructor(view) { this.editorView = view; liveEditorViews.add(view); this.decorations = build(view); }
    update(u) { if (u.docChanged || u.viewportChanged) this.decorations = build(u.view); }
    destroy() { liveEditorViews.delete(this.editorView); }
  }, { decorations: (v) => v.decorations });
}

/* ---------- plugin glue ---------- */

module.exports = class YouTubeLooper extends Plugin {
  onload() {
    console.log('[youtube-looper] loaded');
    // Reading view: show a thumbnail inside each clip link.
    const sourceFor = (path, lineStart, lineEnd, href, cmView) => {
      if (!path || lineStart == null || lineEnd == null) return null;
      const source = { path, lineStart, lineEnd, href };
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

    this.registerMarkdownPostProcessor((container, context) => {
      container.querySelectorAll('a').forEach((a) => {
        const p = parseLink(a.getAttribute('href') || '');
        if (!p) return;
        let source = null;
        try {
          const section = context.getSectionInfo(a);
          if (section) source = sourceFor(context.sourcePath, section.lineStart, section.lineEnd, a.href);
        } catch (e) { /* Rendered link can still be played and copied. */ }
        if (source) readingSources.set(a, source);
        if (a.classList.contains('ytl-link')) return;
        a.classList.add('ytl-link');
        const thumb = el('span', 'ytl-thumb');
        const img = el('img', null, null, thumb);
        img.loading = 'lazy';
        img.src = `https://i.ytimg.com/vi/${p.id}/hqdefault.jpg`;
        a.prepend(thumb);
      });
    });

    // Live Preview: a thumbnail widget after each clip link (CodeMirror 6, provided by Obsidian).
    this.registerEditorExtension(livePreviewThumbs());

    // Reading view and Live Preview: tapping a clip link or thumbnail opens the overlay.
    this.registerDomEvent(document, 'click', (e) => {
      const a = e.target.closest && e.target.closest('a, [data-ytl-href]');
      const p = a && parseLink(a.getAttribute('href') || a.getAttribute('data-ytl-href') || '');
      if (!p) return;
      e.preventDefault();
      e.stopPropagation();
      let source = readingSources.get(a) || null;
      if (!source) {
        const view = [...liveEditorViews].find((candidate) => candidate.dom.contains(a));
        if (view) {
          try {
            const line = view.state.doc.lineAt(view.posAtDOM(a)).number - 1;
            const leaf = this.app.workspace.getLeavesOfType('markdown').find((item) => item.view.editor && item.view.editor.cm === view);
            source = leaf && sourceFor(leaf.view.file.path, line, line, a.getAttribute('href') || a.getAttribute('data-ytl-href'), view);
          } catch (err) { /* Keep playback available if the editor position is unavailable. */ }
        }
      }
      openOverlay(p, false, source);
    }, true);

    this.addCommand({
      id: 'new-from-url',
      name: 'New clip from YouTube URL',
      callback: () => openOverlay({}, true),
    });
  }

  onunload() { if (current) current.close(); }
};
