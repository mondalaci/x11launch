#!/usr/bin/env node
'use strict';

// Console entry point: run the app through the locally installed Electron.
// `require('electron')` returns the binary path when evaluated by plain Node.

const path = require('node:path');
const { spawn } = require('node:child_process');

let electron;
try {
  electron = require('electron');
} catch {
  console.error(
    'x11launch: Electron is not installed; run `npm install` in ' +
      path.join(__dirname, '..'),
  );
  process.exit(1);
}

if (typeof electron !== 'string') {
  // Required from inside Electron (npm start / electron .): just load the app.
  electron = path.join(__dirname, '..', 'node_modules', '.bin', 'electron');
}

const child = spawn(electron, [path.join(__dirname, '..'), ...process.argv.slice(2)], {
  stdio: 'inherit',
  // A launcher started from an Electron-based host inherits this and would
  // otherwise run Electron as plain Node (no GUI).
  env: (() => {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    return env;
  })(),
});

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    child.kill(signal);
  });
}
child.on('error', (err) => {
  console.error(`x11launch: could not start Electron: ${err.message}`);
  process.exit(1);
});
child.on('exit', (code, signal) => {
  process.exit(signal ? 1 : (code ?? 0));
});
