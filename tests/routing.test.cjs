'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { Routing } = require('../src/core/routing.cjs');

// A reversible safeStorage stand-in for persistence and failure handling. No
// device keys, account files, service calls, or user projects are accessed.
const encode = (raw) => Buffer.from(Buffer.from(raw).toString('base64'));
const cipher = {
  isAsyncEncryptionAvailable: async () => true,
  encryptStringAsync: async (raw) => encode(raw),
  decryptStringAsync: async (buffer) => ({
    result: Buffer.from(buffer.toString(), 'base64').toString(),
  }),
};
const proof = new WeakMap();
function account(kind, id = kind) {
  const result = Object.freeze({
    kind,
    reason: kind === 'personal' ? 'gmail' : kind === 'company' ? 'domain' : 'signedOut',
  });
  if (kind !== 'unknown') proof.set(result, id);
  return result;
}
const same = (a, b) => proof.has(a) && proof.get(a) === proof.get(b);
const selected = ['src/range.ts'];
const brief = '정수 범위의 양 끝을 포함하도록 변경하세요.';
const file = { name: selected[0], content: 'export const inRange = (v, a, b) => v > a && v < b;\n' };
const snapshot = {
  revision: 'commit, branch, file name, hash and index',
  files: [{ ...file, index: 'index', hash: 'digest', crlf: true }],
  bytes: Buffer.byteLength(file.content),
};
const personal = {
  team: true,
  unit: 'personal',
  goal: '범위 함수 수정',
  rules: '정수 입력 유지',
  feedback: '',
};
const share = (ticket) => ({
  team: true,
  unit: 'shared',
  repair: false,
  checkpoint: true,
  brief,
  ticket,
});
const preview = (r, snap = snapshot) =>
  r.preview({ names: selected, brief }, async (names) => {
    assert.deepEqual(names, selected);
    return snap;
  });
const grant = async (r) => r.authorize(share((await preview(r)).ticket), snapshot);
async function fixture(t) {
  // Match native profile paths on Windows runners whose temp path has a DOS alias.
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'weave-route-')));
  t.after(() => fs.rm(tmp, { recursive: true, force: true, maxRetries: 4 }));
  const [base, cwd, peer, home, office] = ['base', '업무', '다른 작업', '개인 계정', '회사 계정'].map(
    (s) => path.join(tmp, s)
  );
  await Promise.all([base, cwd, peer, home, office].map((d) => fs.mkdir(d)));
  const x = {
    tmp,
    base,
    cwd,
    peer,
    home,
    office,
    now: 1000000,
    actor: account('personal'),
    calls: [],
    work: { scope: 'work', domain: 'CORP.example', profile: office },
    mine: { scope: 'personal', domain: '', profile: home },
  };
  x.open = (folder = cwd, source, overrides = {}) =>
    new Routing({
      base,
      cwd: folder,
      exe: 'fixture.exe',
      cipher,
      clock: () => x.now,
      same,
      probe: async (...args) => {
        x.calls.push(args);
        return x.actor;
      },
      ...overrides,
    }).load(source);
  x.ready = async (settings = x.work, folder = cwd) => {
    const r = await x.open(folder);
    await r.save(settings);
    await r.refresh();
    return r;
  };
  return x;
}

test('routing persists only encrypted folder-bound preferences and never restores a login or approval', async (t) => {
  const x = await fixture(t);
  const r = await x.ready();
  const { ticket } = await preview(r);
  const data = await fs.readFile(r.file);
  assert.match(path.basename(r.file), /^[a-f0-9]{64}\.enc$/);
  for (const value of [x.cwd, x.office, 'corp.example', ticket, brief])
    assert(!data.includes(Buffer.from(value)));
  const plain = JSON.parse((await cipher.decryptStringAsync(data)).result);
  // The record also keeps the folder's real path so outer folders can find it.
  assert.deepEqual(plain, {
    v: 1,
    folder: r.folder,
    path: x.cwd,
    ...x.work,
    domain: 'corp.example',
  });
  assert.deepEqual(x.calls, [['fixture.exe', 'corp.example', x.office]]);
  assert.deepEqual(r.snapshot(), {
    scope: 'work',
    domain: 'corp.example',
    custom: true,
    kind: 'personal',
    epoch: 2,
    privateClaude: false,
    reason: 'gmail',
    locked: false,
  });
  assert(r.snapshot(true).locked);
  const restored = await x.open();
  assert.equal(restored.snapshot().kind, 'unknown');
  assert.equal(restored.env({ CLAUDE_CONFIG_DIR: x.home }).CLAUDE_CONFIG_DIR, x.office);
  assert.equal(x.calls.length, 1);
  await assert.rejects(preview(restored));
  await restored.refresh();
  await assert.rejects(restored.authorize(share(ticket), snapshot));
  const peer = await x.open(x.peer);
  assert.equal(peer.snapshot().scope, 'unset');
  assert.notEqual(r.file, peer.file);
  await fs.writeFile(peer.file, data);
  assert.equal((await x.open(x.peer)).snapshot().reason, 'profile');
});

test('failed encryption preserves previous preferences and never replaces the stored record', async (t) => {
  const x = await fixture(t);
  const r = await x.ready();
  const original = await fs.readFile(r.file);
  const failures = [
    { isAsyncEncryptionAvailable: async () => false },
    { encryptStringAsync: async (raw) => Buffer.from(raw) },
    { encryptStringAsync: async () => Buffer.alloc(0) },
    { encryptStringAsync: async () => Buffer.from('invalid') },
    {
      encryptStringAsync: async () => {
        throw Error(x.home);
      },
    },
  ];
  if (process.platform === 'linux') failures.push({ getSelectedStorageBackend: () => 'basic_text' });
  for (const failure of failures) {
    r.cipher = { ...cipher, ...failure };
    await assert.rejects(r.save(x.mine), (err) => !err.message.includes(x.home));
    assert.deepEqual(await fs.readFile(r.file), original);
    assert.equal(r.snapshot().scope, 'work');
    assert.deepEqual(await fs.readdir(path.dirname(r.file)), [path.basename(r.file)]);
  }
});

test('invalid account records lock all dispatch paths until an explicit reset or repair', async (t) => {
  const x = await fixture(t);
  const original = await x.ready();
  const valid = JSON.parse((await cipher.decryptStringAsync(await fs.readFile(original.file))).result);
  for (const bad of [
    Buffer.alloc(0),
    Buffer.alloc(262145),
    encode('broken'),
    ...[
      { scope: 'other' },
      { v: 2 },
      { profile: 'relative' },
      { domain: 'gmail.com' },
      { folder: 'other' },
    ].map((p) => encode(JSON.stringify({ ...valid, ...p }))),
  ]) {
    await fs.writeFile(original.file, bad);
    const badRoute = await x.open();
    assert.equal(badRoute.snapshot().reason, 'profile');
    assert.throws(() => badRoute.env({}));
    assert.throws(() => badRoute.assertDirect());
    await assert.rejects(badRoute.refresh());
    await assert.rejects(badRoute.authorize({ team: false }, snapshot));
    await assert.rejects(badRoute.authorize(personal, snapshot));
    assert.deepEqual(await fs.readFile(original.file), bad);
  }
  const repaired = await x.open();
  await repaired.save(x.work);
  assert.equal(repaired.env({}).CLAUDE_CONFIG_DIR, x.office);
  assert.equal(repaired.snapshot().kind, 'unknown');
});

test('only approved external profile folders are saved and a replacement project cannot reuse old settings', async (t) => {
  const x = await fixture(t);
  const r = await x.ready();
  const child = path.join(x.cwd, 'profile');
  const regular = path.join(x.tmp, 'file');
  await fs.mkdir(child);
  await fs.writeFile(regular, 'fixture');
  for (const profile of [
    x.cwd,
    child,
    regular,
    '../folder',
    '//server/share',
    path.join(x.tmp, 'missing'),
  ])
    await assert.rejects(r.save({ ...x.mine, profile }));
  await assert.rejects(r.save({ ...x.mine, domain: 'gmail.com' }));
  await assert.rejects(r.save({ ...x.mine, scope: 'all' }));
  await fs.rename(x.cwd, path.join(x.tmp, 'moved'));
  await fs.mkdir(x.cwd);
  await assert.rejects(r.save(x.mine));
  const replacement = await x.open();
  assert.notEqual(replacement.file, r.file);
  assert.equal(replacement.snapshot().scope, 'unset');
});

test('a missing or redirected profile cannot fall back to another Claude account on reopen', async (t) => {
  const x = await fixture(t);
  const r = await x.ready();
  const saved = await fs.readFile(r.file);
  await fs.rename(x.office, path.join(x.tmp, 'moved profile'));
  const closed = async () => {
    const reopened = await x.open();
    assert.equal(reopened.snapshot().reason, 'profile');
    assert.throws(() => reopened.env({ CLAUDE_CONFIG_DIR: x.home }));
    await assert.rejects(reopened.refresh());
    assert.deepEqual(await fs.readFile(reopened.file), saved);
  };
  await closed();
  await fs.symlink(x.home, x.office, process.platform === 'win32' ? 'junction' : 'dir');
  await closed();
  assert.equal(x.calls.length, 1);
});

test('a fork inherits its profile and meter only, without pending grants or a live login', async (t) => {
  const x = await fixture(t);
  const source = await x.ready();
  const { ticket } = await preview(source);
  source.busy = true;
  await assert.rejects(x.open(x.peer, source));
  source.busy = false;
  const child = await x.open(x.peer, source);
  assert.deepEqual(child.settings, source.settings);
  assert.notEqual(child.file, source.file);
  assert.equal(child.snapshot().kind, 'unknown');
  assert.equal(child.meterKey(), source.meterKey());
  await child.refresh();
  await assert.rejects(child.authorize(share(ticket), snapshot));
  await assert.rejects(x.open(x.peer, source));
  await child.save(x.mine);
  assert.notEqual(child.meterKey(), source.meterKey());
  assert.equal(source.env({}).CLAUDE_CONFIG_DIR, x.office);
  await source.authorize(share(ticket), snapshot);
});

test('direct Codex binds the project, while a fork must also recheck the selected profile', async (t) => {
  for (const target of ['home', 'cwd']) {
    const x = await fixture(t);
    const source = await x.ready(x.mine);
    source.assertDirectProject();
    await fs.rename(x[target], path.join(x.tmp, 'moved'));
    await fs.mkdir(x[target]);
    if (target === 'cwd') assert.throws(() => source.assertDirectProject(), /프로젝트/);
    else source.assertDirectProject();
    await assert.rejects(x.open(x.peer, source), /원본/);
    const child = await x.open(x.peer);
    assert.equal(child.snapshot().scope, 'unset');
  }
});

test('a broken parent profile cannot silently fork an unset workspace', async (t) => {
  const x = await fixture(t);
  const r = await x.ready();
  await fs.writeFile(r.file, encode('damaged'));
  const broken = await x.open();
  assert.equal(broken.snapshot().reason, 'profile');
  await assert.rejects(x.open(x.peer, broken));
});

test('direct personal Codex access, Claude-only work and mixed teams have separate boundaries', async (t) => {
  const x = await fixture(t);
  const r = await x.open();
  assert.throws(() => r.assertDirect());
  await assert.rejects(r.authorize(personal, snapshot));
  await assert.rejects(r.authorize({ team: false }, snapshot), /업무/);
  await assert.rejects(r.authorize({ team: false, unit: 'shared' }, snapshot));
  await r.save(x.mine);
  r.assertDirect();
  await assert.rejects(r.authorize(personal, snapshot));
  x.actor = account('company');
  await r.refresh();
  await assert.rejects(r.authorize(personal, snapshot));
  x.actor = account('personal');
  await r.refresh();
  await assert.rejects(preview(r));
  await assert.rejects(r.authorize(share('ticket'), snapshot));
  await assert.rejects(r.authorize(personal, snapshot, { unit: 'shared' }));
  await assert.rejects(r.authorize({ ...personal, brief }, snapshot));
  const approval = await r.authorize(personal, snapshot);
  assert.equal(approval.unit, 'personal');
  r.busy = true;
  assert.throws(() => r.assertDirect());
  assert.throws(() => r.assert(approval));
  r.busy = false;
  await r.save(x.work);
  assert.throws(() => r.assertDirect());
  assert.throws(() => r.assert(approval));
  x.actor = account('unknown');
  await r.refresh();
  await assert.rejects(preview(r));
  await assert.rejects(r.authorize(personal, snapshot));
});

test('private Claude scope is checked before approval and a shared brief never grants private access', async (t) => {
  const x = await fixture(t);
  const route = await x.ready();
  const req = { team: false, unit: 'private' };
  for (const kind of ['personal', 'unknown']) {
    x.actor = account(kind);
    await route.refresh();
    assert.equal(route.snapshot().privateClaude, false);
    assert.throws(() => route.pinClaude(), /회사 Claude/);
    await assert.rejects(route.authorize(req, snapshot), /회사 Claude/);
    if (kind === 'personal') assert.equal((await grant(route)).unit, 'shared');
  }
  x.actor = account('company');
  await route.refresh();
  assert.equal(route.snapshot().privateClaude, true);
  const approved = await route.authorize(req, snapshot);
  assert.equal(approved.unit, 'private');
  assert(Object.isFrozen(approved));
  assert.throws(() => route.assert({ ...approved }));
  await route.verify(approved);
  const start = route.snapshot().epoch;
  x.actor = account('company', 'other');
  await assert.rejects(route.verify(approved));
  assert.equal(route.snapshot().kind, 'unknown');
  assert(route.snapshot().epoch > start);
  x.actor = account('company');
  await route.refresh();
  assert.throws(() => route.assert(approved));
  await route.save(x.mine);
  await route.refresh();
  assert.throws(() => route.pinClaude(), /개인 계정/);
  x.actor = account('personal');
  await route.refresh();
  assert.equal(route.snapshot().privateClaude, true);
  await route.verify(route.pinClaude());
});

test('private and team grants are invalidated together when an identity probe fails', async (t) => {
  const x = await fixture(t);
  x.actor = account('company');
  const route = await x.ready();
  const solo = route.pinClaude();
  const team = await grant(route);
  const next = await preview(route);
  const original = route.probe;
  route.probe = async () => {
    throw Error(x.office);
  };
  await assert.rejects(route.verify(solo), (err) => !err.message.includes(x.office));
  assert.throws(() => route.assert(team));
  route.probe = original;
  await route.refresh();
  await assert.rejects(route.authorize(share(next.ticket), snapshot));
  const final = route.pinClaude();
  await route.save(x.work);
  await route.refresh();
  assert.throws(() => route.assert(final));
});

test('local workspaces need both a classification and a matching login for model requests', async (t) => {
  const x = await fixture(t);
  const route = await x.open();
  const local = async () => {
    assert.equal(route.snapshot().privateClaude, false);
    assert.throws(() => route.pinClaude(), /업무/);
    assert.throws(() => route.assertDirect());
    await assert.rejects(route.authorize({ team: false }, snapshot), /업무/);
    await assert.rejects(route.authorize(personal, snapshot), /범위/);
  };
  await local();
  assert.equal(x.calls.length, 0);
  for (const kind of ['personal', 'company', 'unknown']) {
    x.actor = account(kind);
    await route.refresh();
    await local();
  }
  assert.equal(x.calls.length, 3);
  await route.save(x.work);
  assert.throws(() => route.pinClaude(), /회사 Claude/);
  x.actor = account('company');
  await route.refresh();
  const grant = route.pinClaude();
  assert.equal(grant.pin, x.actor);
  await route.verify(grant);
  await route.forget();
  await local();
  await assert.rejects(route.verify(grant));
});

test('replaced project and selected profile folders invalidate the live login before a new probe', async (t) => {
  for (const mode of ['workspace', 'replacement', 'link', 'missing']) {
    const x = await fixture(t);
    x.actor = account('company');
    const route = await x.ready();
    const grant = route.pinClaude();
    const dir = mode === 'workspace' ? x.cwd : x.office;
    await fs.rename(dir, path.join(x.tmp, 'moved'));
    if (mode === 'link')
      await fs.symlink(x.home, dir, process.platform === 'win32' ? 'junction' : 'dir');
    else if (mode !== 'missing') await fs.mkdir(dir);
    await assert.rejects(route.verify(grant));
    assert.equal(x.calls.length, 1);
    assert.equal(route.snapshot().reason, 'profile');
    assert.throws(() => route.pinClaude());
  }
});

test('a profile replacement during an auth response cannot inherit a private request', async (t) => {
  const x = await fixture(t);
  x.actor = account('company');
  const route = await x.ready();
  route.probe = async () => {
    await fs.rename(x.office, path.join(x.tmp, 'moved'));
    await fs.mkdir(x.office);
    return x.actor;
  };
  await assert.rejects(route.authorize({ team: false }, snapshot));
  assert.equal(route.snapshot().reason, 'profile');
});

test('revoking a live grant allows a fresh login in the same selected folder', async (t) => {
  const x = await fixture(t);
  x.actor = account('company');
  const route = await x.ready();
  const prior = route.pinClaude();
  route.reset(route.settings);
  x.actor = account('company', 'other');
  await route.refresh();
  assert.throws(() => route.assert(prior));
  await route.verify(route.pinClaude());
  assert.equal(route.snapshot().kind, 'company');
});

test('a configured work domain blocks hidden company details in a personal assignment', async (t) => {
  const x = await fixture(t);
  const r = await x.ready({ ...x.mine, domain: x.work.domain });
  const detail = 'https://docs.CORP.example/range';
  const redacted = (err) => !err.message.toLowerCase().includes('corp.example');
  for (const field of ['goal', 'rules', 'feedback']) {
    const req = { ...personal, [field]: detail };
    await assert.rejects(r.authorize(req, snapshot), redacted);
  }
  for (const patch of [{ content: detail }, { name: 'src/corp.example/format.ts' }]) {
    const changed = { ...snapshot, files: [{ ...file, ...patch }] };
    await assert.rejects(r.authorize(personal, changed), redacted);
  }
  const ok = await r.authorize(personal, snapshot);
  r.assert(ok);
});

test('work units are narrow and single-use for both personal and company Claude accounts', async (t) => {
  const x = await fixture(t);
  const r = await x.ready();
  for (const kind of ['personal', 'company']) {
    x.actor = account(kind);
    await r.refresh();
    assert.throws(() => r.assertDirect());
    await assert.rejects(r.authorize(personal, snapshot));
    const shown = await preview(r);
    assert.deepEqual(shown, { ticket: shown.ticket, bytes: snapshot.bytes, files: [file] });
    assert.match(shown.ticket, /^[0-9a-f-]{36}$/);
    assert(!JSON.stringify(r.snapshot()).includes(shown.ticket));
    const approved = await r.authorize(share(shown.ticket), snapshot);
    assert.equal(approved.unit, 'shared');
    r.assert(approved);
    await assert.rejects(r.authorize(share(shown.ticket), snapshot));
  }
});

test('preview is bound to an exact instruction and revision, explicit checkpoint, no retry or prior feedback', async (t) => {
  const x = await fixture(t);
  const r = await x.ready();
  for (const [patch, snap = snapshot, prior] of [
    [{ ticket: 'other' }],
    [{ unit: 'private' }],
    [{ checkpoint: false }],
    [{ repair: true }],
    [{ feedback: 'copy' }],
    [{ brief: brief + ' 한 줄 추가' }],
    [{}, { ...snapshot, revision: 'a new file, commit or index' }],
    [{}, snapshot, { unit: 'shared' }],
  ]) {
    const request = share((await preview(r)).ticket);
    await assert.rejects(r.authorize({ ...request, ...patch }, snap, prior));
    await assert.rejects(r.authorize(request, snapshot));
  }
  const first = await preview(r);
  const second = await preview(r);
  assert.notEqual(first.ticket, second.ticket);
  await assert.rejects(r.authorize(share(first.ticket), snapshot));
  assert.equal(x.calls.length, 1);
});

test('local clearance runs before preview and again on the supplied snapshot before dispatch', async (t) => {
  const x = await fixture(t);
  const r = await x.ready();
  for (const content of [
    '대외비',
    'corp.example',
    'intranet.local',
    '담당자 연락처 person@example.org',
  ]) {
    const sensitive = { ...snapshot, files: [{ ...file, content }] };
    const old = await preview(r);
    await assert.rejects(preview(r, sensitive), (err) => !err.message.includes(content));
    await assert.rejects(r.authorize(share(old.ticket), snapshot));
    const req = share((await preview(r)).ticket);
    await assert.rejects(r.authorize(req, sensitive));
  }
  await assert.rejects(r.preview({ names: selected, brief: '사내 전용' }, async () => snapshot));
  assert.equal(x.calls.length, 1);
});

test('preview ticket expires at five minutes and rejects a backwards clock', async (t) => {
  const x = await fixture(t);
  const r = await x.ready();
  for (const delta of [-1, 300000, 300001, 299999]) {
    const req = share((await preview(r)).ticket);
    x.now += delta;
    if (delta === 299999) await r.authorize(req, snapshot);
    else await assert.rejects(r.authorize(req, snapshot));
  }
});

test('account changes during capture, confirmation and dispatch invalidate the original authorization', async (t) => {
  const x = await fixture(t);
  const r = await x.ready();
  const original = x.actor;
  const capture = Promise.withResolvers();
  const pending = r.preview({ names: selected, brief }, () => capture.promise);
  x.actor = account('personal', 'another-personal');
  await r.refresh();
  capture.resolve(snapshot);
  await assert.rejects(pending);
  const req = share((await preview(r)).ticket);
  x.actor = original;
  await assert.rejects(r.authorize(req, snapshot));
  await r.refresh();
  const approved = await grant(r);
  x.actor = account('personal');
  await r.verify(approved);
  x.actor = account('unknown');
  await assert.rejects(r.verify(approved));
  x.actor = original;
  await r.refresh();
  assert.throws(() => r.assert(approved));
});

test('one failed recheck invalidates a late successful parallel worker and any fresh preview', async (t) => {
  const x = await fixture(t);
  const r = await x.ready();
  const approved = await grant(r);
  const next = await preview(r);
  const a = Promise.withResolvers(),
    b = Promise.withResolvers();
  const queue = [a, b];
  const started = Promise.withResolvers();
  r.probe = () => {
    started.resolve();
    return queue.shift().promise;
  };
  const first = r.verify(approved);
  await started.promise;
  const second = r.verify(approved);
  b.resolve(account('company'));
  await assert.rejects(second);
  a.resolve(account('personal'));
  await assert.rejects(first);
  assert.throws(() => r.assert(approved));
  assert.equal(r.snapshot().kind, 'unknown');
  r.probe = async () => x.actor;
  await r.refresh();
  await assert.rejects(r.authorize(share(next.ticket), snapshot));
});

test('same-account workspaces never accept each other’s host authority', async (t) => {
  const x = await fixture(t);
  const a = await x.ready(),
    b = await x.ready(x.work, x.peer);
  const first = await grant(a),
    second = await grant(b);
  a.assert(first);
  b.assert(second);
  assert.throws(() => a.assert({ ...first }));
  assert.throws(() => b.assert(first));
  assert.throws(() => a.assert(second));
});

test('a peer login change invalidates live and pending work clearances', async (t) => {
  const x = await fixture(t);
  x.actor = account('company');
  const route = await x.ready();
  const team = await grant(route);
  const pending = await preview(route);
  assert.equal(route.observePeer(account('company')), false);
  route.assert(team);
  assert.equal(route.pending.ticket, pending.ticket);
  assert(route.observePeer(account('company', 'other')));
  assert.equal(route.pending, null);
  assert.throws(() => route.assert(team));
  await route.refresh();
  await assert.rejects(route.authorize(share(pending.ticket), snapshot));
  assert.throws(() => route.assert(team));
  const capture = Promise.withResolvers();
  const delayed = route.preview({ names: selected, brief }, () => capture.promise);
  assert(route.observePeer(account('company', 'other')));
  await route.refresh();
  capture.resolve(snapshot);
  await assert.rejects(delayed);
  route.assert(await grant(route));
});

test('latest refresh wins, and clearing one project discards pending approvals and outstanding probes', async (t) => {
  const x = await fixture(t);
  const r = await x.ready(),
    peer = await x.ready(x.work, x.peer);
  const approved = await grant(r),
    untouched = await grant(peer);
  const stale = Promise.withResolvers(),
    slow = Promise.withResolvers();
  const queue = [stale.promise, Promise.resolve(x.actor), slow.promise];
  const started = Promise.withResolvers(),
    clearing = Promise.withResolvers();
  r.probe = () => {
    if (queue.length === 1) clearing.resolve();
    started.resolve();
    return queue.shift();
  };
  const first = r.refresh();
  await started.promise;
  await r.refresh();
  stale.resolve(account('company'));
  await assert.rejects(first);
  assert.equal(r.snapshot().kind, 'personal');
  const { ticket } = await preview(r);
  const delayed = r.refresh();
  await clearing.promise;
  await r.forget();
  slow.resolve(x.actor);
  await assert.rejects(delayed);
  await r.forget();
  assert.equal(r.snapshot().scope, 'unset');
  assert.equal(r.snapshot().kind, 'unknown');
  assert(!r.snapshot().custom);
  assert.throws(() => r.assert(approved));
  await assert.rejects(r.authorize(share(ticket), snapshot));
  await assert.rejects(fs.stat(r.file), { code: 'ENOENT' });
  assert.deepEqual(await fs.readdir(path.dirname(peer.file)), [path.basename(peer.file)]);
  peer.assert(untouched);
});

test('a late file capture cannot invalidate the most recent approved preview', async (t) => {
  const x = await fixture(t),
    r = await x.ready();
  const early = Promise.withResolvers();
  const stale = r.preview({ names: selected, brief }, () => early.promise);
  const current = await preview(r);
  early.resolve(snapshot);
  await assert.rejects(stale);
  const approval = await r.authorize(share(current.ticket), snapshot);
  r.assert(approval);
});
test('personal assignments still block common sensitive markers with no company domain', async (t) => {
  const x = await fixture(t),
    r = await x.ready(x.mine);
  await assert.rejects(r.authorize({ ...personal, goal: '대외비' }, snapshot), /비공개/);
  await assert.rejects(
    r.authorize(personal, { ...snapshot, files: [{ ...file, content: 'access_token=sample' }] }),
    /인증/
  );
});

test('no model request opens in a folder that holds a classified folder of another work scope', async (t) => {
  const x = await fixture(t);
  const inner = path.join(x.cwd, '회사 저장소');
  await fs.mkdir(inner);
  x.actor = account('company');
  const company = await x.ready(x.work, inner);
  x.actor = account('personal');
  const outer = await x.ready(x.mine, x.cwd);
  const hold = /업무 범위가 다른 프로젝트/;
  assert.equal(outer.nested, 1);
  assert.equal(outer.snapshot().reason, 'nested');
  assert.equal(outer.privateClaude, false);
  assert.throws(() => outer.pinClaude(), hold);
  assert.throws(() => outer.assertDirect(), hold);
  // Team runs pass through the same gate.
  await assert.rejects(outer.authorize(personal, snapshot), hold);
  // The inner project is unaffected.
  assert.equal(company.nested, 0);
  // A company outer folder holding a personal inner folder refuses shared units too.
  const work = path.join(x.tmp, '회사 상위');
  const mine = path.join(work, '개인 폴더');
  await fs.mkdir(mine, { recursive: true });
  await x.ready(x.mine, mine);
  x.actor = account('company');
  const office = await x.ready(x.work, work);
  assert.equal(office.nested, 1);
  await assert.rejects(preview(office), hold);
  x.actor = account('personal');
  // The other order: an outer folder opened later still sees the inner one.
  assert.equal((await x.open(x.cwd)).nested, 1);
  // A folder of the same scope inside is allowed.
  await company.save(x.mine);
  assert.equal((await x.open(x.cwd)).nested, 0);
  await company.save(x.work);
  assert.equal((await x.open(x.cwd)).nested, 1);
  // A moved or forgotten inner folder no longer holds the outer one.
  await fs.rename(inner, inner + ' 이동');
  assert.equal((await x.open(x.cwd)).nested, 0);
  await fs.rename(inner + ' 이동', inner);
  assert.equal((await x.open(x.cwd)).nested, 1);
  await company.forget();
  const free = await x.ready(x.mine, x.cwd);
  assert.equal(free.nested, 0);
  assert.equal(free.privateClaude, true);
  free.assertDirect();
});

test('an unreadable record of one folder neither blocks nor erases the others', async (t) => {
  const x = await fixture(t);
  const [first, second] = ['회사 하나', '회사 둘'].map((name) => path.join(x.cwd, name));
  await Promise.all([first, second].map((d) => fs.mkdir(d)));
  x.actor = account('company');
  const a = await x.ready(x.work, first);
  await x.ready(x.work, second);
  await fs.writeFile(a.file, 'not encrypted');
  x.actor = account('personal');
  // The damaged record is skipped; the intact one still holds the outer folder.
  const outer = await x.ready(x.mine, x.cwd);
  assert.equal(outer.nested, 1);
  assert.equal(await fs.readFile(a.file, 'utf8'), 'not encrypted');
});

test('a record saved before paths were kept gains its path when the folder opens', async (t) => {
  const x = await fixture(t);
  const inner = path.join(x.cwd, '회사 저장소');
  await fs.mkdir(inner);
  x.actor = account('company');
  const company = await x.ready(x.work, inner);
  const legacy = { v: 1, folder: company.folder, ...x.work };
  await fs.writeFile(company.file, await cipher.encryptStringAsync(JSON.stringify(legacy)));
  x.actor = account('personal');
  assert.equal((await x.ready(x.mine, x.cwd)).nested, 0);
  await x.open(inner);
  assert.equal((await x.open(x.cwd)).nested, 1);
});
