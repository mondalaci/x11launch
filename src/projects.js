'use strict';

// The projects opencode knows about, for the launcher's project tag picker.
//
// The authoritative list lives in opencode's SQLite database. Each row is a
// project, and opencode can keep several rows for the same directory (a stale
// twin survives when a project is registered again), so rows are collapsed by
// directory before they are shown. A project renamed in opencode shows that
// title — a container directory such as uhk/electronics carries a name of its
// own, and its folder name alone would not say which project it is — and the
// folder name is the fallback. A directory that only has archived rows is left
// out: its folder is gone, and a conversation cannot be started there.
//
// When the database cannot be read, the directories under
// ~/.local/share/opencode-projects are used instead. That is where the
// hand-made projects (the chats project, the remote-<host> anchors) live, so
// the picker still works on a fresh opencode install.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function expandHome(value) {
  if (value === '~') return os.homedir();
  if (value.startsWith('~/')) return path.join(os.homedir(), value.slice(2));
  return value;
}

function opencodeDataDir(env = process.env) {
  const xdg = (env.XDG_DATA_HOME || '').trim();
  if (xdg) return path.join(expandHome(xdg), 'opencode');
  return path.join(os.homedir(), '.local', 'share', 'opencode');
}

function databasePath(env = process.env) {
  return path.join(opencodeDataDir(env), 'opencode.db');
}

function projectsFallbackDir(env = process.env) {
  const xdg = (env.XDG_DATA_HOME || '').trim();
  if (xdg) return path.join(expandHome(xdg), 'opencode-projects');
  return path.join(os.homedir(), '.local', 'share', 'opencode-projects');
}

/** The display name of a project directory: its own folder name. */
function projectName(directory) {
  if (directory === '/') return 'root';
  const name = String(directory)
    .replace(/\/+$/, '')
    .split('/')
    .filter(Boolean)
    .pop();
  return name || String(directory);
}

/** The title a project was given in opencode, or '' when it has none. */
function projectTitle(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** A live row beats an archived one; otherwise the more recently active wins. */
function preferProject(candidate, current) {
  if (candidate.archived !== current.archived) return !candidate.archived;
  return candidate.active > current.active;
}

/**
 * Collapse duplicate project rows by directory, drop archived projects and
 * opencode's `/` placeholder, and order the rest by activity.
 */
function collapseProjects(rows) {
  const byDirectory = new Map();

  for (const row of rows) {
    const directory = String(row.worktree ?? row.directory ?? '').trim();
    if (!directory || directory === '/') continue;

    const entry = {
      directory,
      name: projectTitle(row.name) || projectName(directory),
      active: Number(row.time_active ?? row.active ?? 0) || 0,
      archived: Boolean(row.time_archived ?? row.archived),
    };
    const current = byDirectory.get(directory);
    if (!current || preferProject(entry, current)) byDirectory.set(directory, entry);
  }

  return [...byDirectory.values()]
    .filter((entry) => !entry.archived)
    .sort((a, b) => b.active - a.active || a.name.localeCompare(b.name));
}

/**
 * Read the project rows from opencode's database. Returns null when the file is
 * absent or the schema is not one this module understands.
 */
function readProjectsFromDatabase(file = databasePath()) {
  if (!fs.existsSync(file)) return null;

  let DatabaseSync;
  try {
    ({ DatabaseSync } = require('node:sqlite'));
  } catch {
    return null;
  }

  let db = null;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    // A database written before opencode stored project titles has no `name`
    // column at all, so ask before selecting it.
    const named = db
      .prepare('PRAGMA table_info(project)')
      .all()
      .some((column) => column.name === 'name');
    const rows = db
      .prepare(`SELECT worktree, ${named ? 'name' : 'NULL AS name'}, time_active, time_archived FROM project`)
      .all();
    return collapseProjects(rows);
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch {
      /* already closed */
    }
  }
}

/** Scan the project-directories folder, for when opencode's database is absent. */
function scanProjectDirectories(dir = projectsFallbackDir()) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }

  return entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => {
      const directory = path.join(dir, entry.name);
      return { directory, name: projectName(directory), active: 0 };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Every project the picker can offer, best first. */
function listProjects({ env = process.env } = {}) {
  const fromDatabase = readProjectsFromDatabase(databasePath(env));
  if (fromDatabase !== null) return fromDatabase;
  return scanProjectDirectories(projectsFallbackDir(env));
}

module.exports = {
  collapseProjects,
  databasePath,
  listProjects,
  opencodeDataDir,
  projectName,
  projectsFallbackDir,
  readProjectsFromDatabase,
  scanProjectDirectories,
};
