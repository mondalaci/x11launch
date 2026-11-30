'use strict';

const bar = document.getElementById('bar');

let pending = null;

function reportSize() {
  pending = null;
  const rect = bar.getBoundingClientRect();
  window.hints.reportSize({
    width: Math.ceil(rect.width),
    height: Math.ceil(rect.height),
  });
}

function scheduleReport() {
  if (pending !== null) return;
  pending = requestAnimationFrame(reportSize);
}

/**
 * Draw one shortcut per pill: the accelerator as a keycap, its destination
 * beside it. The pills, not a separator dot, are what tell one binding from the
 * next at a glance.
 */
window.hints.onSetHints((entries) => {
  const list = Array.isArray(entries) ? entries : [];
  const fragment = document.createDocumentFragment();
  for (const entry of list) {
    const hint = document.createElement('span');
    hint.className = 'hint';

    const key = document.createElement('kbd');
    key.className = 'hint-key';
    key.textContent = String(entry?.key || '');
    hint.append(key);

    const dest = String(entry?.dest || '');
    if (dest) {
      const label = document.createElement('span');
      label.className = 'hint-dest';
      label.textContent = dest;
      hint.append(label);
    }
    fragment.append(hint);
  }
  bar.replaceChildren(fragment);
  scheduleReport();
});

document.fonts.ready.then(scheduleReport);
scheduleReport();
