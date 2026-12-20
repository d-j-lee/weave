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
const { suspend } = require('../src/core/projects.cjs');
const { Director } = require('../src/core/director-runtime.cjs');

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
    fs.writeFileSync(
      path.join(w.inbox, Date.now() + '-' + randomUUID() + '.json'),
      JSON.stringify({ kind, session: w.pending, ...fields })
    );
    w.drain();
  };
  return Object.assign(x, { w, cmd, save, sample, post, route: routing });
}
function hook(w, kind, fields = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [
      require.resolve('../src/core/hook.cjs'),
      w.inbox,
      'observe',
    ]);
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (s) => (out += s));
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(out) : reject(Error('hook ' + code))));
    child.stdin.end(JSON.stringify({ hook_event_name: kind, session_id: w.pending, ...fields }));
  });
}
test('resident workflow from cold project through real hook dispatch, bounded follow-up and handback', async (t) => {
  const x = await setup(t);
  const { w, save, sample, post, cmd } = x;
  await save();
  const waiting = await cmd('arm', { limit: 3 });
  assert.equal(waiting.armed, true);
  assert.equal(x.calls + x.launches, 0);
  sample();
  await w.director.cycle(w.director.grant);
  assert.equal(x.calls, 1);
  assert.equal(x.launches, 1, w.director.note);
  assert.equal(w.director.snapshot().left, 1);
  assert.deepEqual(w.director.history[0].trace.grant, { used: 2, limit: 3 });
  assert.equal(w.director.history[0].trace.action, 'start');
  assert.equal(w.director.history[0].trace.phase, 'idle');
  assert.equal(w.director.history[0].trace.revision, w.director.revision);
  assert.equal(w.entry('one', 0).reserved, 1);
  assert.equal(w.journal.data.policy.charges.length, 2);
  assert.doesNotMatch(JSON.stringify(w.entry('one', 0)), /인덱스|검색 응답|모델 의견|"trace"/);
  post('SessionStart');
  const prompt = JSON.parse(await hook(w, 'UserPromptSubmit', { prompt: w.pty.args.at(-1) }));
  assert.ok(prompt.hookSpecificOutput.additionalContext.includes(direction));
  assert.ok(!JSON.stringify(prompt).includes(x.answer.next));
  post('PostToolUse', { tool: 'Read' });
  const result = await hook(w, 'Stop');
  assert.match(result, /"block"/, JSON.stringify(w.director.snapshot()));
  assert.equal(w.director.snapshot().left, 0);
  assert.equal(w.journal.data.policy.charges.length, 3);
  assert.deepEqual(w.director.history[0].trace.grant, { used: 3, limit: 3 });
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
  await x.cmd('accept');
  assert.equal(x.w.journal.data.goal, x.answer.goal);
  assert.equal(x.w.director.history[0].actor, 'user');
  assert.ok(x.w.director.history[0].reason.includes(goal));
  await assert.rejects(x.cmd('accept'));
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
        w.flight.clock = () => clock() + 2200;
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
