'use strict';

const query = document.getElementById('query');
const picker = document.getElementById('picker');
const pickerInput = document.getElementById('picker-input');
const pickerList = document.getElementById('picker-list');
const pickerCount = document.getElementById('picker-count');
const pickerEmpty = document.getElementById('picker-empty');
const actionsRow = document.getElementById('actions');
const statusLine = document.getElementById('status');
const fileInput = document.getElementById('file-input');

// Must match #query's max-height in launcher.css.
const MAX_QUERY_HEIGHT = 600;

/**
 * The tags the field carries. A project says where the conversation runs; a
 * model says what it runs on; an effort says how hard that model thinks. They
 * compose: any subset is allowed, and none at all is the binding's default
 * project on the Studio's default model at its own default effort.
 *
 * Effort levels are model-specific (the Studio calls them variants), so an
 * effort belongs to the tagged model, or to the Studio's default model when no
 * model is tagged.
 */
let projectTag = null;
let modelTag = null;
let effortTag = null;

let projects = [];
/** The Studio's starred models, and the model it would use without a tag. */
let models = [];
let studioDefault = null;
let matches = [];
let cursor = 0;
let pickerOpen = false;
/** Which list the picker is showing: 'project', 'model' or 'effort'. */
let pickerMode = 'project';
let effortChoices = [];
let loadingProjects = false;
let loadingModels = false;

/**
 * Pictures in the query, each standing for one token in the text.
 *
 * The tokens are what the main process posts alongside the prompt — the image's
 * place between the words — and the chips are only how that place is drawn.
 */
let parts = [];
/** The last caret seen inside the field, restored when a button stole it. */
let savedRange = null;
/** True while a Google Photos pick is in flight. */
let photosBusy = false;
/** Set by Ctrl+Shift+I while a pick is running, to cancel it. */
let photosCancelled = false;

/* --------------------------------- tags ---------------------------------- */

/**
 * Build a tag chip.
 *
 * A tag is part of the field's own content rather than a label drawn beside it:
 * only then can the caret sit on either side of one, so Backspace takes the chip
 * to its left and Delete the chip to its right, one at a time. The chip carries
 * no words of the query — the serializer skips it by its kind — and the words
 * are kept behind it, so the tags stay at the front of the input.
 */
function createTagChip({ kind = 'project' } = {}) {
  const chip = document.createElement('span');
  chip.className = kind === 'project' ? 'tag' : `tag is-${kind}`;
  chip.contentEditable = 'false';
  chip.dataset.kind = 'tag';
  chip.dataset.tagKind = kind;
  chip.hidden = true;

  if (kind !== 'project') {
    const prefix = document.createElement('span');
    prefix.className = 'tag-prefix';
    prefix.textContent = kind;
    prefix.setAttribute('aria-hidden', 'true');
    chip.append(prefix);
  }

  const label = document.createElement('span');
  label.className = 'tag-label';
  chip.append(label);

  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'tag-remove';
  remove.tabIndex = -1;
  remove.textContent = '×';
  remove.setAttribute('aria-label', `Remove ${kind} tag`);
  // The button keeps the caret where it was, so removing a chip with the mouse
  // does not also move the reader's place in the words.
  remove.addEventListener('mousedown', (event) => event.preventDefault());
  remove.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (kind === 'model') clearModelTag();
    else if (kind === 'effort') clearEffortTag();
    else clearProjectTag();
    query.focus();
  });
  chip.append(remove);

  return { chip, label };
}

const projectChip = createTagChip({ kind: 'project' });
const modelChip = createTagChip({ kind: 'model' });
const effortChip = createTagChip({ kind: 'effort' });
query.append(projectChip.chip, modelChip.chip, effortChip.chip);

function isEmptyText(node) {
  return node.nodeType === Node.TEXT_NODE && (node.data || '').replace(/\u200b/g, '') === '';
}

function isTagChip(node) {
  return Boolean(node && node.dataset && node.dataset.kind === 'tag');
}

/** Paint one chip from its tag: its label, its tooltip, whether it is drawn. */
function paintTagChip(handle, tag, title) {
  const { chip, label } = handle;
  chip.hidden = !tag;
  label.textContent = tag ? tag.name : '';
  chip.title = tag ? title : '';
}

/** Put every chip at the front of the field, in the order they are drawn. */
function placeChips() {
  const first = projectChip.chip;
  const middle = modelChip.chip;
  const last = effortChip.chip;
  if (query.firstChild !== first) query.insertBefore(first, query.firstChild);
  if (first.nextSibling !== middle) query.insertBefore(middle, first.nextSibling);
  if (middle.nextSibling !== last) query.insertBefore(last, middle.nextSibling);
  keepCaretHolder();
}

/**
 * Keep a text node behind the tags for the caret to rest in.
 *
 * A caret that has no text node to be inside — an empty field, or one the tags
 * were just put into — is drawn on the chip's own edge, where the room asked
 * for after the chip does not count, so the tag and the caret touch. One
 * zero-width space is that text node: the serializer drops it, the empty-text
 * tests step over it, and the chip's margin becomes the room the caret rests in.
 */
function keepCaretHolder() {
  const last = effortChip.chip;
  if (last.hidden && modelChip.chip.hidden && projectChip.chip.hidden) return;
  const next = last.nextSibling;
  if (next && next.nodeType === Node.TEXT_NODE) {
    if (!next.data) next.data = '\u200b';
    return;
  }
  last.after(document.createTextNode('\u200b'));
}

/** The field's own nodes that sit ahead of a chip and are not chips. */
function wordsBefore(chip) {
  return [...query.childNodes].filter(
    (node) =>
      !isTagChip(node) &&
      !isEmptyText(node) &&
      node.compareDocumentPosition(chip) & Node.DOCUMENT_POSITION_FOLLOWING,
  );
}

/**
 * Keep the words behind the tags.
 *
 * The chips are the field's own content, so an edit made before them would put
 * text ahead of the tags. Anything that lands there is moved to just after the
 * last chip, in order, and the caret comes along: a marker holds its place while
 * the words move, so the reader keeps the position they were typing at.
 */
function keepChipsFirst() {
  const chips = [projectChip.chip, modelChip.chip, effortChip.chip];
  const last = chips[chips.length - 1];
  if (chips.every((chip) => chip.hidden)) return;

  if (wordsBefore(last).length === 0) return;

  const selection = window.getSelection();
  const range =
    selection && selection.rangeCount && query.contains(selection.getRangeAt(0).startContainer)
      ? selection.getRangeAt(0)
      : null;
  const marker = range && range.collapsed ? document.createElement('span') : null;
  if (marker) {
    marker.dataset.caret = '1';
    range.insertNode(marker);
  }

  let anchor = last;
  for (const node of wordsBefore(last)) {
    query.insertBefore(node, anchor.nextSibling);
    anchor = node;
  }

  if (!marker || !marker.parentNode) return;
  const restored = document.createRange();
  restored.setStartBefore(marker);
  marker.remove();
  restored.collapse(true);
  selection.removeAllRanges();
  selection.addRange(restored);
  savedRange = restored.cloneRange();
}

/**
 * The tag chip the caret is against, or null.
 *
 * "Against" is exact: for Backspace the caret has nothing of its own node left
 * on the left (it is at the start of it), for Delete nothing on the right; the
 * nearest thing that side is then the chip. The empty text nodes a caret leaves
 * behind are nothing and are stepped over.
 */
function tagBesideCaret(range, direction) {
  if (!range.collapsed || !query.contains(range.startContainer)) return null;

  let step;
  if (range.startContainer === query) {
    step = range.startOffset;
  } else {
    const holder = range.startContainer;
    if (holder.nodeType !== Node.TEXT_NODE) return null;
    const text = holder.data || '';
    const atEdge = direction < 0 ? range.startOffset === 0 : range.startOffset === text.length;
    if (!atEdge) return null;
    const index = Array.prototype.indexOf.call(query.childNodes, holder);
    if (index < 0) return null;
    step = direction < 0 ? index : index + 1;
  }

  const children = query.childNodes;
  const from = direction < 0 ? step - 1 : step;
  const to = direction < 0 ? -1 : children.length;
  const stride = direction < 0 ? -1 : 1;
  for (let i = from; i !== to; i += stride) {
    const node = children[i];
    // A tag that is not drawn is not there, and neither is an empty text node.
    if (isEmptyText(node) || (isTagChip(node) && node.hidden)) continue;
    return isTagChip(node) ? node : null;
  }
  return null;
}

function dropTagChip(chip) {
  if (chip === projectChip.chip) clearProjectTag();
  else if (chip === modelChip.chip) clearModelTag();
  else if (chip === effortChip.chip) clearEffortTag();
}

function reportSize() {
  // Grow the field to its content, capped so the window cannot run off the
  // screen. Only the capped case scrolls; otherwise the fractional line height
  // would make Chromium show a scrollbar for a sub-pixel overflow.
  query.style.height = 'auto';
  const contentHeight = query.scrollHeight;
  const height = Math.min(contentHeight, MAX_QUERY_HEIGHT);
  query.style.height = `${height}px`;
  query.classList.toggle('scrollable', contentHeight > MAX_QUERY_HEIGHT);

  // Window height = gutter + shell + field (+ the picker, while open).
  const windowHeight = Math.ceil(document.body.getBoundingClientRect().height);
  window.launcher.reportSize({
    width: document.documentElement.clientWidth,
    height: windowHeight,
  });
}

/* ------------------------------- the editor ------------------------------ */

/**
 * Walk the field's DOM into the text it stands for.
 *
 * A chip contributes its token instead of its (invisible) contents, so the
 * prompt's text and the visible words are the same thing apart from the one
 * token per picture. Placeholder characters that give a leading picture a line
 * of its own are dropped: they hold a caret, not words.
 */
function serialize() {
  let text = '';
  const walk = (node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      text += (node.textContent || '').replace(/\u200b/g, '');
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const element = node;
    // A tag is the field's own furniture, not words of the prompt.
    if (element.dataset.kind === 'tag') return;
    const token = element.dataset.token;
    if (token) {
      text += token;
      return;
    }
    if (element.tagName === 'BR') {
      text += '\n';
      return;
    }
    if (['DIV', 'P'].includes(element.tagName)) {
      if (text && !text.endsWith('\n')) text += '\n';
      for (const child of element.childNodes) walk(child);
      return;
    }
    for (const child of element.childNodes) walk(child);
  };
  for (const child of query.childNodes) walk(child);
  return text;
}

function sendQuery() {
  const text = serialize();
  // A chip deleted with the keyboard takes its part with it; a part whose token
  // is gone from the text would otherwise travel as a picture with no place.
  const alive = parts.filter((part) => text.includes(part.token));
  if (alive.length !== parts.length) {
    parts = alive;
    sendParts();
  }
  window.launcher.sendQuery(text);
}

function sendParts() {
  window.launcher.setParts(parts);
}

function currentRange() {
  const selection = window.getSelection();
  if (selection && selection.rangeCount && query.contains(selection.getRangeAt(0).startContainer)) {
    return selection.getRangeAt(0);
  }
  if (savedRange && query.contains(savedRange.startContainer)) return savedRange;
  const range = document.createRange();
  range.selectNodeContents(query);
  range.collapse(false);
  return range;
}

function placeCaretAtEnd() {
  const range = document.createRange();
  range.selectNodeContents(query);
  range.collapse(false);
  const selection = window.getSelection();
  if (!selection) return;
  selection.removeAllRanges();
  selection.addRange(range);
  savedRange = range.cloneRange();
}

/**
 * Give a picture that has no words above it an empty line to put the caret on.
 *
 * A picture is a block: the caret cannot sit directly before it unless a line
 * box leads to it, so a leading picture would be impossible to type above.
 * A zero-width space is that invisible line; the serializer drops it.
 */
function ensureLineBefore(node) {
  const prev = node.previousSibling;
  const empty = !prev || (prev.nodeType === Node.TEXT_NODE && prev.data === '');
  const atom =
    prev &&
    prev.nodeType === Node.ELEMENT_NODE &&
    (prev.dataset.kind === 'image' || prev.tagName === 'BR');
  if (!empty && !atom) return;
  node.before(document.createTextNode('\u200b'));
}

/** Put a node at the caret; `trailing` adds the space a chip needs after it. */
function insertAtCaret(node, trailing = false) {
  const range = currentRange();
  query.focus();
  range.deleteContents();
  const tail = trailing ? document.createTextNode(' ') : null;
  const fragment = document.createDocumentFragment();
  fragment.append(node);
  if (tail) fragment.append(tail);
  range.insertNode(fragment);
  if (node.dataset && node.dataset.kind === 'image') ensureLineBefore(node);
  const after = document.createRange();
  if (tail) after.setStart(tail, 1);
  else after.setStartAfter(node);
  after.collapse(true);
  const selection = window.getSelection();
  if (selection) {
    selection.removeAllRanges();
    selection.addRange(after);
  }
  savedRange = after.cloneRange();
  keepChipsFirst();
  sendQuery();
  reportSize();
}

/** The chip that stands for a picture in the text. */
function chipNode(part) {
  const chip = document.createElement('span');
  chip.className = 'composer-att';
  chip.contentEditable = 'false';
  chip.dataset.token = part.token;
  chip.dataset.kind = 'image';
  chip.title = part.name;

  const image = document.createElement('img');
  image.src = part.dataUrl;
  image.alt = part.name;
  // The field's height is driven by its content; an image only takes its size
  // once decoded, so the window has to be measured again when that happens.
  image.addEventListener('load', reportSize);
  chip.append(image);

  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'composer-att-remove';
  remove.title = `Remove ${part.name}`;
  remove.setAttribute('aria-label', `Remove ${part.name}`);
  remove.addEventListener('mousedown', (event) => event.preventDefault());
  remove.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    chip.remove();
    parts = parts.filter((candidate) => candidate.token !== part.token);
    sendParts();
    sendQuery();
    reportSize();
    query.focus();
  });
  chip.append(remove);
  return chip;
}

function uniqueToken(name) {
  const taken = new Set(parts.map((part) => part.token));
  const bare = String(name || 'image').trim() || 'image';
  const wanted = `@${bare}`;
  if (!taken.has(wanted)) return wanted;
  const dot = bare.lastIndexOf('.');
  const stem = dot > 0 ? bare.slice(0, dot) : bare;
  const suffix = dot > 0 ? bare.slice(dot) : '';
  for (let n = 2; ; n += 1) {
    const candidate = `@${stem}-${n}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/**
 * Add a picture with bytes already in hand, at the caret.
 *
 * Used by every source: a paste, a dropped file, the file dialog, and each
 * photo the broker fetched.
 */
function addImagePart({ name, mime, dataUrl }) {
  const part = {
    token: uniqueToken(name),
    mime: mime || 'image/png',
    name: name || 'image',
    dataUrl,
  };
  parts.push(part);
  // A picture takes its own line; the space after it is where the caret goes so
  // typing continues below it.
  insertAtCaret(chipNode(part), true);
  sendParts();
}

function readAsDataUrl(file) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(file);
  });
}

async function addImageFile(file) {
  const dataUrl = await readAsDataUrl(file);
  if (!dataUrl) return;
  const mime = file.type || 'image/png';
  const extension = (mime.split('/')[1] || 'png').replace('+xml', '');
  const name =
    file.name && file.name !== 'image.png' ? file.name : `pasted-image-${Date.now()}.${extension}`;
  addImagePart({ name, mime, dataUrl });
}

async function addImageFiles(files) {
  for (const file of files) await addImageFile(file);
  query.focus();
}

/** Forget every picture, e.g. after a programmatic text replacement. */
function clearParts() {
  parts = [];
  sendParts();
}

/* ----------------------------- google photos ----------------------------- */

function setStatus(text, bad = false) {
  statusLine.hidden = !text;
  actionsRow.hidden = !text;
  statusLine.textContent = text || '';
  statusLine.classList.toggle('bad', Boolean(text) && bad);
  reportSize();
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Google's `/autoclose` picker, so the browser tab finishes by itself. */
function withAutoclose(uri) {
  const [pathPart, search] = String(uri).split('?');
  return `${(pathPart || uri).replace(/\/$/, '')}/autoclose${search ? `?${search}` : ''}`;
}

async function photosCall(method, path, json) {
  return window.launcher.photos({ method, path, json });
}

/**
 * The whole gesture: consent if needed, pick in the browser, attach here.
 *
 * The picker page belongs in a real tab, so the sign-in and the picking open in
 * the user's browser; this window polls the broker and drops each picked photo
 * at the caret.
 */
async function pickPhotos() {
  if (photosBusy) {
    photosCancelled = true;
    setStatus('Cancelling Google Photos…');
    return;
  }
  photosBusy = true;
  photosCancelled = false;
  let session = null;
  try {
    let status = await photosCall('GET', '/photos-api/status');
    if (!status) throw new Error('The Google Photos broker is not running.');
    if (!status.configured) throw new Error('No Google OAuth client was found for Google Photos.');
    if (!status.authorized) {
      const { url } = await photosCall('GET', '/photos-api/auth-url');
      await window.launcher.openExternal(url);
      setStatus('Waiting for the Google sign-in…');
      const deadline = Date.now() + 3 * 60 * 1000;
      let authorized = false;
      while (Date.now() < deadline) {
        if (photosCancelled) return;
        await sleep(1500);
        const next = await photosCall('GET', '/photos-api/status').catch(() => null);
        if (next?.authorized) {
          authorized = true;
          break;
        }
      }
      if (!authorized) throw new Error('The Google sign-in was not completed. Nothing was attached.');
    }

    session = await photosCall('POST', '/photos-api/sessions', {});
    await window.launcher.openExternal(withAutoclose(session.pickerUri));
    setStatus('Pick photos in the browser…');

    const interval = Math.max(1000, session.pollIntervalMs || 3000);
    let items = [];
    for (;;) {
      if (photosCancelled) return;
      await sleep(interval);
      const state = await photosCall(
        'GET',
        `/photos-api/sessions/${encodeURIComponent(session.id)}`,
      );
      if (state?.mediaItemsSet) {
        const result = await photosCall(
          'GET',
          `/photos-api/sessions/${encodeURIComponent(session.id)}/items`,
        );
        items = Array.isArray(result?.items) ? result.items : [];
        break;
      }
    }

    if (photosCancelled) return;
    const photos = items.filter(
      (item) => item.type === 'PHOTO' || String(item.mimeType || '').startsWith('image/'),
    );
    if (photos.length) setStatus('Attaching the picked photos…');
    for (const item of photos) {
      if (photosCancelled) return;
      const bytes = await photosCall('GET', item.contentUrl);
      addImagePart({
        name: item.filename || `google-photos-${item.id}`,
        mime: bytes?.mime || item.mimeType,
        dataUrl: `data:${bytes?.mime || item.mimeType};base64,${bytes?.base64 || ''}`,
      });
    }
    const skipped = items.length - photos.length;
    setStatus(
      skipped
        ? `Attached ${photos.length} photo${photos.length === 1 ? '' : 's'}; ${skipped} video${skipped === 1 ? ' was' : 's were'} left out.`
        : '',
    );
  } catch (err) {
    if (!photosCancelled) setStatus(err?.message || String(err), true);
    else setStatus('');
  } finally {
    photosBusy = false;
    photosCancelled = false;
    if (session) {
      await photosCall(
        'DELETE',
        `/photos-api/sessions/${encodeURIComponent(session.id)}`,
      ).catch(() => null);
    }
  }
}

/* ------------------------------- picker ---------------------------------- */

/** The part of a path worth searching: the folder and its two parents. */
function searchablePath(directory) {
  return String(directory).replace(/\/+$/, '').split('/').slice(-3).join('/').toLowerCase();
}

function displayName(project) {
  if (project.name) return project.name;
  const path = String(project.directory || '').replace(/\/+$/, '');
  if (path === '') return project.directory || '';
  return path.split('/').pop() || path;
}

/** A model's identity as one string, the way opencode names it. */
function modelId(model) {
  return `${model.providerID}/${model.id}`;
}

function displayModel(model) {
  return model.name || model.id;
}

/** A variant id as a chip and picker row show it. */
function effortLabel(variant) {
  const text = String(variant || '').trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : '';
}

/** The model whose effort levels are on offer: the tagged one, else Studio default. */
function effortTarget() {
  return modelTag || studioDefault;
}

function effortVariants() {
  const target = effortTarget();
  return target && Array.isArray(target.variants) ? target.variants : [];
}

/** Drop an effort tag the effective model no longer offers. */
function reconcileEffort() {
  if (effortTag && !effortVariants().includes(effortTag)) effortTag = null;
}

/** Draw every chip and tell the main process what Enter now targets. */
function drawTags({ notify = true } = {}) {
  paintTagChip(projectChip, projectTag, projectTag ? projectTag.directory : '');
  paintTagChip(
    modelChip,
    modelTag,
    modelTag ? `${modelTag.providerName || modelTag.providerID} · ${modelId(modelTag)}` : '',
  );
  const target = effortTarget();
  paintTagChip(
    effortChip,
    effortTag ? { name: effortLabel(effortTag) } : null,
    effortTag && target
      ? `Effort ${effortLabel(effortTag)} for ${target.providerName || target.providerID} · ${modelId(target)}`
      : '',
  );
  placeChips();
  if (notify) {
    window.launcher.setTag({
      project: projectTag,
      model: modelTag,
      effort:
        effortTag && target
          ? { variant: effortTag, providerID: target.providerID, id: target.id }
          : null,
    });
  }
}

function setProjectTag(next, options) {
  const directory = next && typeof next.directory === 'string' ? next.directory.trim() : '';
  projectTag = directory ? { directory, name: next.name || displayName({ directory }) } : null;
  drawTags(options);
}

function setModelTag(next, options) {
  const providerID = next && typeof next.providerID === 'string' ? next.providerID.trim() : '';
  const id = next && typeof next.id === 'string' ? next.id.trim() : '';
  const variants = Array.isArray(next?.variants) ? next.variants : [];
  modelTag =
    providerID && id
      ? {
          providerID,
          id,
          name: next.name || id,
          providerName: next.providerName || providerID,
          variants,
        }
      : null;
  reconcileEffort();
  drawTags(options);
}

function setEffortTag(next, options) {
  const variant = typeof next === 'string' ? next.trim() : '';
  effortTag = variant && effortVariants().includes(variant) ? variant : null;
  drawTags(options);
}

/** Every tag at once, as the main process hands them back after a handoff. */
function setTags(next) {
  setProjectTag(next && next.project ? next.project : null, { notify: false });
  setModelTag(next && next.model ? next.model : null, { notify: false });
  setEffortTag(next && next.effort ? next.effort.variant : null, { notify: false });
  reportSize();
}

function clearProjectTag() {
  setProjectTag(null);
  reportSize();
}

function clearModelTag() {
  setModelTag(null);
  reportSize();
}

function clearEffortTag() {
  setEffortTag(null);
  reportSize();
}

/**
 * A chip the browser removed takes its tag with it.
 *
 * The field is editable, so a selection that spans a chip — Ctrl+A and
 * Backspace, say — deletes it like any other content. The tag it stood for is
 * gone then, not merely hidden, and the main process is told so.
 */
function adoptChipRemovals() {
  let changed = false;
  if (projectTag && !query.contains(projectChip.chip)) {
    projectTag = null;
    changed = true;
  }
  if (modelTag && !query.contains(modelChip.chip)) {
    modelTag = null;
    changed = true;
  }
  if (effortTag && !query.contains(effortChip.chip)) {
    effortTag = null;
    changed = true;
  }
  if (!changed) return;
  reconcileEffort();
  placeChips();
  drawTags();
}

function matchScore(project, needle) {
  const name = displayName(project).toLowerCase();
  if (name === needle) return 0;
  if (name.startsWith(needle)) return 1;
  if (name.includes(needle)) return 2;
  if (searchablePath(project.directory).includes(needle)) return 3;
  return -1;
}

/** A model is found by its name, its `providerID/id`, or its provider. */
function modelScore(model, needle) {
  const name = displayModel(model).toLowerCase();
  const id = modelId(model).toLowerCase();
  const provider = String(model.providerName || model.providerID).toLowerCase();
  if (name === needle || id === needle) return 0;
  if (name.startsWith(needle)) return 1;
  if (name.includes(needle)) return 2;
  if (id.includes(needle)) return 3;
  if (provider.startsWith(needle)) return 4;
  if (provider.includes(needle)) return 5;
  return -1;
}

function effortScore(variant, needle) {
  const name = String(variant).toLowerCase();
  if (name === needle) return 0;
  if (name.startsWith(needle)) return 1;
  if (name.includes(needle)) return 2;
  return -1;
}

/**
 * `model:` in the search field asks for the models, `effort:` for the effort
 * levels of the tagged model (or the Studio's default when none is tagged).
 * The prefix is the whole switch, so a project search that happens to contain
 * a colon is unaffected; `project:` names the ordinary list explicitly.
 */
const PICKER_PREFIX = /^\s*(project|model|effort)\s*:\s*/i;

/** What the picker is being asked for: which list, and the search term. */
function pickerQuery() {
  const raw = pickerInput.value;
  const prefix = PICKER_PREFIX.exec(raw);
  return {
    kind: prefix ? prefix[1].toLowerCase() : 'project',
    term: (prefix ? raw.slice(prefix[0].length) : raw).trim().toLowerCase(),
  };
}

/** The search field's text says which list it is searching. */
function updatePickerChrome() {
  if (pickerMode === 'effort') {
    const target = effortTarget();
    pickerInput.placeholder = target
      ? `Search effort for ${displayModel(target)}…`
      : 'Search effort levels…';
    pickerInput.setAttribute('aria-label', 'Search effort levels');
    return;
  }
  const model = pickerMode === 'model';
  pickerInput.placeholder = model
    ? 'Search favourite models…'
    : 'Search opencode projects…';
  pickerInput.setAttribute(
    'aria-label',
    model ? 'Search favourite models' : 'Search opencode projects',
  );
}

function applyFilter() {
  const { kind, term } = pickerQuery();
  pickerMode = kind;
  effortChoices = kind === 'effort' ? effortVariants().slice() : [];
  const source = kind === 'effort' ? effortChoices : kind === 'model' ? models : projects;
  const score =
    kind === 'effort' ? effortScore : kind === 'model' ? modelScore : matchScore;

  if (!term) {
    matches = source.slice();
  } else {
    matches = source
      .map((entry) => ({ entry, score: score(entry, term) }))
      .filter((hit) => hit.score >= 0)
      .sort((a, b) => a.score - b.score)
      .map((hit) => hit.entry);
  }

  updatePickerChrome();
  // A new search term puts the cursor back on the best match.
  cursor = 0;
  renderPicker();
}

function emptyMessage() {
  if (pickerMode === 'effort') {
    const target = effortTarget();
    if (!target) return 'Tag a model first; effort levels are specific to a model.';
    if (!effortChoices.length) return `${displayModel(target)} offers no effort levels.`;
    return 'No matching effort levels.';
  }
  if (pickerMode === 'model') {
    return models.length
      ? 'No matching models.'
      : "No favourite models. Star models in the Studio's picker and they are offered here.";
  }
  if (!projects.length) return 'No opencode projects found.';
  // The other lists are worth naming only when there is something in them.
  if (models.length) {
    return effortVariants().length
      ? 'No matching projects. Type model: or effort: to tag a model or effort.'
      : 'No matching projects. Type model: to pick a model.';
  }
  return 'No matching projects.';
}

/** Whether a model is the one the Studio would use if no tag were set. */
function isStudioDefault(model) {
  return Boolean(
    studioDefault &&
      studioDefault.providerID === model.providerID &&
      studioDefault.id === model.id,
  );
}

function pickerRow(entry, index) {
  const model = pickerMode === 'model';
  const effort = pickerMode === 'effort';
  const target = effort ? effortTarget() : null;
  const row = document.createElement('div');
  row.className = index === cursor ? 'picker-row is-cursor' : 'picker-row';
  row.setAttribute('role', 'option');
  row.setAttribute('aria-selected', index === cursor ? 'true' : 'false');
  row.dataset.index = String(index);
  row.title = effort
    ? target
      ? `Effort levels offered by ${displayModel(target)}`
      : ''
    : model
      ? `${entry.providerName || entry.providerID} · ${modelId(entry)}`
      : entry.directory;

  const name = document.createElement('span');
  name.className = 'picker-name';
  name.textContent = effort
    ? effortLabel(entry)
    : model
      ? displayModel(entry)
      : displayName(entry);
  if (effort && entry === effortTag) {
    const badge = document.createElement('span');
    badge.className = 'picker-badge';
    badge.textContent = 'tagged';
    badge.title = 'The effort tag currently set';
    name.append(' ', badge);
  }
  if (model && isStudioDefault(entry)) {
    const badge = document.createElement('span');
    badge.className = 'picker-badge';
    badge.textContent = 'default';
    badge.title = "The Studio's own default, used when no model is tagged";
    name.append(' ', badge);
  }

  const pathEl = document.createElement('span');
  pathEl.className = 'picker-path';
  pathEl.textContent = effort
    ? target
      ? `${target.providerName || target.providerID} · ${modelId(target)}`
      : ''
    : model
      ? `${entry.providerName || entry.providerID} · ${modelId(entry)}`
      : entry.directory;

  row.append(name, pathEl);
  row.addEventListener('mousedown', (event) => {
    event.preventDefault();
    choose(entry);
  });
  return row;
}

function renderPicker() {
  pickerList.replaceChildren();

  const loading = pickerMode === 'project' ? loadingProjects : loadingModels;
  if (loading) {
    pickerCount.textContent = '';
    pickerEmpty.textContent =
      pickerMode === 'project'
        ? 'Loading opencode projects…'
        : "Reading the Studio's favourite models…";
    pickerEmpty.hidden = false;
    reportSize();
    return;
  }

  const source =
    pickerMode === 'effort' ? effortChoices : pickerMode === 'model' ? models : projects;
  pickerCount.textContent = `${matches.length}/${source.length}`;
  pickerEmpty.hidden = matches.length > 0;
  if (matches.length === 0) pickerEmpty.textContent = emptyMessage();

  const fragment = document.createDocumentFragment();
  matches.forEach((entry, index) => fragment.append(pickerRow(entry, index)));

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

/** How many rows fit in the list at once, so PageUp/PageDown move by a screen. */
function pageSize() {
  const row = pickerList.firstElementChild;
  const height = row ? row.getBoundingClientRect().height : 0;
  if (!height) return 1;
  return Math.max(1, Math.floor(pickerList.clientHeight / height));
}

function choose(entry) {
  if (!entry) return;
  if (pickerMode === 'effort') setEffortTag(entry);
  else if (pickerMode === 'model') setModelTag(entry);
  else setProjectTag(entry);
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
  models = [];
  matches = [];
  effortChoices = [];
  cursor = 0;
  pickerMode = 'project';
  loadingProjects = true;
  loadingModels = true;
  pickerInput.value = '';
  picker.hidden = false;
  updatePickerChrome();
  pickerEmpty.textContent = 'Loading opencode projects…';
  pickerEmpty.hidden = false;
  pickerCount.textContent = '';
  pickerList.replaceChildren();
  reportSize();

  pickerInput.focus();

  // Both lists are asked for at once: the project list is what is on screen,
  // and the model list is already in hand by the time a `model:` is typed.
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

  window.launcher
    .listModels()
    .then((payload) => {
      if (!pickerOpen) return;
      models = Array.isArray(payload?.favorites) ? payload.favorites : [];
      studioDefault = payload?.default || null;
      // Keep the tagged model's effort levels in step with the catalogue.
      if (modelTag) {
        const fresh =
          models.find(
            (model) =>
              model.providerID === modelTag.providerID && model.id === modelTag.id,
          ) ||
          (studioDefault &&
          studioDefault.providerID === modelTag.providerID &&
          studioDefault.id === modelTag.id
            ? studioDefault
            : null);
        if (fresh) {
          modelTag = {
            ...modelTag,
            name: fresh.name || modelTag.name,
            providerName: fresh.providerName || modelTag.providerName,
            variants: Array.isArray(fresh.variants) ? fresh.variants : [],
          };
        }
      }
      reconcileEffort();
      drawTags();
      loadingModels = false;
      if (pickerMode === 'model' || pickerMode === 'effort') applyFilter();
    })
    .catch(() => {
      if (!pickerOpen) return;
      models = [];
      loadingModels = false;
      if (pickerMode === 'model' || pickerMode === 'effort') applyFilter();
    });
}

function closePicker({ focus = true } = {}) {
  if (!pickerOpen) return;
  pickerOpen = false;
  loadingProjects = false;
  loadingModels = false;
  window.launcher.setPickerOpen(false);

  picker.hidden = true;
  pickerInput.value = '';
  matches = [];
  projects = [];
  models = [];
  effortChoices = [];
  cursor = 0;
  pickerMode = 'project';
  pickerList.replaceChildren();

  if (focus) query.focus();
  reportSize();
}

/* ------------------------------- events --------------------------------- */

query.addEventListener('input', () => {
  // A chip the browser deleted takes its tag with it, and words typed ahead of
  // the tags belong behind them.
  adoptChipRemovals();
  keepChipsFirst();
  sendQuery();
  reportSize();
});

query.addEventListener('keydown', (event) => {
  if (event.key === 'Tab' && !event.ctrlKey && !event.altKey && !event.metaKey) {
    event.preventDefault();
    openPicker();
    return;
  }

  // Ctrl+I / Ctrl+Shift+I: the two sources that are not a paste or a drop.
  if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'i') {
    event.preventDefault();
    if (event.shiftKey) void pickPhotos();
    else fileInput.click();
    return;
  }

  // A tag is a token in the field, so the keys beside it take it off as a whole:
  // Backspace removes the chip on the caret's left, Delete the one on its right.
  // Tags come off one at a time from either end that way.
  if (!event.ctrlKey && !event.altKey && !event.metaKey) {
    const backward = event.key === 'Backspace';
    if (backward || event.key === 'Delete') {
      const selection = window.getSelection();
      const range = selection && selection.rangeCount ? selection.getRangeAt(0) : null;
      const chip = range && tagBesideCaret(range, backward ? -1 : 1);
      if (chip) {
        event.preventDefault();
        dropTagChip(chip);
      }
    }
  }
});

query.addEventListener('paste', (event) => {
  const data = event.clipboardData;
  if (!data) return;
  const files = [];
  for (let i = 0; i < data.items.length; i += 1) {
    const item = data.items[i];
    if (item.kind !== 'file') continue;
    const file = item.getAsFile();
    if (file && file.type.startsWith('image/')) files.push(file);
  }
  if (files.length) {
    event.preventDefault();
    void addImageFiles(files);
    return;
  }
  const text = data.getData('text/plain');
  if (text) {
    event.preventDefault();
    insertAtCaret(document.createTextNode(text));
  }
});

document.addEventListener('dragover', (event) => {
  event.preventDefault();
});
document.addEventListener('drop', (event) => {
  event.preventDefault();
  const range = document.caretRangeFromPoint?.(event.clientX, event.clientY);
  if (range && query.contains(range.startContainer)) {
    savedRange = range.cloneRange();
    const selection = window.getSelection();
    if (selection) {
      selection.removeAllRanges();
      selection.addRange(range);
    }
  }
  const files = Array.from(event.dataTransfer?.files || []).filter((file) =>
    file.type.startsWith('image/'),
  );
  if (files.length) void addImageFiles(files);
});

document.addEventListener('selectionchange', () => {
  const selection = window.getSelection();
  if (!selection || !selection.rangeCount) return;
  const range = selection.getRangeAt(0);
  if (query.contains(range.startContainer)) savedRange = range.cloneRange();
});

fileInput.addEventListener('change', () => {
  const files = Array.from(fileInput.files || []);
  fileInput.value = '';
  if (files.length) void addImageFiles(files);
  else query.focus();
});

pickerInput.addEventListener('input', applyFilter);

// The highlight follows the pointer only on real movement. `mouseenter` would
// also fire when renderPicker() replaces the row under a stationary pointer,
// which stole the cursor back from the arrow keys on every keypress.
pickerList.addEventListener('mousemove', (event) => {
  const row = event.target instanceof Element ? event.target.closest('.picker-row') : null;
  if (!row) return;
  const index = Number(row.dataset.index);
  if (!Number.isInteger(index) || index === cursor) return;
  cursor = index;
  renderPicker();
});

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
    case 'PageDown':
      event.preventDefault();
      moveCursor(pageSize());
      break;
    case 'PageUp':
      event.preventDefault();
      moveCursor(-pageSize());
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

// Shift+Enter inserts a newline (handled by the contenteditable); the main
// process intercepts plain Enter, Escape, Ctrl+Space and the configured bindings.

window.launcher.onSetQuery((text) => {
  // The tags are the field's own content, so they are put back rather than
  // wiped with the words: a programmatic query (history, or the clear after a
  // handoff) replaces the text only.
  query.replaceChildren(projectChip.chip, modelChip.chip, effortChip.chip);
  if (text) query.append(document.createTextNode(text));
  keepCaretHolder();
  clearParts();
  placeCaretAtEnd();
  reportSize();
});

window.launcher.onSetTag((next) => setTags(next));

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
placeCaretAtEnd();
reportSize();
