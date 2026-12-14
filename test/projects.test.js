'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  collapseProjects,
  projectName,
  readProjectsFromDatabase,
  scanProjectDirectories,
} = require('../src/projects');

const tempDirs = [];

function tempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'x11launch-projects-test-'));
  tempDirs.push(dir);
  return dir;
}

process.on('exit', () => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

test('names a project after its own folder', () => {
  assert.equal(projectName('/home/laci/projects/uhk'), 'uhk');
  assert.equal(projectName('/home/laci/projects/uhk/'), 'uhk');
  assert.equal(projectName('/'), 'root');
});

test('collapses duplicates, drops archived projects and orders by activity', () => {
  const projects = collapseProjects([
    { worktree: '/', time_active: 999 },
    { worktree: '/a/live', time_active: 10, time_archived: null },
    { worktree: '/a/live', time_active: 30, time_archived: 40 },
    { worktree: '/b/gone', time_active: 50, time_archived: 60 },
    { worktree: '/c/recent', time_active: 80 },
    { worktree: '/d/older', time_active: 20 },
  ]);

  assert.deepEqual(
    projects.map((entry) => [entry.directory, entry.name, entry.active]),
    [
      ['/c/recent', 'recent', 80],
      ['/d/older', 'older', 20],
      ['/a/live', 'live', 10],
    ],
  );
});

test('prefers the title opencode gave a project over its folder name', () => {
  const projects = collapseProjects([
    { worktree: '/home/laci/projects/uhk/electronics', name: 'uhk-electronics', time_active: 30 },
    { worktree: '/home/laci/projects/slate', name: '   ', time_active: 20 },
    { worktree: '/home/laci/projects/blog', name: null, time_active: 10 },
  ]);

  assert.deepEqual(
    projects.map((entry) => [entry.name, entry.directory]),
    [
      ['uhk-electronics', '/home/laci/projects/uhk/electronics'],
      ['slate', '/home/laci/projects/slate'],
      ['blog', '/home/laci/projects/blog'],
    ],
  );
});

test('falls back to the opencode-projects directory scan', () => {
  const dir = tempDir();
  fs.mkdirSync(path.join(dir, 'alpha'));
  fs.mkdirSync(path.join(dir, 'beta'));
  fs.mkdirSync(path.join(dir, '.hidden'));
  fs.writeFileSync(path.join(dir, 'not-a-dir'), '');

  assert.deepEqual(
    scanProjectDirectories(dir).map((entry) => entry.name),
    ['alpha', 'beta'],
  );
});

let DatabaseSync = null;
try {
  ({ DatabaseSync } = require('node:sqlite'));
} catch {
  /* an older Node without node:sqlite; the launcher falls back to the scan */
}

test(
  'reads projects from an opencode database without the name column',
  { skip: DatabaseSync === null },
  () => {
    const dir = tempDir();
    const file = path.join(dir, 'opencode.db');
    const db = new DatabaseSync(file);
    db.exec(`
      CREATE TABLE project (
        worktree text NOT NULL,
        time_active integer DEFAULT 0 NOT NULL,
        time_archived integer
      );
      INSERT INTO project VALUES ('/', 1, NULL);
      INSERT INTO project VALUES ('/srv/live', 2, NULL);
      INSERT INTO project VALUES ('/srv/live', 3, NULL);
      INSERT INTO project VALUES ('/srv/gone', 4, 5);
    `);
    db.close();

    assert.deepEqual(
      readProjectsFromDatabase(file).map((entry) => entry.directory),
      ['/srv/live'],
    );
  },
);

test(
  'reads project titles from the opencode database',
  { skip: DatabaseSync === null },
  () => {
    const dir = tempDir();
    const file = path.join(dir, 'opencode.db');
    const db = new DatabaseSync(file);
    db.exec(`
      CREATE TABLE project (
        worktree text NOT NULL,
        name text,
        time_active integer DEFAULT 0 NOT NULL,
        time_archived integer
      );
      INSERT INTO project VALUES ('/srv/electronics', 'uhk-electronics', 2, NULL);
      INSERT INTO project VALUES ('/srv/plain', NULL, 1, NULL);
    `);
    db.close();

    assert.deepEqual(
      readProjectsFromDatabase(file).map((entry) => [entry.name, entry.directory]),
      [
        ['uhk-electronics', '/srv/electronics'],
        ['plain', '/srv/plain'],
      ],
    );
  },
);
