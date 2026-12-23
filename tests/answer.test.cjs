'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { answer, decide, problem } = require('../src/desk/answer.cjs');
const { Asks } = require('../src/sessions/asks.cjs');

const Q = (question, labels, many = false) => ({ question, header: question.slice(0, 6), many, options: labels.map((label) => ({ label, about: label + ' 설명입니다.' })) });
const quick = { patience: 300, step: 5 };
const RULE = '─'.repeat(120);
const CUT = '╌'.repeat(120);
const pick = (...picked) => ({ picked });

// A session's terminal with prompts that stand in line. Drawn like Claude Code
// draws them: the conversation above repeats the same words, and the screen
// follows a key only after `lag`.
function session(prompts, { lag = 0, gap = 0, twist = {} } = {}) {
  const s = { keys: [], at: 0, done: [], status: 'waiting', since: 1, line: '' };
  const now = () => prompts[s.at];
  const draw = () => {
    const talk = prompts.flatMap((p) => (p.command ? ['● Bash(' + p.command + ')', '  ⎿  Waiting…'] : ['❯ ' + p.questions.map((q) => q.question + ' ' + q.options.map((o) => o.label).join(' ')).join(' '), '  1. Yes', '  2. No']));
    if (s.status !== 'waiting') return [...talk, RULE, '❯ ' + s.line, RULE, '  auto mode on'];
    return [...talk, RULE, ...(twist.draw?.(now()) || now().draw()), '', ' esc to cancel', RULE.slice(9) + ' 세션 이름 ─'];
  };
  let shown = draw();
  const show = () => (lag ? setTimeout(() => (shown = draw()), lag) : (shown = draw()));
  const next = (result) => {
    s.done.push(result);
    s.at++;
    s.status = 'busy';
    if (now()) {
      const open = () => ((s.status = 'waiting'), s.since++, show());
      if (gap) setTimeout(open, gap);
      else open();
    }
  };
  s.port = {
    write(key) {
      s.keys.push(key);
      if (s.status === 'waiting') now().key(key, next);
      else if (key === '\r') s.sent = s.line;
      twist.after?.(s, key);
      show();
    },
    lines: async () => (twist.before?.(s, 'lines'), shown),
    look: async () => (twist.before?.(s, 'look'), { status: s.status, watched: twist.watched, statusAt: twist.steady ? 1 : s.since }),
  };
  s.port.look = ((look) => async () => (await look(), { status: s.status, watched: twist.watched, statusAt: twist.steady ? 1 : s.since }))(s.port.look);
  s.redraw = () => (shown = draw());
  s.redraw();
  return s;
}
function permission(command, options = ['Yes', 'Yes, and don’t ask again for: p4 *', 'Yes, and switch to auto mode', 'No'], start = 0) {
  const p = { command, at: start, reason: null };
  const last = options.length - 1;
  p.draw = () => [' Bash command', ' 설명', CUT, ' ' + command, CUT, ' Do you want to proceed?', ...options.map((o, i) => (i === p.at ? ' ❯ ' : '   ') + (i + 1) + '. ' + (i === last && p.reason !== null ? 'No, ' + (p.reason || 'and tell Claude what to do differently') : o))];
  p.key = (key, next) => {
    if (key === '\x1b[B') p.at = Math.min(last, p.at + 1);
    else if (key === '\x1b[A') p.at = Math.max(0, p.at - 1);
    else if (key === '\t' && p.at === last) p.reason = '';
    else if (key === '\r') next(p.reason ? 'No: ' + p.reason : options[p.at]);
    else if (p.reason !== null) p.reason += key;
  };
  return p;
}
function dialog(questions) {
  const d = { questions, page: 0, at: 0, picked: questions.map(() => new Set()), own: questions.map(() => '') };
  const review = questions.length > 1;
  const given = (i) => d.own[i] || questions[i].options.map((o) => o.label).filter((l) => d.picked[i].has(l)).join(', ');
  const finish = (next) => next(questions.map((_, i) => given(i)));
  d.draw = () => {
    const q = questions[d.page];
    const tabs = review ? ' Ask  ' + questions.map((x) => x.header).join('  ') + '  Submit' : ' Ask · ' + questions[0].header;
    if (!q) return [tabs, '', ...questions.map((x, i) => '  ' + x.header + ':  ' + given(i)), '', ...['Submit answers', 'Cancel'].map((t, i) => (d.at === i ? '  ❯ ' : '    ') + (i + 1) + '. ' + t)];
    return [tabs, '', '  ' + q.question, ...[...q.options.map((o) => o.label), d.own[d.page] || 'Type something else'].flatMap((label, i) => [(d.at === i ? '  ❯ ' : '    ') + (i + 1) + '. ' + (q.many ? '[' + (d.picked[d.page].has(label) ? '✔' : ' ') + '] ' : '') + label, ...(q.options[i] ? ['       ' + (i + 2) + '. ' + q.options[i].about] : [])]), ...(q.many ? [(d.foot ? '  ❯ ' : '    ') + '   ' + (review ? 'Next' : 'Submit')] : [])];
  };
  d.key = (key, next) => {
    const q = questions[d.page];
    const size = q ? q.options.length + 1 : 2;
    const turn = () => (d.page < questions.length - (review ? 0 : 1) ? (d.page++, (d.at = 0)) : finish(next));
    // One question alone: the arrow goes to the line that gives the answer.
    if (!review && q.many && key === '\x1b[C') return void ((d.foot = true), (d.at = -1));
    if (d.foot) return void (key === '\r' && finish(next));
    if (key === '\x1b[B') d.at = Math.min(size - 1, d.at + 1);
    else if (key === '\x1b[A') d.at = Math.max(0, d.at - 1);
    else if (key === '\x1b[C') turn();
    else if (key !== '\r') d.own[d.page] += key;
    else if (!q) d.at === 0 ? finish(next) : next('cancelled');
    else if (q.many) d.picked[d.page][d.picked[d.page].has(q.options[d.at].label) ? 'delete' : 'add'](q.options[d.at].label);
    else {
      if (d.at < q.options.length) d.picked[d.page] = new Set([q.options[d.at].label]);
      turn();
    }
  };
  return d;
}
const ask = (command, more) => ({ kind: 'permission', id: command, at: 1, tool: 'Bash', target: '', file: '', body: command, ...more });
const ok = { done: true, spent: true };

test('answers reach the prompt exactly as chosen, also on a slow screen', async () => {
  for (const lag of [0, 30]) {
    const one = [Q('언제 할까요?', ['지금 (Recommended)', '나중', '하지 않는다'])];
    const s = session([dialog(one)], { lag });
    assert.deepEqual(await answer(one, [pick('하지 않는다')], s.port, quick), ok);
    assert.deepEqual([s.done, s.keys], [[['하지 않는다']], ['\x1b[B', '\x1b[B', '\r']]);

    const set = [Q('언제 할까요?', ['지금', '나중']), Q('어디에 적용할까요? 여러 개를 고를 수 있습니다', ['서버', '클라', '문서'], true), Q('이름은 무엇으로 할까요?', ['기본', '새로'])];
    const alone = [Q('어디에 적용할까요?', ['서버', '클라', '문서'], true)];
    const only = session([dialog(alone)], { lag });
    assert.deepEqual(await answer(alone, [pick('문서', '서버')], only.port, quick), ok);
    assert.deepEqual(only.done, [['서버, 문서']]);

    // Words written there that the card never showed are not given along.
    const begun = dialog(alone);
    begun.own[0] = 'Live 도';
    const b = session([begun], { lag });
    assert.equal((await answer(alone, [pick('서버')], b.port, quick)).done, false);
    assert.deepEqual(b.done, []);

    const many = session([dialog(set)], { lag });
    assert.deepEqual(await answer(set, [pick('나중'), pick('문서', '서버'), { own: '초록에 가까운 청록' }], many.port, quick), ok);
    assert.deepEqual(many.done, [['나중', '서버, 문서', '초록에 가까운 청록']]);
  }
});

test('the next question never takes the answer of the one before', async () => {
  // Alike in their first 48 letters, the same options, both in the talk above.
  const long = 'D:/ws/server/deploy/config/region/us-east-1/settings.json 을 ';
  const set = [Q(long + 'Dev 에 배포할까요?', ['예', '아니오']), Q(long + 'Live 에 배포할까요?', ['예', '아니오'])];
  for (const lag of [0, 30, 60]) {
    const s = session([dialog(set)], { lag });
    assert.deepEqual(await answer(set, [pick('아니오'), pick('아니오')], s.port, quick), ok);
    assert.deepEqual(s.done, [['아니오', '아니오']], 'lag ' + lag);
  }
});

test('nothing is confirmed when the screen does not show the choice', async () => {
  const q = [Q('배포할까요?', ['예, 지금 배포', '아니오'])];
  const draws = {
    'another question': () => ['  파일을 지울까요?', '', '  ❯ 1. 예, 지금 배포', '    2. 아니오', '    3. Type something else'],
    'another order': (d) => ['  배포할까요?', '', (d.at === 0 ? '  ❯' : '   ') + ' 1. 아니오', (d.at === 1 ? '  ❯' : '   ') + ' 2. 예, 지금 배포', '    3. Type something else'],
    'a cursor that does not move': () => ['  배포할까요?', '', '  ❯ 1. 예, 지금 배포', '    2. 아니오', '    3. Type something else'],
    'no options': () => ['  배포할까요?', 'loading'],
  };
  for (const [name, draw] of Object.entries(draws)) {
    const s = session([dialog(q)], { twist: { draw } });
    const r = await answer(q, [pick('아니오')], s.port, quick);
    assert.deepEqual([r.done, r.stopped, r.spent, s.keys.includes('\r')], [false, true, false, false], name);
  }
  // Left the session's screen, or answered elsewhere with a draft on the line.
  const away = session([dialog(q)], { twist: { watched: false } });
  await answer(q, [pick('아니오')], away.port, quick);
  const gone = session([dialog(q)], { twist: { before: (s) => ((s.status = 'idle'), (s.line = '쓰다 만 글'), s.redraw()) } });
  await answer(q, [pick('아니오')], gone.port, quick);
  assert.deepEqual([away.keys, gone.keys, gone.sent], [[], [], undefined]);
});

test('an incomplete or impossible answer never touches the prompt', () => {
  const q = [Q('하나?', ['가', '나']), Q('둘?', ['다', '라'], true)];
  assert.equal(problem(q, [pick('가'), pick('다', '라')]), '');
  for (const choices of [[], [pick('가')], [pick(), pick('다')], [pick('가', '나'), pick('다')], [pick('없음'), pick('다')], [pick('가'), pick()], [pick('가'), { own: 'x' }], [{ own: 'a\nb' }, pick('다')]])
    assert.notEqual(problem(q, choices), '', JSON.stringify(choices));
  assert.match(problem([q[0], q[0]], [pick('가'), pick('나')]), /같은 질문/);
});

test('a permission is given once or refused, never widened', async () => {
  for (const start of [0, 1, 2, 3])
    for (const lag of [0, 30]) {
      const yes = session([permission('p4 submit -c 24043', undefined, start)], { lag });
      assert.deepEqual(await decide(ask('p4 submit -c 24043'), { allow: true }, yes.port, quick), ok);
      const no = session([permission('p4 submit -c 24043', undefined, start)], { lag });
      assert.deepEqual(await decide(ask('p4 submit -c 24043'), { allow: false }, no.port, quick), ok);
      assert.deepEqual([yes.done, no.done], [['Yes'], ['No']]);
    }
  // No plain yes or no: the terminal answers.
  const wide = session([permission('x', ['Yes, and always allow', 'No'])]);
  assert.equal((await decide(ask('x'), { allow: true }, wide.port, quick)).done, false);
  assert.deepEqual(wide.keys, []);
});

test('a reason goes in with the refusal', async () => {
  for (const reason of ['실행하지 말고 문서부터 고쳐 주세요', '!중요: /clear 하지 말고 멈추세요', '긴 까닭입니다 '.repeat(12).trim()]) {
    const s = session([permission('make')], { lag: 5 });
    assert.deepEqual(await decide(ask('make'), { allow: false, reason: ' ' + reason.replace(' ', '\n') }, s.port, quick), ok);
    assert.deepEqual(s.done, ['No: ' + reason]);
  }
  // A version without that field stops before anything is decided.
  const old = permission('make');
  const { key } = old;
  old.key = (k, next) => k !== '\t' && key(k, next);
  const s = session([old]);
  const r = await decide(ask('make'), { allow: false, reason: '까닭' }, s.port, quick);
  assert.deepEqual([r.done, r.spent, s.done], [false, false, []]);
});

test('a card never approves the prompt that came after its own', async () => {
  // Every pair looks alike somewhere: start, end, first line or up to a space.
  const pairs = [['git log -3', 'p4 submit -c 24043'], ['p4 submit -c 2404', 'p4 submit -c 24043'], ['run_deploy.py --region us-east-1 --count 1 --target Dev', 'run_deploy.py --region us-east-1 --count 1 --target Live'], ['\u200b', 'rm -rf build'], ['', 'rm -rf build']];
  for (const [a, b] of pairs)
    for (const opts of [{}, { gap: 40 }, { lag: 30 }, { twist: { steady: true } }]) {
      const s = session([permission(a || ' '), permission(b)], opts);
      if (bareless(a)) {
        s.at = 1;
        s.redraw();
      } else {
        const first = await decide(ask(a), { allow: true }, s.port, quick);
        assert.deepEqual([first, s.done], [ok, ['Yes']], a);
        await new Promise((r) => setTimeout(r, 80));
      }
      const had = s.done.length;
      const again = await decide(ask(a), { allow: true }, s.port, quick);
      assert.deepEqual([again.done, s.done.length], [false, had], a + ' -> ' + b);
    }
  // Alike to the letter, but opened later than the one on the card.
  const twin = session([permission('make')]);
  twin.since = 2;
  assert.equal((await decide(ask('make'), { allow: true }, twin.port, { ...quick, since: 1 })).done, false);
  assert.deepEqual(twin.keys, []);
  // The other prompt takes its place at any one of the moments it is looked at.
  for (const steady of [false, true])
    for (let when = 1; when <= 6; when++) {
      let n = 0;
      const before = (x) => ++n === when && x.at === 0 && ((x.at = 1), x.since++, x.redraw());
      const s = session([permission('git log -3'), permission('p4 submit -c 24043')], { twist: { before, steady } });
      await decide(ask('git log -3'), { allow: true }, s.port, { ...quick, since: 1 });
      // Two would mean that both, or the wrong one, were answered.
      assert(s.at < 2, 'moment ' + when);
    }
});
const bareless = (t) => !t.replace(/[\s\u200b]/g, '');

test('an answer that did not arrive whole is not confirmed', async () => {
  const set = [Q('하나?', ['가', '나']), Q('둘?', ['다', '라'])];
  // The last page repeats something else than was chosen.
  const page = session([dialog(set)], { twist: { draw: (d) => d.draw().map((l) => (d.page === 2 ? l.replace(':  라', ':  다') : l)) } });
  const r = await answer(set, [pick('가'), pick('라')], page.port, quick);
  assert.deepEqual([r.done, r.spent, page.done], [false, false, []]);
  // Letters were lost on the way into the field.
  const own = [Q('이름은?', ['기본', '새로'])];
  const d = dialog(own);
  const { key } = d;
  d.key = (k, next) => key(k.replace('은', ''), next);
  const s = session([d]);
  assert.equal((await answer(own, [{ own: '짙은 청록' }], s.port, quick)).done, false);
  assert.deepEqual(s.done, []);
});

test('an Enter that was pressed spends the card even when nothing confirms it', async () => {
  // The same command again reads the same, and the state does not move.
  const s = session([permission('make'), permission('make')], { twist: { steady: true } });
  const r = await decide(ask('make'), { allow: true }, s.port, { patience: 60, step: 5 });
  assert.deepEqual([r.done, r.spent, s.done], [false, true, ['Yes']]);
});

test('an open prompt is known word for word and forgotten when it closes', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-asks-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sid = randomUUID();
  const put = (name, o) => fs.writeFileSync(path.join(dir, name), typeof o === 'string' ? o : JSON.stringify({ session_id: sid, ...o }));
  put('1.json', { tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: '언제?', header: '때', multiSelect: false, options: [{ label: '지금', description: '바로' }] }] } });
  put('2.json', { tool_name: 'Bash', tool_input: { command: 'p4 submit -c 1\n# 둘째 줄', description: '서밋', dangerouslyDisableSandbox: true, run_in_background: false, timeout: 9000 }, agent_id: 'a', agent_type: 'Explore' });
  put('3.json', { tool_name: 'Edit', tool_input: { file_path: 'D:\\ws\\Main.cpp', old_string: 'a', new_string: 'b', replace_all: true } });
  put('4.json', '{half');
  put('5.json', { session_id: '../../x', tool_name: 'Bash' });
  const asks = new Asks(dir);
  const waiting = [{ sid, status: 'waiting' }];
  asks.sweep(waiting);
  const [q, bash, edit, ...rest] = (asks.all()[sid] || []);
  assert.deepEqual([q.kind, q.questions[0].options[0].about, rest.length], ['question', '바로', 0]);
  assert.deepEqual([bash.body, bash.target, bash.by, bash.rest], ['p4 submit -c 1\n# 둘째 줄', '서밋', 'Explore', [['dangerouslyDisableSandbox', 'true'], ['timeout', '9000']]]);
  assert.deepEqual([edit.edit, edit.file, edit.rest], [{ before: 'a', after: 'b' }, 'D:\\ws\\Main.cpp', [['replace_all', 'true']]]);
  // Seen while it is still empty, then half written, then whole.
  for (const text of ['', '{"session_id":']) {
    put('6.json', text);
    asks.sweep(waiting);
    assert.equal((asks.all()[sid] || []).length, 3);
  }
  put('6.json', { tool_name: 'mcp__ops__run', tool_input: { host: 'live-db-01', command: 'restart' } });
  asks.sweep(waiting);
  assert.match((asks.all()[sid] || []).at(-1).body, /live-db-01[\s\S]*restart/);
  fs.unlinkSync(path.join(dir, '6.json'));
  asks.sweep(waiting);
  // Two in line: a moment of work between them keeps the one still to come.
  const t0 = Date.now() + 60000;
  const busy = [{ sid, status: 'busy' }];
  asks.sweep(waiting, t0);
  asks.sweep(busy, t0 + 500);
  asks.sweep(busy, t0 + 2000);
  asks.sweep(waiting, t0 + 3500);
  asks.sweep(busy, t0 + 60000);
  asks.sweep(null, t0 + 900000);
  assert.equal(asks.all()[sid].length, 3);
  // It stays without a prompt, so the copies go.
  asks.sweep(busy, t0 + 62600);
  assert.deepEqual(asks.all(), {});
  assert(!fs.readdirSync(dir).some((n) => /^[123]/.test(n)));
});
