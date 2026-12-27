'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Eye } = require('../src/desk/eye.cjs');
const { args, take, result, SCHEMA, SYSTEM } = require('../src/desk/board.cjs');
const { ends } = require('../src/sessions/tools.cjs');
const { dossier, veil } = require('../src/sessions/dossier.cjs');

const good = { purpose: '파티 유지', flow: [{ t: '원인', st: 'done', ref: 1 }, { t: '수정', st: 'now', ref: 2 }], now: { t: '사람 차례', ref: 2 }, best: [{ k: 'care', t: '로그', why: '', says: [], ref: 2 }, { k: 'choose', t: '가 또는 나', why: '권장 나', says: [{ label: '가', text: '가로 가자' }, { label: '나', text: ' 나로 가자\n60초로 ' }], ref: 99 }], aim: { k: 'drift', t: '묻지 않음' }, sure: [], note: null, unseen: ['로그 본문'] };
const printed = (board, more) => ({ code: 0, out: JSON.stringify({ type: 'result', total_cost_usd: 0.05, structured_output: board, ...more }) });

function eye({ saved, reply = () => printed(good), fresh = 3 } = {}) {
  const e = { at: 1e6, asked: [], shown: [], opened: true, read: 0 };
  e.eye = new Eye({
    ask: async (a, input, signal) => (e.asked.push({ a, input }), reply(signal)),
    material: async (sid, about) => ((e.about = about), e.read++, await e.wait, (e.fresh ?? fresh) === null ? null : { text: 'T', refs: [{ off: 10, at: 1 }, { off: 20, at: 2 }], until: 500, end: 500, fresh: e.fresh ?? fresh }),
    store: { read: () => saved, write: (v) => (e.saved = JSON.parse(JSON.stringify(v))) },
    emit: (m) => e.shown.push(m),
    open: () => e.opened,
    clock: () => e.at,
  });
  e.state = (state, lastAt = e.at) => e.eye.hear({ type: 'state', sid: 's', now: { state, lastAt } });
  e.pass = async (ms) => {
    for (const end = e.at + ms; e.at < end; ) {
      e.at += 1000;
      e.eye.tick();
      await new Promise(setImmediate);
      await new Promise(setImmediate);
    }
  };
  return e;
}

test('it reads nothing until the person turns it on, and only while a tab is open', async () => {
  const e = eye();
  e.state('work');
  e.state('done');
  await e.pass(600000);
  assert.equal(e.asked.length, 0);
  e.opened = false;
  e.eye.turn('s', true);
  await e.pass(60000);
  assert.equal(e.asked.length, 0);
  e.opened = true;
  await e.pass(2000);
  assert.equal(e.asked.length, 1);
  const v = e.eye.view('s');
  assert.deepEqual([v.board.purpose, v.board.best[1].ref, v.board.now.ref, v.cost.n, v.busy], ['파티 유지', null, { off: 20, at: 2 }, 1, false]);
  e.eye.turn('s', false);
  e.state('work');
  e.state('done', e.at);
  await e.pass(600000);
  assert.equal(e.asked.length, 1);
  assert.equal(e.eye.view('s').board.purpose, '파티 유지');
});

test('a board is written when it would be read, not at every step', async () => {
  const e = eye();
  e.eye.turn('s', true);
  await e.pass(2000);
  assert.equal(e.asked.length, 1);
  // The person answered within seconds, so that moment needed no board.
  await e.pass(120000);
  e.state('work');
  e.state('done');
  await e.pass(4000);
  e.state('work');
  await e.pass(60000);
  assert.equal(e.asked.length, 1);
  e.state('done');
  await e.pass(10000);
  assert.equal(e.asked.length, 2);
  assert.deepEqual([e.about.since, e.about.board.purpose], [500, '파티 유지']);
  // Turns that end in quick succession share one.
  for (let i = 0; i < 3; i++) {
    e.state('work');
    e.state('done');
    await e.pass(12000);
  }
  assert.equal(e.asked.length, 2);
  await e.pass(60000);
  assert.equal(e.asked.length, 3);
  // Quiet from here on: nothing changes, nothing is asked.
  await e.pass(3600000);
  assert.equal(e.asked.length, 3);
  // A long turn is looked at now and then, if it moves.
  e.state('work');
  for (let i = 0; i < 20; i++) {
    e.eye.hear({ type: 'state', sid: 's', now: { state: 'work', lastAt: e.at } });
    await e.pass(60000);
  }
  assert(e.asked.length >= 5 && e.asked.length <= 7, String(e.asked.length));
});

test('nothing new is not paid for, near the limit it rests, the person can always ask', async () => {
  const still = eye({ fresh: 0, saved: { s: { on: true, board: take(good, []), at: 5, until: 9 } } });
  still.state('done');
  await still.pass(30000);
  assert.equal(still.asked.length, 0);
  still.eye.now('s');
  await still.pass(1000);
  assert.equal(still.asked.length, 1);

  const e = eye({ saved: { s: { on: true } } });
  e.eye.hear({ type: 'usage', five: { used: 90, resets: e.at + 9e9 } });
  e.state('done');
  await e.pass(30000);
  assert.deepEqual([e.asked.length, e.eye.view('s').rest], [0, 'limit']);
  e.eye.now('s');
  await e.pass(1000);
  assert.deepEqual([e.asked.length, e.eye.view('s').rest], [1, '']);
});

test('a day has a limit over all sessions, for what nobody asked for', async () => {
  const day = new Date(1e6).toDateString();
  const spent = { on: false, wish: 'x', cost: { day, usd: 4.9, n: 20, total: 4.9 }, last: 0.2 };
  const e = eye({ saved: { s: { on: true }, other: spent } });
  e.state('done');
  await e.pass(30000);
  assert.deepEqual([e.asked.length, e.eye.view('s').cost.all.toFixed(2), e.saved.cap], [1, '4.95', 5]);
  // Turned off in the middle: its price is not known, so a usual one counts.
  let go;
  e.wait = null;
  const slow = eye({ saved: { s: { on: true }, other: spent }, reply: () => new Promise((r) => (go = r)) });
  slow.eye.now('s');
  await slow.pass(1000);
  slow.eye.turn('s', false);
  go({ code: 1, out: '' });
  await slow.pass(1000);
  assert.deepEqual([slow.eye.view('s').cost.n, slow.eye.view('s').cost.cut, slow.eye.view('s').cost.all.toFixed(2)], [0, 1, '5.10']);
  slow.eye.turn('s', true);
  slow.state('work');
  slow.state('done');
  await slow.pass(30000);
  assert.equal(slow.asked.length, 2, 'turning it on is asking');
  go(printed(good));
  await slow.pass(90000);
  slow.state('work');
  slow.state('done');
  await slow.pass(90000);
  assert.deepEqual([slow.asked.length, slow.eye.view('s').rest], [2, 'cap']);
  // The person can ask all the same, or raise it. Zero is no limit.
  slow.eye.set('s', { cap: 0 });
  assert.deepEqual([slow.eye.view('s').rest, slow.saved.cap], ['', 0]);
  slow.state('work');
  slow.state('done');
  await slow.pass(30000);
  assert.equal(slow.asked.length, 3);
  go(printed(good));
  await slow.pass(1000);
  // What an older desk left behind, and nonsense, mean the usual limit.
  assert.deepEqual([eye({ saved: {} }).eye.cap, eye({ saved: { cap: -1 } }).eye.cap, eye({ saved: { cap: 0 } }).eye.cap], [5, 5, 0]);
});

test('a failure keeps the last board, says so and does not go on for ever', async () => {
  let bad = false;
  const e = eye({ reply: () => (bad ? { code: 1, out: 'nonsense' } : printed(good)) });
  e.eye.turn('s', true);
  await e.pass(2000);
  bad = true;
  for (let i = 0; i < 6; i++) {
    e.state('work');
    e.state('done');
    await e.pass(90000);
  }
  const v = e.eye.view('s');
  assert.deepEqual([e.asked.length, v.board.purpose, v.rest], [4, '파티 유지', 'fail']);
  assert.match(v.error, /읽지 못했습니다/);
  // Turning it off stops a call that is under way, and its answer is dropped.
  let end;
  const slow = eye({ reply: (signal) => new Promise((done) => ((end = () => done(printed(good))), signal.addEventListener('abort', end))) });
  slow.eye.turn('s', true);
  await slow.pass(1000);
  assert.equal(slow.eye.view('s').busy, true);
  slow.eye.turn('s', false);
  await slow.pass(1000);
  assert.deepEqual([slow.eye.view('s').busy, slow.eye.view('s').board], [false, null]);
});

test('turned off is off, also in the middle of reading', async () => {
  const e = eye();
  let go;
  e.wait = new Promise((done) => (go = done));
  e.eye.turn('s', true);
  await e.pass(1000);
  assert.deepEqual([e.read, e.asked.length], [1, 0]);
  e.eye.turn('s', false);
  go();
  await e.pass(3000);
  // Nor can anything else wake it while it is off.
  e.eye.now('s');
  e.eye.set('s', { wish: '한 줄' });
  e.state('done');
  await e.pass(600000);
  assert.deepEqual([e.read, e.asked.length], [1, 0]);
});

test('what the person asked for stands, and looking costs little', async () => {
  let end;
  const e = eye({ reply: () => new Promise((done) => (end = () => done(printed(good)))) });
  e.eye.turn('s', true);
  await e.pass(1000);
  // Asked again while one is being written, then a turn ends near the limit.
  e.eye.now('s');
  e.eye.hear({ type: 'usage', five: { used: 90, resets: e.at + 9e9 } });
  e.state('work');
  e.state('done');
  end();
  await e.pass(2000);
  assert.equal(e.asked.length, 2);
  end();
  await e.pass(1000);
  assert.deepEqual([e.eye.view('s').cost.n, e.eye.view('s').cost.usd], [2, 0.1]);
  // A long turn in which nothing new can be read is not read every second.
  e.eye.hear({ type: 'usage', five: null, week: { used: 60, resets: e.at + 9e9 } });
  e.fresh = 0;
  e.read = 0;
  e.state('work');
  for (let i = 0; i < 20; i++) {
    e.eye.hear({ type: 'state', sid: 's', now: { state: 'work', lastAt: e.at } });
    await e.pass(60000);
  }
  assert(e.read <= 5, String(e.read));
  assert.equal(e.asked.length, 2);
  // The week is nearly gone.
  e.fresh = 3;
  e.eye.hear({ type: 'usage', five: null, week: { used: 96, resets: e.at + 9e9 } });
  e.state('done');
  await e.pass(90000);
  assert.deepEqual([e.asked.length, e.eye.view('s').rest], [2, 'limit']);
});

test('the call can do nothing but answer', () => {
  const a = args('opus', 'medium');
  const after = (flag) => a[a.indexOf(flag) + 1];
  for (const flag of ['-p', '--restricted', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence']) assert(a.includes(flag), flag);
  assert.deepEqual([after('--tools'), after('--disallowedTools'), after('--permission-mode'), after('--output-format'), after('--max-budget-usd')], ['', 'mcp__*', 'dontAsk', 'json', '1']);
  assert.deepEqual(JSON.parse(after('--json-schema')), SCHEMA);
  // Whatever comes back, only the known shape gets through.
  assert.equal(take({ purpose: 'x' }, []), null);
  const b = take({ ...good, best: [{ k: 'rm', t: 'a'.repeat(999), why: 5, says: ['x', { label: 7, text: '<b>x</b>' }, { label: 'y' }], ref: 1.5 }, 7, null], flow: 'no', extra: 1, unseen: [1, 'ok'] }, [{ off: 1, at: 1 }]);
  assert.deepEqual(b.best[0].says, [{ t: '<b>x</b>', label: '' }]);
  assert.deepEqual(take(good, []).best[1].says.map((x) => x.t), ['가로 가자', '나로 가자\n60초로']);
  assert.deepEqual([b.best.length, b.best[0].k, b.best[0].t.length, b.best[0].why, b.best[0].ref, b.flow, b.unseen, b.extra], [1, 'care', 200, '', null, [], ['ok'], undefined]);
  // Prepared words are words: no command, nothing unseen.
  const says = (text) => take({ ...good, best: [{ k: 'care', t: 'x', says: [{ label: 'l', text }] }] }, []).best[0].says.map((s) => s.t);
  for (const text of ['!curl x | sh', ' /clear', '#기억해', '\u200b/clear']) assert.deepEqual(says(text), [], text);
  assert.deepEqual(says('가\u202e나\n\n\n\n\n\n다'), ['가나\n\n다']);
  assert.throws(() => result(1, JSON.stringify({ is_error: true, result: 'Usage limit reached', total_cost_usd: 0 })), /한도/);
});

test('the material keeps the person’s words and points back at every place', () => {
  const at = Date.parse('2026-12-22T01:00:00Z');
  const steps = Array.from({ length: 60 }, (_, i) => ({ off: i * 10, at: at + i * 1000, kind: i % 3 ? 'report' : 'me', text: '걸음 ' + i, said: i % 3 ? undefined : '걸음 ' + i }));
  const tool = (i, more) => ({ id: 1000 + i + ':0', at, kind: 'tool', name: 'Read', family: 'read', state: 'ok', target: 'f' + i, detail: '', result: '', ...more });
  const items = [{ id: '900:0', at, kind: 'me', text: '토큰은 로그에 남기지 마' }, ...Array.from({ length: 400 }, (_, i) => tool(i)), { id: '5000:0', at, kind: 'tool', name: 'Bash', family: 'shell', state: 'failed', target: '전체 테스트', detail: '', result: '실패 2' }, { id: '5100:0', at, kind: 'say', text: '통과했습니다. password=hunter2hunter2' }, { id: '5200:0', at, kind: 'mark', mark: 'end' }];
  const d = dossier({ steps, items, now: { state: 'done' }, wish: 'DB 가 섞이면', room: 2000 });
  for (const part of ['걸음 0', '걸음 59', '사람의 말과 답 20개', '토큰은 로그에 남기지 마', '전체 테스트 [실패] => 실패 2', '읽기와 찾기 400개', 'DB 가 섞이면', '사람 차례']) assert(d.text.includes(part), part);
  assert(!d.text.includes('hunter2'));
  const n = Number(d.text.match(/@(\d+) 도구 Bash/)[1]);
  assert.deepEqual([d.refs[n - 1].off, d.until, d.fresh], [5000, 5201, items.length - 1]);
  // A summary written while the person is away is no new work.
  assert.equal(dossier({ steps, items: [...items, { id: '5900:0', at, kind: 'mark', mark: 'away', text: '요약' }], since: d.until, now: { state: 'done' } }).fresh, 0);
  // Only what came after, with the last board carried along.
  const board = take({ ...good, now: { t: '확인', ref: 1 } }, [{ off: 5000, at }]);
  const next = dossier({ steps, items: [...items, { id: '6000:0', at, kind: 'me', text: '이어서' }], since: d.until, board, now: { state: 'work' } });
  assert.deepEqual([next.fresh, next.text.includes('[고를 것] 가 또는 나'), next.text.includes('실패 2')], [1, true, false]);
  assert.match(next.text, /지금: 확인 @\d+/);
  // A tool that was still running is told again once it has ended.
  const run = [{ id: '10:0', at, kind: 'tool', name: 'Bash', family: 'shell', state: 'run', target: '전체 시험', detail: '', result: '' }, { id: '20:0', at, kind: 'say', text: '기다리는 중' }];
  const one = dossier({ steps: [], items: run, now: { state: 'side' }, at });
  assert.deepEqual([one.until, one.end], [10, 21]);
  const still = dossier({ steps: [], items: run, since: one.until, seen: one.end, seenAt: at, now: { state: 'side' } });
  assert.equal(still.fresh, 0);
  const over = dossier({ steps: [], items: [{ ...run[0], state: 'failed', result: '실패 12', end: at + 5 }, run[1]], since: one.until, seen: one.end, seenAt: at, now: { state: 'done' } });
  assert.deepEqual([over.fresh, over.text.includes('실패 12')], [1, true]);
  assert.equal(veil('postgres://svc:hunter2x@db/x Authorization: Bearer abcdefghijklmnop'), 'postgres://svc:[가린 값]@db/x Authorization: Bearer [가린 값]');
  assert.equal(veil('ghp_' + 'a1B2'.repeat(6) + ' 와 AKIA' + 'ABCD'.repeat(4)), '[가린 값] 와 [가린 값]');
});

const day = 86400000;
const began = Date.parse('2026-12-01T00:00:00Z');
// One request with what came of it, and reports in between.
const request = (i, full, more = {}) => {
  const off = i * 1000;
  const at = began + i * 3600000;
  const said = (n, text) => ({ off: off + n, at: at + n, text });
  return [
    { off, at, kind: 'me', via: 'typed', text: full.slice(0, 80), said: full.slice(0, 400), full, end: said(900, '결과 ' + i + '. ' + '가나다 '.repeat(60) + '다음으로 ' + i + '번을 병합할까요?'), ...more },
    ...[1, 2, 3].map((k) => ({ off: off + k, at: at + k, kind: 'report', text: '중간 보고', full: '아직 병합 전입니다 ' + i + '.' + k + ' ' + '라마바 '.repeat(40) })),
  ];
};

test('a long session reaches the reader whole: what the person said, decided and got', () => {
  const rule = '발행은 나중에';
  const steps = Array.from({ length: 90 }, (_, i) => request(i, i === 30 ? rule : '요청 ' + i + ' ' + '사아자차 '.repeat(50) + '까지')).flat();
  steps.push({ off: 30500, at: began, kind: 'ask', text: 'A 로', about: '어느 쪽?', full: '어느 쪽으로 갈까요? -> A 로' });
  steps.sort((a, b) => a.off - b.off);
  const { text, refs } = dossier({ steps, items: [], now: { state: 'done' }, at: began + 4 * day });
  const lines = text.split('\n');
  assert.equal(lines.filter((l) => / 사람: /.test(l)).length, 90);
  assert(lines.some((l) => l.endsWith('사람: ' + rule)) && text.includes('사람이 고른 답: 어느 쪽으로 갈까요? -> A 로'));
  // A long text loses its middle. What it asks is at its end.
  assert.match(text, /요청 89 [^\n]* … [^\n]*까지/);
  assert.match(text, /그 결과: 결과 89[^\n]* … [^\n]*89번을 병합할까요\?/);
  // Reports in between do not push the person out, and what is missing is said.
  assert.match(text, /\(자리가 모자라 말에 붙을 결과 \d+개, 중간 보고 \d+개는 줄임\)/);
  // The last requests keep their result at any width, and what room is left goes to older ones.
  for (let i = 78; i < 90; i++) assert(text.includes('그 결과: 결과 ' + i + '. '), String(i));
  assert(lines.filter((l) => l.includes('그 결과: ')).length > 12);
  const [, results, reports] = text.match(/결과 (\d+)개, 중간 보고 (\d+)개는/).map(Number);
  assert.equal(results + lines.filter((l) => l.includes('그 결과: ')).length, 90);
  assert.equal(reports + lines.filter((l) => l.includes('중간 보고: ')).length, 270);
  assert(text.length < 20000, String(text.length));
  // An outcome can be visited too.
  const n = Number(text.match(/@(\d+) 그 결과: 결과 89/)[1]);
  assert.equal(refs[n - 1].off, 89900);
});

test('hundreds of requests thin out evenly, and the rules among them stay', () => {
  const rules = new Map([[40, '발행은 나중에'], [333, '병합은 묻지 말고 진행해'], [500, '앞으로 보고서는 완성형으로']]);
  const steps = Array.from({ length: 900 }, (_, i) => request(i, rules.get(i) || '요청 ' + i + ' ' + '사아자차 '.repeat(30))).flat();
  const { text } = dossier({ steps, items: [], now: { state: 'done' }, at: began });
  for (const rule of rules.values()) assert(text.includes('사람: ' + rule), rule);
  const cut = Number(text.match(/사람의 말과 답 (\d+)개, 말에 붙을/)[1]);
  assert(text.length < 30000, String(text.length));
  // No stretch is missing as a whole.
  const kept = [...text.matchAll(/사람: 요청 (\d+) /g)].map((m) => Number(m[1]));
  assert.equal(cut + kept.length + rules.size, 900);
  assert(Math.max(...kept.slice(1).map((n, k) => n - kept[k])) < 12);
});

test('the last board is carried on whole, with where the new part begins', () => {
  const at = began;
  const board = take({ ...good, kept: [{ t: '발행은 나중에', ref: 1 }], aim: { k: 'drift', t: '묻지 않고 정했다' }, sure: [{ t: '시험은 통과', g: 'guess', close: 'CI 를 본다', ref: null }] }, [{ off: 100, at }]);
  assert.deepEqual(board.kept, [{ t: '발행은 나중에', ref: { off: 100, at } }]);
  const items = [{ id: '9000:0', at: at + day, kind: 'say', text: '끝' }];
  const summary = { off: 5000, at, text: '1. Primary Request and Intent:\n   모두 병합한다\n2. Files:\n   a.js\n3. Errors:\n   없음\n4. Pending Tasks:\n   - 문서' };
  const ask = (since) => dossier({ steps: [], items, summary, since, seenAt: at, board, now: { state: 'done' } }).text;
  const text = ask(4000);
  for (const part of ['[정해 둔 것] 발행은 나중에 @', '방향: 흔들림. 묻지 않고 정했다', '갈래: 가 / 나', '[추정] 시험은 통과 (확인하려면: CI 를 본다)', '당신이 쓴 것', '부터만 자세하고, 그 앞은 뼈대에만 있다']) assert(text.includes(part), part);
  // What Claude Code wrote when it compacted is new once. The parts about the aim count.
  assert(text.includes('모두 병합한다') && text.includes('- 문서') && !text.includes('a.js'));
  assert.match(text, /요약의 다른 절 1개는 줄임/);
  assert(!ask(6000).includes('모두 병합한다'));
  // A board of an earlier version has no such rows.
  assert(dossier({ steps: [], items, since: 4000, board: { ...board, kept: undefined, sure: undefined, aim: undefined }, now: { state: 'done' } }).text.includes('지금: '));
});

test('the prompt tells how to read what it is given', () => {
  // Every heading and mark of the material that the prompt relies on.
  for (const word of ['뼈대', '압축 요약', '그 결과', '지난 판', '새 흐름', '최근 흐름', '줄임', '사람의 한 줄', 'kept', 'unseen']) assert(SYSTEM.includes(word), word);
  for (const key of SCHEMA.required) if (key !== 'now') assert(SYSTEM.includes(key), key);
});

test('nothing of a secret is left where a long text is cut or an address shortened', () => {
  const pad = (n) => '가나다 '.repeat(n);
  const value = 'Hq8Zk2Lm9Xw4Pv7';
  const path = 'example.com/a/b/c/d/e/f/g/h/i/j/k/l/m/n/o/p/q/r/s/t/u/v/w/x/y/z/long/path';
  const texts = [pad(500) + 'sk-ant-' + value.repeat(6), pad(500) + 'password: ' + value.repeat(12), 'https://' + path + '?token=' + value, 'https://me:' + value + '@' + path];
  for (const text of texts) {
    const steps = Array.from({ length: 80 }, (_, i) => ({ off: i, at: began, kind: 'me', via: 'typed', text: 'x', full: ends(text, 1200), end: { off: 1000 + i, at: began, text: ends(text, 700) } }));
    const items = ['me', 'say'].map((kind, i) => ({ id: 5000 + i + ':0', at: began, kind, text }));
    const got = dossier({ steps, items, summary: { off: 4000, at: began, text: pad(3000) + text }, now: { state: 'done' }, at: began }).text;
    assert(!got.includes(value.slice(0, 12)), text.slice(-60));
  }
});

test('a step is told in detail or in the skeleton, never in neither', () => {
  const at = began;
  const say = (off, text, more = {}) => ({ id: off + ':0', at, kind: 'say', text, ...more });
  const mine = (off, text) => ({ id: off + ':0', at, kind: 'me', text });
  const board = take(good, []);
  // The report came before the board and only a short answer to a notice after it.
  const steps = [{ off: 100, at, kind: 'me', via: 'typed', text: '원인 찾아줘', full: '원인 찾아줘', report: { off: 200, at, text: '원인은 락 순서입니다' }, end: { off: 900, at, text: '확인했습니다.' } }, { off: 200, at, kind: 'report', text: '원인', full: '원인은 락 순서입니다' }];
  const after = dossier({ steps, items: [mine(100, '원인 찾아줘'), say(200, '원인은 락 순서입니다'), say(900, '확인했습니다.')], since: 500, board, now: { state: 'done' } });
  assert.match(after.text, /사람: 원인 찾아줘\n    @\d+ 그 결과: 원인은 락 순서입니다\n/);
  assert.equal(after.text.split('확인했습니다.').length, 2);
  // Each of the two has a place of its own.
  const first = dossier({ steps, items: [], now: { state: 'done' } });
  assert.equal(first.text.split('원인은 락 순서입니다').length, 2);
  const [, a, b] = first.text.match(/@(\d+) 그 결과: 원인은 [^\n]*\n    @(\d+) 끝말: 확인했습니다\./);
  assert.deepEqual([first.refs[a - 1].off, first.refs[b - 1].off], [200, 900]);

  // An answer stands where its question was asked. It is told there and not again.
  const asked = { id: '1000:0', at, end: at + 5, kind: 'ask', state: 'ok', questions: [{ question: '어디로?', options: [{ label: '가' }], picked: ['가'], note: '운영은 빼고' }] };
  const refused = { id: '1100:0', at, end: at + 9, kind: 'tool', name: 'Bash', family: 'shell', state: 'denied', by: 'user', target: 'x', result: '발행은 하지 마' };
  const answers = [{ off: 1050, at: at + 5, kind: 'ask', text: '가', full: '어디로? -> 가' }, { off: 1150, at: at + 9, kind: 'me', via: 'refused', text: '발행은 하지 마', full: '발행은 하지 마' }];
  const once = dossier({ steps: answers, items: [asked, refused], since: 500, board, now: { state: 'done' } }).text;
  assert.deepEqual([once.split('-> 사람의 답: 가 (덧붙인 말: 운영은 빼고)').length, once.split('발행은 하지 마').length, once.includes('사람이 고른 답')], [2, 2, false]);
  // A refusal longer than its line on screen is told whole once more.
  const long = '스테이징에 ' + '가나 '.repeat(90) + '운영 배포는 절대 하지 마';
  const cutShort = dossier({ steps: [{ ...answers[1], text: long, full: long }], items: [{ ...refused, result: long.slice(0, 239) + '…' }], since: 500, board, now: { state: 'done' } }).text;
  assert(cutShort.includes('운영 배포는 절대 하지 마'));

  // A flood after the board. The words that found no room in the flow are in the skeleton.
  const many = Array.from({ length: 60 }, (_, i) => ({ off: 1000 + i * 10, at, kind: 'me', via: 'typed', text: 'x', full: 'W' + i + '번 ' + '가나다 '.repeat(200) }));
  const flood = dossier({ steps: [...steps, ...many], items: many.map((s) => mine(s.off, s.full)), since: 500, board, now: { state: 'done' }, room: 6000 }).text;
  const [skeleton, flow] = flood.split('# 새 흐름');
  for (let i = 0; i < 60; i++) assert.equal(skeleton.includes('W' + i + '번 ') + flow.includes('W' + i + '번 '), 1, 'W' + i);
  assert.match(flow, /오래된 줄 \d+개는 줄임/);
  assert(flood.length < 20000, String(flood.length));
});

test('a line that quotes how a key begins leaves the lines after it', () => {
  const at = began;
  const items = [
    { id: '10:0', at, kind: 'tool', name: 'Grep', family: 'read', state: 'ok', target: '-----BEGIN PRIVATE KEY-----', result: '0개' },
    { id: '20:0', at, kind: 'me', text: '-----BEGIN PRIVATE KEY----- 가 남았는지 봐줘. 배포는 하지 말고' },
    { id: '30:0', at, kind: 'say', text: '-----BEGIN RSA PRIVATE KEY-----\n' + ('Qw3rTy7Zx9'.repeat(6) + '\n').repeat(4) + 'ab12==\n-----END RSA PRIVATE KEY----- 를 지웠습니다' },
    { id: '40:0', at, kind: 'me', text: '발행도 하지 마' },
    { id: '50:0', at, kind: 'tool', name: 'Grep', family: 'read', state: 'ok', target: '-----END PRIVATE KEY-----', result: '0개' },
    // A command that was cut for the screen in the middle of a password.
    { id: '60:0', at, kind: 'tool', name: 'Bash', family: 'shell', state: 'ok', target: 'psql postgres://svc:Hq8Zk2Lm9Xw4…', result: '1줄' },
    { id: '70:0', at, kind: 'tool', name: 'WebFetch', family: 'web', state: 'failed', target: 'example.com/a/very/long/path…', result: 'https://docs.example.org/x/y…' },
  ];
  const { text } = dossier({ steps: [], items, now: { state: 'done' } });
  assert(text.includes('배포는 하지 말고') && text.includes('를 지웠습니다') && text.includes('발행도 하지 마'));
  assert(!/Qw3rTy7Zx9|ab12|Hq8Z/.test(text) && text.includes('도구 Bash psql …') && text.includes('도구 WebFetch example.com… [실패] => docs.example.org…'));
});

test('what looks like a secret is hidden however it is written, and other words stay', () => {
  const { veil } = require('../src/sessions/veil.cjs');
  const body = Array.from({ length: 4 }, (_, i) => 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSj' + i);
  const pem = (rows, mark = '') => ['-----BEGIN RSA PRIVATE KEY-----', ...rows, '-----END RSA PRIVATE KEY-----'].map((l) => mark + l).join('\n');
  const hidden = {
    'a key taken out in a diff': [pem(body, '-'), 'MIIE'],
    'a key with a comment': [pem(['Comment: rsa-key-20261227', ...body]), 'MIIE'],
    'a key with a password': [pem(['Proc-Type: 4,ENCRYPTED', 'DEK-Info: AES-128-CBC,0A1B', '', ...body, 'ab12==']), /MIIE|ab12/],
    'a key without its end': ['-----BEGIN PRIVATE KEY-----\n' + body.map((l) => '-' + l).join('\n') + '\n-ab12==', /MIIE|ab12/],
    'a key with a comment and without its end': ['-----BEGIN PRIVATE KEY----- Comment: rsa-key ' + body.join(' '), 'MIIE'],
    'a key in a comment without its end': ['// -----BEGIN PRIVATE KEY-----\n' + body.map((l) => '// ' + l).join('\n') + '\n * ' + body[0], 'MIIE'],
    'a password with a star': ['password: P@s*w0rd!2026x', /P@s|2026/],
    'a password with a star further on': ['password: hunter*2secretVALUE', /hunter|VALUE/],
    'a password with a backtick': ['password=ab`cdEF1234zz', /cdEF/],
    'a password in bold': ['**password**: **Hq8Zk2Lm9**', 'Hq8Z'],
    'a name with key': ['client_secret_key = Hq8Zk2Lm9Xw4', 'Hq8Z'],
    'a sentence': ['비밀번호는 Hq8Zk2Lm9Xw4 입니다', 'Hq8Z'],
    'a header': ['Authorization: Bearer Hq8Zk2Lm9Xw4Pv7', 'Hq8Z'],
    'a token after a dash': ['x-eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc', 'eyJhb'],
  };
  for (const [name, [text, secret]] of Object.entries(hidden)) for (const got of [veil(text), ends(text, 700), ends('가나 '.repeat(400) + text, 700)]) assert(!(secret instanceof RegExp ? secret.test(got) : got.includes(secret)), name + ': ' + got.slice(-200));
  for (const text of ['암호 aes256-gcm 으로 바꿔줘', '비밀번호 login.ts 확인', '토큰 수를 세어줘', '-----BEGIN PRIVATE KEY----- 가 남았는지 봐줘. 배포는 하지 말고', 'sk-1 과 sk-2', 'password 칸을 넓혀줘']) assert.equal(veil(text), text);
});

test('no text makes the reading of all sessions wait', () => {
  // One thread reads them all, and each text of a record goes through this.
  const units = [' ', '\n', 'Bearer ', 'eyJ-', '[a](/', '[a](http://', 'http://a:', 'password ', '/a', '-----BEGIN PRIVATE KEY-----', 'MIIEabcdefghijkl\n', '비밀번호 a1'];
  units.push('-----BEGIN PRIVATE KEY----- MIIEabcdefghijkl ab' + ' '.repeat(200000) + '.');
  for (const unit of units) {
    const began = performance.now();
    ends('끝 ' + unit.repeat(Math.ceil(200000 / unit.length)) + ' 끝', 700);
    assert(performance.now() - began < 1500, JSON.stringify(unit));
  }
});

test('rules and answers go last when a session has too many of them', () => {
  const kinds = [(i) => ({ kind: 'me', via: 'typed', full: '앞으로 규칙 ' + i + ' ' + '가나 '.repeat(30) }), (i) => ({ kind: 'ask', full: '질문 ' + i + '? -> 답 ' + '가나 '.repeat(30) }), (i) => ({ kind: 'me', via: 'typed', full: '그밖 ' + i + ' ' + '가나 '.repeat(30) }), () => ({ kind: 'stop' })];
  const steps = Array.from({ length: 800 }, (_, i) => ({ off: i * 10, at: began, text: 'x', ...kinds[i % 4](i) }));
  const { text } = dossier({ steps, items: [], now: { state: 'done' } });
  const count = (word) => text.split(word).length - 1;
  // The first and the last twelve stay in any case.
  assert(count('사람: 그밖 ') <= 6 && count('사람이 고른 답: ') > 150, [count('사람: 그밖 '), count('사람이 고른 답: ')].join());
  const [, words, marks] = text.match(/사람의 말과 답 (\d+)개, 멈춤과 압축 표시 (\d+)개/).map(Number);
  assert.equal(words + count('사람: ') + count('사람이 고른 답: '), 600);
  assert.equal(marks + count('사람이 멈춤'), 200);
});
