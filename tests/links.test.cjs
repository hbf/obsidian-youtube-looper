'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function loadHelpers() {
  const pluginPath = path.join(__dirname, '..', 'main.js');
  const pluginSource = fs.readFileSync(pluginPath, 'utf8');
  const module = { exports: {} };
  const fetchCalls = [];
  class Plugin {}
  class MarkdownView {}
  const exposed = '\nmodule.exports.__testHelpers = { parseLink, updateClipUrl, youtubeUrlInfo, withClipMarker, markdownLabel, findSourceDestination, replaceSourceLink, convertSourceLink, fetchYouTubeTitle, markdownFenceRanges, facebookUrlInfo, cleanFacebookVideoUrl, parseFacebookClip, parseMediaLink, parseAnyMediaUrl, withMediaClipMarker, updateMediaClipUrl, mediaUrlInfo, MARKDOWN_LINK_DESTINATION, MARKDOWN_AUTOLINK, BARE_YOUTUBE_URL };';
  vm.runInNewContext(pluginSource + exposed, {
    module,
    URL,
    URLSearchParams,
    fetch(url) {
      fetchCalls.push(url);
      return Promise.resolve({ ok: true, json: async () => ({ title: 'Sample video title' }) });
    },
    require(name) {
      if (name === 'obsidian') return { Plugin, MarkdownView };
      throw new Error(`Unexpected module: ${name}`);
    },
  }, { filename: pluginPath });
  return { ...module.exports.__testHelpers, fetchCalls };
}

const { parseLink, updateClipUrl, youtubeUrlInfo, withClipMarker, markdownLabel, findSourceDestination, replaceSourceLink, convertSourceLink, fetchYouTubeTitle, fetchCalls, markdownFenceRanges, facebookUrlInfo, cleanFacebookVideoUrl, parseFacebookClip, parseMediaLink, parseAnyMediaUrl, withMediaClipMarker, updateMediaClipUrl, mediaUrlInfo, MARKDOWN_LINK_DESTINATION, MARKDOWN_AUTOLINK, BARE_YOUTUBE_URL } = loadHelpers();

function mockEditor(...lines) {
  return { lineCount: () => lines.length, getLine: (line) => lines[line] };
}

test('updates plugin parameters while preserving unrelated YouTube query parameters', () => {
  const original = 'https://www.youtube.com/watch?v=jNQXAC9IVRw&t=5&list=PL123&si=share&ytl=1';
  const updated = new URL(updateClipUrl(original, {
    id: 'jNQXAC9IVRw', start: 116, end: 122, loop: true, mute: false, speed: 1.5,
  }));

  assert.equal(updated.searchParams.get('v'), 'jNQXAC9IVRw');
  assert.equal(updated.searchParams.get('list'), 'PL123');
  assert.equal(updated.searchParams.get('si'), 'share');
  assert.equal(updated.searchParams.get('t'), '116');
  assert.equal(updated.searchParams.get('end'), '122');
  assert.equal(updated.searchParams.get('loop'), '1');
  assert.equal(updated.searchParams.get('speed'), '1.5');
  assert.equal(updated.searchParams.has('mute'), false);
  assert.equal(updated.searchParams.get('ytl'), '1');
  assert.equal(parseLink(updated.href).id, 'jNQXAC9IVRw');
});

test('finds one exact Markdown source link, including angle-bracket destinations', () => {
  const href = 'https://youtu.be/jNQXAC9IVRw?t=116&end=122&ytl=1';
  for (const markdown of [`[clip]( ${href} "title")`, `[clip](<${href}>)`]) {
    const editor = mockEditor(`before ${markdown} after`);
    const target = findSourceDestination(editor, { lineStart: 0, lineEnd: 0 }, href);
    assert.ok(target);
    assert.equal(editor.getLine(0).slice(target.from.ch, target.to.ch), markdown);
  }
});

test('rejects ambiguous or stale Markdown source links', () => {
  const href = 'https://youtu.be/jNQXAC9IVRw?t=116&end=122&ytl=1';
  assert.equal(findSourceDestination(mockEditor(`[a](${href}) [b](${href})`), { lineStart: 0, lineEnd: 0 }, href), null);
  assert.equal(findSourceDestination(mockEditor(`[a](${href})`), { lineStart: 0, lineEnd: 0 }, href + '&other=1'), null);
  assert.equal(findSourceDestination(mockEditor(`\`${href}\``), { lineStart: 0, lineEnd: 0 }, href), null);
  assert.equal(findSourceDestination(mockEditor(`<a href="${href}">video</a>`), { lineStart: 0, lineEnd: 0 }, href), null);
});

test('detects supported YouTube URLs and adds ytl=1 without dropping other parameters', () => {
  const original = 'https://m.youtube.com/watch?v=jNQXAC9IVRw&t=5&list=PL123';
  assert.equal(youtubeUrlInfo(original).id, 'jNQXAC9IVRw');
  const converted = new URL(withClipMarker(original));
  assert.equal(converted.searchParams.get('ytl'), '1');
  assert.equal(converted.searchParams.get('t'), '5');
  assert.equal(converted.searchParams.get('list'), 'PL123');
  assert.equal(youtubeUrlInfo('https://example.com/watch?v=jNQXAC9IVRw'), null);
  assert.equal(parseLink(original), null, 'ordinary YouTube URLs without ytl=1 are not clip previews');
});

test('Use Title and Use Time create predictable link labels', () => {
  const clip = { start: 83, end: 132, loop: true, mute: false, speed: 1 };
  assert.equal(markdownLabel('', clip, 'A video', true, true, 'YouTube'), 'A video 1:23-2:12');
  assert.equal(markdownLabel('', clip, 'A video', true, false, 'YouTube'), 'A video');
  assert.equal(markdownLabel('', clip, '', false, true, 'YouTube'), 'YouTube 1:23-2:12');
  assert.equal(markdownLabel('Existing label', clip, '', false, false, ''), 'Existing label');
  assert.equal(markdownLabel('', { start: 4343, end: 7943 }, '', false, true, 'YouTube'), 'YouTube 1:12:23-2:12:23');
  assert.equal(markdownLabel('', clip, 'A [title]', true, false, 'YouTube'), 'A \\[title\\]');
});

test('retrieves and caches the YouTube title for Use Title', async () => {
  assert.equal(await fetchYouTubeTitle('jNQXAC9IVRw'), 'Sample video title');
  assert.equal(await fetchYouTubeTitle('jNQXAC9IVRw'), 'Sample video title');
  assert.equal(fetchCalls.length, 1);
  const request = new URL(fetchCalls[0]);
  assert.equal(request.origin, 'https://www.youtube.com');
  assert.equal(request.pathname, '/oembed');
  assert.equal(request.searchParams.get('format'), 'json');
});

test('finds and wraps bare URLs, while preserving existing Markdown link text', () => {
  const href = 'https://youtu.be/jNQXAC9IVRw?t=5';
  const bare = findSourceDestination(mockEditor(`Watch ${href}.`), { lineStart: 0, lineEnd: 0 }, href);
  assert.equal(bare.kind, 'bare');
  assert.equal(convertSourceLink(bare, withClipMarker(href)), `[${href}](https://youtu.be/jNQXAC9IVRw?t=5&ytl=1)`);

  const markdown = `[My label](${href})`;
  const target = findSourceDestination(mockEditor(markdown), { lineStart: 0, lineEnd: 0 }, href);
  assert.equal(target.kind, 'markdown');
  assert.equal(convertSourceLink(target, withClipMarker(href)), `[My label](https://youtu.be/jNQXAC9IVRw?t=5&ytl=1)`);
});

test('source lookup does not reset the outer Markdown or bare URL scan', () => {
  const href = 'https://youtu.be/AOdc3yo5lYM';
  const markdown = `[${href}](${href})`;
  const editor = mockEditor(markdown);
  MARKDOWN_LINK_DESTINATION.lastIndex = 0;
  assert.ok(MARKDOWN_LINK_DESTINATION.exec(markdown));
  const markdownIndex = MARKDOWN_LINK_DESTINATION.lastIndex;
  assert.ok(findSourceDestination(editor, { lineStart: 0, lineEnd: 0 }, href));
  assert.equal(MARKDOWN_LINK_DESTINATION.lastIndex, markdownIndex);

  const plain = `Video ${href}`;
  const bareEditor = mockEditor(plain);
  BARE_YOUTUBE_URL.lastIndex = 0;
  assert.ok(BARE_YOUTUBE_URL.exec(plain));
  const bareIndex = BARE_YOUTUBE_URL.lastIndex;
  assert.ok(findSourceDestination(bareEditor, { lineStart: 0, lineEnd: 0 }, href));
  assert.equal(BARE_YOUTUBE_URL.lastIndex, bareIndex);
  MARKDOWN_LINK_DESTINATION.lastIndex = 0;
  BARE_YOUTUBE_URL.lastIndex = 0;
});

test('supports angle-bracket autolinks and resolves repeated URLs by source position', () => {
  const href = 'https://youtu.be/AOdc3yo5lYM';
  const autolink = findSourceDestination(mockEditor(`<${href}>`), { lineStart: 0, lineEnd: 0 }, href);
  assert.equal(autolink.kind, 'autolink');
  assert.equal(convertSourceLink(autolink, withClipMarker(href)), `[${href}](${href}?ytl=1)`);

  const line = `[first](${href}) [second](${href})`;
  const secondStart = line.indexOf('[second]');
  const repeated = findSourceDestination(mockEditor(line), {
    lineStart: 0, lineEnd: 0, position: { line: 0, ch: secondStart },
  }, href);
  assert.match(repeated.text, /^\[second\]/);
});


test('recognizes Facebook Reels and fb.watch links but only previews marked clips', () => {
  const original = 'https://fb.watch/LkPA87E_D4/';
  assert.equal(facebookUrlInfo(original).hasClip, false);
  assert.equal(parseMediaLink(original), null);
  assert.equal(mediaUrlInfo('https://www.facebook.com/reel/123456789012345/').provider, 'facebook');
  assert.equal(mediaUrlInfo('https://www.facebook.com/watch/?v=12345').provider, 'facebook');
  assert.equal(facebookUrlInfo('https://notfacebook.com/reel/123'), null);
  assert.equal(facebookUrlInfo('https://www.facebook.com/profile.php?id=123'), null);

  const marked = withMediaClipMarker(original);
  assert.equal(new URL(marked).searchParams.get('fbl'), '1');
  assert.equal(parseMediaLink(marked).provider, 'facebook');
  assert.equal(parseAnyMediaUrl(original).id, original);

  const target = findSourceDestination(mockEditor(`[reel](${original})`), { lineStart: 0, lineEnd: 0 }, original);
  const converted = convertSourceLink(target, marked);
  assert.equal(converted, `[reel](${marked})`);
});

test('Facebook clip parameters preserve unrelated URL parameters and update times', () => {
  const href = 'https://fb.watch/LkPA87E_D4/?mibextid=abc&fbl=1&fbstart=1&fbend=2';
  const updated = new URL(updateMediaClipUrl(href, {
    provider: 'facebook', id: 'https://fb.watch/LkPA87E_D4/?mibextid=abc&fbl=1',
    start: 140, end: 155, loop: true, mute: false,
  }));
  assert.equal(updated.searchParams.get('mibextid'), 'abc');
  assert.equal(updated.searchParams.get('fbl'), '1');
  assert.equal(updated.searchParams.get('fbstart'), '140');
  assert.equal(updated.searchParams.get('fbend'), '155');
  assert.equal(updated.searchParams.get('fbloop'), '1');
  assert.equal(updated.searchParams.has('fbmute'), false);
  assert.equal(parseFacebookClip(updated.href).start, 140);
  assert.equal(cleanFacebookVideoUrl(updated.href), 'https://fb.watch/LkPA87E_D4/?mibextid=abc');
});

test('fenced code ranges use half-open line positions through the closing fence and EOF', () => {
  const lines = ['before', '```md', 'https://youtu.be/AOdc3yo5lYM', '```', 'after', '~~~', 'https://youtu.be/AOdc3yo5lYM'];
  const ranges = markdownFenceRanges(lines.length, (i) => lines[i]);
  assert.deepEqual(JSON.parse(JSON.stringify(ranges)), [[1, 4], [5, 7]]);
});

test('replaces label and URL together while keeping the rest of the Markdown link', () => {
  const href = 'https://youtu.be/jNQXAC9IVRw?t=116&end=122&ytl=1';
  const markdown = '[clip 1:56–2:02](<https://youtu.be/jNQXAC9IVRw?t=116&end=122&ytl=1> "title")';
  const target = findSourceDestination(mockEditor(markdown), { lineStart: 0, lineEnd: 0 }, href);
  const replacement = replaceSourceLink(target, 'https://youtu.be/jNQXAC9IVRw?t=130&end=145&ytl=1', 'clip 2:10–2:25');
  assert.equal(replacement, '[clip 2:10–2:25](<https://youtu.be/jNQXAC9IVRw?t=130&end=145&ytl=1> "title")');
});
