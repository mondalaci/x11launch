'use strict';

const query = document.getElementById('query');

// Must match #query's max-height in launcher.css.
const MAX_QUERY_HEIGHT = 600;

function reportSize() {
  // Grow the textarea to its content, capped so the window cannot run off the
  // screen. Only the capped case scrolls; otherwise the fractional line height
  // would make Chromium show a scrollbar for a sub-pixel overflow.
  query.style.height = 'auto';
  const contentHeight = query.scrollHeight;
  const height = Math.min(contentHeight, MAX_QUERY_HEIGHT);
  query.style.height = `${height}px`;
  query.classList.toggle('scrollable', contentHeight > MAX_QUERY_HEIGHT);

  // Window height = gutter + shell + textarea.
  const windowHeight = Math.ceil(document.body.getBoundingClientRect().height);
  window.launcher.reportSize({
    width: document.documentElement.clientWidth,
    height: windowHeight,
  });
}

function sendQuery() {
  window.launcher.sendQuery(query.value);
}

function placeCaretAtEnd() {
  const end = query.value.length;
  query.setSelectionRange(end, end);
}

query.addEventListener('input', () => {
  sendQuery();
  reportSize();
});

// Shift+Enter inserts a newline (handled by the textarea); the main process
// intercepts plain Enter, Escape, Ctrl+Space and the configured bindings.

window.launcher.onSetQuery((text) => {
  query.value = text;
  placeCaretAtEnd();
  sendQuery();
  reportSize();
});

window.launcher.onFocusQuery(() => {
  query.focus();
  placeCaretAtEnd();
  reportSize();
});

window.launcher.onMeasure(() => {
  reportSize();
});

window.addEventListener('focus', () => query.focus());
window.addEventListener('blur', () => window.launcher.notifyBlur());

document.fonts.ready.then(reportSize);

// Focus the field as soon as the page is usable, even before the first show.
query.focus();
reportSize();
