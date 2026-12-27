'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { tower, token, command } = require('./touch-tower.cjs');
const { setTimeout: wait } = require('node:timers/promises');
const work = require('../src/core/worklist.js');
const { Routing } = require('../src/core/routing.cjs');
const { createTouchDeck } = require('../src/core/touch-deck.cjs');
const { offer } = require('../src/core/touch-link.cjs');

function project(name = 'private-directory') {
  const ws = {
    cwd: '/private-path/' + name,
    provider: 'claude',
    journal: { data: { seq: 9, read: 0, session: null, goal: 'private-goal', events: [] } },
    routing: {
      settings: { scope: 'personal' }, epoch: 1, privateClaude: true, actor: { kind: 'personal' },
      assertDirectProject() { assert.equal(this.settings.scope, 'personal'); },
    },
    pty: {}, phase: 'busy', batch: {},
    entry(id) {
      return work.entry(id, {
        ...this.journal.data, name, provider: this.provider, phase: this.phase,
        routing: this.routing.settings, active: !!this.pty, seen: true,
        problem: this.problem, coach: this.coach,
        pendingPermissionUntil: this.pty?.pendingPermissionUntil,
      }, this.batch.run, 0, Date.now());
    },
  };
  return { ws, id: randomUUID(), epoch: 0 };
}
function host(slots = [project()]) {
  const calls = [];
  const h = { calls, slots, busy: false };
  h.deck = createTouchDeck({
    projects: () => slots.filter((s) => !s.closed),
    busy: () => h.busy,
    navigate: (...args) => calls.push(args),
    changed: () => {},
  });
  h.select = (code) => ({
    op: 'connect', code,
    projects: h.deck.status().candidates.map(({ id }, i) => ({ id, label: '결제 검증 ' + i })),
  });
  h.start = (code, accept = async () => true) => h.deck.handle(h.select(code), accept);
  return h;
}
async function until(check) {
  for (let i = 0; i < 180; i++) {
    if (check()) return;
    await wait(20);
  }
  assert.fail('Expected link state did not arrive');
}

test('only a canonical loopback offer is accepted and no credentials enter the confirmation', async (t) => {
  const h = host();
  const { code, secret, port, seen } = await tower(t);
  assert.equal(offer(code).port, port);
  for (const bad of ['CT1.0.', 'CT1.01.', 'CT1.65536.', 'CT1.1/x.', 'http://127.0.0.1.', 'CT1.한글.']) {
    assert.throws(() => offer(bad + secret));
  }
  for (const bad of [code + '\n', code + '=', code.slice(0, -1), code + '.x', {}, null]) {
    assert.throws(() => offer(bad));
  }
  const data = h.select(code);
  let asked = 0;
  const refuse = async (...args) => {
    asked++;
    const message = JSON.stringify(args);
    assert(!message.includes(secret));
    assert(message.includes('결제 검증 0') && message.includes('private-directory'));
    return 'yes';
  };
  for (const label of ['', ' ', '..\\bad', 'a/b', 'a\r', 'a\u2066b', '\ud800', '가'.repeat(65), code, secret]) {
    await assert.rejects(h.deck.handle({ ...data, projects: [{ ...data.projects[0], label }] }, refuse));
  }
  for (const invalid of [
    { ...data, projects: [] }, { ...data, projects: [...data.projects, ...data.projects] },
    { ...data, hidden: true }, { ...data, projects: [{ id: h.slots[0].id, label: 'raw id' }] },
    { ...data, projects: [{ ...data.projects[0], token: secret }] },
  ]) await assert.rejects(h.deck.handle(invalid, refuse));
  assert.equal(asked, 0);
  await h.deck.handle(data, refuse);
  assert.equal(asked, 1);
  assert.equal(seen.length, 0);
  assert(!JSON.stringify(h.deck.status()).includes(secret));
});

test('only unique task labels leave the host, never local badges for equal folder names', async (t) => {
  const h = host([project('Widget'), project('widget')]);
  h.slots[0].id = 'first1-project';
  h.slots[1].id = 'right2-project';
  h.slots[1].ws.cwd = '/other-path/widget';
  const { code, seen } = await tower(t);
  t.after(() => h.deck.stop());
  const picks = h.select(code);
  let asked = 0;
  const decline = async () => {
    asked++;
    return false;
  };
  for (const other of ['API 검토', ' API 검토 ', 'api 검토', 'API   검토', 'ＡＰＩ　검토']) {
    picks.projects[0].label = 'API 검토';
    picks.projects[1].label = other;
    await assert.rejects(h.deck.handle(picks, decline), /작업명/);
  }
  assert.equal(asked, 0);
  assert.equal(seen.length, 0);
  const choices = h.deck.status().candidates;
  assert.deepEqual(choices.map((c) => c.title), ['[first1] Widget', '[right2] widget']);
  assert.deepEqual(choices.map((c) => c.name), ['Widget', 'widget']);
  assert(!JSON.stringify(choices).includes('path'));
  picks.projects[1].label = 'API 검증';
  await h.deck.handle(picks, async (_, detail) => {
    assert(detail.includes('/other-path/widget'));
    return true;
  });
  assert.deepEqual(seen[1].body.projects.map((p) => p.label), ['API 검토', 'API 검증']);
  assert.doesNotMatch(JSON.stringify(seen[1].body), /first1|right2|widget|path/i);
});

test('a long folder stays identifiable locally but cannot become a default public label', () => {
  const name = '가'.repeat(65);
  const h = host([project(name), project(name), project('local')]);
  const candidates = h.deck.status().candidates;
  assert.deepEqual(candidates.map((p) => p.name), ['', '', 'local']);
  for (let i = 0; i < 2; i++)
    assert.equal(candidates[i].title, '[' + h.slots[i].id.slice(0, 6) + '] ' + name);
  assert(!JSON.stringify(candidates).includes('/private-path/'));
});

test('a credential cannot become a default or edited touch label', async (t) => {
  const h = host([project('api_key=dummy')]);
  const { code, seen } = await tower(t);
  const [{ id, name }] = h.deck.status().candidates;
  assert.equal(name, '');
  for (const label of ['api_key=dummy', 'ＴＯＫＥＮ＝dummy', '인증 Bearer dummy']) {
    await assert.rejects(h.deck.handle({
      op: 'connect', code, projects: [{ id, label }],
    }, async () => assert.fail('credential reached native question')), /인증/);
  }
  assert.equal(seen.length, 0);
});

test('personal projects only, with cold local projects separate from unverified live sessions', async (t) => {
  const slots = Array.from({ length: 5 }, () => project());
  slots[0].ws.routing.settings.scope = 'work';
  slots[1].ws.routing.settings.scope = 'unset';
  slots[2].ws.routing.privateClaude = false;
  slots[3].ws.pty = null;
  slots[3].ws.routing.privateClaude = false;
  slots[3].ws.routing.actor = { kind: 'unknown' };
  slots[3].ws.phase = 'idle';
  slots[4].ws.routing.nested = true;
  const h = host(slots);
  const { code, seen } = await tower(t);
  assert.deepEqual(h.deck.status().candidates.map((p) => p.local), [true]);
  slots[3].ws.helpers = new Map([['delegate', { status: 'running' }]]);
  assert.equal(h.deck.status().candidates.length, 0);
  slots[3].ws.helpers.clear();
  slots[3].ws.flight = { armed: true };
  assert.equal(h.deck.status().candidates.length, 0);
  slots[3].ws.flight.armed = false;
  const data = h.select(code);
  slots[3].ws.pty = {};
  await assert.rejects(h.deck.handle(data, async () => assert.fail('stale option')));
  slots[3].ws.pty = null;
  await assert.rejects(h.start(code, async () => {
    slots[3].ws.routing.settings = { scope: 'work' };
    return true;
  }));
  assert.equal(seen.length, 0);
});

// Real owner modules and encrypted-file boundaries with a reversible OS store double.
function owned(t, provider) {
  const h = host();
  const w = h.slots[0].ws;
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-touch-owner-'));
  t.after(() => {
    h.deck.stop();
    fs.rmSync(base, { recursive: true, force: true });
  });
  w.provider = provider;
  w.routing.same = Object.is;
  w.journal.file = path.join(base, 'journal');
  const session = w.journal.data.session = randomUUID();
  let reads = 0;
  w.seal = {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from(Buffer.from(s).toString('base64')),
    decryptString: (b) => {
      reads++;
      return Buffer.from(b.toString(), 'base64').toString();
    },
  };
  const owner = provider === 'claude'
    ? require('../src/core/claude-owner.cjs') : require('../src/core/codex-owner.cjs');
  if (provider === 'codex') {
    w.account = { state: 'connected' };
    w.meters = { codex: { owner: 'fixture' } };
    owner.bind(w, { userId: 'fixture', account: {} }, { accountId: 'fixture' });
  }
  assert(owner.remember(w, session));
  assert.equal(owner.issue(w), '');
  const file = w.journal.file + '.' + provider + '.session.enc';
  const damage = () => {
    fs.writeFileSync(file, 'invalid owner proof');
    assert.throws(() => owner.checkResume(w, session));
  };
  return { h, w, damage, reads: () => reads };
}

for (const provider of ['claude', 'codex']) {
  test(provider + ' touch checks current ownership despite a cached successful hint', async (t) => {
    for (const step of ['selection', 'confirmation', 'pair', 'sync', 'command']) {
      await t.test(step, async (t) => {
        const { h, damage, reads } = owned(t, provider);
        const { code, seen } = await tower(t, (op, body) => {
          if (step === 'pair' && op === 'pair') damage();
          if (step === 'command' && op === 'sync' && !body.ack) {
            damage();
            return { command: command(body.projects[0]) };
          }
        });
        const selected = h.select(code);
        assert.equal(selected.projects.length, 1);
        if (step === 'selection') {
          damage();
          assert.deepEqual(h.deck.status().candidates, []);
          await assert.rejects(h.deck.handle(selected, async () => assert.fail('revoked selection')));
        } else if (step === 'sync') {
          await h.deck.handle(selected, async () => true);
          const before = reads();
          for (let i = 0; i < 50; i++) h.deck.observe();
          assert.equal(reads(), before, 'roster updates must not decrypt session records');
          damage();
          await until(() => h.deck.summary().state === 'off' || seen.length > 2);
        } else {
          await assert.rejects(h.deck.handle(selected, async () => {
            if (step === 'confirmation') damage();
            return true;
          }));
        }
        assert.equal(h.deck.summary().state, 'off');
        assert.equal(h.calls.length, 0);
        assert.equal(seen.length, { selection: 0, confirmation: 0, pair: 1, sync: 2, command: 2 }[step]);
      });
    }
  });
}

test('a fresh Claude pending ID is not an established or retained session', (t) => {
  const { h, w, damage } = owned(t, 'claude');
  w.pending = randomUUID();
  w.seen = false;
  w.resuming = false;
  assert.equal(h.deck.status().candidates.length, 1);
  damage();
  assert.equal(h.deck.status().candidates.length, 0, 'the prior journal is still visible');
  const fresh = host();
  fresh.slots[0].ws.pending = randomUUID();
  fresh.slots[0].ws.seen = false;
  assert.deepEqual(fresh.deck.status().candidates.map((p) => p.local), [false]);
});

test('one authenticated socket, selected fields only and direct decision ahead of a failure', async (t) => {
  const h = host();
  const s = h.slots[0];
  s.ws.problem = true;
  s.ws.batch.run = { id: 'sensitive-run', status: 'running', team: true, awaiting: {} };
  const { code, secret, key, seen, port } = await tower(t, (op, body) => {
    if (op === 'sync' && !body.ack) {
      s.ws.journal.data.seq++;
      return { command: command(body.projects[0]) };
    }
  });
  t.after(() => h.deck.stop());
  await h.start(code);
  await until(() => seen.length >= 3);
  const [pair, first, ack] = seen;
  assert.deepEqual(pair.body, {});
  assert.deepEqual(seen.map((req) => req.op), ['pair', 'sync', 'sync']);
  assert.deepEqual(seen.map((r) => r.headers['x-centaur-weave']), [secret, key, key]);
  for (const req of seen) {
    assert.equal(req.socket, pair.socket);
    assert.equal(req.headers.host, '127.0.0.1:' + port);
    assert(!req.headers.origin && !req.headers.authorization && !req.headers.cookie);
  }
  const p = first.body.projects[0];
  assert.deepEqual(first.body, { projects: [{
    ref: p.ref, rev: p.rev, label: '결제 검증 0', provider: 'claude', phase: 'busy',
    activity: 'board', signal: 'assignment', lane: 'decide', more: 1, until: null, changes: 9,
    tasks: 0, workers: 0, reserved: 0, secondary: ['failed'],
  }] });
  assert.notEqual(p.ref, s.id);
  assert.deepEqual(ack.body.projects[0], { ...p, changes: 10 });
  assert.equal(ack.body.ack.result, 'requested');
  assert.equal(h.calls[0][0], s);
  assert.deepEqual(h.calls[0].slice(1, 3), ['board', 'assignment']);
  assert.equal(h.deck.status().state, 'linked');
  assert(!JSON.stringify(h.deck.status()).includes(key));
  await h.deck.handle({ op: 'disconnect' });
  await until(() => seen.some((x) => x.op === 'leave'));
  assert.equal(seen.at(-1).socket, pair.socket);
});

test('three ranked signals and aggregate workload never reveal the underlying work', async (t) => {
  const h = host();
  const w = h.slots[0].ws;
  w.phase = 'approval';
  w.problem = true;
  w.coach = { result: { decision: 'human', time: 123 }, remaining: 2, investigation: true };
  Object.assign(w.journal.data, {
    tasks: [{ id: 'private-task', title: 'private-title' }, { id: 'private-wait', waiting: true }],
    helpers: [{ status: 'running', id: 'private-helper' }, { status: 'done' }],
    remaining: 3,
    events: [
      { kind: 'PostToolUseFailure', seq: 5, tool: 'private-tool' },
      { kind: 'PermissionRequest', seq: 6 },
    ],
  });
  w.batch.run = {
    id: 'private-run', round: 1, status: 'running', team: true,
    nodes: {
      build: { state: 'running', sessions: [{ state: 'running' }, { state: 'running' }, { state: 'done' }] },
      audit: { state: 'running' },
    },
  };
  const { code, seen } = await tower(t);
  t.after(() => h.deck.stop());
  await h.start(code, async (_, detail) => {
    for (const text of ['신호 최대 3개', '할 일', '실행 중인 보조·위임 작업', '예약 수']) assert(detail.includes(text));
    return true;
  });
  const p = seen[1].body.projects[0];
  assert.deepEqual([p.tasks, p.workers, p.reserved], [2, 4, 6]);
  assert.deepEqual([p.signal, p.secondary, p.more], ['approval', ['human', 'failed'], 3]);
  assert(!JSON.stringify(p).includes('private'));
});

test('workload bounds and secondary signal changes take part in stale tap protection', async (t) => {
  for (const field of ['tasks', 'workers', 'reserved', 'secondary']) {
    const h = host();
    const w = h.slots[0].ws;
    w.problem = true;
    w.batch.run = { id: 'private-run', status: 'running', team: true, awaiting: {} };
    const data = w.journal.data;
    const { code, seen } = await tower(t, (op, body) => {
      if (op !== 'sync' || body.ack) return;
      if (field === 'tasks') data.tasks = [{ id: 'private' }];
      if (field === 'workers') data.helpers = [{ status: 'running' }];
      if (field === 'reserved') data.remaining = 1;
      if (field === 'secondary') {
        w.problem = false;
        data.events.push({ seq: 7, kind: 'PostToolUseFailure' });
      }
      return { command: command(body.projects[0]) };
    });
    await h.start(code);
    const first = seen[1].body.projects[0], next = seen[2].body.projects[0];
    assert.equal(first.signal, next.signal);
    assert.equal(first.more, next.more);
    assert.notDeepEqual(first[field], next[field], field);
    assert.notEqual(first.rev, next.rev, field);
    assert.equal(seen[2].body.ack.result, 'stale');
    assert.equal(h.calls.length, 0);
    h.deck.stop();
  }
  const h = host(), w = h.slots[0].ws;
  const entry = w.entry.bind(w);
  w.entry = (...args) => {
    const e = entry(...args);
    e.count = e.reserved = 10000;
    e.pulse.workers = e.pulse.helpers = 5100;
    return e;
  };
  const { code, seen } = await tower(t);
  t.after(() => h.deck.stop());
  await h.start(code);
  const p = seen[1].body.projects[0];
  assert.deepEqual([p.tasks, p.workers, p.reserved, p.secondary], [9999, 9999, 9999, []]);
});

test('changes of evidence, expired commands, stale targets and busy owners never navigate', async (t) => {
  for (const mode of ['revision', 'expired', 'target', 'focus', 'different run']) {
    const h = host();
    const ws = h.slots[0].ws;
    ws.batch.run = { id: 'original', round: 1, status: 'running', team: true, awaiting: {} };
    const { code, seen } = await tower(t, (op, body) => {
      if (op !== 'sync' || body.ack) return;
      if (mode === 'focus') h.busy = true;
      if (mode === 'different run') ws.batch.run.round++;
      return { command: command(body.projects[0], {
        revision: { rev: randomUUID() }, expired: { expires: Date.now() - 1 }, target: { ref: randomUUID() },
      }[mode]) };
    });
    await h.start(code);
    await until(() => seen.length >= 3);
    assert.equal(seen[2].body.ack.result, mode === 'focus' ? 'busy' : 'stale', mode);
    assert.equal(h.calls.length, 0);
    h.deck.stop();
  }
});

test('a link can shrink, never inherit a new project or regain a withdrawn selection', async (t) => {
  const h = host([project(), project(), project(), project(), project()]);
  const { code, seen } = await tower(t, (op, body, res, history) => {
    if (op !== 'sync' || history.length !== 3) return;
    h.slots[0].ws.routing.epoch++;
    h.slots[1].ws.routing.settings = { scope: 'work' };
    h.slots[2].closed = true;
    h.slots[3].window = {};
    h.deck.observe();
    h.slots[1].ws.routing.settings = { scope: 'personal' };
    h.slots.push(project());
    return { command: command(body.projects[0]) };
  });
  await h.start(code);
  await until(() => seen.length >= 4);
  const [, first, , second] = seen;
  assert.equal(first.body.projects.length, 5);
  assert.equal(second.body.ack.result, 'stale');
  assert.deepEqual(second.body.projects, first.body.projects.slice(-1));
  assert.equal(h.deck.summary().count, 1);
  h.slots[4].ws.pty = {};
  h.deck.observe();
  assert.equal(h.deck.summary().state, 'off');
  assert.equal(h.calls.length, 0);
});

test('retire offers and stop a pairing that outlives its owner without publishing', async (t) => {
  const h = host();
  let reply;
  const { code, seen } = await tower(t, (op, _, res) => {
    if (op !== 'pair') assert.fail('Sent after stop');
    reply = () => res.end(JSON.stringify({ version: 1, token: token() }));
    return false;
  });
  const attempt = h.start(code);
  await until(() => reply);
  assert.equal(h.deck.summary().state, 'connecting');
  h.slots[0].recovering = true;
  h.deck.observe();
  reply();
  await assert.rejects(attempt);
  assert.equal(h.deck.summary().state, 'off');
  assert.equal(seen.length, 1);
});

test('a disconnect while a command is on the wire prevents its execution', async (t) => {
  const h = host();
  let reply;
  const { code } = await tower(t, (op, body, res) => {
    if (op !== 'sync') return;
    reply = () => res.end(JSON.stringify({ command: command(body.projects[0]) }));
    return false;
  });
  const attempt = h.start(code);
  await until(() => reply);
  await h.deck.handle({ op: 'disconnect' });
  reply();
  await assert.rejects(attempt);
  assert.equal(h.calls.length, 0);
});

test('a closed socket is never replaced, even if the same port is still serving', async (t) => {
  const h = host();
  const { code, seen } = await tower(t);
  await h.start(code);
  assert.equal(seen.length, 2);
  seen[0].socket.destroy();
  await until(() => h.deck.summary().state === 'off');
  await wait(1100);
  assert.equal(seen.length, 2);
});

test('unsupported, oversized, malformed and redirected responses fail closed without disclosing raw errors', async (t) => {
  for (const fault of [
    'version', 'token', 'wrong owner', 'redirect', 'bytes', 'encoding', 'utf8', 'html', 'json', 'ignored',
    'bad ref', 'forwarded input', 'deadline', 'method', 'approval', 'duplicate', 'duplicate keys',
  ]) {
    const h = host();
    let replay;
    const { code, secret, key, seen } = await tower(t, (op, body, res) => {
      if (op === 'pair') {
        if (fault === 'version') return { version: 2, token: token() };
        if (fault === 'token') return { version: 1, token: secret };
        if (fault === 'wrong owner') return { version: 1, token: token() };
        if (fault === 'redirect') {
          res.writeHead(307, { Location: '/api/weave/sync' });
          res.end('private-error');
          return false;
        }
        return;
      }
      if (fault === 'bytes') {
        res.write(' '.repeat(8192));
        res.end('{"command":null}');
        return false;
      }
      if (fault === 'utf8' || fault === 'json') {
        res.end(fault === 'utf8' ? Buffer.from([0xfe]) : 'private-error');
        return false;
      }
      if (fault === 'html') res.setHeader('Content-Type', 'text/html');
      if (fault === 'duplicate keys') {
        res.end('{"command":null,"command":' + JSON.stringify(command(body.projects[0])) + '}');
        return false;
      }
      if (fault === 'encoding') res.setHeader('Content-Encoding', 'gzip');
      if (fault === 'ignored') return { command: null, ignored: 'private-error' };
      replay ??= command(body.projects[0], {
        'bad ref': { ref: '/dev/null' }, 'forwarded input': { text: 'run' },
        deadline: { expires: Date.now() + 10000 }, method: { view: 'https://example.com' },
        approval: { view: 'reviewPermission' },
      }[fault]);
      return { command: replay };
    });
    await assert.rejects(h.start(code), (err) => {
      for (const text of [secret, key, 'private-error']) assert(!err.message.includes(text));
      return true;
    }, fault);
    assert.equal(h.calls.length, fault === 'duplicate' ? 1 : 0, fault);
    assert.equal(h.deck.summary().state, 'off', fault);
    if (['redirect', 'version', 'token', 'wrong owner'].includes(fault)) assert.equal(seen.length, 1);
  }
});

test('a stalled Tower cannot keep a pairing or trigger a retry', async (t) => {
  const h = host();
  const { code, seen } = await tower(t, () => false);
  await assert.rejects(h.start(code));
  assert.equal(h.deck.summary().state, 'off');
  assert.equal(seen.length, 1);
});

test('a second Claude permission of the same kind invalidates the earlier tap', async (t) => {
  const h = host(), w = h.slots[0].ws;
  w.phase = 'approval';
  w.problem = true;
  const event = (seq) => w.journal.data.events.push({ seq, kind: 'PermissionRequest', time: Date.now() });
  event(1);
  const { code, seen } = await tower(t, (op, body) => {
    if (op !== 'sync' || body.ack) return;
    event(2);
    return { command: command(body.projects[0]) };
  });
  await h.start(code);
  const p = seen[1].body.projects[0];
  assert.equal(p.signal, 'approval');
  assert.equal(p.until, null);
  assert.equal(p.more, 1);
  assert.notEqual(seen[2].body.projects[0].rev, p.rev);
  assert.equal(seen[2].body.ack.result, 'stale');
  assert.equal(h.calls.length, 0);
  h.deck.stop();
});

test('a new failure in the same turn invalidates the tap, unrelated failures do not', async (t) => {
  const h = host();
  const w = h.slots[0].ws;
  w.coach = { since: 4 };
  const data = w.journal.data;
  data.seq = 4;
  const fail = (extra) => data.events.push({ kind: 'PostToolUseFailure', seq: ++data.seq, ...extra });
  fail();
  const { code, seen } = await tower(t, (op, body, _, history) => {
    if (op !== 'sync') return;
    if (history.length === 2) {
      fail({ nested: true });
      fail({ provider: 'codex' });
    } else if (history.length === 3) fail();
    else return;
    return { command: command(body.projects[0]) };
  });
  t.after(() => h.deck.stop());
  await h.start(code);
  const [, first, unrelated, second] = seen;
  const p = first.body.projects[0];
  assert.equal(p.signal, 'tool');
  assert.equal(unrelated.body.projects[0].rev, p.rev);
  assert.equal(unrelated.body.ack.result, 'requested');
  assert.notEqual(second.body.projects[0].rev, p.rev);
  assert.equal(second.body.ack.result, 'stale');
  assert.equal(h.calls.length, 1);
});

test('replacement evidence behind the second and third signals invalidates a direct tap', async (t) => {
  for (const rank of [2, 3]) {
    const h = host();
    t.after(() => h.deck.stop());
    const w = h.slots[0].ws;
    w.phase = 'approval';
    w.problem = rank === 3;
    const check = () => [{ id: randomUUID(), status: 'failed' }];
    w.journal.data.checks = check();
    const { code, seen } = await tower(t, (op, body) => {
      if (op !== 'sync' || body.ack) return;
      w.journal.data.checks = check();
      return { command: command(body.projects[0], { view: 'validation' }) };
    });
    await h.start(code);
    const [, first, reply] = seen;
    const p = first.body.projects[0], q = reply.body.projects[0];
    assert.equal(p.signal, 'approval');
    assert.equal(p.secondary[rank - 2], 'validation');
    assert.deepEqual({ ...q, rev: p.rev }, p);
    assert.notEqual(q.rev, p.rev);
    assert.equal(reply.body.ack.result, 'stale');
    assert.equal(h.calls.length, 0);
  }
});

test('replacing a selected folder revokes it before the next send and before navigation', async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-touch-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  for (const mode of ['sync', 'command']) {
    const cwd = path.join(base, mode);
    fs.mkdirSync(cwd);
    const routing = await new Routing({ base, cwd }).load();
    routing.settings = { scope: 'personal', profile: '', domain: '' };
    routing.actor = { kind: 'personal' };
    const h = host([project(), project()]);
    Object.assign(h.slots[0].ws, { cwd, routing });
    const replace = () => {
      fs.renameSync(cwd, cwd + '-old');
      fs.mkdirSync(cwd);
      assert.throws(() => routing.assertDirectProject());
    };
    const { code, seen } = await tower(t, (op, body, _, history) => {
      if (mode === 'command' && op === 'sync' && history.length === 3) {
        replace();
        return { command: command(body.projects[0]) };
      }
    });
    t.after(() => h.deck.stop());
    await h.start(code);
    if (mode === 'sync') replace();
    const count = mode === 'sync' ? 3 : 4;
    await until(() => seen.length >= count || h.deck.summary().state === 'off');
    assert.equal(h.deck.summary().state, 'linked');
    assert.deepEqual(seen[count - 1].body.projects, seen[1].body.projects.slice(1));
    if (mode === 'command') assert.equal(seen[count - 1].body.ack.result, 'stale');
    assert.equal(h.calls.length, 0);
    h.deck.stop();
  }
});
