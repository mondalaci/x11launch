'use strict';

const query = document.getElementById('query');
const tag = document.getElementById('tag');
const tagLabel = document.getElementById('tag-label');
const tagRemove = document.getElementById('tag-remove');
const picker = document.getElementById('picker');
const pickerInput = document.getElementById('picker-input');
const pickerList = document.getElementById('picker-list');
const pickerCount = document.getElementById('picker-count');
const pickerEmpty = document.getElementById('picker-empty');

// Must match #query's max-height in launcher.css.
const MAX_QUERY_HEIGHT = 600;

let currentTag = null;
let projects = [];
let matches = [];
let cursor = 0;
let pickerOpen = false;
let loadingProjects = false;

/**
 * Indent the first text line by the tag's width so the tag sits in the text,
 * and keep the tag aligned with that line while the textarea scrolls.
 */
function updateTagLayout() {
  if (!currentTag) {
    query.style.textIndent = '0px';
    tag.style.transform = '';
    return;
  }
  const width = Math.ceil(tag.getBoundingClientRect().width);
  query.style.textIndent = `${width + 10}px`;
  tag.style.transform = `translateY(${-query.scrollTop}px)`;
}

function reportSize() {
  updateTagLayout();

  // Grow the textarea to its content, capped so the window cannot run off the
  // screen. Only the capped case scrolls; otherwise the fractional line height
  // would make Chromium show a scrollbar for a sub-pixel overflow.
  query.style.height = 'auto';
  const contentHeight = query.scrollHeight;
  const height = Math.min(contentHeight, MAX_QUERY_HEIGHT);
  query.style.height = `${height}px`;
  query.classList.toggle('scrollable', contentHeight > MAX_QUERY_HEIGHT);

  updateTagLayout();

  // Window height = gutter + shell + textarea (+ the picker, while open).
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

function displayName(project) {
  if (project.name) return project.name;
  const path = String(project.directory || '').replace(/\/+$/, '');
  if (path === '') return project.directory || '';
  return path.split('/').pop() || path;
}

/** Apply a tag locally and tell the main process which project Enter targets. */
function setTag(next, { notify = true } = {}) {
  const directory = next && typeof next.directory === 'string' ? next.directory.trim() : '';
  currentTag = directory ? { directory, name: next.name || displayName({ directory }) } : null;

  tag.hidden = !currentTag;
  tagLabel.textContent = currentTag ? currentTag.name : '';
  tag.title = currentTag ? currentTag.directory : '';
  updateTagLayout();
  if (notify) window.launcher.setTag(currentTag);
}

function clearTag() {
  setTag(null);
  reportSize();
}

/* ------------------------------- picker ---------------------------------- */

/** The part of a path worth searching: the folder and its two parents. */
function searchablePath(directory) {
  return String(directory).replace(/\/+$/, '').split('/').slice(-3).join('/').toLowerCase();
}

function matchScore(project, needle) {
  const name = displayName(project).toLowerCase();
  if (name === needle) return 0;
  if (name.startsWith(needle)) return 1;
  if (name.includes(needle)) return 2;
  if (searchablePath(project.directory).includes(needle)) return 3;
  return -1;
}

function applyFilter() {
  const needle = pickerInput.value.trim().toLowerCase();
  if (!needle) {
    matches = projects.slice();
  } else {
    matches = projects
      .map((project) => ({ project, score: matchScore(project, needle) }))
      .filter((hit) => hit.score >= 0)
      .sort((a, b) => a.score - b.score)
      .map((hit) => hit.project);
  }

  // A new search term puts the cursor back on the best match.
  cursor = 0;
  renderPicker();
}

function renderPicker() {
  pickerList.replaceChildren();

  if (loadingProjects) {
    pickerCount.textContent = '';
    pickerEmpty.textContent = 'Loading opencode projects…';
    pickerEmpty.hidden = false;
    reportSize();
    return;
  }

  pickerCount.textContent = `${matches.length}/${projects.length}`;
  pickerEmpty.hidden = matches.length > 0;
  if (matches.length === 0) {
    pickerEmpty.textContent = projects.length
      ? 'No matching projects.'
      : 'No opencode projects found.';
  }

  const fragment = document.createDocumentFragment();
  matches.forEach((project, index) => {
    const row = document.createElement('div');
    row.className = index === cursor ? 'picker-row is-cursor' : 'picker-row';
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', index === cursor ? 'true' : 'false');
    row.title = project.directory;

    const name = document.createElement('span');
    name.className = 'picker-name';
    name.textContent = displayName(project);

    const pathEl = document.createElement('span');
    pathEl.className = 'picker-path';
    pathEl.textContent = project.directory;

    row.append(name, pathEl);
    row.addEventListener('mousedown', (event) => {
      event.preventDefault();
      choose(project);
    });
    row.addEventListener('mouseenter', () => {
      if (cursor === index) return;
      cursor = index;
      renderPicker();
    });
    fragment.append(row);
  });

  pickerList.append(fragment);
  const active = pickerList.children[cursor];
  if (active) active.scrollIntoView({ block: 'nearest' });
  reportSize();
}

function moveCursor(delta) {
  if (matches.length === 0) return;
  cursor = Math.min(matches.length - 1, Math.max(0, cursor + delta));
  renderPicker();
}

function choose(project) {
  if (!project) return;
  setTag(project);
  closePicker();
  query.focus();
  placeCaretAtEnd();
  reportSize();
}

function chooseCurrent() {
  choose(matches[cursor]);
}

function openPicker() {
  if (pickerOpen) return;
  pickerOpen = true;
  window.launcher.setPickerOpen(true);

  projects = [];
  matches = [];
  cursor = 0;
  loadingProjects = true;
  pickerInput.value = '';
  picker.hidden = false;
  pickerEmpty.textContent = 'Loading opencode projects…';
  pickerEmpty.hidden = false;
  pickerCount.textContent = '';
  pickerList.replaceChildren();
  reportSize();

  pickerInput.focus();

  window.launcher
    .listProjects()
    .then((list) => {
      if (!pickerOpen) return;
      projects = Array.isArray(list) ? list : [];
      loadingProjects = false;
      applyFilter();
    })
    .catch(() => {
      if (!pickerOpen) return;
      projects = [];
      loadingProjects = false;
      applyFilter();
      pickerEmpty.textContent = 'Could not load opencode projects.';
      pickerEmpty.hidden = false;
    });
}

function closePicker({ focus = true } = {}) {
  if (!pickerOpen) return;
  pickerOpen = false;
  loadingProjects = false;
  window.launcher.setPickerOpen(false);

  picker.hidden = true;
  pickerInput.value = '';
  matches = [];
  projects = [];
  cursor = 0;
  pickerList.replaceChildren();

  if (focus) query.focus();
  reportSize();
}

/* ------------------------------- events --------------------------------- */

query.addEventListener('input', () => {
  sendQuery();
  reportSize();
});

query.addEventListener('scroll', updateTagLayout);

query.addEventListener('keydown', (event) => {
  if (event.key === 'Tab' && !event.ctrlKey && !event.altKey && !event.metaKey) {
    event.preventDefault();
    openPicker();
    return;
  }

  // The tag is the first thing in the field, so Backspace on an empty query
  // removes it, as select2 does.
  if (event.key === 'Backspace' && query.value === '' && currentTag) {
    event.preventDefault();
    clearTag();
  }
});

pickerInput.addEventListener('input', applyFilter);

pickerInput.addEventListener('keydown', (event) => {
  switch (event.key) {
    case 'ArrowDown':
      event.preventDefault();
      moveCursor(1);
      break;
    case 'ArrowUp':
      event.preventDefault();
      moveCursor(-1);
      break;
    case 'Home':
      event.preventDefault();
      cursor = 0;
      renderPicker();
      break;
    case 'End':
      event.preventDefault();
      cursor = Math.max(matches.length - 1, 0);
      renderPicker();
      break;
    case 'Enter':
      event.preventDefault();
      chooseCurrent();
      break;
    case 'Tab':
      event.preventDefault();
      chooseCurrent();
      break;
    case 'Escape':
      event.preventDefault();
      closePicker();
      break;
    default:
      break;
  }
});

tagRemove.addEventListener('click', () => {
  clearTag();
  query.focus();
  placeCaretAtEnd();
});

// Shift+Enter inserts a newline (handled by the textarea); the main process
// intercepts plain Enter, Escape, Ctrl+Space and the configured bindings.

window.launcher.onSetQuery((text) => {
  query.value = text;
  placeCaretAtEnd();
  sendQuery();
  reportSize();
});

window.launcher.onSetTag((next) => {
  setTag(next, { notify: false });
  reportSize();
});

window.launcher.onClosePicker(() => closePicker({ focus: false }));

window.launcher.onFocusQuery(() => {
  if (pickerOpen) closePicker({ focus: false });
  query.focus();
  placeCaretAtEnd();
  reportSize();
});

window.launcher.onMeasure(() => {
  reportSize();
});

window.addEventListener('focus', () => {
  if (!pickerOpen) query.focus();
});
window.addEventListener('blur', () => window.launcher.notifyBlur());

document.fonts.ready.then(reportSize);

// Focus the field as soon as the page is usable, even before the first show.
query.focus();
reportSize();
