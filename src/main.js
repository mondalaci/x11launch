'use strict';

// Electron launcher: query window, tray icon, global Ctrl+Space, config-driven
// shortcuts, Alt/Ctrl-held hint bar and in-memory query history. X11-oriented.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  globalShortcut,
  ipcMain,
  screen,
  shell,
} = require('electron');

const {
  BUILTIN_HISTORY_NEXT,
  BUILTIN_HISTORY_PREV,
  loadConfig,
} = require('./config');
const {
  hintEntries,
  isHintKeyInput,
  matchesInput,
  normalizeKey,
} = require('./keys');
const { expandCommand, runCommand } = require('./command');
const { QueryHistory } = require('./history');
const { handoffModel, listModels, modelKey } = require('./models');
const { listProjects, projectName } = require('./projects');

const WIDTH = 720;
const INITIAL_HEIGHT = 200;
const MIN_HEIGHT = 80;

const TRAY_PNG = path.join(__dirname, '..', 'assets', 'tray.png');
const HOTKEY = 'Control+Space';

const DEBUG = /^(1|true|yes|on)$/i.test((process.env.X11LAUNCH_DEBUG || '').trim());
const ARGS = new Set(process.argv.slice(1).filter((arg) => arg.startsWith('--')));
const NO_HOTKEY = ARGS.has('--no-hotkey');
const NO_SINGLETON = ARGS.has('--no-singleton');
const SHOW_ON_START = ARGS.has('--show');

const APP_ICON = fs.existsSync(TRAY_PNG) ? TRAY_PNG : undefined;

logDebug('argv', process.argv, 'flags', [...ARGS]);

app.setName('x11launch');
// Keep Electron's caches out of ~/.config/x11launch, where the user config lives.
app.setPath(
  'userData',
  path.join(
    (process.env.XDG_CACHE_HOME || '').trim() || path.join(os.homedir(), '.cache'),
    'x11launch',
  ),
);
// Needed for transparent windows on Linux/X11.
app.commandLine.appendSwitch('enable-transparent-visuals');
// Software rendering is plenty for a text launcher and avoids libgbm/DRM
// failures when started as a background daemon.
app.disableHardwareAcceleration();

let launcher = null;
let launcherReady = Promise.resolve();
let hints = null;
let tray = null;
let quitting = false;
let hotkeyRegistered = false;

let bindings = [];
let currentQuery = '';
/** Pictures carried by the field, in the order their tokens sit in the text. */
let currentParts = [];
let currentTag = null;
/** The model tag's identity, or null when Enter should use the Studio's own default. */
let currentModel = null;
/**
 * The effort tag: the variant id and the model it belongs to. Without a model
 * tag the target is the Studio's default model, so the handoff still carries a
 * concrete model with that variant.
 */
let currentEffort = null;
let tagPickerOpen = false;
let preLauncherWid = null;

let hintsData = [];
let hintsSize = { width: 900, height: 44 };

const history = new QueryHistory();

function logDebug(...parts) {
  if (!DEBUG) return;
  const now = new Date();
  const stamp =
    now.toTimeString().slice(0, 8) + '.' + String(now.getMilliseconds()).padStart(3, '0');
  console.error(`${stamp} [x11launch]`, ...parts);
}

// ---------------------------------------------------------------------------
// Singleton: a pid lockfile in XDG_RUNTIME_DIR, with takeover of a prior
// instance (pm2 can spawn the replacement while the old child is still alive).
// ---------------------------------------------------------------------------

const LOCK_PATH = path.join(
  (process.env.XDG_RUNTIME_DIR || '').trim() || os.tmpdir(),
  `x11launch-${typeof process.getuid === 'function' ? process.getuid() : 0}.lock`,
);
let lockFd = null;
let displacedLiveInstance = false;

/**
 * Where a handoff payload lives between this process and the command it runs.
 *
 * `%i` expands to a file the config's curl posts to the chat app, so pictures
 * (base64, far too big for a URL) and their mention offsets travel together.
 * The runtime directory is private to the user; the file is written 0600 and
 * replaced on the next handoff.
 */
const RUNTIME_DIR = (process.env.XDG_RUNTIME_DIR || '').trim() || os.tmpdir();
const HANDOFF_DIR = path.join(RUNTIME_DIR, 'x11launch-handoff');
let handoffPath = null;

/** The Google Photos broker the Studio hosts. */
const PHOTOS_BASE = `http://127.0.0.1:${Number(process.env.PHOTOS_BROKER_PORT) || 4174}`;
const PHOTOS_PREFIX = '/photos-api/';

/** The text without the tokens that stand for pictures — what `%s` carries. */
function plainQuery() {
  let text = currentQuery;
  for (const part of currentParts) text = text.split(part.token).join('');
  return text.replace(/[ \t]{2,}/g, ' ').replace(/\n[ \t]+/g, '\n').trim();
}

/**
 * Write the ordered prompt to a file for `%i`.
 *
 * The pictures' mentions are recomputed here from the tokens still present in
 * the text, so editing around a picture keeps its place without the renderer
 * sending byte-sized offsets on every keystroke.
 *
 * A model tag travels as its identity alone plus, when an effort tag is set,
 * the model's `variant`. Without a model tag the payload carries no model at
 * all, which is how the Studio is told to use its own default; an effort tag
 * without a model tag carries the default model with that variant so the
 * Studio still receives it.
 */
function writeHandoff(project) {
  const files = currentParts
    .map((part) => {
      const start = currentQuery.indexOf(part.token);
      const entry = { mime: part.mime, name: part.name, dataUrl: part.dataUrl };
      if (start >= 0) entry.mention = { start, end: start + part.token.length, text: part.token };
      return entry;
    })
    .filter((entry) => entry.dataUrl);
  const baseModel = currentModel || (currentEffort ? currentEffort : null);
  const model = handoffModel(baseModel, currentEffort?.variant || '');
  try {
    fs.mkdirSync(HANDOFF_DIR, { recursive: true, mode: 0o700 });
    const file = path.join(HANDOFF_DIR, `handoff-${process.pid}.json`);
    const payload = { directory: project, text: currentQuery, files };
    if (model) payload.model = model;
    fs.writeFileSync(file, JSON.stringify(payload), { mode: 0o600 });
    if (handoffPath && handoffPath !== file) fs.rmSync(handoffPath, { force: true });
    handoffPath = file;
    logDebug(
      'handoff written',
      file,
      files.length,
      'files',
      model
        ? `${model.providerID}/${model.id}${model.variant ? `@${model.variant}` : ''}`
        : 'no model',
    );
    return file;
  } catch (err) {
    console.error(`x11launch: could not write handoff payload: ${err.message}`);
    return null;
  }
}

function readLockPid() {
  try {
    const value = Number.parseInt(fs.readFileSync(LOCK_PATH, 'utf8').trim(), 10);
    return Number.isInteger(value) && value > 0 ? value : 0;
  } catch {
    return 0;
  }
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function acquireSingleton(timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  const sigkillAfter = Date.now() + Math.max(timeoutMs - 1000, 500);
  let lastSignaled = 0;

  for (;;) {
    try {
      const fd = fs.openSync(LOCK_PATH, 'wx', 0o600);
      fs.writeSync(fd, String(process.pid));
      logDebug('singleton: acquired', LOCK_PATH, 'pid', process.pid);
      return { fd, displacedLive: displacedLiveInstance };
    } catch (err) {
      if (err.code !== 'EEXIST') {
        // Unusable runtime dir: run without singleton enforcement.
        console.error(`x11launch: singleton lock unavailable (${err.message}); continuing`);
        return { fd: null, displacedLive: displacedLiveInstance };
      }
    }

    const pid = readLockPid();
    if (pid > 0 && pid !== process.pid && pidAlive(pid)) {
      displacedLiveInstance = true;
      const signal = Date.now() >= sigkillAfter ? 'SIGKILL' : 'SIGTERM';
      try {
        process.kill(pid, signal);
        if (pid !== lastSignaled || signal === 'SIGKILL') {
          logDebug('singleton: sent', signal, 'to prior pid', pid);
          lastSignaled = pid;
        }
      } catch (err) {
        if (err.code === 'EPERM') {
          throw new Error(
            `prior instance pid=${pid} is owned by another user; cannot take over (${err.message})`,
          );
        }
      }
    } else if (pid > 0) {
      // Stale pidfile.
      try {
        if (readLockPid() === pid) fs.unlinkSync(LOCK_PATH);
      } catch {
        /* raced with another starter */
      }
    } else {
      try {
        fs.unlinkSync(LOCK_PATH);
      } catch {
        /* raced with another starter */
      }
    }

    if (Date.now() >= deadline) {
      throw new Error('timed out waiting for the prior instance to release the singleton lock');
    }
    sleepSync(150);
  }
}

function releaseSingleton() {
  if (lockFd === null) return;
  try {
    if (readLockPid() === process.pid) fs.unlinkSync(LOCK_PATH);
  } catch {
    /* already gone */
  }
  try {
    fs.closeSync(lockFd);
  } catch {
    /* already closed */
  }
  lockFd = null;
}

if (!NO_SINGLETON) {
  try {
    ({ fd: lockFd, displacedLive: displacedLiveInstance } = acquireSingleton());
  } catch (err) {
    console.error(`x11launch: ${err.message}`);
    process.exit(1);
  }
}

process.on('exit', releaseSingleton);

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

function reloadConfig({ initial = false } = {}) {
  try {
    const config = loadConfig();
    bindings = config.bindings;
    console.error(
      `x11launch: config: ${config.path} (${config.source}); ${bindings.length} shortcuts`,
    );
    updateHints();
    logDebug('bindings', bindings.map((b) => `${b.accelerator} -> ${b.kind}`));
    return true;
  } catch (err) {
    if (initial) {
      console.error(`x11launch: ${err.message}`);
    } else {
      console.error(`x11launch: reload config failed: ${err.message}`);
    }
    return false;
  }
}

// ---------------------------------------------------------------------------
// Windows
// ---------------------------------------------------------------------------

function displayUnderCursor() {
  return screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
}

function focusLauncher() {
  if (!launcher || !launcher.isVisible()) return;
  // An always-on-top overlay such as vocab sits at the screen-saver level, so a
  // plain window shown after it stays beneath it. Take that level while the
  // launcher is visible and raise it last, so the launcher wins the tie.
  launcher.setAlwaysOnTop(true, 'screen-saver');
  launcher.moveTop();
  launcher.focus();
  launcher.webContents.focus();
  launcher.webContents.send('focus-query');
  logDebug('launcher focused');
}

function centerLauncher(height = INITIAL_HEIGHT) {
  if (!launcher) return;
  const { workArea } = displayUnderCursor();
  const h = Math.min(Math.max(Math.ceil(height), MIN_HEIGHT), workArea.height);
  launcher.setBounds({
    x: Math.round(workArea.x + (workArea.width - WIDTH) / 2),
    y: Math.round(workArea.y + (workArea.height - h) / 2),
    width: WIDTH,
    height: h,
  });
}

function applyLauncherHeight(height) {
  if (!launcher || !Number.isFinite(height)) return;
  const { workArea } = displayUnderCursor();
  const h = Math.min(Math.max(Math.ceil(height), MIN_HEIGHT), workArea.height);
  const bounds = launcher.getBounds();
  let y = bounds.y;
  if (y + h > workArea.y + workArea.height) {
    y = workArea.y + workArea.height - h;
  }
  launcher.setBounds({
    x: bounds.x,
    y: Math.max(workArea.y, y),
    width: WIDTH,
    height: h,
  });
  logDebug('launcher height ->', h);
}

function createLauncher() {
  launcher = new BrowserWindow({
    width: WIDTH,
    height: INITIAL_HEIGHT,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: false,
    hasShadow: false,
    title: 'x11launch',
    icon: APP_ICON,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      spellcheck: false,
      devTools: DEBUG,
    },
  });

  launcher.setMenu(null);

  launcher.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    hideLauncher();
  });

  launcher.webContents.on('before-input-event', onLauncherInput);

  launcherReady = new Promise((resolve) => {
    const done = () => resolve();
    launcher.webContents.once('did-finish-load', done);
    launcher.webContents.once('did-fail-load', done);
  });

  launcher.webContents.on('did-finish-load', () => {
    // A fresh renderer starts with no tags and no picker, and no pictures.
    currentTag = null;
    currentModel = null;
    currentEffort = null;
    currentParts = [];
    tagPickerOpen = false;
    if (launcher) launcher.webContents.send('measure');
  });

  launcher.loadFile(path.join(__dirname, 'renderer', 'launcher.html'));
}

function createHintsWindow() {
  hints = new BrowserWindow({
    width: 1600,
    height: 80,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    focusable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    type: 'notification',
    title: 'x11launch hints',
    webPreferences: {
      preload: path.join(__dirname, 'preload-hints.js'),
      contextIsolation: true,
      sandbox: true,
      spellcheck: false,
      devTools: DEBUG,
    },
  });

  hints.setMenu(null);
  hints.setAlwaysOnTop(true, 'floating');
  hints.setIgnoreMouseEvents(true);
  hints.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    hints.hide();
  });

  hints.webContents.on('did-finish-load', () => {
    hints.webContents.send('set-hints', hintsData);
  });

  hints.loadFile(path.join(__dirname, 'renderer', 'hints.html'));
}

function positionHints() {
  if (!hints) return;
  const { workArea } = displayUnderCursor();
  const width = Math.min(Math.max(1, hintsSize.width), workArea.width);
  const height = Math.min(Math.max(1, hintsSize.height), workArea.height);
  hints.setBounds({
    x: Math.round(workArea.x + (workArea.width - width) / 2),
    y: workArea.y + workArea.height - height,
    width,
    height,
  });
}

function showHints() {
  if (!hints || hintsData.length === 0) return;
  positionHints();
  if (!hints.isVisible()) {
    hints.showInactive();
    logDebug('hints shown');
  }
}

function hideHints() {
  if (hints && hints.isVisible()) {
    hints.hide();
    logDebug('hints hidden');
  }
}

function updateHints() {
  hintsData = hintEntries(bindings);
  if (hints && !hints.webContents.isLoading()) {
    hints.webContents.send('set-hints', hintsData);
  }
}

function preLauncherWindowId() {
  try {
    const output = execFileSync('xdotool', ['getactivewindow'], {
      encoding: 'utf8',
      timeout: 1000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return /^\d+$/.test(output) ? output : null;
  } catch (err) {
    logDebug('xdotool getactivewindow:', err.message);
    return null;
  }
}

async function showLauncher({ fromHotkey = false } = {}) {
  if (!launcher) return;
  await launcherReady;
  if (quitting) return;
  if (launcher.isVisible()) {
    focusLauncher();
    return;
  }

  // Capture who had focus before we steal it, and start history navigation at
  // the draft slot.
  preLauncherWid = preLauncherWindowId();
  history.resetNavigation();
  hideHints();

  centerLauncher(launcher.getBounds().height);
  launcher.show();

  if (fromHotkey) {
    // Let the X grab's keypress finish before the field takes focus.
    setTimeout(focusLauncher, 150);
  } else {
    focusLauncher();
  }
  logDebug(`show fromHotkey=${fromHotkey} preLauncherWid=${preLauncherWid}`);
}

function hideLauncher() {
  if (!launcher) return;
  hideHints();
  if (tagPickerOpen) {
    tagPickerOpen = false;
    launcher.webContents.send('picker-close');
  }
  launcher.setAlwaysOnTop(false);
  launcher.hide();
  logDebug('launcher hidden');
}

function toggleLauncher() {
  if (!launcher) return;
  if (launcher.isVisible()) hideLauncher();
  else showLauncher({ fromHotkey: true });
}

function setQuery(text) {
  currentQuery = text;
  // A programmatic query replacement (history, post-activation clear) has no
  // pictures; the renderer rebuilds its field from this text alone.
  currentParts = [];
  if (launcher) launcher.webContents.send('set-query', text);
}

/** Drop every tag: the renderer redraws its field without any chip. */
function clearTags() {
  currentTag = null;
  currentModel = null;
  currentEffort = null;
  if (launcher) launcher.webContents.send('set-tag', null);
}

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

function isCtrlSpace(input) {
  return Boolean(input.control) && normalizeKey(input.key) === ' ';
}

function onLauncherInput(event, input) {
  if (input.type === 'keyUp') {
    if (isHintKeyInput(input)) hideHints();
    return;
  }
  if (input.type !== 'keyDown') return;

  // Either modifier held alone brings up the shortcut bar, so both the Alt
  // shortcuts and the Ctrl ones can be discovered by touch.
  if (isHintKeyInput(input)) {
    showHints();
    return;
  }

  // Ctrl+Space is owned by the global shortcut: consume the event so the
  // field never sees it (and so hide/show never toggles twice).
  if (isCtrlSpace(input)) {
    event.preventDefault();
    if (!hotkeyRegistered) hideLauncher();
    return;
  }

  // While the project picker is up it owns the keyboard: its search field is
  // focused, and Enter/Escape/Tab select, close and accept instead of running
  // the launcher's bindings. Ctrl+Space and Alt above still win.
  if (tagPickerOpen) return;

  const key = normalizeKey(input.key);
  if (key === 'escape') {
    event.preventDefault();
    hideLauncher();
    return;
  }

  for (const binding of bindings) {
    if (matchesInput(binding.accel, input)) {
      logDebug('binding', binding.accelerator, 'kind', binding.kind);
      event.preventDefault();
      activateBinding(binding);
      return;
    }
  }

  if (key === 'enter' && !input.shift) {
    // No Return binding: Enter just clears and hides, as in the GTK version.
    logDebug('Enter without a binding -> clear and hide');
    event.preventDefault();
    setQuery('');
    clearTags();
    hideLauncher();
  }
}

function activateBinding(binding) {
  if (binding.kind === 'builtin') {
    if (binding.payload === BUILTIN_HISTORY_PREV) {
      const text = history.prev(currentQuery);
      if (text !== null) setQuery(text);
    } else if (binding.payload === BUILTIN_HISTORY_NEXT) {
      const text = history.next();
      if (text !== null) setQuery(text);
    } else {
      logDebug('unknown builtin action', binding.payload);
    }
    return;
  }

  history.record(plainQuery());
  const project = currentTag?.directory || binding.project || '';
  const handoffFile = binding.payload.includes('%i') ? writeHandoff(project) : '';
  const line = expandCommand(binding.payload, {
    query: plainQuery(),
    preLauncherWid,
    project,
    model: modelKey(currentModel),
    handoffFile,
  });
  runCommand(line);

  setQuery('');
  clearTags();
  hideLauncher();
}

// ---------------------------------------------------------------------------
// Tray / hotkey / lifecycle
// ---------------------------------------------------------------------------

function createTray() {
  if (!fs.existsSync(TRAY_PNG)) {
    console.error(`x11launch: tray icon missing (${TRAY_PNG}); tray disabled`);
    return;
  }
  try {
    tray = new Tray(TRAY_PNG);
  } catch (err) {
    console.error(`x11launch: tray disabled: ${err.message}`);
    return;
  }
  tray.setToolTip('x11launch');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open x11launch', click: () => showLauncher() },
      { label: 'Reload config', click: () => reloadConfig() },
      { type: 'separator' },
      { label: 'Quit', click: () => app.quit() },
    ]),
  );
  tray.on('click', () => showLauncher());
}

function registerHotkey() {
  if (NO_HOTKEY) {
    logDebug('global hotkey disabled by --no-hotkey');
    return;
  }
  try {
    hotkeyRegistered = globalShortcut.register(HOTKEY, toggleLauncher);
  } catch (err) {
    hotkeyRegistered = false;
    logDebug('globalShortcut.register failed:', err.message);
  }
  if (!hotkeyRegistered) {
    console.error(
      'x11launch: could not bind Ctrl+Space (X11 only; conflict or Wayland).',
    );
  }
}

ipcMain.on('query-changed', (event, text) => {
  if (launcher && event.sender === launcher.webContents) {
    currentQuery = String(text);
  }
});

/** The pictures in the field; their tokens are already part of the text. */
ipcMain.on('parts-changed', (event, parts) => {
  if (!launcher || event.sender !== launcher.webContents) return;
  const valid = (part) =>
    part &&
    typeof part.token === 'string' &&
    part.token.length < 300 &&
    typeof part.mime === 'string' &&
    part.mime.startsWith('image/') &&
    typeof part.dataUrl === 'string' &&
    part.dataUrl.startsWith('data:image/') &&
    part.dataUrl.length <= 20 * 1024 * 1024;
  currentParts = Array.isArray(parts)
    ? parts.filter(valid).slice(0, 12).map((part) => ({
        token: part.token,
        mime: part.mime,
        name: typeof part.name === 'string' ? part.name : '',
        dataUrl: part.dataUrl,
      }))
    : [];
  logDebug('parts ->', currentParts.length);
});

/**
 * The three tags, as the renderer applied them: a project to run in, a model
 * to run on, and an effort (Studio variant) for that model. They are optional
 * and compose — a model on its own runs in the binding's default project, a
 * project on its own runs on the Studio's default model — so the renderer
 * sends them together and each is validated on its own. An effort names the
 * model it belongs to (the tagged one, or the Studio default) because effort
 * levels are model-specific.
 */
ipcMain.on('tag-changed', (event, tags) => {
  if (!launcher || event.sender !== launcher.webContents) return;
  const tag = tags && typeof tags === 'object' ? tags.project : null;
  const model = tags && typeof tags === 'object' ? tags.model : null;
  const effort = tags && typeof tags === 'object' ? tags.effort : null;
  const directory = tag && typeof tag.directory === 'string' ? tag.directory.trim() : '';
  const providerID = model && typeof model.providerID === 'string' ? model.providerID.trim() : '';
  const id = model && typeof model.id === 'string' ? model.id.trim() : '';
  const variant = effort && typeof effort.variant === 'string' ? effort.variant.trim() : '';
  const effortProviderID =
    effort && typeof effort.providerID === 'string' ? effort.providerID.trim() : '';
  const effortId = effort && typeof effort.id === 'string' ? effort.id.trim() : '';
  currentTag = directory ? { directory, name: projectName(directory) } : null;
  currentModel = providerID && id ? { providerID, id } : null;
  currentEffort =
    variant && effortProviderID && effortId
      ? { variant, providerID: effortProviderID, id: effortId }
      : null;
  logDebug(
    'tags ->',
    currentTag,
    modelKey(currentModel) || 'no model',
    currentEffort ? `effort ${currentEffort.variant}` : 'no effort',
  );
});

ipcMain.on('tag-picker-state', (event, open) => {
  if (launcher && event.sender === launcher.webContents) {
    tagPickerOpen = Boolean(open);
    logDebug('tag picker', tagPickerOpen ? 'open' : 'closed');
  }
});

ipcMain.handle('list-projects', (event) => {
  if (!launcher || event.sender !== launcher.webContents) return [];
  const projects = listProjects();
  logDebug('projects', projects.length);
  return projects;
});

/**
 * The Studio's starred models, for the picker's `model:` search.
 *
 * Asked of the Studio rather than read from disk: the list lives in its window.
 * An unreachable Studio answers with an empty list, which the picker says out
 * loud instead of leaving the reader wondering.
 */
ipcMain.handle('list-models', async (event) => {
  if (!launcher || event.sender !== launcher.webContents) return { favorites: [], default: null };
  const models = await listModels();
  logDebug('favourite models', models.favorites.length);
  return models;
});

/**
 * The Google Photos broker, reached from the renderer through this process.
 *
 * The broker is loopback HTTP with no CORS, so a `file://` page cannot call it;
 * and the renderer must never hold the OAuth client or the bearer token, which
 * it does not — it only asks for a session and for the picked bytes.
 */
ipcMain.handle('photos-call', async (event, request) => {
  if (!launcher || event.sender !== launcher.webContents) return null;
  const method = String(request?.method || 'GET').toUpperCase();
  const route = String(request?.path || '');
  if (!route.startsWith(PHOTOS_PREFIX)) throw new Error('unsupported photos route');
  const target = `${PHOTOS_BASE}${route}`;
  const init = { method, headers: {}, signal: AbortSignal.timeout(30_000) };
  if (request?.json !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(request.json);
  }
  const response = await fetch(target, init);
  if (route.endsWith('/content')) {
    if (!response.ok) throw new Error(`photos content answered ${response.status}`);
    const mime = response.headers.get('content-type') || 'image/jpeg';
    const bytes = Buffer.from(await response.arrayBuffer());
    return { mime, base64: bytes.toString('base64') };
  }
  if (response.status === 204) return null;
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(body?.error?.message || `photos answered ${response.status}`);
  }
  return body;
});

ipcMain.handle('open-external', async (event, url) => {
  if (!launcher || event.sender !== launcher.webContents) return false;
  if (typeof url !== 'string' || !/^https:\/\//i.test(url)) return false;
  await shell.openExternal(url);
  return true;
});

ipcMain.on('launcher-size', (event, size) => {
  if (launcher && event.sender === launcher.webContents && size) {
    applyLauncherHeight(Number(size.height));
  }
});

ipcMain.on('launcher-blur', () => {
  hideHints();
});

ipcMain.on('hints-size', (event, size) => {
  if (!hints || event.sender !== hints.webContents || !size) return;
  if (Number.isFinite(size.width) && Number.isFinite(size.height)) {
    // +2 keeps a subpixel-rounded text run from wrapping after the window shrinks.
    hintsSize = { width: Math.ceil(size.width) + 2, height: Math.ceil(size.height) };
    logDebug('hints size', hintsSize);
    if (hints.isVisible()) positionHints();
  }
});

app.on('before-quit', () => {
  quitting = true;
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  releaseSingleton();
  if (handoffPath) {
    try {
      fs.rmSync(handoffPath, { force: true });
    } catch {
      /* already gone */
    }
    handoffPath = null;
  }
});

app.on('window-all-closed', () => {
  // Windows are hidden, not closed; keep the process (and hotkey) alive.
});

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => app.quit());
}

app.whenReady().then(() => {
  reloadConfig({ initial: true });
  createLauncher();
  createHintsWindow();
  createTray();
  registerHotkey();

  if (SHOW_ON_START || displacedLiveInstance) {
    showLauncher();
  }
});
