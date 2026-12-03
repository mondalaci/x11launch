'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  deriveShortDestination,
  loadConfig,
  resolveConfigPath,
} = require('../src/config');

const tempDirs = [];

function writeTempConfig(source) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'x11launch-test-'));
  tempDirs.push(dir);
  const file = path.join(dir, 'config.js');
  fs.writeFileSync(file, source, 'utf8');
  return file;
}

process.on('exit', () => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

const EXAMPLE = `
module.exports = ({ shortcut, submit, historyPrev, historyNext }) => {
  shortcut('Alt+G', 'xdg-open "https://www.google.com/search?q=%s"');
  shortcut('Alt+R', 'xdg-open "https://www.reddit.com/search/?q=%s"', 'reddit');
  shortcut('Alt+G', 'echo duplicate');
  submit('echo submit', 'chat');
  submit('echo submit-2');
  historyPrev();
  historyNext('Control+J');
};
`;

test('loads a user config into bindings', () => {
  const warnings = [];
  const file = writeTempConfig(EXAMPLE);
  const config = loadConfig({
    env: { X11LAUNCH_CONFIG: file },
    warn: (message) => warnings.push(message),
  });

  assert.equal(config.path, file);
  assert.equal(config.source, 'user config');
  assert.deepEqual(
    config.bindings.map((binding) => [binding.accelerator, binding.kind, binding.payload, binding.dest]),
    [
      ['Alt+G', 'shell', 'xdg-open "https://www.google.com/search?q=%s"', 'google.com'],
      ['Alt+R', 'shell', 'xdg-open "https://www.reddit.com/search/?q=%s"', 'reddit'],
      ['Return', 'shell', 'echo submit-2', ''],
      ['Control+P', 'builtin', 'history-prev', 'prev query'],
      ['Control+J', 'builtin', 'history-next', 'next query'],
    ],
  );
  assert.ok(warnings.some((m) => /duplicate accelerator Alt\+G/.test(m)));
  assert.ok(warnings.some((m) => /submit\(\) called multiple times/.test(m)));
});

test('captures the default project passed to shortcut() and submit()', () => {
  const file = writeTempConfig(`
    module.exports = ({ shortcut, submit }) => {
      shortcut('Alt+P', 'echo %p', 'project', '/srv/project');
      submit('echo %p', 'chat', '/srv/chats');
    };
  `);
  const config = loadConfig({ env: { X11LAUNCH_CONFIG: file }, warn: () => {} });
  assert.deepEqual(
    config.bindings
      .filter((binding) => binding.kind === 'shell')
      .map((binding) => [binding.accelerator, binding.project]),
    [
      ['Alt+P', '/srv/project'],
      ['Return', '/srv/chats'],
    ],
  );
});

test('an explicit Return shortcut wins over submit()', () => {
  const warnings = [];
  const file = writeTempConfig(`
    module.exports = ({ shortcut, submit }) => {
      shortcut('Return', 'echo explicit', 'explicit');
      submit('echo submit');
    };
  `);
  const config = loadConfig({
    env: { X11LAUNCH_CONFIG: file },
    warn: (message) => warnings.push(message),
  });
  assert.deepEqual(
    config.bindings
      .filter((binding) => binding.kind === 'shell')
      .map((binding) => binding.payload),
    ['echo explicit'],
  );
  assert.ok(warnings.some((m) => /submit\(\) ignored/.test(m)));
});

test('skips invalid accelerators and empty commands', () => {
  const warnings = [];
  const file = writeTempConfig(`
    module.exports = ({ shortcut }) => {
      shortcut('Hyper+G', 'echo nope');
      shortcut('Alt+X', '   ');
    };
  `);
  const config = loadConfig({
    env: { X11LAUNCH_CONFIG: file },
    warn: (message) => warnings.push(message),
  });
  assert.equal(config.bindings.filter((binding) => binding.kind === 'shell').length, 0);
  assert.ok(warnings.some((m) => /Hyper\+G/.test(m)));
  assert.ok(warnings.some((m) => /empty command/.test(m)));
});

test('binds the history keys even when the config does not mention them', () => {
  const file = writeTempConfig('module.exports = () => {};');
  const config = loadConfig({ env: { X11LAUNCH_CONFIG: file }, warn: () => {} });
  assert.deepEqual(
    config.bindings.map((binding) => [binding.accelerator, binding.kind, binding.payload, binding.dest]),
    [
      ['Control+P', 'builtin', 'history-prev', 'prev query'],
      ['Control+N', 'builtin', 'history-next', 'next query'],
    ],
  );
});

test('a config binding wins over a native history key', () => {
  const warnings = [];
  const file = writeTempConfig(`
    module.exports = ({ shortcut }) => {
      shortcut('Control+P', 'echo mine', 'mine');
    };
  `);
  const config = loadConfig({
    env: { X11LAUNCH_CONFIG: file },
    warn: (message) => warnings.push(message),
  });
  assert.deepEqual(
    config.bindings.map((binding) => [binding.accelerator, binding.kind]),
    [
      ['Control+P', 'shell'],
      ['Control+N', 'builtin'],
    ],
  );
  // Overriding a default key is deliberate, so it is not reported.
  assert.deepEqual(warnings, []);
});

test('reports a rebound history key that a shortcut already took', () => {
  const warnings = [];
  const file = writeTempConfig(`
    module.exports = ({ shortcut, historyPrev }) => {
      shortcut('Alt+K', 'echo mine', 'mine');
      historyPrev('Alt+K');
    };
  `);
  const config = loadConfig({
    env: { X11LAUNCH_CONFIG: file },
    warn: (message) => warnings.push(message),
  });
  assert.ok(warnings.some((m) => /historyPrev\(\) ignored/.test(m)));
  assert.deepEqual(
    config.bindings.map((binding) => binding.accelerator),
    ['Alt+K', 'Control+N'],
  );
});

test('falls back to the bundled example when the user config is missing', () => {
  const config = loadConfig({
    env: { X11LAUNCH_CONFIG: '/nonexistent/x11launch/config.js' },
    warn: () => {},
  });
  assert.match(config.path, /config\.example\.js$/);
  assert.match(config.source, /bundled example/);
  assert.ok(config.bindings.length >= 8);
  assert.ok(config.bindings.every((binding) => binding.accel && binding.accel.key));
});

test('reports config loading errors', () => {
  const file = writeTempConfig('module.exports = 42;');
  assert.throws(
    () => loadConfig({ env: { X11LAUNCH_CONFIG: file }, warn: () => {} }),
    /must export a function/,
  );
});

test('resolves the config path from X11LAUNCH_CONFIG or XDG_CONFIG_HOME', () => {
  assert.equal(
    resolveConfigPath({ X11LAUNCH_CONFIG: '/tmp/x.js', XDG_CONFIG_HOME: '/xdg' }),
    '/tmp/x.js',
  );
  assert.equal(resolveConfigPath({ XDG_CONFIG_HOME: '/xdg' }), '/xdg/x11launch/config.js');
  assert.match(resolveConfigPath({}), /\.config\/x11launch\/config\.js$/);
});

test('derives the hint destination from the first URL host', () => {
  assert.equal(deriveShortDestination('xdg-open "https://www.google.com/search?q=%s"'), 'google.com');
  assert.equal(deriveShortDestination('xdg-open "https://sub.example.org:8080/x"'), 'sub.example.org');
  assert.equal(deriveShortDestination('xdotool key ctrl+l'), '');
});
