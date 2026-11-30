'use strict';

// Accelerator handling: Electron-style strings ("Control+Return", "Alt+G")
// parsed into a comparable shape, matched against Electron's
// before-input-event payloads, and rendered as compact labels for the hint bar.

const MODIFIER_ALIASES = new Map([
  ['ctrl', 'control'],
  ['control', 'control'],
  ['alt', 'alt'],
  ['option', 'alt'],
  ['shift', 'shift'],
  ['super', 'super'],
  ['meta', 'super'],
  ['cmd', 'super'],
  ['command', 'super'],
  ['commandorcontrol', 'control'],
  ['cmdorctrl', 'control'],
]);

const NAMED_KEYS = new Map([
  ['return', 'enter'],
  ['enter', 'enter'],
  ['esc', 'escape'],
  ['space', ' '],
  ['spacebar', ' '],
  ['up', 'arrowup'],
  ['down', 'arrowdown'],
  ['left', 'arrowleft'],
  ['right', 'arrowright'],
  ['del', 'delete'],
  ['ins', 'insert'],
  ['pgup', 'pageup'],
  ['pgdn', 'pagedown'],
  ['plus', '+'],
  ['numadd', '+'],
  ['numsub', '-'],
  ['tab', 'tab'],
  ['backspace', 'backspace'],
  ['delete', 'delete'],
  ['insert', 'insert'],
  ['home', 'home'],
  ['end', 'end'],
  ['pageup', 'pageup'],
  ['pagedown', 'pagedown'],
  ['capslock', 'capslock'],
  ['backquote', '`'],
  ['comma', ','],
  ['period', '.'],
  ['slash', '/'],
  ['backslash', '\\'],
  ['semicolon', ';'],
  ['quote', "'"],
  ['bracketleft', '['],
  ['bracketright', ']'],
  ['minus', '-'],
  ['equal', '='],
]);

// Display spellings for hint-bar labels.
const KEY_LABELS = new Map([
  ['enter', 'Enter'],
  ['escape', 'Esc'],
  [' ', 'Space'],
  ['tab', 'Tab'],
  ['backspace', 'Backspace'],
  ['delete', 'Delete'],
  ['insert', 'Insert'],
  ['home', 'Home'],
  ['end', 'End'],
  ['pageup', 'PageUp'],
  ['pagedown', 'PageDown'],
  ['arrowup', 'Up'],
  ['arrowdown', 'Down'],
  ['arrowleft', 'Left'],
  ['arrowright', 'Right'],
]);

function normalizeKey(raw) {
  if (typeof raw !== 'string') return '';
  const lower = raw.toLowerCase();
  return NAMED_KEYS.get(lower) ?? lower;
}

function parseAccelerator(accelerator) {
  const raw = String(accelerator ?? '').trim();
  if (!raw) throw new Error('empty accelerator');

  const parts = raw.split('+');
  const keyToken = parts.pop();

  const accel = { control: false, alt: false, shift: false, super: false, key: '' };
  for (const part of parts) {
    const token = part.trim().toLowerCase();
    if (!token) throw new Error(`invalid accelerator: ${JSON.stringify(raw)}`);
    const modifier = MODIFIER_ALIASES.get(token);
    if (!modifier) {
      throw new Error(`unknown modifier ${JSON.stringify(part)} in ${JSON.stringify(raw)}`);
    }
    accel[modifier] = true;
  }

  const key = normalizeKey(keyToken.trim());
  if (!key) throw new Error(`missing key in ${JSON.stringify(raw)}`);
  if (['control', 'alt', 'shift', 'super'].includes(key)) {
    throw new Error(`accelerator needs a non-modifier key: ${JSON.stringify(raw)}`);
  }
  accel.key = key;
  return accel;
}

function accelId(accel) {
  const mods = (accel.control ? 'C' : '') + (accel.alt ? 'A' : '') +
    (accel.shift ? 'S' : '') + (accel.super ? 'M' : '');
  return `${mods}:${accel.key}`;
}

function matchesInput(accel, input) {
  return (
    accel.key === normalizeKey(input.key) &&
    accel.control === Boolean(input.control) &&
    accel.alt === Boolean(input.alt) &&
    accel.shift === Boolean(input.shift) &&
    accel.super === Boolean(input.meta)
  );
}

function isHintKeyInput(input) {
  const key = normalizeKey(input.key);
  return key === 'alt' || key === 'control';
}

function displayKey(key) {
  if (KEY_LABELS.has(key)) return KEY_LABELS.get(key);
  if (key.length === 1) return key.toUpperCase();
  return key.charAt(0).toUpperCase() + key.slice(1);
}

function acceleratorLabel(accel) {
  const parts = [];
  if (accel.control) parts.push('Ctrl');
  if (accel.alt) parts.push('Alt');
  if (accel.shift) parts.push('Shift');
  if (accel.super) parts.push('Super');
  parts.push(displayKey(accel.key));
  return parts.join('+');
}

module.exports = {
  accelId,
  acceleratorLabel,
  isHintKeyInput,
  matchesInput,
  normalizeKey,
  parseAccelerator,
};
