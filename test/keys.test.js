'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  accelId,
  acceleratorLabel,
  hintEntries,
  isHintKeyInput,
  matchesInput,
  normalizeKey,
  parseAccelerator,
} = require('../src/keys');

test('parses Electron-style accelerators', () => {
  assert.deepEqual(parseAccelerator('Control+Return'), {
    control: true,
    alt: false,
    shift: false,
    super: false,
    key: 'enter',
  });
  assert.deepEqual(parseAccelerator('Alt+G'), {
    control: false,
    alt: true,
    shift: false,
    super: false,
    key: 'g',
  });
  assert.deepEqual(parseAccelerator('Shift+Enter'), {
    control: false,
    alt: false,
    shift: true,
    super: false,
    key: 'enter',
  });
  assert.equal(parseAccelerator('CommandOrControl+P').control, true);
  assert.equal(parseAccelerator('Control+Space').key, ' ');
  assert.equal(parseAccelerator('Alt+Plus').key, '+');
});

test('rejects invalid accelerators', () => {
  assert.throws(() => parseAccelerator(''), /empty accelerator/);
  assert.throws(() => parseAccelerator('Control+'), /missing key/);
  assert.throws(() => parseAccelerator('Hyper+G'), /unknown modifier/);
  assert.throws(() => parseAccelerator('Shift'), /non-modifier key/);
});

test('matches before-input-event payloads', () => {
  const accel = parseAccelerator('Alt+G');
  assert.equal(matchesInput(accel, { key: 'g', alt: true }), true);
  assert.equal(matchesInput(accel, { key: 'g', alt: true, shift: true }), false);
  assert.equal(matchesInput(accel, { key: 'g' }), false);

  const ctrlEnter = parseAccelerator('Control+Return');
  assert.equal(matchesInput(ctrlEnter, { key: 'Enter', control: true }), true);
  assert.equal(matchesInput(ctrlEnter, { key: 'Enter', control: true, shift: true }), false);
});

test('labels accelerators for the hint bar', () => {
  assert.equal(acceleratorLabel(parseAccelerator('Control+Return')), 'Ctrl+Enter');
  assert.equal(acceleratorLabel(parseAccelerator('Alt+G')), 'Alt+G');
  assert.equal(acceleratorLabel(parseAccelerator('Control+Space')), 'Ctrl+Space');
  assert.equal(acceleratorLabel(parseAccelerator('Shift+Up')), 'Shift+Up');
});

test('normalizes keys and detects the hint-bar modifiers', () => {
  assert.equal(normalizeKey(' '), ' ');
  assert.equal(normalizeKey('Return'), 'enter');
  assert.equal(normalizeKey('Escape'), 'escape');
  assert.equal(normalizeKey('G'), 'g');
  assert.equal(normalizeKey('ArrowUp'), 'arrowup');
  assert.equal(isHintKeyInput({ key: 'Alt' }), true);
  assert.equal(isHintKeyInput({ key: 'AltGraph' }), false);
  assert.equal(isHintKeyInput({ key: 'Control' }), true);
  assert.equal(isHintKeyInput({ key: 'Shift' }), false);
});

test('gives each accelerator a stable identity', () => {
  assert.equal(
    accelId(parseAccelerator('Control+Shift+P')),
    accelId(parseAccelerator('Shift+Control+P')),
  );
  assert.notEqual(accelId(parseAccelerator('Control+P')), accelId(parseAccelerator('Alt+P')));
});

test('adds the launcher\'s own keys to the hint bar', () => {
  const entries = hintEntries([
    { accel: parseAccelerator('Alt+G'), dest: 'google', kind: 'shell' },
  ]);
  assert.deepEqual(entries, [
    { key: 'Tab', dest: 'project / model / effort', group: 'native' },
    { key: 'Ctrl+I', dest: 'file', group: 'native' },
    { key: 'Ctrl+Shift+I', dest: 'google photos', group: 'native' },
    { key: 'Alt+G', dest: 'google', group: 'config' },
  ]);
});

test('takes the history keys from their binding, where a config may have moved them', () => {
  const entries = hintEntries([
    { accel: parseAccelerator('Control+P'), dest: 'prev query', kind: 'builtin' },
    { accel: parseAccelerator('Alt+K'), dest: 'back', kind: 'builtin' },
  ]);
  assert.deepEqual(entries.slice(0, 2), [
    { key: 'Ctrl+P', dest: 'prev query', group: 'native' },
    { key: 'Alt+K', dest: 'back', group: 'native' },
  ]);
  assert.equal(entries.length, 5);
});

test('a config binding replaces the built-in pill on its accelerator', () => {
  const entries = hintEntries([
    { accel: parseAccelerator('Control+I'), dest: 'import', kind: 'shell' },
  ]);
  assert.deepEqual(entries, [
    { key: 'Tab', dest: 'project / model / effort', group: 'native' },
    { key: 'Ctrl+Shift+I', dest: 'google photos', group: 'native' },
    { key: 'Ctrl+I', dest: 'import', group: 'config' },
  ]);
});
