'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { Workspace } = require('../src/core/workspace.cjs');
const { Routing } = require('../src/core/routing.cjs');
const { relayBudget, replyWindow } = require('../src/core/hook.cjs');
const { suspend } = require('../src/core/projects.cjs');
const { Director } = require('../src/core/director-runtime.cjs');
const Mission = require('../src/core/mission.js');
const Runway = require('../src/core/runway.js');

const direction = '인덱스를 한 단위씩 확인한다.\n테스트 결과를 남긴다.';
const goal = '검색 응답 시간 측정';
const cipher = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(Buffer.from(s).toString('base64')),
  decryptString: (b) => Buffer.from(b.toString(), 'base64').toString(),
};
async function setup(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-director-'));
  const actor = { kind: 'personal' };
  const routing = new Routing({
    base,
    cwd: base,
    exe: 'claude.exe',
    probe: async () => actor,
    same: (a, b) => a === b,
  });
  routing.reset({ scope: 'personal', domain: '', profile: '' });
  await routing.refresh();
  const x = {
    actor,
    calls: 0,
    elapsed: 0,
    launches: 0,
    sends: 0,
    answer: {
      goal,
      action: 'continue',
      impact: 'low',
      consensus: false,
      done: '측정 항목 선정',
      current: '현황 검토',
      remaining: '측정',
      reason: '직전 측정 없음',
      next: '모델 의견은 실행하지 않음',
    },
  };
  const w = new Workspace({
    base,
    cwd: base,
    routing,
    clock: () => Date.now() + x.elapsed,
    cipher,
    bin: { claude: 'claude.exe', node: process.execPath },
    cap: { hooks: true, batch: true },
    send() {
      x.sends++;
    },
    childFactory() {
      throw Error('Unexpected CLI call');
    },
    ptyFactory(exe, args) {
      x.launches++;
      return {
        args,
        onExit(f) {
          this.exit = f;
        },
        onData() {},
        kill() {
          this.exit({ exitCode: 0 });
        },
        write() {
          assert.fail('No terminal typing');
        },
      };
    },
  });
  clearInterval(w.pace);
  // DIAG (never merged): record why a grant ends and what checkReceipt compared.
  w.__trace = [];
  const T0 = Date.now();
  const rel = (v) => (Number.isSafeInteger(v) ? v - T0 : v);
  const where = () => new Error().stack.split('\n').slice(2, 7).map((l) => l.trim().replace(/\(.*[\\/]/, '(')).join(' < ');
  const F = w.flight;
  for (const name of ['cancel', 'unconfirmed']) {
    const orig = F[name].bind(F);
    F[name] = (...a) => {
      w.__trace.push({ t: rel(Date.now()), fn: name, note: typeof a[0] === 'string' ? a[0].slice(0, 80) : null, why: a[1] ?? null, at: where() });
      return orig(...a);
    };
  }
  const ck = F.checkReceipt.bind(F);
  F.checkReceipt = (eventAt) => {
    const g = F.grant, r = g?.receipt;
    let sent = null;
    try { if (r) sent = fs.existsSync(r.sent) ? fs.readFileSync(r.sent, 'utf8') : 'missing'; } catch (e) { sent = 'err ' + e.code; }
    w.__trace.push({ t: rel(Date.now()), fn: 'checkReceipt', eventAt: rel(eventAt), confirmedAt: rel(g?.confirmedAt), opened: rel(r?.opened), end: rel(r?.end), collectBy: rel(r?.collectBy), now: rel(F.clock()), sent: typeof sent === 'string' && /^\d{13}$/.test(sent) ? rel(Number(sent)) : sent, permit: r ? fs.existsSync(r.permit) : null, answer: r ? fs.existsSync(r.answer) : null });
    return ck(eventAt);
  };
  const ao = F.acceptObservation.bind(F);
  F.acceptObservation = (e, queued) => {
    w.__trace.push({ t: rel(Date.now()), fn: 'accept', kind: e.kind, observedAt: rel(e.observedAt), at: rel(e.at), queued: rel(queued), now: rel(F.clock()), since: rel(F.grant?.since) });
    return ao(e, queued);
  };
  const pr = F.prepareReceipt.bind(F);
  F.prepareReceipt = (...a) => {
    w.__trace.push({ t: rel(Date.now()), fn: 'prepareReceipt', kind: a[0]?.kind, at: rel(a[0]?.at) });
    return pr(...a);
  };
  w.director.advise = async (ws, o) => {
    assert.ok(o.valid());
    assert.equal(o.direction, direction);
    assert.ok(ws.consume('coach'));
    ws.flight.guard('coach');
    o.onDispatch();
    x.calls++;
    await x.pause;
    return x.answer;
  };
  t.after(() => {
    w.dispose();
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 4 });
  });
  const cmd = (op, fields = {}, ask = () => true, front) =>
    w.director.command({ op, revision: w.director.revision, ...fields }, ask, front);
  const save = (fields = {}) => cmd('save', { direction, goal, level: 4, ...fields });
  const sample = () => {
    const point = { used_percentage: 6, resets_at: Math.floor(Date.now() / 1000) + 1200 };
    w.flight.meter.sample({ five_hour: point, seven_day: point }, w.flight.clock());
  };
  const post = (kind, fields = {}) => {
    const observedAt = fields.at ?? w.flight.clock();
    fs.writeFileSync(
      path.join(w.inbox, w.flight.clock() + '-' + randomUUID() + '.json'),
      JSON.stringify({ kind, session: w.pending, observedAt, ...fields })
    );
    w.drain();
  };
  return Object.assign(x, { w, cmd, save, sample, post, route: routing });
}
function hook(w, kind, fields = {}, instrumentation) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        ...(instrumentation ? ['--require', instrumentation.preload] : []),
        require.resolve('../src/core/hook.cjs'),
        w.inbox,
        'observe',
      ],
      instrumentation ? { stdio: ['pipe', 'pipe', 'pipe', 'ipc'] } : {}
    );
    if (instrumentation) child.once('message', instrumentation.collect);
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (s) => (out += s));
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(out) : reject(Error('hook ' + code))));
    child.stdin.end(JSON.stringify({ hook_event_name: kind, session_id: w.pending, ...fields }));
  });
}
async function hookReply(w, kind, fields, round = 1) {
  const before = w.journal.data.policy.charges.length;
  const started = performance.now();
  let closed, debitStartMs, debitEndMs;
  const consume = w.consume;
  const own = Object.hasOwn(w, 'consume');
  if (kind === 'Stop') {
    w.consume = function (...args) {
      const at = w.director.turn?.event?.at;
      if (Number.isSafeInteger(at)) debitStartMs = w.flight.clock() - at;
      const charged = consume.apply(this, args);
      if (Number.isSafeInteger(at)) debitEndMs = w.flight.clock() - at;
      return charged;
    };
  }
  try {
    const output = await hook(w, kind, fields);
    closed = performance.now();
    return JSON.parse(output);
  } catch {
    // A parse error can quote prompt text. Only report bounded host metadata.
    const last = w.flight.history.at(-1);
    let replies = null;
    try {
      replies = fs.readdirSync(w.inbox).filter((name) => name.endsWith('.reply')).length;
    } catch {
      // An unavailable inbox is distinct from an empty one.
    }
    const diagnostic = {
      kind,
      round,
      spawnToCloseMs: Math.round((closed ?? performance.now()) - started),
      debitStartMs,
      debitEndMs,
      phase: w.phase,
      status: w.flight.status,
      lastKind: last?.kind ?? null,
      lastReason: last?.reason ?? null,
      charges: [before, w.journal.data.policy.charges.length],
      replies,
    };
    assert.fail('Expected JSON hook reply ' + JSON.stringify(diagnostic));
  } finally {
    if (kind === 'Stop') {
      if (own) w.consume = consume;
      else delete w.consume;
    }
  }
}
test('resident workflow from cold project through real hook dispatch, bounded follow-up and handback', async (t) => {
  const x = await setup(t);
  const { w, save, sample, post, cmd } = x;
  await save();
  const waiting = await cmd('arm', { limit: 3 });
  assert.equal(waiting.armed, true);
  const point = {
    kind: 'wait',
    span: waiting.comparison,
    grant: w.director.grant.group,
    slot: 'first',
    era: w.journal.data.learning.era,
    used: 0,
  };
  assert.deepEqual(waiting.history[0].point, point);
  assert.deepEqual(waiting.adaptation.samples, []);
  assert.equal(x.calls + x.launches, 0);
  sample();
  await w.director.cycle(w.director.grant);
  assert.equal(x.calls, 1);
  assert.equal(x.launches, 1, w.director.note);
  assert.equal(w.director.snapshot().left, 1);
  assert.deepEqual(w.director.history[0].trace.grant, { used: 2, limit: 3 });
  assert.deepEqual(w.director.history[0].point, { ...point, kind: 'send', used: 2 });
  assert.equal(w.director.history[0].trace.action, 'start');
  assert.equal(w.director.history[0].trace.phase, 'idle');
  assert.equal(w.director.history[0].trace.revision, w.director.revision);
  assert.equal(w.entry('one', 0).reserved, 1);
  assert.equal(w.journal.data.policy.charges.length, 2);
  assert.doesNotMatch(JSON.stringify(w.entry('one', 0)), /인덱스|검색 응답|모델 의견|"trace"/);
  post('SessionStart');
  const prompt = await hookReply(w, 'UserPromptSubmit', { prompt: w.pty.args.at(-1) });
  assert.ok(prompt.hookSpecificOutput.additionalContext.includes(direction));
  assert.ok(!JSON.stringify(prompt).includes(x.answer.next));
  post('PostToolUse', { tool: 'Read' });
  const result = await hookReply(w, 'Stop');
  assert.equal(result.decision, 'block');
  assert.equal(w.director.snapshot().left, 0);
  assert.equal(w.journal.data.policy.charges.length, 3);
  assert.deepEqual(w.director.history[0].trace.grant, { used: 3, limit: 3 });
  assert.equal(w.director.history[0].effect.used, 2);
  assert.deepEqual(w.director.history[0].point, { ...point, kind: 'send', slot: 'follow', used: 3 });
  assert.equal(w.director.history[0].trace.action, 'continue');
  assert.equal(w.director.history[0].trace.phase, 'ready');
  assert.match(w.director.history[0].context, /입력 대기/);
  assert.equal(w.phase, 'busy');
  assert.equal(w.director.history[0].trace.revision, w.director.revision);
  assert.deepEqual(w.director.store.load().history, w.director.history);
  await hook(w, 'Stop', { stop_hook_active: true });
  assert.equal(w.director.active, false);
  assert.ok(w.pty);
  assert.equal(w.phase, 'ready');
  assert.ok(w.director.history.some((h) => h.actor === 'pilot' && h.choice === '한 단계 진행'));
  assert.ok(w.director.history.some((h) => h.actor === 'user' && h.goal === goal));
});
test('advice can propose an updated goal, but adopting it is a user decision without a live session', async (t) => {
  const x = await setup(t);
  x.sample();
  await x.save();
  x.answer.goal = '응답 지연의 범위 확인';
  const state = await x.cmd('arm', { limit: 4 });
  assert.equal(state.decision.proposedGoal, x.answer.goal);
  assert.equal(x.w.journal.data.goal, goal);
  assert.equal(x.launches, 0);
  assert.equal(state.armed, false);
  assert.equal(state.history[0].point.kind, 'advice');
  assert.equal(state.history[0].point.slot, 'first');
  assert.equal(state.history[0].point.used, 1);
  assert.deepEqual(state.adaptation.samples, []);
  await x.cmd('accept');
  assert.equal(x.w.journal.data.goal, x.answer.goal);
  assert.equal(x.w.director.history[0].actor, 'user');
  assert.ok(x.w.director.history[0].reason.includes(goal));
  await assert.rejects(x.cmd('accept'));
});
test('a manual briefing and an attached delegation ending with advice are distinct', async (t) => {
  const { w, save, cmd, sample, post } = await setup(t);
  await save();
  await cmd('connect');
  post('SessionStart');
  sample();
  const brief = await cmd('brief');
  assert.ok(!brief.history.some((r) => r.point));
  w.record('Note', { message: '새 진행 근거' });
  const after = await cmd('arm', { limit: 1 });
  assert.equal(after.armed, false);
  const { point } = after.history[0];
  assert.equal(point.kind, 'advice');
  assert.equal(point.slot, 'follow');
  assert.equal(point.used, 1);
  assert.deepEqual(after.adaptation.samples, []);
});
test('stale UI, denied native consent, Codex, credential text and new approvals cannot borrow a grant', async (t) => {
  const x = await setup(t);
  const { w, cmd, save, sample } = x;
  sample();
  const stale = w.director.revision;
  await save();
  await assert.rejects(cmd('arm', { revision: stale, limit: 2 }));
  await assert.rejects(cmd('arm', { limit: 11 }));
  await assert.rejects(save({ direction: 'token = secret' }));
  await assert.rejects(
    cmd(
      'start',
      {},
      () => true,
      () => false
    )
  );
  await cmd('arm', { limit: 3 }, (title, detail) => {
    assert.ok(detail.includes(direction));
    return false;
  });
  assert.ok(!w.director.active);
  w.selectProvider('codex');
  assert.equal(w.director.snapshot().direction, '');
  assert.equal(w.director.snapshot().persistent, false);
  await assert.rejects(save());
  await assert.rejects(cmd('brief'));
  w.selectProvider('claude');
  assert.equal(w.director.snapshot().direction, direction);
  assert.equal(x.launches + x.calls, 0);
  w.forgetProfiles();
  assert.equal(w.director.history.length, 0);
  assert.ok(!fs.readdirSync(path.dirname(w.journal.file)).some((f) => f.includes('.director.')));
});
test('global pause revokes a pending assessment and ignores its late success', async (t) => {
  const x = await setup(t);
  const { w, cmd, save, sample } = x;
  sample();
  await save();
  const pause = Promise.withResolvers();
  x.pause = pause.promise;
  const result = cmd('arm', { limit: 5 });
  assert.equal(w.director.busy, true);
  for (let i = 0; i < 5; i++) w.director.tick();
  assert.equal(x.calls, 1);
  assert.equal(w.entry('a', 0).reserved, 4);
  suspend([{ ws: w }]);
  assert.equal(w.active, false);
  const log = w.director.history;
  pause.resolve();
  await result;
  assert.equal(x.launches, 0);
  assert.equal(w.director.history, log);
  assert.ok(!w.director.snapshot().advice);
});
test('a foreground goal edit or a different login during the probe cannot run the old plan', async (t) => {
  const x = await setup(t);
  x.sample();
  await x.save();
  x.route.probe = async () => {
    x.w.setGoal('수정한 목표');
    return x.actor;
  };
  await x.cmd('start');
  assert.equal(x.launches, 0);
  assert.equal(x.w.director.armed, false);
  x.route.probe = async () => ({ kind: 'personal' });
  await assert.rejects(x.cmd('start'));
  assert.equal(x.launches, 0);
  assert.ok(!x.w.flight.armed);
});
test('observe-only remains local, guide reacts to changed work but never repeats on a timer', async (t) => {
  const x = await setup(t);
  const { w, cmd, save, sample } = x;
  sample();
  await save({ level: 0 });
  await assert.rejects(cmd('arm', { limit: 2 }));
  await save({ level: 1 });
  await cmd('arm', { limit: 3 });
  assert.equal(x.calls, 1);
  const sent = x.sends;
  for (let i = 0; i < 10; i++) w.director.tick();
  assert.equal(x.calls, 1);
  assert.equal(x.sends, sent);
  assert.equal(x.launches, 0);
  w.record('Note', { message: '별도 기록' });
  await w.director.cycle(w.director.grant);
  assert.equal(x.calls, 2);
  x.elapsed = 3600001;
  w.director.tick();
  assert.ok(!w.director.active);
  assert.equal(x.launches, 0);
});
test('manual protected connection has no prompt, attached permission request stops further delegation', async (t) => {
  const x = await setup(t);
  const { w, cmd, save, sample, post } = x;
  await save();
  await cmd('connect');
  assert.equal(x.calls, 0);
  assert.ok(w.pty && w.flight.enabled && !w.flight.armed);
  post('SessionStart');
  sample();
  await cmd('arm', { limit: 3 });
  assert.ok(w.flight.grant?.directed, w.director.note);
  assert.equal(w.entry('x', 0).reserved, 2);
  post('PermissionRequest');
  assert.equal(w.phase, 'approval');
  assert.equal(w.director.active, false);
  assert.equal(w.flight.armed, false);
  await assert.rejects(cmd('brief'));
  assert.equal(x.calls, 1);
});
test('resident records survive restore without authority and storage failure stops all execution', async (t) => {
  const x = await setup(t);
  await x.save();
  const { w } = x;
  await x.cmd('arm', { limit: 4 });
  assert.equal(w.director.armed, true);
  const restored = new Director(w);
  assert.equal(restored.policy.direction, direction);
  assert.equal(restored.active, false);
  assert.ok(restored.history.length);
  await x.cmd('stop');
  x.sample();
  w.director.store.save = () => {
    throw Error('disk');
  };
  await assert.rejects(x.cmd('start'));
  assert.equal(x.calls + x.launches, 0);
  assert.equal(w.director.active, false);
});

test('an idle proposal creates a redacted inbox signal which resolves on user choice', async (t) => {
  const x = await setup(t);
  x.sample();
  await x.save();
  x.answer.goal = '비공개 제안';
  await x.cmd('brief');
  const item = x.w.entry('private', 0);
  assert.equal(item.target, 'director');
  assert.ok(item.signals.includes('director'));
  assert.ok(!JSON.stringify(item).includes('비공개'));
  assert.equal(x.w.director.snapshot().decision.consensus, true);
  await assert.rejects(x.cmd('start'));
  await x.cmd('dismiss');
  assert.ok(!x.w.entry('private', 0).signals?.includes('director'));
  assert.equal(x.launches, 0);
});

test('scope mismatch hides the previous policy and decisions even before a meter refresh', async (t) => {
  const x = await setup(t);
  await x.save();
  x.route.reset({ scope: 'work', domain: 'corp.example', profile: '' });
  const hidden = x.w.snapshot().director;
  assert.equal(hidden.direction, '');
  assert.equal(hidden.history.length, 0);
  assert.equal(hidden.enabled, false);
  await assert.rejects(x.cmd('brief'));
});

test('an encrypted write error leaves verified journal facts untouched', async (t) => {
  const x = await setup(t);
  await x.save();
  const { w } = x;
  const before = w.journal.data;
  w.director.store.save = () => {
    throw Error('disk');
  };
  await assert.rejects(x.save({ goal: '새 목표' }));
  assert.equal(w.journal.data, before);
  assert.equal(w.director.snapshot().direction, direction);
});

test('first directed prompt without tool evidence ends through the real hook without billing a follow-up', async (t) => {
  const x = await setup(t);
  const { w, save, sample, post, cmd } = x;
  await save();
  sample();
  await cmd('arm', { limit: 5 });
  post('SessionStart');
  await hook(w, 'UserPromptSubmit', { prompt: w.pty.args.at(-1) });
  assert.equal(await hook(w, 'Stop'), '');
  assert.equal(w.journal.data.policy.charges.length, 2);
  assert.equal(w.director.active, false);
  assert.equal(w.flight.armed, false);
});

test('same-profile account change hides prior directions before and after rebinding and preserves the owner record', async (t) => {
  const { ProfileMeters } = require('../src/core/profile-meters.cjs');
  for (const scope of ['personal', 'work']) {
    const pool = new ProfileMeters();
    const x = await setup(t);
    const { w, route, save, cmd, actor } = x;
    if (scope === 'work') {
      actor.kind = 'company';
      route.reset({ scope, domain: 'corp.example', profile: '' });
    }
    await pool.refresh(w);
    await save();
    const file = w.director.store.file;
    const saved = fs.readFileSync(file);
    const other = { kind: actor.kind };
    route.probe = async () => other;
    await route.refresh();
    assert.equal(w.snapshot().director.direction, '');
    assert.equal(w.snapshot().director.persistent, false);
    await pool.refresh(w);
    assert.deepEqual(w.snapshot().director.history, []);
    assert.equal(w.director.policy.direction, '');
    assert.match(w.snapshot().director.note, /원래 Claude 로그인/);
    await assert.rejects(cmd('brief'));
    await assert.rejects(save({ direction: '다른 로그인' }));
    assert.deepEqual(fs.readFileSync(file), saved);
    route.probe = async () => actor;
    await pool.refresh(w);
    assert.equal(w.snapshot().director.direction, direction);
    assert.equal(w.snapshot().director.armed, false);
    assert.equal(x.calls + x.launches, 0);
  }
});

test('receipts match goal invalidation, including recovery from a failed edit after restart', async (t) => {
  const { w, save } = await setup(t);
  await save();
  const c = { id: 'proof', seq: 0, status: 'verified' };
  w.journal.setCriteria([{ ...c, at: 1, title: '결과 확인', note: '직접 확인' }]);
  const before = await save();
  const after = await save({ goal: '다른 목표', level: 2 });
  assert.deepEqual(before.history[0].trace.criteria, [c]);
  const saved = w.director.store.load();
  const trace = saved.history[0].trace;
  assert.deepEqual(trace.criteria, [{ ...c, status: 'stale' }]);
  assert.equal(trace.level, 2);
  assert.equal(trace.revision, after.revision);
  assert.equal(trace.action, after.decision.action);
  assert.equal(trace.target, 'criteria');
  assert.ok(!Object.hasOwn(w.snapshot().director.decision, 'trace'));
  assert.ok(!Object.hasOwn(w.snapshot(false), 'director'));

  w.director = new Director(w);
  const live = w.director.revision;
  w.setGoal = () => {
    throw Error('journal');
  };
  await assert.rejects(save(), /journal/);
  assert.equal(w.director.revision, live);
  assert.deepEqual(w.director.store.load(), saved);
  assert.equal(w.director.store.available, true);
});

test('declining consent observes changes while the dialog was open without dispatching', async (t) => {
  const x = await setup(t);
  x.sample();
  await x.save();
  await x.cmd('connect');
  x.post('SessionStart');
  const denied = await x.cmd('arm', { limit: 3 }, async () => {
    x.w.phase = 'approval';
    return false;
  });
  const row = denied.history[0];
  assert.equal(row.trace.revision, denied.revision);
  assert.equal(row.trace.phase, 'approval');
  assert.equal(row.trace.permission, true);
  assert.equal(row.trace.target, 'terminal');
  assert.equal(row.trace.action, 'ask');
  assert.equal(row.trace.grant, null);
  assert.match(row.context, /권한 확인 대기/);
  assert.equal(x.launches, 1);
  assert.equal(x.calls, 0);
});

test('a reading that expires during consent cannot support a fresh start receipt', async (t) => {
  const x = await setup(t);
  await x.save();
  x.sample();
  const armed = await x.cmd('arm', { limit: 2 }, async () => {
    x.elapsed = 601000;
    return true;
  });
  const [waiting, approved] = armed.history;
  assert.equal(approved.choice, '위임 시작');
  assert.equal(approved.trace.quota, 'unknown');
  assert.equal(approved.trace.action, 'hold');
  assert.equal(approved.trace.target, 'limits');
  assert.deepEqual(approved.evidence, waiting.evidence);
  assert.deepEqual(approved.trace.grant, { used: 0, limit: 2 });
  assert.equal(x.launches + x.calls, 0);
});

test('a first turn records the qualifying reading and confirmed debit even if it exhausts room', async (t) => {
  const x = await setup(t);
  await x.save();
  const point = { used_percentage: 76, resets_at: Math.floor(Date.now() / 1000) + 1200 };
  const { flight } = x.w;
  flight.meter.sample({ five_hour: point, seven_day: point }, flight.clock());
  assert.equal(flight.view().level, 'normal');
  const { history } = await x.cmd('start');
  assert.equal(x.launches, 1);
  assert.equal(flight.view().level, 'wait');
  assert.equal(history[0].trace.action, 'start');
  assert.equal(history[0].trace.quota, 'normal');
  assert.deepEqual(history[0].trace.grant, { used: 1, limit: 1 });
});

test('an attached candidate observes a busy session and a restart never fabricates new observations', async (t) => {
  const { w, cmd, save, sample, post } = await setup(t);
  await save();
  await cmd('connect');
  post('SessionStart');
  post('UserPromptSubmit');
  sample();
  const armed = await cmd('arm', { limit: 2 });
  const { choice, reason, context, outcome, trace } = armed.history[0];
  assert.equal(choice, '세션 연결');
  assert.match(context, /작업 중/);
  assert.match(reason, /작업 중/);
  assert.doesNotMatch(context + reason, /입력 대기/);
  assert.match(outcome, /종료 신호.*진행 근거와 한도/);
  assert.equal(trace.phase, 'busy');
  assert.equal(trace.action, 'wait');
  assert.equal(trace.quota, 'normal');
  assert.deepEqual(trace.grant, { used: 0, limit: 2 });
  w.director.clear();
  w.director = new Director(w);
  const { history, armed: running } = w.director.snapshot();
  assert.equal(running, false);
  assert.equal(history[0].choice, '중단 지점 확인');
  assert.equal(Object.hasOwn(history[0], 'trace'), false);
  assert.deepEqual(history[1].trace, trace);
  assert.deepEqual(w.director.store.load().history, history);
});

test('an intervening goal change in another provider breaks the old path after return', async (t) => {
  const { build, review } = require('../src/core/decision-path.js');
  const { w, save } = await setup(t);
  await save();
  const epoch = w.snapshot().goalEpoch;
  assert.ok(epoch > 0);
  assert.equal(review(build(w.snapshot()), 0).liveState, 'linked');
  await save();
  assert.equal(w.snapshot().goalEpoch, epoch);
  assert.equal(review(build(w.snapshot()), 1).nextState, 'linked');
  const stream = w.snapshot().director.stream;
  w.selectProvider('codex');
  w.setGoal('다른 요청');
  w.setGoal(goal);
  w.selectProvider('claude');
  const state = w.snapshot();
  assert.notEqual(state.director.stream, stream);
  assert.notEqual(state.goalEpoch, epoch);
  assert.equal(review(build(state), 0).liveState, 'goal');
  await save();
  const after = build(w.snapshot());
  assert.equal(review(after, 0).liveState, 'linked');
  assert.equal(review(after, 1).nextState, 'goal');
  assert.equal(review(after, 2).nextState, 'linked');
  assert.equal(review(after, 2).liveState, 'goal');
});

for (const mode of ['failed write', 'expired hook']) {
  test('directed Stop keeps the debit but withholds the follow-up · ' + mode, async (t) => {
    const { w, save, sample, post, cmd } = await setup(t);
    await save();
    sample();
    await cmd('arm', { limit: 4 });
    post('SessionStart');
    await hook(w, 'UserPromptSubmit', { prompt: w.pty.args.at(-1) });
    post('PostToolUse', { tool: 'Read' });
    const { store } = w.director;
    const before = store.load();
    const persist = store.save.bind(store);
    const clock = w.flight.clock;
    let attempts = 0;
    store.save = (data) => {
      if (++attempts === 1) {
        if (mode === 'failed write') throw Error('disk');
        w.flight.clock = () => clock() + relayBudget + 100;
      }
      persist(data);
    };
    const out = await hook(w, 'Stop');
    assert.equal(out, '');
    assert.equal(w.phase, 'ready');
    assert.equal(w.flight.armed, false);
    assert.equal(w.director.active, false);
    assert.equal(w.journal.data.policy.charges.length, 3);
    assert.equal(w.director.snapshot().needsReview, true);
    if (mode === 'failed write') {
      assert.equal(attempts, 1);
      assert.match(w.director.note, /저장할 수 없/);
      assert.deepEqual(store.load(), before);
      const restored = new Director(w);
      assert.equal(restored.active, false);
      assert.equal(restored.interruption.used, 2);
    } else {
      const rows = store.load().history.filter((x) => x.outcome.includes('후속 요청 1회'));
      assert.equal(rows.length, 1);
      assert.deepEqual(rows[0].trace.grant, { used: 3, limit: 4 });
      assert.equal(rows[0].trace.phase, 'ready');
      assert.match(w.director.note, /기한/);
    }
  });
}

test('an unsaved first reflection cannot follow the same wording into a new goal', async (t) => {
  const { w } = await setup(t);
  w.setGoal(goal);
  const { seq, director } = w.snapshot();
  const input = {
    op: 'reflect',
    seq,
    revision: director.revision,
    reason: '첫 목표의 근거를 검토했습니다.',
    disposition: 'reviewed',
    impact: 'low',
  };
  w.setGoal('다른 목표');
  w.setGoal(goal);
  assert.equal(w.snapshot().seq, seq);
  await assert.rejects(w.director.command(input), /판단 시점/);
  assert.equal(w.director.history.length, 0);
  await w.director.command({ ...input, revision: w.director.revision });
  assert.equal(w.director.history[0].trace.goalEpoch, w.snapshot().goalEpoch);
});

test('a failed change receipt still invalidates drafts tied to the previous shared goal', async (t) => {
  const { w, save } = await setup(t);
  await save();
  const { seq, director } = w.snapshot();
  const { store } = w.director;
  const original = store.save;
  store.save = () => {
    throw Error('disk');
  };
  try {
    w.setGoal('다른 요청');
    w.setGoal(goal);
  } finally {
    store.save = original;
  }
  const input = {
    op: 'reflect',
    revision: director.revision,
    seq,
    reason: '이전 기준 확인',
    disposition: 'reviewed',
    impact: 'low',
  };
  await assert.rejects(w.director.command(input), /판단 시점/);
  assert.deepEqual(w.director.history, director.history);
  assert.equal(w.director.active, false);
  await w.director.command({ ...input, revision: w.director.revision });
  assert.equal(store.load().history[0].trace.goalEpoch, w.snapshot().goalEpoch);
});

async function outcomeFixture(t) {
  const x = await setup(t);
  const { w, cmd, post } = x;
  await x.save();
  const plan = () => w.snapshot().director.adaptation;
  const charges = () => w.journal.data.policy.charges.length;
  const reopen = () => {
    w.director = new Director(w, { advise: w.director.advise });
  };
  let round = 0;
  const begin = async (limit = 4, handback) => {
    assert.equal(w.director.active, false);
    w.pty?.exit({ exitCode: 0 });
    x.sample();
    const state = await cmd('arm', { limit, handback });
    assert.ok(w.pty, state.note);
    post('SessionStart');
    const prompt = await hookReply(w, 'UserPromptSubmit', { prompt: w.pty.args.at(-1) }, ++round);
    const context = prompt.hookSpecificOutput.additionalContext;
    assert.ok(context.includes(direction) && !context.includes(x.answer.next));
    return context;
  };
  const stop = (chain = false) => hook(w, 'Stop', { stop_hook_active: chain });
  const follow = () => hookReply(w, 'Stop', { stop_hook_active: false }, round || 1);
  return Object.assign(x, { plan, charges, begin, stop, follow, reopen });
}

test('handback · only the approved project grant gets a validated boundary', async (t) => {
  const { w, cmd, charges, sample, save } = await outcomeFixture(t);
  sample();
  const unexpected = () => assert.fail('Invalid requests must not reach consent');
  for (const handback of [null, '', ['edit'], 'constructor', 'anything'])
    await assert.rejects(cmd('arm', { limit: 4, handback }, unexpected), /인계 조건/);
  for (const op of ['start', 'brief', 'connect'])
    await assert.rejects(cmd(op, { handback: 'edit' }, unexpected), /인계 조건/);
  await save({ level: 2 });
  await assert.rejects(cmd('arm', { limit: 4, handback: 'edit' }, unexpected), /인계 조건/);
  await save();
  await cmd('arm', { limit: 4, handback: 'edit' }, () => false);
  assert.equal(charges(), 0);
  const req = { op: 'arm', revision: w.director.revision, limit: 4, handback: 'edit' };
  const approved = await w.director.command(req, async (_, detail) => {
    assert.match(detail, /편집 도구 또는 오류/);
    assert.match(detail, /셸/);
    req.handback = 'standard';
    return true;
  });
  assert.equal(approved.handback, 'edit');
  assert.equal(w.director.grant.handback, 'edit');
  assert.ok(approved.history.some((r) => r.actor === 'user' && /편집 도구/.test(r.reason)));
  assert.equal((await cmd('stop')).handback, undefined);
  assert.equal(charges(), 2);
});

test('handback · first matching follow-up yields before a debit even with learning off', async (t) => {
  const { w, begin, post, stop, follow, charges, plan, reopen } = await outcomeFixture(t);
  w.experience.command({ op: 'mode', mode: 'off', revision: w.journal.data.learning.revision });
  await begin(5, 'edit');
  post('PostToolUse', { tool: 'Read' });
  assert.equal((await follow()).decision, 'block');
  for (const tool of ['Edit', 'Write', 'NotebookEdit', 'MultiEdit']) post('PostToolUse', { tool });
  const cue = w.director.snapshot();
  assert.equal(cue.handbackCue, '편집 도구 사용 4회');
  assert.equal(cue.decision.action, 'hold');
  assert.equal(cue.decision.auto, false);
  assert.ok(cue.armed && w.flight.armed);
  const receipt = w.entry('pilot', 0);
  assert.ok(receipt.pilot.returning);
  assert.equal(receipt.pilot.left, 2);
  assert.equal(receipt.reserved, 0);
  assert.equal(charges(), 3);
  assert.equal(await stop(true), '');
  assert.ok(!w.director.active && !w.flight.armed && w.pty);
  assert.equal(w.phase, 'ready');
  assert.equal(w.flight.wakeAt, 0);
  assert.equal(charges(), 3);
  assert.deepEqual(plan().samples, []);
  const last = w.director.history[0];
  assert.match(last.reason, /편집 도구 사용 4회/);
  assert.match(last.reason, /자동 후속 1회 차감/);
  assert.equal(last.trace.action, 'hold');
  assert.ok(last.evidence.some((s) => /3\/5회 차감/.test(s)));
  assert.deepEqual(last.trace.grant, { used: 3, limit: 5 });
  reopen();
  assert.ok(w.director.needsReview && !w.director.active);
  assert.match(w.director.note, /편집 도구 사용 4회/);
  assert.deepEqual(Mission.handback(w.director.snapshot()), { used: 3, limit: 5 });
  assert.equal(w.director.snapshot().handback, undefined);
  await begin();
  assert.equal(w.director.snapshot().handback, 'standard');
  post('PostToolUse', { tool: 'Edit' });
  assert.equal((await follow()).decision, 'block');
});

test('handback · another Stop without a fresh prompt cannot acknowledge the receipt', async (t) => {
  const { w, begin, post, stop, reopen, charges } = await outcomeFixture(t);
  await begin(5, 'edit');
  post('PostToolUse', { tool: 'Edit' });
  assert.equal(await stop(), '');
  const pending = () => {
    const revision = w.director.revision;
    post('Stop');
    assert.equal(w.director.revision, revision);
    assert.ok(w.entry('pilot', 0).signals.includes('director'));
    assert.deepEqual(Mission.handback(w.director.snapshot()), { used: 2, limit: 5 });
    assert.equal(charges(), 2);
  };
  pending();
  reopen();
  pending();
  const revision = w.director.revision;
  post('UserPromptSubmit');
  post('PostToolUse', { tool: 'Read' });
  post('Stop');
  assert.equal(w.director.revision, revision + 1);
  assert.equal(Mission.handback(w.director.snapshot()), undefined);
  assert.equal(charges(), 2);
});

test('handback · a failed notification after a debit preserves the receipt', async (t) => {
  const { w, begin, post, charges, reopen } = await outcomeFixture(t);
  await begin(4);
  post('PostToolUse', { tool: 'Read' });
  clearInterval(w.interval);
  const send = w.send;
  let failed = false;
  w.send = (...args) => {
    if (!failed && charges() === 3) {
      failed = true;
      throw Error('notification');
    }
    send(...args);
  };
  post('Stop', { ticket: randomUUID(), at: w.flight.clock(), chain: false });
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(failed);
  assert.equal(charges(), 3);
  assert.ok(!w.director.active && !w.flight.armed);
  assert.equal(w.flight.history.at(-1).left, 1);
  reopen();
  assert.deepEqual(Mission.handback(w.director.snapshot()), { used: 3, limit: 4 });
});

for (const age of [relayBudget - 1, relayBudget]) {
  test('handback · keep the charged count across the follow-up deadline at ' + age, async (t) => {
    const { w, begin, post, charges, reopen } = await outcomeFixture(t);
    await begin(3);
    post('PostToolUse', { tool: 'Read' });
    clearInterval(w.interval);
    const at = w.flight.clock();
    const consume = w.consume.bind(w);
    w.consume = (...args) => {
      const charged = consume(...args);
      w.flight.clock = () => at + age;
      return charged;
    };
    const ticket = randomUUID();
    const { answer } = require('../src/core/hook.cjs').mailbox(w.inbox, ticket);
    post('Stop', { ticket, at, chain: false });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(charges(), 3);
    assert.equal(w.flight.history.at(-1).left, 0);
    assert.equal(fs.statSync(answer).size > 0, age < relayBudget);
    if (age < relayBudget) {
      assert.deepEqual(w.director.history[0].trace.grant, { used: 3, limit: 3 });
      return;
    }
    assert.equal(w.flight.history.at(-1).reason, 'timing');
    const checkReceipt = () => {
      const d = w.director.snapshot();
      assert.ok(d.needsReview && !d.armed && !w.flight.armed);
      assert.match(d.note, /차감.*전송 전 중단.*기한/);
      assert.ok(!d.history.some((row) => row.point?.slot === 'follow'));
      assert.deepEqual(Mission.handback(d), { used: 3, limit: 3 });
    };
    checkReceipt();
    reopen();
    checkReceipt();
  });
}

test('handback · an error boundary permits an edit, then blocks the automatic failure probe', async (t) => {
  const { w, begin, post, stop, follow, charges, plan } = await outcomeFixture(t);
  await begin(5, 'failure');
  post('PostToolUse', { tool: 'Edit' });
  assert.equal((await follow()).decision, 'block');
  post('PostToolUseFailure', { tool: 'Bash' });
  post('PostToolUse', { tool: 'Read' });
  assert.equal(w.director.snapshot().handbackCue, '도구 오류 1회');
  assert.equal(await stop(true), '');
  assert.equal(w.director.active, false);
  assert.match(w.director.note, /도구 오류 1회/);
  assert.equal(plan().samples[0].errors, 1);
  assert.equal(charges(), 3);
});

test('handback · an attached user turn counts only events after attachment', async (t) => {
  const { w, cmd, post, stop, follow, charges, sample } = await outcomeFixture(t);
  await cmd('connect');
  post('SessionStart');
  sample();
  post('UserPromptSubmit');
  post('PostToolUse', { tool: 'Edit' });
  await cmd('arm', { limit: 4, handback: 'edit' });
  assert.equal(charges(), 0);
  assert.equal(w.director.snapshot().handbackCue, '');
  await hook(w, 'PostToolUse', { tool_name: 'Read' });
  assert.equal((await follow()).decision, 'block');
  await hook(w, 'PostToolUseFailure', { tool_name: 'Write' });
  assert.equal(await stop(true), '');
  assert.equal(w.director.active, false);
  assert.equal(charges(), 1);
  assert.match(w.director.note, /도구 오류 1회/);
  assert.doesNotMatch(w.director.note, /편집 도구 사용/);
});

for (const level of [3, 4]) {
  test(
    'handback · attached failure preserves receipt and zero follow-ups at level ' + level,
    async (t) => {
      const { w, cmd, post, save, sample, stop, charges } = await outcomeFixture(t);
      await save({ level });
      await cmd('connect');
      post('SessionStart');
      sample();
      post('UserPromptSubmit');
      await cmd('arm', { limit: 4, handback: 'failure' });
      await hook(w, 'PostToolUseFailure', { tool_name: 'Write' });
      w.drain();
      const before = w.snapshot();
      assert.equal(Mission.summary(before).title, '턴 뒤 인계');
      const f = before.flight;
      const flags = { ...f.intent, remaining: f.remaining, fallback: '추가 확인' };
      assert.equal(Runway.horizon(f.view, flags).total, 0);
      assert.equal(Runway.decision(f.view, f.config, flags).kind, 'hold');
      assert.equal(await stop(), '');
      const after = w.snapshot();
      assert.equal(after.director.decision.action, level === 3 ? 'ask' : 'investigate');
      assert.deepEqual(Mission.handback(after.director), { used: 0, limit: 4 });
      assert.equal(Mission.summary(after).title, '결과 확인');
      assert.match(after.director.note, /자동 후속 0회 차감/);
      assert.equal(Mission.summary({ ...after, pendingPermission: true }).title, '권한 확인');
      assert.equal(charges(), 0);
    }
  );
}

for (const event of [
  { tool_name: 'Other' },
  { tool_name: 'Agent' },
  { tool_name: 'Edit', agent_id: 'a' },
]) {
  test(
    'handback · ambiguous results yield without a learning sample · ' + event.tool_name,
    async (t) => {
      const { w, begin, post, stop, charges, plan } = await outcomeFixture(t);
      await begin(5, 'edit');
      post('PostToolUse', { tool: 'Read' });
      await hook(w, 'PostToolUse', event);
      assert.equal(await stop(), '');
      assert.equal(w.director.active, false);
      assert.match(w.director.note, /관측 범위 불명확/);
      assert.doesNotMatch(w.director.note, /편집 도구 사용/);
      assert.equal(charges(), 2);
      assert.deepEqual(plan().samples, []);
    }
  );
}

test('learning · only delivered turns count, including the last paid follow-up', async (t) => {
  const { w, begin, post, stop, follow, cmd, plan, charges, reopen } = await outcomeFixture(t);
  await begin(3);
  post('PostToolUse', { tool: 'Read' });
  assert.deepEqual(plan().samples, []);
  assert.equal((await follow()).decision, 'block');
  const first = plan().samples[0];
  assert.equal(first.slot, 'first');
  await assert.rejects(cmd('rate', { id: first.id, rating: 'timing' }));
  await assert.rejects(cmd('outcome', { id: first.id, outcome: 'rework' }));
  await assert.rejects(cmd('pauseLearning', { paused: true }));
  post('PostToolUse', { tool: 'Grep' });
  post('PostToolUseFailure', { tool: 'Bash' });
  assert.equal(await stop(true), '');
  assert.equal(charges(), 3);
  assert.equal(w.director.active, false);
  reopen();
  const { samples } = plan();
  assert.deepEqual(
    samples.map((s) => [s.slot, s.style, s.tools, s.errors, s.rating]),
    [
      ['follow', 'advance', 2, 1, 'none'],
      ['first', 'advance', 1, 0, 'none'],
    ]
  );
  assert.equal(samples[1].id, first.id);
  assert.notEqual(samples[0].id, first.id);
  assert.equal(samples[0].grant, first.grant);
  assert.deepEqual(samples.map((s) => s.used), [3, 2]);
  assert.equal(plan().samples[0].outcome, 'none');
  await cmd('rate', { id: samples[0].id, rating: 'direction' });
  const { history, adaptation } = w.snapshot().director;
  for (const s of adaptation.samples) assert.equal(history[s.position].effect.id, s.id);
  assert.equal(plan().first.policy, 'baseline');
  assert.equal(plan().follow.policy, 'inspect');
  assert.doesNotMatch(await begin(), /이번 요청은 확인 전용/);
  post('PostToolUse', { tool: 'Read' });
  assert.match((await follow()).reason, /이번 요청은 확인 전용/);
  post('PostToolUse', { tool: 'Read' });
  assert.equal(await stop(true), '');
  assert.equal(plan().samples[0].style, 'inspect');
  assert.equal(charges(), 6);
  await cmd('rate', { id: plan().samples[0].id, rating: 'timing' });
  await begin();
  post('PostToolUse', { tool: 'Read' });
  assert.equal(await stop(), '');
  assert.equal(w.director.active, false);
  assert.equal(charges(), 8);
});

test('learning · reported use adjusts real turns independently of ratings and can be withdrawn', async (t) => {
  const { w, begin, post, stop, cmd, plan, charges, reopen } = await outcomeFixture(t);
  for (const [i, expected] of ['baseline', 'single', 'inspect'].entries()) {
    await begin(i === 2 ? 4 : 2);
    post('PostToolUse', { tool: 'Read' });
    assert.equal(await stop(), '');
    const [{ id, style }] = plan().samples;
    assert.equal(style, i === 2 ? 'single' : 'advance');
    const revision = w.director.revision;
    const before = charges();
    await cmd('rate', { id, rating: 'helpful' });
    await assert.rejects(cmd('outcome', { id, revision, outcome: 'rework' }));
    for (const patch of [
      { id: id + 1, outcome: 'rework' },
      { id: String(id), outcome: 'rework' },
      { id, outcome: 'timing' },
      { id, outcome: 'none' },
    ])
      await assert.rejects(cmd('outcome', patch));
    const result = await cmd('outcome', {
      id,
      outcome: 'rework',
      used: 10,
      effect: { tools: 99 },
      point: { kind: 'advice' },
    });
    assert.deepEqual(result.history[0].followup, { id, value: 'rework' });
    assert.ok(!result.history[0].effect && !result.history[0].point);
    await assert.rejects(cmd('outcome', { id, outcome: 'rework' }));
    reopen();
    assert.equal(w.director.needsReview, true);
    assert.equal(plan().samples[0].rating, 'helpful');
    assert.equal(plan().samples[0].outcome, 'rework');
    assert.equal(plan().samples[0].used, 2);
    assert.equal(plan().first.policy, expected);
    assert.equal(plan().follow.policy, 'baseline');
    assert.equal(charges(), before);
  }
  const [{ id }] = plan().samples;
  assert.match(await begin(4), /이번 요청은 확인 전용/);
  post('PostToolUse', { tool: 'Read' });
  assert.equal(await stop(), '');
  assert.equal(plan().first.policy, 'inspect');
  await cmd('outcome', { id, outcome: 'accepted' });
  assert.equal(plan().first.policy, 'single');
  await cmd('outcome', { id, outcome: 'none' });
  assert.equal(plan().samples[1].rating, 'helpful');
  assert.equal(plan().samples[1].outcome, 'none');
  assert.equal(plan().first.policy, 'single');
  assert.equal(charges(), 8);
});

test('learning · a storage hold freezes new evidence and feedback without relaxing a limit', async (t) => {
  const { w, begin, post, stop, cmd, plan, charges } = await outcomeFixture(t);
  await begin(2);
  post('PostToolUse', { tool: 'Read' });
  await stop();
  const [{ id }] = plan().samples;
  await cmd('rate', { id, rating: 'intensity' });
  const points = () => w.director.history.filter((r) => r.point).map((r) => r.point);
  const before = structuredClone(points());
  assert.deepEqual(before.map((p) => p.kind), ['send', 'dispatch']);
  Object.defineProperty(w.journal, 'learningReason', { value: '학습 기록 저장 실패' });
  await assert.rejects(cmd('outcome', { id, outcome: 'accepted' }));
  await assert.rejects(cmd('rate', { id, rating: 'none' }));
  await assert.rejects(cmd('pauseLearning', { paused: true }));
  assert.equal(plan().first.policy, 'single');
  await begin(4);
  post('PostToolUse', { tool: 'Read' });
  assert.equal(await stop(), '');
  assert.equal(charges(), 4);
  assert.deepEqual(points(), before);
  assert.equal(plan().samples.length, 1);
  assert.equal(plan().first.policy, 'single');
});

test('learning · wrong timing hands back before advice, intensity caps the next grant', async (t) => {
  const x = await outcomeFixture(t);
  const { w, begin, post, stop, cmd, plan, charges } = x;
  await begin(2);
  post('PostToolUse', { tool: 'Read' });
  assert.equal(await stop(), '');
  w.pty.exit({ exitCode: 0 });
  const [{ id }] = plan().samples;
  await assert.rejects(cmd('rate', { id: String(id), rating: 'timing' }));
  await assert.rejects(cmd('rate', { id: id + 1, rating: 'timing' }));
  await assert.rejects(cmd('rate', { id, rating: 'unrecognized' }));
  await assert.rejects(cmd('pauseLearning', { paused: 1 }));
  await cmd('rate', { id, rating: 'timing' });
  assert.equal(plan().first.policy, 'hold');
  await cmd('arm', { limit: 4 });
  assert.equal(w.director.active, false);
  assert.deepEqual([x.calls, x.launches, charges()], [1, 1, 2]);
  await cmd('rate', { id, rating: 'none' });
  assert.equal(plan().first.policy, 'baseline');
  await cmd('rate', { id, rating: 'intensity' });
  assert.equal(plan().first.policy, 'single');
  assert.doesNotMatch(await begin(), /이번 요청은 확인 전용/);
  post('PostToolUse', { tool: 'Read' });
  assert.equal(await stop(), '');
  assert.equal(plan().samples[0].style, 'single');
  assert.equal(charges(), 4);
});

test('learning · feedback preserves the pending handback and its reason across restarts', async (t) => {
  const { w, begin, post, stop, cmd, reopen, charges } = await outcomeFixture(t);
  await begin(2);
  post('PostToolUse', { tool: 'Read' });
  assert.equal(await stop(), '');
  const { note, history, adaptation } = w.snapshot().director;
  assert.ok(note && note.includes(history[0].reason));
  const pending = (state) => {
    assert.equal(state.needsReview, true);
    assert.equal(state.note, note);
    assert.ok(w.entry('one', 0).signals.includes('director'));
    assert.equal(charges(), 2);
  };
  pending(w.snapshot().director);
  pending(await cmd('rate', { id: adaptation.samples[0].id, rating: 'helpful' }));
  reopen();
  pending(w.snapshot().director);
  pending(await cmd('pauseLearning', { paused: true }));
  reopen();
  pending(w.snapshot().director);
  await cmd('reflect', {
    seq: w.snapshot().seq,
    disposition: 'reviewed',
    reason: '종료 근거 직접 확인',
    impact: 'low',
  });
  reopen();
  assert.equal(w.snapshot().director.needsReview, false);
});

test('learning · repeated first-turn failures narrow real prompts only when applied', async (t) => {
  const { w, begin, post, stop, cmd, plan, charges, reopen } = await outcomeFixture(t);
  const learn = (mode) => {
    const { revision } = w.journal.data.learning;
    w.experience.command({ op: mode ? 'mode' : 'reset', mode, revision });
  };
  learn('observe');
  for (let i = 0; i < 2; i++) {
    assert.doesNotMatch(await begin(2), /이번 요청은 확인 전용/);
    post('PostToolUseFailure', { tool: 'Bash' });
    assert.equal(await hook(w, 'Stop', { last_assistant_message: 'WEAVE_HOLD' }), '');
  }
  assert.equal(plan().samples.length, 2);
  assert.equal(plan().enabled, false);
  learn('auto');
  assert.equal(plan().first.policy, 'inspect');
  assert.equal(plan().follow.policy, 'baseline');
  await cmd('pauseLearning', { paused: true });
  reopen();
  assert.equal(plan().paused, true);
  assert.doesNotMatch(await begin(2), /이번 요청은 확인 전용/);
  post('PostToolUseFailure', { tool: 'Bash' });
  assert.equal(await stop(), '');
  await cmd('pauseLearning', { paused: false });
  assert.match(await begin(), /이번 요청은 확인 전용/);
  post('PostToolUse', { tool: 'Read' });
  assert.equal(await stop(), '');
  assert.equal(plan().samples[0].style, 'inspect');
  assert.equal(charges(), 8);
  const { id } = plan().samples[0];
  learn();
  reopen();
  assert.deepEqual(plan().samples, []);
  await assert.rejects(cmd('rate', { id, rating: 'helpful' }));
  await assert.rejects(cmd('outcome', { id, outcome: 'accepted' }));
  learn('off');
  const points = () => w.director.history.filter((r) => r.point).length;
  const count = points();
  assert.doesNotMatch(await begin(2), /이번 요청은 확인 전용/);
  post('PostToolUse', { tool: 'Read' });
  assert.equal(await stop(), '');
  learn('auto');
  assert.deepEqual(plan().samples, []);
  assert.equal(points(), count);
});

test('learning · follow-up failures from two grants narrow only the next follow-up', async (t) => {
  const { begin, post, stop, follow, plan, charges } = await outcomeFixture(t);
  for (let i = 0; i < 3; i++) {
    const inspect = i === 2;
    assert.equal(plan().first.policy, 'baseline');
    assert.equal(plan().follow.policy, inspect ? 'inspect' : 'baseline');
    assert.doesNotMatch(await begin(inspect ? 4 : 3), /이번 요청은 확인 전용/);
    post('PostToolUse', { tool: 'Read' });
    const reply = await follow();
    assert.equal(reply.decision, 'block');
    assert.equal(reply.reason.includes('이번 요청은 확인 전용'), inspect);
    post(inspect ? 'PostToolUse' : 'PostToolUseFailure', { tool: 'Bash' });
    assert.equal(await stop(true), '');
    assert.equal(charges(), (i + 1) * 3);
  }
});

test('learning · attached user work and mismatched Stops do not count', async (t) => {
  const { w, cmd, sample, post, stop, follow, plan, charges } = await outcomeFixture(t);
  await cmd('connect');
  post('SessionStart');
  sample();
  await cmd('arm', { limit: 2 });
  await hook(w, 'UserPromptSubmit', { prompt: '직접 선택한 요청' });
  post('PostToolUse', { tool: 'Read' });
  assert.equal((await follow()).decision, 'block');
  assert.deepEqual(plan().samples, []);
  post('PostToolUseFailure', { tool: 'Bash' });
  assert.equal(await stop(false), '');
  assert.equal(w.director.active, false);
  assert.deepEqual(plan().samples, []);
  assert.equal(charges(), 2);
});

for (const event of ['PermissionRequest', 'Interrupt', 'StopFailure']) {
  test('learning · no outcome survives a cancelled grant · ' + event, async (t) => {
    const { w, begin, post, plan, charges } = await outcomeFixture(t);
    await begin();
    post('PostToolUse', { tool: 'Read' });
    post(event);
    post('Stop');
    assert.equal(w.director.active, false);
    assert.deepEqual(plan().samples, []);
    assert.equal(charges(), 2);
  });
}

test('learning · a paid launch without a matching prompt cannot teach', async (t) => {
  const { w, cmd, sample, post, plan, charges } = await outcomeFixture(t);
  sample();
  await cmd('arm', { limit: 4 });
  post('SessionStart');
  assert.equal(await hook(w, 'UserPromptSubmit', { prompt: '직접 입력' }), '');
  post('PostToolUse', { tool: 'Read' });
  post('Stop');
  assert.equal(w.director.active, false);
  assert.deepEqual(plan().samples, []);
  assert.equal(charges(), 2);
});

test('learning · a changed login at Stop cannot teach the returning account', async (t) => {
  const { w, begin, post, stop, plan, charges, route, actor } = await outcomeFixture(t);
  await begin();
  post('PostToolUseFailure', { tool: 'Bash' });
  route.probe = async () => ({ kind: 'personal' });
  assert.equal(await stop(), '');
  assert.equal(w.flight.armed, false);
  assert.equal(charges(), 2);
  route.probe = async () => actor;
  await route.refresh();
  w.director = new Director(w);
  assert.equal(w.snapshot().director.direction, direction);
  assert.deepEqual(plan().samples, []);
});

test('learning · model markers and ambiguous work cannot establish a result', async (t) => {
  const { w, begin, post, plan, charges } = await outcomeFixture(t);
  await begin(2);
  post('PostToolUse', { nested: true, tool: 'Read' });
  assert.equal(await hook(w, 'Stop', { last_assistant_message: 'WEAVE_DONE' }), '');
  assert.deepEqual(plan().samples, []);
  await begin(2);
  post('PostToolUse', { tool: 'Read' });
  assert.equal(await hook(w, 'Stop', { background_tasks: ['pending'] }), '');
  assert.deepEqual(plan().samples, []);
  await begin(2);
  post('PostToolUse', { tool: 'Read' });
  await hook(w, 'PostToolUseFailure', { session_id: '', tool_name: 'Bash' });
  assert.equal(await hook(w, 'Stop'), '');
  assert.deepEqual(plan().samples, []);
  assert.equal(charges(), 6);
});

test('handback · a standard grant excludes unknown results only from the affected learning sample', async (t) => {
  const { begin, w, post, follow, stop, plan } = await outcomeFixture(t);
  await begin(3);
  await hook(w, 'PostToolUse', { tool_name: 'Other' });
  assert.equal((await follow()).decision, 'block');
  assert.deepEqual(plan().samples, []);
  post('PostToolUse', { tool: 'Read' });
  assert.equal(await stop(true), '');
  assert.deepEqual(
    plan().samples.map((x) => x.slot),
    ['follow']
  );
});

test('learning mode change invalidates pending approval even when the dialog later confirms', async (t) => {
  const x = await setup(t);
  const { w, cmd, save, sample } = x;
  await save();
  sample();
  const consent = Promise.withResolvers();
  const pending = cmd('arm', { limit: 3 }, () => consent.promise);
  assert.ok(w.director.pendingApproval);
  w.experience.command({ op: 'mode', mode: 'observe', revision: w.journal.data.learning.revision });
  assert.equal(w.director.pendingApproval, null);
  consent.resolve(true);
  await assert.rejects(pending, /판단 시점/);
  assert.equal(x.calls + x.launches, 0);
  assert.equal(w.director.active, false);
  assert.equal(w.journal.data.policy.charges.length, 0);
});

test('switching a learning item revokes an assessment without acting on a late response', async (t) => {
  const x = await setup(t);
  const { w, cmd, save, sample } = x;
  await save();
  sample();
  const pause = Promise.withResolvers();
  x.pause = pause.promise;
  const pending = cmd('arm', { limit: 3 });
  assert.ok(w.director.busy);
  const { revision, era } = w.journal.data.learning;
  const disable = { op: 'switch', key: 'cost', enabled: false };
  assert.throws(() => w.experience.command({ ...disable, revision: revision + 1 }));
  assert.ok(w.director.busy);
  w.experience.command({ ...disable, revision });
  assert.equal(w.director.active, false);
  assert.equal(w.journal.data.learning.era, era);
  const history = w.director.history;
  assert.equal(history[0].actor, 'user');
  assert.equal(history[0].reason, '프로젝트 학습 설정 변경');
  pause.resolve();
  await pending;
  assert.equal(w.director.history, history);
  assert.equal(x.launches, 0);
  assert.equal(w.journal.data.policy.charges.length, 1);
});

test('reset during a directed turn preserves the receipt and debits but bars a follow-up', async (t) => {
  const { w, save, sample, post, cmd } = await setup(t);
  await save();
  sample();
  await cmd('arm', { limit: 4 });
  post('SessionStart');
  await hook(w, 'UserPromptSubmit', { prompt: w.pty.args.at(-1) });
  post('PostToolUse', { tool: 'Read' });
  if (!(w.director.active && w.flight.armed))
    assert.fail('DIAG ' + JSON.stringify({ active: w.director.active, armed: w.flight.armed, status: w.flight.status, note: w.flight.note, phase: w.phase, inbox: fs.readdirSync(w.inbox).map((n) => n.replace(/[0-9a-f-]{36}/, 'U')), trace: w.__trace }));
  const before = structuredClone(w.director.history);
  const { revision, era } = w.journal.data.learning;
  w.experience.command({ op: 'reset', revision });
  assert.notEqual(w.journal.data.learning.era, era);
  assert.equal(w.director.active, false);
  assert.equal(w.flight.armed, false);
  assert.ok(w.pty);
  assert.equal(await hook(w, 'Stop'), '');
  assert.equal(w.journal.data.policy.charges.length, 2);
  assert.deepEqual(w.director.store.load().history.slice(1), before);
  assert.equal(w.journal.data.learning.rows.flow.length, 0);
});

test('returning to a login restores its decisions without reopening a reset learning era', async (t) => {
  const { ProfileMeters } = require('../src/core/profile-meters.cjs');
  const pool = new ProfileMeters();
  const { w, route, actor, begin, post, stop, plan } = await outcomeFixture(t);
  await begin(2);
  post('PostToolUseFailure', { tool: 'Bash' });
  assert.equal(await stop(), '');
  w.pty.exit({ exitCode: 0 });
  await pool.refresh(w, { initial: true });
  assert.equal(plan().samples.length, 1);
  const before = structuredClone(w.director.history);
  const edit = (cmd) => w.experience.command({ ...cmd, revision: w.journal.data.learning.revision });
  edit({ op: 'mode', mode: 'off' });
  edit({ op: 'reset' });
  const reset = w.journal.data.learning.era;
  w.selectProvider('codex');
  const codex = structuredClone(w.journal.data.learning);
  assert.equal(w.journal.data.alternate.learning.mode, 'off');
  assert.equal(w.journal.data.alternate.learning.era, 0);
  const other = { kind: actor.kind };
  route.probe = async () => other;
  await pool.refresh(w);
  assert.equal(w.journal.data.alternate.learning.era, 0);
  route.probe = async () => actor;
  await pool.refresh(w);
  assert.deepEqual(w.journal.data.learning, codex);
  w.selectProvider('claude');
  const { era, mode } = w.journal.data.learning;
  assert.equal(era, reset);
  assert.equal(mode, 'off');
  assert.deepEqual(w.director.history, before);
  edit({ op: 'mode', mode: 'auto' });
  assert.deepEqual(plan().samples, []);
});

test('learning · approving the 80th receipt cannot spend a turn by evicting a hold', async (t) => {
  const x = await outcomeFixture(t);
  const { w, begin, post, stop, plan, cmd, sample, charges } = x;
  await begin(2);
  post('PostToolUse', { tool: 'Read' });
  await stop();
  w.pty.exit({ exitCode: 0 });
  const [{ id }] = plan().samples;
  await cmd('rate', { id, rating: 'timing' });
  for (let i = plan().samples[0].position; i < 79; i++)
    await cmd('reflect', {
      seq: w.snapshot().seq,
      disposition: 'reviewed',
      reason: '확인',
      impact: 'low',
    });
  sample();
  assert.equal(plan().samples[0].position, 79);
  await cmd('arm', { limit: 4 }, (_, body) => {
    assert.match(body, /첫 자동 요청 · 자동 요청 전에 직접 확인/);
    return true;
  });
  assert.deepEqual([x.calls, x.launches, charges()], [1, 1, 2]);
  assert.equal(w.director.active, false);
  assert.equal(plan().samples.length, 0);
});

test('learning · unbound tool events and malformed Stop chains never fund another request', async (t) => {
  const { w, begin, post, plan, charges } = await outcomeFixture(t);
  await begin(4);
  await hook(w, 'PostToolUse', { session_id: '', tool_name: 'Read' });
  assert.equal(await hook(w, 'Stop'), '');
  assert.equal(charges(), 2);
  await begin(4);
  post('PostToolUse', { tool: 'Read' });
  assert.equal(await hook(w, 'Stop', { stop_hook_active: 'true' }), '');
  assert.equal(charges(), 4);
  assert.deepEqual(plan().samples, []);
});

test('learning · an earlier advisory handback cannot hide a hold and spend another briefing', async (t) => {
  const x = await outcomeFixture(t);
  const { w, begin, post, stop, plan, cmd, sample, charges } = x;
  await begin(2);
  post('PostToolUse', { tool: 'Read' });
  await stop();
  w.pty.exit({ exitCode: 0 });
  sample();
  await cmd('rate', { id: plan().samples[0].id, rating: 'timing' });
  x.answer = { ...x.answer, action: 'ask', consensus: true };
  await cmd('brief');
  assert.equal(x.calls, 2);
  const paid = charges();
  x.answer = { ...x.answer, action: 'continue', consensus: false };
  await cmd('arm', { limit: 4 });
  assert.deepEqual([x.calls, x.launches, charges()], [2, 1, paid]);
  assert.equal(w.director.active, false);
});

test('learning · observed edits during an inspection do not count as recovery', async (t) => {
  const { w, begin, post, stop, plan } = await outcomeFixture(t);
  for (let i = 0; i < 2; i++) {
    await begin(2);
    post('PostToolUseFailure', { tool: 'Bash' });
    await stop();
  }
  for (const tool of ['Write', 'Edit']) {
    assert.match(await begin(4), /이번 요청은 확인 전용/);
    post('PostToolUse', { tool });
    assert.equal(await stop(), '');
    assert.match(w.director.note, /편집 도구/);
    assert.equal(plan().samples.length, 2);
    assert.equal(plan().first.policy, 'inspect');
  }
});

// Keep the real host and encrypted mailbox. Advance a single hook at a time
// so revocation and loss can be tested without racing a child or a poll timer.
async function pendingReply(t, first = false, writeError = false) {
  const x = await outcomeFixture(t);
  const { w, begin, cmd, post } = x;
  let kind, fields;
  if (first) {
    x.sample();
    await cmd('arm', { limit: 5 });
    post('SessionStart');
    x.elapsed++;
    kind = 'UserPromptSubmit';
    fields = { directorNonce: w.flight.grant.initial.nonce };
  } else {
    await begin(5);
    post('PostToolUse', { tool: 'Read' });
    kind = 'Stop';
    fields = { chain: false };
  }
  clearInterval(w.interval);
  const ticket = randomUUID();
  const files = require('../src/core/hook.cjs').mailbox(w.inbox, ticket);
  if (writeError) fs.writeFileSync(files.answer + '.tmp', '', { flag: 'wx' });
  post(kind, { ...fields, ticket, at: w.flight.clock() });
  await new Promise((resolve) => setImmediate(resolve));
  if (!writeError) {
    assert.ok(fs.statSync(files.answer).size);
    assert.match(fs.readFileSync(files.permit, 'utf8'), /^\d+$/);
    assert.ok(!w.director.grant.observation);
    assert.match(w.flight.snapshot().note, /출력을 확인/);
  }
  return { ...x, ...files, advance: (ms) => (x.elapsed += ms) };
}

for (const first of [true, false]) {
  const slot = first ? 'first' : 'follow';
  test('relay · cancellation withdraws the unclaimed ' + slot + ' reply', async (t) => {
    const { w, charges, answer, permit, sent, plan } = await pendingReply(t, first);
    w.director.cancel('직접 중단');
    assert.ok(!w.flight.armed && !w.director.active);
    for (const file of [answer, permit, sent]) assert.equal(fs.existsSync(file), false);
    assert.equal(charges(), first ? 2 : 3);
    assert.ok(!plan().samples.some((s) => s.slot === slot));
  });

  test('relay · the roster distinguishes pending ' + slot + ' output from execution', async (t) => {
    const { w, answer, permit, sent, charges } = await pendingReply(t, first);
    const pending = w.entry('one', 0);
    assert.equal(pending.pilot.stage, 'confirming');
    assert.deepEqual(pending.signals, ['confirming']);
    assert.equal(pending.target, 'flight');
    assert.doesNotMatch(JSON.stringify(pending), /receipt|permit|\.reply|intent|history/);
    fs.unlinkSync(answer);
    fs.writeFileSync(permit, String(w.flight.clock()));
    fs.renameSync(permit, sent);
    w.flight.tick();
    assert.equal(w.flight.snapshot().confirming, false);
    const received = w.entry('one', 0);
    assert.equal(received.pilot.stage, 'running');
    assert.ok(!received.signals?.includes('confirming'));
    assert.equal(charges(), first ? 2 : 3);
  });

  test('relay · missing ' + slot + ' output preserves the debit and the handback', async (t) => {
    const { w, answer, permit, sent, advance, charges, plan, reopen, cmd } = await pendingReply(
      t,
      first
    );
    // Removing a reply is not proof of decryption or a successful stdout write.
    fs.unlinkSync(answer);
    // Past the reply window and its two-poll collection allowance.
    advance(replyWindow + 1050);
    w.flight.tick();
    assert.equal(w.phase, 'failed');
    assert.ok(w.pty && !w.flight.armed && !w.director.active);
    assert.equal(fs.existsSync(permit), false);
    assert.match(w.director.note, /출력을 확인하지 못/);
    const count = first ? 2 : 3;
    assert.equal(charges(), count);
    assert.equal(w.director.interruption.used, count);
    assert.ok(!plan().samples.some((s) => s.slot === slot));
    fs.writeFileSync(sent, '1');
    w.drain();
    reopen();
    assert.equal(w.director.interruption.used, count);
    assert.equal(w.director.snapshot().needsReview, true);
    await cmd('defer');
    assert.equal(w.director.interruption, null);
    assert.equal(charges(), count);
  });
}

test('relay · a tool and Stop cannot extend or teach from an unclaimed reply', async (t) => {
  const { w, answer, charges, post, plan } = await pendingReply(t);
  post('PostToolUseFailure', { tool: 'Bash' });
  assert.ok(!fs.existsSync(answer));
  assert.ok(!w.director.active && !w.flight.armed);
  const ticket = randomUUID();
  post('Stop', { ticket, at: w.flight.clock(), chain: true });
  assert.equal(fs.statSync(path.join(w.inbox, ticket + '.reply')).size, 0);
  assert.equal(charges(), 3);
  assert.deepEqual(
    plan().samples.map((s) => [s.slot, s.errors]),
    [['first', 0]]
  );
  assert.equal(w.director.snapshot().needsReview, true);
});

test('relay · premature marker cannot mask a permission request', async (t) => {
  const { w, sent, post, charges } = await pendingReply(t);
  fs.writeFileSync(sent, '1');
  post('PermissionRequest');
  assert.equal(w.phase, 'approval');
  assert.ok(!w.director.active && !w.flight.armed);
  assert.equal(charges(), 3);
});

test('relay · an answer write error leaves no busy session or new observation', async (t) => {
  const { w, charges, plan, permit } = await pendingReply(t, false, true);
  assert.equal(w.phase, 'failed');
  assert.ok(!fs.existsSync(permit));
  assert.ok(!w.director.active && !w.flight.armed && w.pty);
  assert.equal(charges(), 3);
  assert.deepEqual(
    plan().samples.map((s) => s.slot),
    ['first']
  );
});

test('relay · an old output marker cannot cross a generation', async (t) => {
  const { w, answer, permit, sent, charges, plan } = await pendingReply(t);
  fs.unlinkSync(answer);
  fs.renameSync(permit, sent);
  w.generation++;
  w.drain();
  assert.ok(!w.director.active && !w.flight.armed);
  assert.equal(charges(), 3);
  assert.deepEqual(
    plan().samples.map((s) => s.slot),
    ['first']
  );
});

for (const pollFirst of [true, false]) {
  test('relay · queued tool before output is not progress · poll first ' + pollFirst, async (t) => {
    const { w, answer, permit, sent, charges, plan, post } = await pendingReply(t, true);
    const at = w.flight.clock();
    fs.unlinkSync(answer);
    fs.writeFileSync(permit, String(at));
    fs.renameSync(permit, sent);
    if (pollFirst) w.flight.tick();
    post('PostToolUse', { tool: 'Read', observedAt: at - 1 });
    post('Stop', { ticket: randomUUID(), at: w.flight.clock(), chain: false });
    assert.ok(!w.director.active && !w.flight.armed);
    assert.equal(charges(), 2);
    assert.deepEqual(plan().samples, []);
    assert.deepEqual(w.journal.data.learning.rows.flow, []);
  });
}

test('relay · collection grace never extends the hook output deadline', async (t) => {
  const { w, answer, permit, sent, charges, advance } = await pendingReply(t, true);
  const until = Number(fs.readFileSync(permit, 'utf8'));
  fs.unlinkSync(answer);
  fs.renameSync(permit, sent);
  advance(until - w.flight.clock() + 50);
  w.flight.tick();
  assert.equal(w.phase, 'failed');
  assert.ok(!w.director.active && !w.flight.armed);
  assert.equal(charges(), 2);
});

test('relay · an initial account check failure cannot teach the usage model', async (t) => {
  const x = await outcomeFixture(t);
  const { w, sample, cmd, post } = x;
  sample();
  await cmd('arm', { limit: 4 });
  post('SessionStart');
  x.elapsed++;
  w.routing.verify = async () => {
    throw Error('account');
  };
  post('UserPromptSubmit', {
    ticket: randomUUID(),
    directorNonce: w.flight.grant.initial.nonce,
    at: w.flight.clock(),
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(!w.flight.armed && !w.experience.turn);
  post('PostToolUseFailure', { tool: 'Bash' });
  post('Stop');
  assert.deepEqual(w.journal.data.learning.rows.flow, []);
});

for (const faults of [1, 4]) {
  test('relay · sharing violation while claiming a real hook reply · ' + faults, async (t) => {
    const { w, begin, post, charges, plan } = await outcomeFixture(t);
    await begin(5);
    post('PostToolUse', { tool: 'Read' });
    // The child records only timings and counts, after its last opportunity
    // to reply. An empty stdout alone cannot prove retry exhaustion.
    const preload = path.join(w.dir, 'sharing.cjs');
    fs.writeFileSync(
      preload,
      `
      const fs = require('node:fs');
      const { readFileSync, unlinkSync } = fs;
      const start = performance.now();
      const elapsed = () => Math.round(performance.now() - start);
      const stats = { firstReadMs: null, lastClaimMs: null, injected: 0, claimed: 0, errors: {} };
      function attempt(fn, args) {
        try {
          return fn(...args);
        } catch (error) {
          const code = ['EPERM', 'EBUSY', 'EACCES'].includes(error.code) ? error.code : 'other';
          stats.errors[code] = (stats.errors[code] || 0) + 1;
          throw error;
        }
      }
      fs.readFileSync = function(file, ...args) {
        if (typeof file !== 'string' || !file.endsWith('.reply')) return readFileSync(file, ...args);
        stats.firstReadMs ??= elapsed();
        return attempt(readFileSync, [file, ...args]);
      };
      fs.unlinkSync = function(file) {
        if (typeof file !== 'string' || !file.endsWith('.reply')) return unlinkSync(file);
        stats.lastClaimMs = elapsed();
        if (stats.injected < ${faults}) {
          stats.injected++;
          throw Object.assign(Error('busy'), { code: 'EPERM' });
        }
        attempt(unlinkSync, [file]);
        stats.claimed++;
      };
      process.once('beforeExit', () => {
        stats.exitMs = elapsed();
        process.send(stats);
      });
    `
    );
    const start = performance.now();
    // Keep counters off the filesystem under test and separate from stdout.
    let stats;
    const result = await hook(w, 'Stop', { stop_hook_active: false }, {
      preload,
      collect: (message) => { stats = message; },
    });
    const spawnToCloseMs = Math.round(performance.now() - start);
    assert.ok(stats, 'Missing hook attempt counters after ' + spawnToCloseMs + 'ms');
    const diagnostic = JSON.stringify({
      expected: faults,
      stats,
      spawnToCloseMs,
      phase: w.phase,
      status: w.flight.status,
      charges: charges(),
      output: !!result,
    });
    assert.equal(stats.injected, faults, diagnostic);
    assert.equal(stats.claimed, faults === 1 ? 1 : 0, diagnostic);
    if (faults === 1) {
      assert.ok(result.startsWith('{"decision":"block",'), diagnostic);
      w.drain();
      assert.equal(w.director.grant.observation.slot, 'follow');
      assert.equal(w.flight.snapshot().confirming, false);
    } else {
      assert.ok(result === '', diagnostic);
      post('PostToolUseFailure', { tool: 'Bash' });
      assert.ok(!w.director.active && !w.flight.armed);
      assert.equal(w.director.interruption.used, 3);
    }
    assert.equal(charges(), 3);
    assert.deepEqual(
      plan().samples.map((s) => s.slot),
      ['first']
    );
  });
}

for (const next of ['none', 'session', 'project']) {
  test('relay · late bootstrap cannot start a different grant · ' + next, async (t) => {
    const { w, cmd, sample, post, charges, plan } = await outcomeFixture(t);
    sample();
    await cmd('arm', { limit: 4 });
    post('SessionStart');
    const prompt = w.pty.args.at(-1);
    w.director.cancel('직접 중단');
    if (next === 'session') w.flight.arm({ ...w.flight.config, direction: '새 작업 방향' }, () => true);
    if (next === 'project') {
      sample();
      await cmd('arm', { limit: 4 });
      assert.ok(w.director.grant.attached);
    }
    const before = charges();
    const response = await hook(w, 'UserPromptSubmit', { prompt });
    w.drain();
    assert.equal(response.length, 0);
    assert.ok(!w.flight.armed && !w.experience.turn);
    post('PostToolUse', { tool: 'Read' });
    assert.equal((await hook(w, 'Stop')).length, 0);
    w.drain();
    assert.equal(charges(), before);
    assert.deepEqual(w.journal.data.learning.rows.flow, []);
    assert.deepEqual(plan().samples, []);
  });
}

for (const gap of ['off', 'codex', 'reopen', 'continuous']) {
  test('comparison · shared criteria only cross continuous observation · ' + gap, async (t) => {
    const { w, begin, post, stop, reopen, plan } = await outcomeFixture(t);
    const windows = () => require('../src/core/decision-path.js').outcomes(w.snapshot(), undefined, w.flight.clock());
    const update = (op, fields) =>
      w.criterion({ op, ...fields, seq: w.snapshot().seq, goal: w.snapshot().goal });
    const mode = (mode) =>
      w.experience.command({ op: 'mode', mode, revision: w.journal.data.learning.revision });
    await update('add', { title: '예시 결과 대조' });
    const id = w.journal.data.criteria[0].id;
    await begin(2);
    post('PostToolUse', { tool: 'Read' });
    await stop();
    w.pty?.exit({ exitCode: 0 });
    assert.equal(windows().length, 1);
    if (gap === 'off') mode('off');
    if (gap === 'codex') w.selectProvider('codex');
    if (gap === 'reopen') reopen();
    await update('verified', { id, note: '확인' });
    if (gap === 'off') mode('auto');
    if (gap === 'codex') w.selectProvider('claude');
    assert.equal(windows()[0].linked, gap === 'continuous');
    assert.deepEqual(windows()[0].changes, gap === 'continuous' ? ['verified'] : []);
    assert.equal(plan().samples.length, 1);
  });
}

test('feedback cannot evict its own evidence at the history limit', async (t) => {
  const { w, begin, post, stop, cmd, plan, reopen } = await outcomeFixture(t);
  await begin(2);
  post('PostToolUse', { tool: 'Read' });
  await stop();
  const [{ id }] = plan().samples;
  await cmd('rate', { id, rating: 'timing' });
  for (let i = 0; i < 78; i++)
    await cmd('reflect', { seq: w.snapshot().seq, reason: '대조', disposition: 'reviewed', impact: 'low' });
  const [{ position, readOnly }] = plan().samples;
  assert.equal(position, 79);
  assert(readOnly);
  await assert.rejects(cmd('outcome', { id, outcome: 'rework' }), /보관 한도/);
  await assert.rejects(cmd('rate', { id, rating: 'helpful' }), /보관 한도/);
  reopen();
  assert.equal(plan().first.policy, 'hold');
  assert.equal(plan().samples[0].outcome, 'none');
});

for (const gap of ['dispatch', 'result', 'interrupted']) {
  test('comparison · a wait cannot span a missing briefing · ' + gap, async (t) => {
    const { w, cmd, save, sample } = await setup(t);
    await save();
    const update = (op, fields) =>
      w.criterion({ op, ...fields, seq: w.snapshot().seq, goal: w.snapshot().goal });
    await update('add', { title: '대기 후 확인' });
    const id = w.journal.data.criteria[0].id;
    await cmd('arm', { limit: 1 });
    const store = w.director.store;
    const write = store.save;
    const advise = w.director.advise;
    let hits = 0;
    if (gap === 'interrupted') {
      w.director.advise = async (...args) => {
        await advise(...args);
        hits++;
        throw Error('unavailable');
      };
    } else {
      t.mock.method(store, 'save', (data) => {
        if (data.history[0].point?.kind === (gap === 'dispatch' ? 'dispatch' : 'advice')) {
          hits++;
          throw Error('unavailable');
        }
        return write.call(store, data);
      });
    }
    sample();
    await w.director.cycle(w.director.grant);
    assert.equal(hits, 1);
    assert.equal(w.snapshot().policy.charges.length, 1);
    await update('verified', { id, note: '별도 확인' });
    const rows = require('../src/core/decision-path.js').outcomes(w.snapshot(), undefined, w.flight.clock());
    assert.deepEqual(rows.map(r => [r.kind, r.used, r.changes]), [['wait', 0, []]]);
    assert.equal(rows[0].linked, gap !== 'dispatch');
  });
}
