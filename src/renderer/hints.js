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

function pill(entry) {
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
  return hint;
}

/**
 * Draw the bar in groups: the launcher's own keys, then the config's, with a
 * hairline between the two. The pills, not a separator dot, are what tell one
 * binding from the next at a glance; the rule is what tells the two kinds apart.
 */
window.hints.onSetHints((entries) => {
  const list = Array.isArray(entries) ? entries : [];
  const fragment = document.createDocumentFragment();
  let group = '';
  let row = null;
  for (const entry of list) {
    const name = entry?.group === 'native' ? 'native' : 'config';
    if (name !== group) {
      if (row) {
        const rule = document.createElement('span');
        rule.className = 'divider';
        fragment.append(rule);
      }
      group = name;
      row = document.createElement('div');
      row.className = `group group-${name}`;
      fragment.append(row);
    }
    row.append(pill(entry));
  }
  bar.replaceChildren(fragment);
  scheduleReport();
});

document.fonts.ready.then(scheduleReport);
scheduleReport();
