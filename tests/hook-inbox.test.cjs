'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const Inbox = require('../src/core/hook-inbox.cjs');

function profile(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-sweep-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 4 }));
  return base;
}

test('startup sweep removes run folders a crashed session left and nothing else', async (t) => {
  const base = profile(t);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-sweep-target-'));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true, maxRetries: 4 }));
  fs.writeFileSync(path.join(outside, 'keep.txt'), 'keep');
  const session = (name) => {
    const inbox = path.join(base, name, 'inbox');
    fs.mkdirSync(path.dirname(inbox));
    Inbox.create(inbox);
    const ticket = crypto.randomUUID();
    for (const file of [
      Date.now() + '-' + crypto.randomUUID() + '.json',
      'relay.active',
      ticket + '.reply',
      ticket + '.sent',
    ])
      fs.writeFileSync(path.join(inbox, file), '');
    fs.writeFileSync(path.join(base, name, 'observer.json'), '{}');
    return inbox;
  };
  session('run-Ab12Cd');
  session('run-zz9999');
  // A crash right after the folder was created leaves it empty.
  fs.mkdirSync(path.join(base, 'run-empty0'));
  // Anything a session does not write keeps the folder, e.g. when the profile
  // path points at a folder that other programs also use.
  fs.writeFileSync(path.join(session('run-other1'), '..', 'notes.txt'), 'theirs');
  fs.writeFileSync(path.join(session('run-other2'), 'notes.txt'), 'theirs');
  fs.mkdirSync(path.join(session('run-other3'), 'nested'));
  // Other profile entries keep their names, including ones close to a run folder.
  fs.mkdirSync(path.join(base, 'run-keep'));
  fs.mkdirSync(path.join(base, 'runner'));
  fs.writeFileSync(path.join(base, 'run-file01'), 'file');
  fs.writeFileSync(path.join(base, 'direction.wvr'), 'record');
  // A link with a run name is not followed or removed.
  fs.symlinkSync(outside, path.join(base, 'run-link01'), 'junction');
  assert.equal(await Inbox.sweep(base), 3);
  assert.deepEqual(fs.readdirSync(base).sort(), [
    'direction.wvr',
    'run-file01',
    'run-keep',
    'run-link01',
    'run-other1',
    'run-other2',
    'run-other3',
    'runner',
  ]);
  assert.equal(fs.readFileSync(path.join(base, 'run-other1', 'notes.txt'), 'utf8'), 'theirs');
  assert.deepEqual(fs.readdirSync(outside), ['keep.txt']);
});

test('a run folder created after the sweep listed the profile is kept', async (t) => {
  const base = profile(t);
  fs.mkdirSync(path.join(base, 'run-old000'));
  const pending = Inbox.sweep(base);
  const fresh = fs.mkdtempSync(path.join(base, 'run-'));
  assert.equal(await pending, 1);
  assert.ok(fs.existsSync(fresh));
  assert.ok(!fs.existsSync(path.join(base, 'run-old000')));
});

test('a folder that replaced a listed run folder is kept', async (t) => {
  const base = profile(t);
  const dir = path.join(base, 'run-same00');
  fs.mkdirSync(dir);
  const pending = Inbox.sweep(base);
  // Same name, different folder: the listed identity no longer matches. Moving
  // the old folder keeps its file id in use, so the new one cannot reuse it.
  fs.renameSync(dir, path.join(base, 'moved'));
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'live'), '');
  assert.equal(await pending, 0);
  assert.ok(fs.existsSync(path.join(dir, 'live')));
});

test('a missing profile sweeps nothing', async () => {
  assert.equal(await Inbox.sweep(path.join(os.tmpdir(), 'weave-sweep-missing-' + process.pid)), 0);
});
