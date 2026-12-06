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
  class Plugin {}
  class MarkdownView {}
  const exposed = '\nmodule.exports.__testHelpers = { parseLink, updateClipUrl, updateLinkLabel, findSourceDestination, replaceSourceLink };';
  vm.runInNewContext(pluginSource + exposed, {
    module,
    URL,
    URLSearchParams,
    require(name) {
      if (name === 'obsidian') return { Plugin, MarkdownView };
      throw new Error(`Unexpected module: ${name}`);
    },
  }, { filename: pluginPath });
  return module.exports.__testHelpers;
}

const { parseLink, updateClipUrl, updateLinkLabel, findSourceDestination, replaceSourceLink } = loadHelpers();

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
});

test('updates only an exact existing timestamp range in the Markdown label', () => {
  const oldState = { start: 116, end: 122 };
  const newState = { start: 130, end: 145 };
  assert.equal(updateLinkLabel('My clip 1:56-2.02', oldState, newState), 'My clip 2:10-2.25');
  assert.equal(updateLinkLabel('My clip 1:56–2:02', oldState, newState), 'My clip 2:10–2:25');
  assert.equal(updateLinkLabel('My clip 1:57-2:02', oldState, newState), null);
  assert.equal(updateLinkLabel('My clip 1:56-2:02 and 3:00-3:30', oldState, newState), null);
  assert.equal(updateLinkLabel('An untimed label', oldState, newState), 'An untimed label');
});

test('replaces label and URL together while keeping the rest of the Markdown link', () => {
  const href = 'https://youtu.be/jNQXAC9IVRw?t=116&end=122&ytl=1';
  const markdown = '[clip 1:56–2:02](<https://youtu.be/jNQXAC9IVRw?t=116&end=122&ytl=1> "title")';
  const target = findSourceDestination(mockEditor(markdown), { lineStart: 0, lineEnd: 0 }, href);
  const replacement = replaceSourceLink(target, 'https://youtu.be/jNQXAC9IVRw?t=130&end=145&ytl=1', 'clip 2:10–2:25');
  assert.equal(replacement, '[clip 2:10–2:25](<https://youtu.be/jNQXAC9IVRw?t=130&end=145&ytl=1> "title")');
});
