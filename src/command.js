'use strict';

const { spawn } = require('node:child_process');

// Python's urllib.parse.quote(text, safe='') leaves only
// A-Z a-z 0-9 _ . - ~ unescaped. encodeURIComponent additionally leaves
// ! ' ( ) * alone, so escape those five to keep the same substitutions.
function urlEncode(text) {
  return encodeURIComponent(String(text)).replace(
    /[!'()*]/g,
    (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase(),
  );
}

/**
 * Apply %w (pre-launcher window id), %s (URL-encoded query), %i (handoff JSON
 * file), %p (URL-encoded project directory) and %m (URL-encoded model, as
 * `providerID/id`) placeholders.
 */
function expandCommand(
  command,
  { query = '', preLauncherWid = null, project = '', model = '', handoffFile = '' } = {},
) {
  let line = String(command);
  if (line.includes('%w')) line = line.split('%w').join(preLauncherWid || '');
  if (line.includes('%s')) line = line.split('%s').join(urlEncode(query));
  if (line.includes('%i')) line = line.split('%i').join(handoffFile || '');
  if (line.includes('%p')) line = line.split('%p').join(urlEncode(project));
  if (line.includes('%m')) line = line.split('%m').join(urlEncode(model));
  return line;
}

/**
 * Run a shell command without waiting for it. Mirrors the Python version:
 * stdin/stdout/stderr are /dev/null and the child stays in this process
 * group (start_new_session would break Chrome's singleton hand-off).
 */
function runCommand(line, { spawnImpl = spawn } = {}) {
  console.log(`x11launch: execute: ${line}`);
  const child = spawnImpl(line, {
    shell: true,
    stdio: 'ignore',
    detached: false,
  });
  child.on('error', (err) => {
    console.error(`x11launch: command failed: ${err.message}`);
  });
  return child;
}

module.exports = { expandCommand, runCommand, urlEncode };
