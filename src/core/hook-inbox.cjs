'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { EVENTS } = require('./hook.cjs');
const { check } = require('./policy.cjs');

const attempts = 4;
const batch = 100;
const conflict = (err) => ['EPERM', 'EBUSY', 'EACCES'].includes(err?.code);

// Provision a connection marker while the folder is writable. It can be
// withdrawn without allocating another file. Only a new connection creates it.
function create(dir) {
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'observation.ready'), '', { flag: 'wx', mode: 0o600 });
}

function observed(dir) {
  const names = fs.readdirSync(dir);
  check(names.includes('observation.ready') && !names.includes('observation.gap'));
  return names;
}

// Parking must be safe even before the next observation drain.
function quiet(dir) {
  try {
    return !observed(dir).some((name) => name.endsWith('.json'));
  } catch {
    return false;
  }
}

function list(dir, pending) {
  const items = observed(dir)
    .filter((f) => /^\d{13}-[a-f0-9-]{36}\.json$/.test(f))
    .sort();
  if (pending) {
    // A late arrival can sort before a file whose claim already failed.
    // Finish that claim first so new arrivals cannot reset its retry budget.
    const index = items.indexOf(pending);
    check(index >= 0);
    if (index > 0) items.unshift(...items.splice(index, 1));
  }
  return items;
}

// Do not consume the event until its file is both readable and claimed.
function take(dir, name) {
  const file = path.join(dir, name);
  const stat = fs.lstatSync(file);
  check(stat.isFile() && stat.size < 1024);
  const event = JSON.parse(fs.readFileSync(file, 'utf8'));
  // An observation gap or an unknown record cannot stand in for an event.
  check(event?.kind === 'Meter' || EVENTS.includes(event?.kind));
  fs.unlinkSync(file);
  return event;
}

function identity(dir) {
  const stat = fs.lstatSync(dir, { bigint: true });
  check(stat.isDirectory() && !stat.isSymbolicLink());
  return [stat.dev, stat.ino, stat.birthtimeNs].join('/');
}

// The workspace may already have another session when the retry runs.
// Check the original directory on every attempt, even for the same path.
async function retire(dir, stamp) {
  for (let i = 0; i < attempts; i++) {
    if (i) await delay(i * 100, undefined, { ref: false });
    try {
      if (identity(dir) !== stamp) return false;
      const options = { recursive: true, force: true };
      if (i === 0) fs.rmSync(dir, options);
      else await fs.promises.rm(dir, options);
      return true;
    } catch (err) {
      if (err.code === 'ENOENT') return true;
      if (!conflict(err) && err.code !== 'ENOTEMPTY') return false;
    }
  }
  return false;
}

// Only the profile's single instance creates run folders. A crash or a failed
// retire leaves one behind. Call this before any session starts: it lists the
// folders once, so a run folder created afterwards is never a candidate.
function sweep(base) {
  const found = [];
  try {
    for (const name of fs.readdirSync(base)) {
      if (!/^run-[A-Za-z0-9]{6}$/.test(name)) continue;
      const dir = path.join(base, name);
      try {
        found.push([dir, identity(dir)]);
      } catch {} // A file or link with a run name is not a run folder.
    }
  } catch {
    return Promise.resolve(0);
  }
  return found.reduce(
    (prior, [dir, stamp]) => prior.then(async (n) => n + ((await retire(dir, stamp)) ? 1 : 0)),
    Promise.resolve(0)
  );
}

module.exports = { create, attempts, batch, conflict, quiet, list, take, identity, retire, sweep };
