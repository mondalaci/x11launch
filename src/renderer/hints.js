'use strict';

const bar = document.getElementById('bar');

function reportSize() {
  // Measure the bar at its natural width, not the window's current width:
  // the window is sized from this report but starts at the last guess (900px
  // on first show), so capping the layout there would wrap the bar at that
  // guess and report the wrapped width back, pinning it. max-width still
  // caps the natural width at 1600px, so a bar that wide reports the height
  // it actually wraps to.
  bar.style.flexShrink = '0';
  bar.style.width = 'max-content';
  const rect = bar.getBoundingClientRect();
  bar.style.width = '';
  bar.style.flexShrink = '';
  window.hints.reportSize({
    width: Math.ceil(rect.width),
    height: Math.ceil(rect.height),
  });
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
  reportSize();
});

document.fonts.ready.then(reportSize);
reportSize();
