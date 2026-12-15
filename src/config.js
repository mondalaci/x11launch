'use strict';

// Shortcut configuration loading.
//
// Official config: $X11LAUNCH_CONFIG if set, else
//   $XDG_CONFIG_HOME/x11launch/config.js (or ~/.config/x11launch/config.js)
//
// If that file exists it is the only config loaded. Otherwise the bundled
// config.example.js is loaded instead (nothing is merged).
//
// A config is a CommonJS module exporting a function that receives the
// registration helpers:
//   shortcut(accelerator, command, dest = '', project = '')
//   submit(command, dest = '', project = '')
//   historyPrev(accelerator = 'Control+P', dest = 'prev query')
//   historyNext(accelerator = 'Control+N', dest = 'next query')
//
// historyPrev() and historyNext() are the launcher's own keys and are bound
// whether or not the config calls them; a call only moves them.
//
// `project` is the directory %p expands to when the input carries no project
// tag; a tag selected in the launcher takes its place. The model tag is not a
// per-binding default: %m is the tagged model, or nothing at all.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { accelId, parseAccelerator } = require('./keys');

const BUILTIN_HISTORY_PREV = 'history-prev';
const BUILTIN_HISTORY_NEXT = 'history-next';

const DEFAULT_HISTORY_PREV = 'Control+P';
const DEFAULT_HISTORY_NEXT = 'Control+N';
const SUBMIT_ACCELERATOR = 'Return';

const URL_HOST_RE = /https?:\/\/([^/\s"']+)/i;

function expandHome(p) {
  if (p === '~') return os.homedir();
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  return p;
}

function resolveConfigPath(env = process.env) {
  const custom = (env.X11LAUNCH_CONFIG || '').trim();
  if (custom) return path.resolve(expandHome(custom));
  const xdg = (env.XDG_CONFIG_HOME || '').trim();
  if (xdg) return path.join(expandHome(xdg), 'x11launch', 'config.js');
  return path.join(os.homedir(), '.config', 'x11launch', 'config.js');
}

function bundledConfigPath() {
  return path.join(__dirname, '..', 'config.example.js');
}

// Best-effort short destination for the hint bar: the host of the first URL.
// https://www.google.com/search?q=%s -> google.com (empty when no URL).
function deriveShortDestination(command) {
  const match = URL_HOST_RE.exec(command);
  if (!match) return '';
  let host = match[1].split('@').pop().split(':')[0];
  if (host.toLowerCase().startsWith('www.')) host = host.slice(4);
  return host;
}

function registerBindings({ shortcuts, submits, historyPrev, historyNext }, warn) {
  const bindings = [];
  const seen = new Set();

  const add = (accelerator, kind, payload, dest, project = '') => {
    let accel;
    try {
      accel = parseAccelerator(accelerator);
    } catch (err) {
      warn(`skipping ${accelerator}: ${err.message}`);
      return;
    }
    const id = accelId(accel);
    if (seen.has(id)) {
      warn(`duplicate accelerator ${accelerator}; keeping first binding`);
      return;
    }
    seen.add(id);
    bindings.push({
      accel,
      accelerator: accelerator.trim(),
      kind,
      payload,
      dest,
      project: expandHome(String(project).trim()),
    });
  };

  for (const { accelerator, command, dest, project } of shortcuts) {
    const cmd = String(command).trim();
    if (!cmd) {
      warn(`skipping ${accelerator}: empty command`);
      continue;
    }
    add(accelerator, 'shell', cmd, String(dest).trim() || deriveShortDestination(cmd), project);
  }

  if (submits.length > 0) {
    if (submits.length > 1) warn('submit() called multiple times; using the last command');
    const { command, dest, project } = submits[submits.length - 1];
    const cmd = String(command).trim();
    if (!cmd) {
      warn('submit() ignored: empty command');
    } else if (seen.has(accelId(parseAccelerator(SUBMIT_ACCELERATOR)))) {
      warn('submit() ignored because shortcut("Return", ...) is already defined');
    } else {
      add(
        SUBMIT_ACCELERATOR,
        'shell',
        cmd,
        String(dest).trim() || deriveShortDestination(cmd),
        project,
      );
    }
  }

  for (const [name, entries, defaultAccel, defaultDest, action] of [
    ['historyPrev', historyPrev, DEFAULT_HISTORY_PREV, 'prev query', BUILTIN_HISTORY_PREV],
    ['historyNext', historyNext, DEFAULT_HISTORY_NEXT, 'next query', BUILTIN_HISTORY_NEXT],
  ]) {
    // Both are the launcher's own keys, so they are always bound; a config call
    // only moves them. Their pills sit in the hint bar's native group.
    if (entries.length > 1) warn(`${name}() called multiple times; using the last accelerator`);
    const { accelerator, dest } = entries[entries.length - 1] ?? {};
    const accel = String(accelerator ?? '').trim() || defaultAccel;
    let id;
    try {
      id = accelId(parseAccelerator(accel));
    } catch {
      id = null; // add() reports the parse error
    }
    if (id !== null && seen.has(id)) {
      // A config binding on the same key takes precedence. Silence when the key
      // is the default: binding over Control+P is a deliberate override, not a
      // mistake, but a rebound historyPrev() that collides is worth reporting.
      if (entries.length > 0) {
        warn(`${name}() ignored because shortcut(${JSON.stringify(accel)}, ...) is already defined`);
      }
      continue;
    }
    add(accel, 'builtin', action, dest === undefined ? defaultDest : String(dest).trim());
  }

  return bindings;
}

function loadConfig({ env = process.env, warn = defaultWarn } = {}) {
  const official = resolveConfigPath(env);
  const useUser = fs.existsSync(official) && fs.statSync(official).isFile();
  const configPath = useUser ? official : bundledConfigPath();

  if (!fs.existsSync(configPath)) {
    throw new Error(
      `no config: ${official} is missing and the bundled config.example.js was not found`,
    );
  }

  const state = {
    shortcuts: [],
    submits: [],
    historyPrev: [],
    historyNext: [],
  };
  const helpers = {
    shortcut(accelerator, command, dest = '', project = '') {
      state.shortcuts.push({ accelerator, command, dest, project });
    },
    submit(command, dest = '', project = '') {
      state.submits.push({ command, dest, project });
    },
    historyPrev(accelerator = DEFAULT_HISTORY_PREV, dest = 'prev query') {
      state.historyPrev.push({ accelerator, dest });
    },
    historyNext(accelerator = DEFAULT_HISTORY_NEXT, dest = 'next query') {
      state.historyNext.push({ accelerator, dest });
    },
  };

  const resolved = path.resolve(configPath);
  let moduleExports;
  try {
    const resolvedRequire = require.resolve(resolved);
    delete require.cache[resolvedRequire];
    moduleExports = require(resolvedRequire);
  } catch (err) {
    throw new Error(`could not load config ${resolved}: ${err.message}`);
  }

  if (typeof moduleExports !== 'function') {
    throw new Error(
      `config ${resolved} must export a function, e.g. module.exports = ({ shortcut }) => { ... }`,
    );
  }
  moduleExports(helpers);

  const bindings = registerBindings(state, warn);
  const source = useUser ? 'user config' : `bundled example (no ${official})`;
  return { bindings, path: resolved, source };
}

function defaultWarn(message) {
  console.error(`x11launch: ${message}`);
}

module.exports = {
  BUILTIN_HISTORY_NEXT,
  BUILTIN_HISTORY_PREV,
  deriveShortDestination,
  loadConfig,
  resolveConfigPath,
};
