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
// A usage sample can come from a status line timer. It is not activity.
function quiet(dir) {
  try {
    return !observed(dir).some(
      (name) =>
        name.endsWith('.json') &&
        JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')).kind !== 'Meter'
    );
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
async function retire(dir, stamp, background = false) {
  for (let i = 0; i < attempts; i++) {
    if (i) await delay(i * 100, undefined, { ref: false });
    try {
      if (identity(dir) !== stamp) return false;
      const options = { recursive: true, force: true };
      if (i === 0 && !background) fs.rmSync(dir, options);
      else await fs.promises.rm(dir, options);
      return true;
    } catch (err) {
      if (err.code === 'ENOENT') return true;
      if (!conflict(err) && err.code !== 'ENOTEMPTY') return false;
    }
  }
  return false;
}

// Names a session writes: the inbox markers, queued events and reply mailboxes.
const inboxName =
  /^(?:observation\.(?:ready|gap)|relay\.active|reserve\.low|\d{13}-[0-9a-f-]{36}\.(?:json|tmp)|[0-9a-f-]{36}\.(?:reply|open|sent)(?:\.tmp)?)$/;
// A folder holds only what a session writes. Anything else keeps it in place,
// even when the profile path was pointed at a folder that other programs use.
function owned(dir) {
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name);
    if (name === 'observer.json' && fs.lstatSync(file).isFile()) continue;
    if (name !== 'inbox' || !fs.lstatSync(file).isDirectory()) return false;
    for (const entry of fs.readdirSync(file))
      if (!inboxName.test(entry) || !fs.lstatSync(path.join(file, entry)).isFile()) return false;
  }
  return true;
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
        const stamp = identity(dir);
        if (owned(dir)) found.push([dir, stamp]);
      } catch {} // A file, a link or an unreadable folder is left alone.
    }
  } catch {
    return Promise.resolve(0);
  }
  // Remove in the background so the first window does not wait for the disk.
  return found.reduce(
    (prior, [dir, stamp]) => prior.then(async (n) => n + ((await retire(dir, stamp, true)) ? 1 : 0)),
    Promise.resolve(0)
  );
}

module.exports = { create, attempts, batch, conflict, quiet, list, take, identity, retire, sweep };
