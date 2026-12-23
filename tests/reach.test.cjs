'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { execFileSync } = require('node:child_process');
const { setTimeout: sleep } = require('node:timers/promises');
const { entry, shows } = require('../src/desk/ui/prompt.js');
const { outside } = require('../src/desk/outside.cjs');
const { stands, fresh } = require('../src/desk/stands.cjs');
const { submit } = require('../src/desk/typing.cjs');
const { Reach } = require('../src/desk/reach.cjs');
const { Desk } = require('../src/desk/desk.cjs');

const edge = '─'.repeat(60);
const signs = new Intl.Segmenter('ko', { granularity: 'grapheme' });
const foot = ['  [상태 줄]', '  ⏵⏵ auto mode on'];

// A session in a terminal of its own, as it looks from outside: no colours, one
// mark for an emoji, and a suggestion that reads like written words. `meddle`
// runs right before each look or key, so anything can happen in between.
function window_({ line = '', cursor, ghost = '', status = 'idle', lag = 0, prompt = null, raw = true, meddle, ...o } = {}) {
  const w = { line, at: cursor ?? line.length, ghost, log: [], entered: [], answered: [], status, prompt, promptedAt: 1, raw, sid: 'a', n: 0, swallow: 0 };
  const row = () => ({ pid: 7, born: '1', sid: w.sid, status: w.status, watched: true, promptedAt: w.promptedAt });
  w.type = (data) => {
    if (w.prompt) return w.answered.push(data);
    if (data === '\r') {
      if (w.swallow-- > 0 || !w.line) return;
      w.entered.push(w.line);
      w.line = '';
      w.at = 0;
      w.promptedAt++;
      w.status = 'busy';
    } else if (data === '\x7f') {
      w.line = w.line.slice(0, Math.max(0, w.at - 1)) + w.line.slice(w.at);
      w.at = Math.max(0, w.at - 1);
    } else {
      const text = data.replace(/\x1b\[20[01]~/g, '');
      w.line = w.line.slice(0, w.at) + text + w.line.slice(w.at);
      w.at += text.length;
    }
  };
  let drawn;
  const draw = () => {
    if (w.prompt) return { raw: w.raw, x: 2, y: 3, lines: w.prompt === 'menu' ? ['  Resume session', '  ❯ 어제 하던 일', '    그제 하던 일'] : ['대화', edge, '  Ask · 색', ' ❯ 1. 빨강', '   2. 파랑'] };
    const text = Array.from(signs.segment(w.line || w.ghost), ({ segment: c }) => (/^[\ud800-\udbff]/.test(c) ? '\ufffd' : c)).join('');
    const rows = text.replace(/\t/g, '    ').split('\n').map((l, i) => (i ? '  ' : '❯ ') + l);
    const before = w.line.slice(0, w.at).split('\n');
    const above = rows.length > 6 ? ['─── ↑ ' + (rows.length - 6) + ' more ' + edge, ...rows.slice(-6)] : [edge, ...rows];
    const lines = ['대화', ...above, edge, ...foot];
    return { raw: w.raw, x: 2 + before.at(-1).length, y: lines.length - 4 - (rows.length - before.length), lines };
  };
  // The screen trails the keys.
  const frame = () => (lag ? drawn || draw() : draw());
  const put = (data) => {
    w.log.push(data);
    if (data === '\r') w.pressed = performance.now();
    if (data === '\x7f') w.erased = performance.now();
    w.person(data);
  };
  // What a person types shows as late as what the desk types.
  w.person = (data) => {
    w.type(data);
    if (lag) setTimeout(() => (drawn = draw()), lag);
  };
  const turn = (what) => {
    w.n++;
    meddle?.(w, what);
    if (w.fail) {
      const error = Object.assign(new Error('실패'), { code: w.fail });
      w.fail = '';
      throw error;
    }
  };
  if (lag) drawn = draw();
  w.reach = {
    look: async () => (turn('look'), frame()),
    // As in the helper: read, compare and type in one go.
    step: async (_, want, data) => {
      turn(data);
      const f = frame();
      if (!stands(f, want)) return { done: false, frame: f };
      if (!data) return { done: true };
      put(data);
      if (w.after) w.after(data);
      if (w.fail) turn('sent');
      return { done: true };
    },
  };
  w.say = (text, more = {}) => submit(text, { sid: 'a', row: () => (w.gone ? null : row()), look: async () => (w.gone ? null : row()), arrived: more.arrived || (() => ''), ...outside(w.reach, () => (w.gone ? null : row()), { patience: 200, still: 30, lost: 120, ...o }) }, { confirm: 500, again: 150, ...more });
  return w;
}
const enters = (w) => w.log.filter((k) => k === '\r').length;

test('words go into the window as they are, once', async () => {
  const long = Array.from({ length: 40 }, (_, i) => i + 1 + '번째 줄 가나다').join('\n');
  for (const lag of [0, 40])
    for (const text of ['진행해', '첫 줄 😀\n둘째 줄\n\n넷째', '/compact', '이름\t\t비고 \t끝', long]) {
      const w = window_({ lag });
      assert.deepEqual(await w.say(text), { sent: true });
      assert.deepEqual([w.entered, enters(w)], [[text], 1]);
    }
});

test('a suggestion is not in the way, written words are never touched', async () => {
  for (const ghost of ['Try "fix lint errors"', '진행해']) {
    const s = window_({ ghost });
    assert.deepEqual(await s.say('진행해'), { sent: true });
    assert.deepEqual(s.entered, ['진행해']);
  }
  for (const [line, cursor] of [['쓰던 글', undefined], ['쓰던 글', 0], ['  들여 쓴 글', 0], ['쓰던 글', 2], ['한 줄\n두 줄', 0]])
    for (const lag of [0, 40]) {
      const w = window_({ line, cursor, lag });
      const r = await w.say('진행해');
      assert.equal(r.sent, false);
      assert.match(r.reason, /쓰다 만 글/);
      assert.deepEqual([w.line, w.entered, enters(w)], [line, [], 0]);
    }
});

test('the very same words left there only need an Enter, and only the very same', async () => {
  const w = window_({ line: '이미 친 말' });
  assert.deepEqual(await w.say('이미 친 말'), { sent: true });
  assert.deepEqual(w.log, ['\r']);
  // A command that goes on behind the cursor is not the same command.
  const more = window_({});
  more.reach.look = more.reach.step = async () => ({ done: false, raw: true, x: 9, y: 1, lines: [edge, '! echo hi && rm -rf build', edge, ...foot] });
  assert.match((await more.say('!echo hi')).reason, /쓰다 만 글/);
  // An end in common, one space more, or a scrolled text whose start is hidden.
  const end = Array.from({ length: 9 }, (_, i) => '같은 끝 ' + i).join('\n');
  for (const [line, text] of [['rm -rf / tmp/x', 'rm -rf /tmp/x'], ['보내면 안 되는 앞\n' + end, '전혀 다른 앞\n' + end], [end, end], ['앞\n────────────────────────\n❯ 진행해', '진행해']]) {
    const other = window_({ line });
    assert.equal((await other.say(text)).sent, false, line);
    assert.deepEqual([other.line, other.log], [line, []]);
  }
});

test('no key of ours goes into a prompt, a menu or another program', async () => {
  for (const o of [{ prompt: true }, { prompt: 'menu' }, { raw: false }, { status: 'waiting', prompt: true }]) {
    const w = window_(o);
    const r = await w.say('진행해');
    assert.equal(r.sent, false);
    assert(r.reason);
    assert.deepEqual(w.log, []);
  }
  // It opens right before any one of our keys, wherever that is.
  const runs = [];
  for (const prompt of [true, 'menu'])
    for (const ghost of ['', '제안하는 글'])
      for (let at = 1; at < 24; at++)
        runs.push(
          (async () => {
            const w = window_({ ghost, meddle: (x) => x.n === at && (x.prompt = prompt) });
            const r = await w.say('1번 진행해. ' + '긴 지시 문장입니다. '.repeat(10), { confirm: 400 });
            assert.deepEqual(w.answered, [], at + ' ' + JSON.stringify(w.answered));
            // Only words that may have gone in are held back.
            if (!r.sent && w.entered.length) assert(r.entered && !r.open);
          })()
        );
  await Promise.all(runs);
});

test('someone typing there at any moment neither loses a letter nor sends one', async () => {
  const text = Array.from({ length: 14 }, (_, i) => '지시 ' + i).join('\n');
  const runs = [];
  for (const words of ['이 말은 섞이면 안 됩니다', text])
    for (const o of [{}, { ghost: '제안하는 글' }, { line: '쓰던 글', cursor: 0 }])
      for (let at = 1; at < 22; at++)
        runs.push(
          (async () => {
            let typed = false;
            const w = window_({ ...o, meddle: (x) => x.n === at && !x.entered.length && ((typed = true), x.person('가')) });
            const r = await w.say(words, { confirm: 1500 });
            const all = w.entered.join('') + w.line;
            if (typed) assert.equal(all.split('가').length - 1, 1, 'letter kept at ' + at + ': ' + JSON.stringify(all));
            assert(w.entered.every((e) => e === words), 'sent mixed at ' + at + ': ' + JSON.stringify(w.entered));
            assert.equal(r.sent, w.entered.length === 1);
          })()
        );
  await Promise.all(runs);
});

test('on a screen that trails the keys only the last moment before Enter is left', async () => {
  const lag = 40;
  const text = Array.from({ length: 12 }, (_, i) => '지시 ' + i).join('\n');
  const runs = [];
  for (const words of ['진행해', text])
    for (const ghost of ['', '제안하는 글'])
      for (let at = 0; at < 420; at += 14)
        runs.push(
          (async () => {
            const w = window_({ lag, ghost, still: 100 });
            let when = 0;
            setTimeout(() => w.entered.length || ((when = performance.now()), w.person('가')), at);
            const r = await w.say(words, { confirm: 1500 });
            const mixed = w.entered.some((e) => e !== words);
            // Whoever types later than that types into an Enter already on its way.
            if (mixed) assert(w.pressed - when < lag + 25, 'mixed ' + Math.round(w.pressed - when) + 'ms after the letter: ' + JSON.stringify(w.entered));
            // The same for the space that is taken back. Then nothing is sent.
            const lost = when && !(w.entered.join('') + w.line).includes('가');
            if (lost) assert(w.erased - when < lag + 25 && !r.sent && /빈칸/.test(r.reason), 'letter lost at ' + at + ' ' + Math.round(w.erased - when) + ' ' + r.reason);
            if (!mixed) assert.equal(r.sent, w.entered.length === 1);
          })()
        );
  await Promise.all(runs);
});

test('a space left behind is always said, a wrapped or moved line gets it back', async () => {
  for (const code of ['none', 'gone', 'busy']) {
    const w = window_({ line: '쓰던 글', cursor: 0, meddle: (x) => x.log.length === 1 && !x.failed && ((x.failed = true), (x.fail = code)) });
    const r = await w.say('진행해');
    assert.equal(r.sent, false);
    if (w.line !== '쓰던 글') assert.match(r.reason, /빈칸이 하나 남아/);
  }
  // More is printed above and the line moves down while the space stands there.
  const m = window_({ line: '쓰던 글', cursor: 0 });
  const look = m.reach.look;
  m.reach.look = async () => {
    const f = await look();
    return m.log.length ? { ...f, y: f.y + 1, lines: ['새 출력', ...f.lines] } : f;
  };
  const step = m.reach.step;
  m.reach.step = async (row, want, data) => step(row, want, data);
  const r = await m.say('진행해');
  assert.match(r.reason, /쓰다 만 글/);
  assert.equal(m.line, '쓰던 글');
});

test('an instant without the list of sessions is waited out', async () => {
  const w = window_({ meddle: (x) => x.n === 4 && ((x.gone = true), setTimeout(() => (x.gone = false), 60)) });
  assert.deepEqual(await w.say('긴 지시 문장입니다. '.repeat(20)), { sent: true });
  const lost = window_({ meddle: (x) => x.n === 4 && (x.gone = true) });
  const r = await lost.say('긴 지시 문장입니다. '.repeat(20));
  assert.deepEqual([r.sent, r.typed, lost.entered], [false, true, []]);
});

test('the conversation changed: words for the old one do not go to the new one', async () => {
  const long = '앞 대화에 하는 말. '.repeat(20);
  for (const ghost of ['', '제안하는 글'])
    for (let at = 1; at < 12; at++) {
      let had = -1;
      const w = window_({ ghost, meddle: (x) => x.n === at && ((x.sid = 'f'), (had = x.log.length)) });
      const r = await w.say(long, { confirm: 120 });
      if (had < 0) continue;
      // Only the key that was already on its way, and the space that is taken back.
      const later = w.log.slice(had).filter((k) => k !== ' ' && k !== '\x7f');
      assert(later.length <= 1, 'typed on after ' + at + ': ' + later.length);
      if (!w.log.includes('\r')) assert.deepEqual([r.sent, w.entered], [false, []]);
    }
});

test('once Enter may have gone in, it is never called unsent', async () => {
  // The answer to Enter is lost on the way back.
  const w = window_();
  w.after = (data) => data === '\r' && (w.fail = 'fault');
  w.promptedAt = NaN;
  const r = await w.say('배포 진행해');
  assert.deepEqual([r.sent, r.typed, r.entered > 0, enters(w)], [false, true, true, 1]);
  assert.match(r.reason, /아직 확인하지 못했습니다/);
});

test('a session that swallows an Enter gets another, words are typed once', async () => {
  const w = window_();
  w.swallow = 1;
  assert.deepEqual(await w.say('진행해', { confirm: 1500 }), { sent: true });
  assert.deepEqual([w.entered, w.log], [['진행해'], ['진행해', '\r', '\r']]);
});

test('half-typed words are never kept quiet', async () => {
  for (const code of ['busy', 'gone', 'fault']) {
    const w = window_({ meddle: (x, what) => what !== 'look' && x.log.length === 2 && !x.failed && ((x.failed = true), (x.fail = code)) });
    const r = await w.say('긴 지시 문장입니다. '.repeat(12));
    assert.deepEqual([r.sent, r.typed, enters(w)], [false, true, 0]);
    assert.match(r.reason, /남아 있습니다/);
  }
});

test('the input line is compared letter by letter', () => {
  const box = (...l) => entry([edge, ...l, edge, ...foot]);
  const yes = (l, text) => assert(shows(box(...l), text), text);
  const no = (l, text) => assert(!shows(box(...l), text), text);
  yes(['❯ 가 \ufffd 나'], '가 👩‍💻 나');
  yes(['❯ 가나다', '  라마'], '가나다\n라마');
  // A row can break at a space or inside a long word.
  yes(['❯ 앞말', '  뒷말'], '앞말 뒷말');
  // A long word breaks only where the row is full.
  yes(['❯ ' + '가'.repeat(28), '  나'], '가'.repeat(28) + '나');
  no(['❯ rm -rf /tmp', '  /x'], 'rm -rf /tmp/x');
  yes(['❯ 이름      비고  끝'], '이름\t\t비고 \t끝');
  yes(['❯ a    b'], 'a\tb');
  yes(['❯'], '');
  yes(['! echo hi'], '!echo hi');
  // An earlier command shows faintly behind what was typed. The cursor tells.
  const shell = box('! echo 셸에서 온 말');
  assert(shows(shell, '!echo 셸', { x: 9, y: 1 }));
  // Unless the desk typed it just now, all of the line would run.
  assert(!shows(shell, '!echo 셸'));
  assert(!shows(shell, '!echo 셸', { x: 11, y: 1 }));
  assert(!shows(shell, '!echo 셸에서', { x: 9, y: 1 }));
  assert(!shows(box('❯ 가나 다라'), '가나', { x: 6, y: 1 }));
  no(['❯ 앞글 가나다'], '가나다');
  no(['❯ 가나다 뒷글'], '가나다');
  no(['❯ 가 나다'], '가나다');
  no(['❯'], '가나다');
  no(['! echo hi'], 'echo hi');
  no(['❯ echo hi'], '!echo hi');
  no(['❯ 가나다'], '');
  const long = Array.from({ length: 30 }, (_, i) => '줄 번호 ' + i).join('\n');
  const end = entry(['─── ↑ 25 more ' + edge, ...long.split('\n').slice(-5).map((l) => '  ' + l), edge, ...foot]);
  assert.equal(end.more, 25);
  assert(shows(end, long));
  assert(!shows(end, long + ' 더'));
  assert(!shows(end, long.split('\n').slice(-5).join('\n')));
  assert.equal(entry(['대화', edge, '  Ask', ' ❯ 1. 빨강']), null);
  assert.equal(entry(null), null);
});

const sid = (n) => n.repeat(8) + '-0000-4000-8000-000000000000';
const row = (n, more = {}) => ({ pid: n.charCodeAt(0), born: '13400000000000000' + n.charCodeAt(0), sid: sid(n), job: '', kind: 'terminal', watched: true, cwd: 'D:\\' + n, name: n, named: false, status: 'idle', statusAt: 1, waitingFor: '', promptedAt: 0, startedAt: n.charCodeAt(0), ...more });
function desk({ saved, reach = {} } = {}) {
  const d = { shown: [], rows: [], sent: [] };
  d.reach = reach && { look: async () => ({ lines: [] }), step: async () => ({ done: false, frame: { lines: [] } }), keys: async (r, data) => d.sent.push([r.pid, data]), dispose() {}, ...reach };
  d.desk = new Desk({
    service: async (call) => (call === 'live' ? d.rows : call === 'list' ? d.rows.map((r) => ({ sid: r.sid, start: r.cwd, name: r.name })) : undefined),
    host: {},
    store: { read: () => d.saved || saved || null, write: (v) => (d.saved = JSON.parse(JSON.stringify(v))) },
    emit: (m) => d.shown.push(m),
    reach: d.reach,
    grace: 60,
  });
  d.live = (...rows) => ((d.rows = rows), d.desk.hear({ type: 'live', rows }));
  d.names = () => d.desk.tabs.map((t) => t.sid[0]).join('');
  return d;
}

test('sessions running in terminals are there from the start, at the last one spoken to', () => {
  const d = desk();
  d.live(row('b', { promptedAt: 5 }), row('a'), row('c', { kind: 'background', job: 'cccccccc' }), row('d', { cwd: require('node:os').tmpdir() + '\\x' }));
  assert.equal(d.names(), 'ab');
  assert.equal(d.desk.tab(d.desk.front).sid, sid('b'));
  assert.equal(d.desk.hands(d.desk.tabs[0]), 'reach');
  // One that starts later joins without taking the front.
  d.live(row('a'), row('b'), row('e'));
  assert.equal(d.names(), 'abe');
  assert.equal(d.desk.tab(d.desk.front).sid, sid('b'));
});

test('a closed tab stays closed while that session runs, an unopened one leaves with it', async () => {
  const d = desk();
  d.live(row('a'), row('b', { promptedAt: 5 }), row('c'));
  await d.desk.close(d.desk.tabs[0].key);
  d.live(row('a'), row('b'), row('c'));
  assert.equal(d.names(), 'bc');
  // Also after the app was closed.
  const again = desk({ saved: d.saved });
  again.live(row('a'), row('b'), row('c'));
  assert.equal(again.names(), 'bc');
  // Opened by hand it is back.
  await again.desk.open(sid('a'));
  assert.equal(again.names(), 'bca');
  // Its process ended: the ones the person used stay to be carried on. A file
  // being replaced hides one for a moment, and that is not an end.
  const key = again.desk.tabs[1].key;
  again.live(row('b'));
  assert.equal(again.names(), 'bca');
  again.live(row('b'), row('c'));
  await sleep(150);
  assert.deepEqual([again.names(), again.desk.tabs[1].key], ['bca', key]);
  again.live(row('b'));
  await sleep(150);
  assert.equal(again.names(), 'ba');
  assert.equal(again.desk.hands(again.desk.tabs[1]), 'closed');
  // A new process on a conversation that was closed here is a new start.
  d.live(row('b'), row('a', { born: '134999999999999999' }));
  await sleep(150);
  assert.equal(d.names(), 'ba');
  // Unknown is not empty, and what is closed then stays closed too.
  d.desk.hear({ type: 'live', rows: null });
  assert.equal(d.names(), 'ba');
  await d.desk.close(d.desk.tabs[1].key);
  d.live(row('b'), row('a', { born: '134999999999999999' }));
  assert.equal(d.names(), 'b');
  // A session that vanishes for a moment does not bring a closed tab back.
  d.live(row('b'));
  d.live(row('b'), row('a', { born: '134999999999999999' }));
  assert.equal(d.names(), 'b');
});

test('a tab that lost its terminal to another tab does not follow it later', () => {
  const d = desk();
  const win = { born: '134000000000000001' };
  d.live(row('a', win), row('b', { born: '134000000000000002' }));
  // The first window goes to b, which has a tab, comes back to a and clears.
  d.live(row('b', win));
  d.live(row('a', win), row('b', { born: '134000000000000003' }));
  d.live(row('f', win), row('b', { born: '134000000000000003' }));
  assert.deepEqual(d.names(), 'fb');
});

test('one conversation in two terminals keeps its tab at its own', async () => {
  const d = desk({ reach: { look: async () => ({ cols: 80, rows: 1, x: 0, y: 0, painted: ['x'] }) } });
  const mine = row('a', { pid: 500 });
  d.live(mine);
  const run = d.desk.mirror(d.desk.front, true);
  d.live(row('a', { pid: 100, born: '134999999999999999' }), mine);
  await sleep(120);
  d.desk.type(d.desk.front, 'x');
  assert.deepEqual([d.names(), d.sent], ['a', [[500, 'x']]]);
  d.desk.mirror(d.desk.front, false);
  await run;
});

test('opening a hidden session twice at once makes one tab', async () => {
  const d = desk();
  d.live(row('a'), row('b'));
  await d.desk.close(d.desk.tabs[1].key);
  await Promise.all([d.desk.open(sid('b')), d.desk.open(sid('b')), (async () => d.live(row('a'), row('b')))()]);
  assert.equal(d.names(), 'ab');
});

test('words that may have gone in are not sent again', async () => {
  let sent = 0;
  let text = '';
  const lines = () => [edge, '❯ ' + text, edge, ...foot];
  const reach = {
    look: async () => ({ raw: true, x: 2 + text.length, y: 1, lines: lines() }),
    step: async (_, want, data) => {
      const frame = await reach.look();
      if (!stands(frame, want)) return { done: false, frame };
      if (data !== '\r') return ((text += data), { done: true });
      sent++;
      text = '';
      throw Object.assign(new Error('닿지 못했습니다'), { code: 'fault' });
    },
  };
  const d = desk({ reach });
  d.live(row('a'));
  d.desk.confirm = 100;
  const first = await d.desk.say(d.desk.front, '배포 진행해');
  assert.deepEqual([first.sent, sent], [false, 1]);
  const again = await d.desk.say(d.desk.front, '배포 진행해');
  assert.deepEqual([again.sent, sent], [false, 1]);
  assert.match(again.reason, /같은 말을 방금 보냈고/);
  // The record shows it a moment later.
  d.desk.hear({ type: 'state', sid: sid('a'), now: { state: 'work', open: [] }, meta: { lastSaid: { at: Date.now(), text: '배포 진행해' } } });
  assert(d.shown.some((m) => m.type === 'arrived'));
});

test('a tab follows its terminal to another conversation', () => {
  const d = desk();
  d.live(row('a'));
  const { key } = d.desk.tabs[0];
  d.live(row('a', { sid: sid('f') }));
  assert.deepEqual(d.desk.tabs.map((t) => [t.key, t.sid]), [[key, sid('f')]]);
});

test('a terminal out of reach is read only and says so', async () => {
  const d = desk({ reach: { look: async () => Promise.reject(Object.assign(new Error('관리자 권한'), { code: 'denied' })) } });
  d.live(row('a'));
  const r = await d.desk.say(d.desk.front, '진행해');
  assert.deepEqual(r, { sent: false, reason: '관리자 권한' });
  assert.equal(d.desk.hands(d.desk.tabs[0]), 'elsewhere');
  assert.equal(desk({ reach: null }).desk.reach, null);
});

test('a terminal is mirrored only while it is looked at, and only when it changed', async () => {
  let n = 0;
  let text = '하나';
  const d = desk({ reach: { look: async () => (n++, { cols: 80, rows: 1, x: 2, y: 0, painted: [text] }) } });
  d.live(row('a'));
  const run = d.desk.mirror(d.desk.front, true);
  await sleep(300);
  text = '둘';
  await sleep(200);
  d.desk.type(d.desk.front, '\x1b[B');
  d.desk.mirror(d.desk.front, false);
  await run;
  const frames = d.shown.filter((m) => m.type === 'mirror');
  assert.deepEqual(frames.map((f) => /하나/.test(f.data)), [true, false]);
  const seen = n;
  await sleep(200);
  assert.equal(n, seen);
  // Turned off in the middle of a look: that look is not shown any more.
  let answer;
  d.reach.look = () => new Promise((done) => (answer = () => done({ cols: 80, rows: 1, x: 0, y: 0, painted: ['늦은 그림'] })));
  const late = d.desk.mirror(d.desk.front, true);
  await sleep(20);
  d.desk.mirror(d.desk.front, false);
  answer();
  await late;
  assert(!d.shown.some((m) => /늦은 그림/.test(m.data || '')));
  // Asked for twice, it is read once at a time.
  let reads = 0;
  d.reach.look = async () => (reads++, { cols: 80, rows: 1, x: 0, y: 0, painted: ['x'] });
  const both = [d.desk.mirror(d.desk.front, true), d.desk.mirror(d.desk.front, true)];
  await sleep(300);
  assert(reads <= 6, 'reads ' + reads);
  d.desk.mirror(d.desk.front, false);
  await Promise.all(both);
  // Out of sight, no key goes there.
  d.desk.type(d.desk.front, '\r');
  assert.match(d.shown.at(-1).why, /들어가지 않았습니다/);
  assert.deepEqual(d.sent, [[97, '\x1b[B']]);
});

test('keys reach a mirrored terminal only while the picture is alive', async () => {
  let fail = null;
  const d = desk({ reach: { look: async () => (fail ? Promise.reject(fail) : { cols: 80, rows: 1, x: 2, y: 0, painted: ['권한 창'] }) } });
  d.live(row('a'));
  const { front } = d.desk;
  d.desk.type(front, '1');
  const run = d.desk.mirror(front, true);
  await sleep(120);
  d.desk.type(front, '2');
  // The window cannot be read: the old picture is marked and takes no key.
  fail = Object.assign(new Error('x'), { code: 'fault' });
  await sleep(200);
  d.desk.type(front, '3');
  assert.equal(d.shown.filter((m) => m.type === 'mirror').at(-1).stale, true);
  fail = null;
  await sleep(600);
  assert.match(d.shown.filter((m) => m.type === 'mirror').at(-1).data, /권한 창/);
  // The list of running sessions is unknown for a moment, unseen by the screen.
  d.desk.live = null;
  await sleep(200);
  d.desk.type(front, '4');
  assert.equal(d.shown.filter((m) => m.type === 'tabs').at(-1).tabs[0].hands, 'unknown');
  d.live(row('a'));
  await sleep(600);
  d.desk.type(front, '5');
  assert.deepEqual(d.sent.map((x) => x[1]), ['2', '5']);
  d.desk.mirror(front, false);
  await run;
});

test('a tab the person used does not leave with its session', async () => {
  const d = desk();
  d.live(row('a', { promptedAt: 9 }), row('b'), row('c'));
  // The one in front was never clicked, but words may already stand in its box.
  await d.desk.select(d.desk.tabs[1].key);
  d.desk.rename(d.desk.tabs[2].key, '이름을 붙임');
  d.live();
  await sleep(150);
  assert.equal(d.names(), 'abc');
});

test('a helper that dies is replaced, and keys are never repeated', async () => {
  const born = [];
  const start = () => {
    const c = Object.assign(new EventEmitter(), { got: [], send: (m) => c.got.push(m), kill: () => c.emit('exit'), disconnect() {} });
    born.push(c);
    return c;
  };
  const r = new Reach({ start, patience: 80 });
  const one = r.keys({ pid: 1, born: '1' }, 'a');
  born[0].emit('exit');
  await assert.rejects(one, { code: 'fault' });
  const two = r.look({ pid: 1, born: '1' });
  assert.deepEqual([born.length, born[1].got.map((m) => m.call)], [2, ['look']]);
  born[1].emit('message', { id: born[1].got[0].id, error: 'gone' });
  await assert.rejects(two, { code: 'gone' });
  // One that hangs must not hold the rest.
  born[1].emit('message', { ready: true });
  await assert.rejects(r.look({ pid: 1, born: '1' }), { code: 'fault' });
  await assert.rejects(r.look({ pid: 1, born: '' }), { code: 'gone' });
});

test('a real console is read and typed into from outside', { skip: process.platform !== 'win32' }, async (t) => {
  const pty = require('node-pty');
  const kid = "process.stdin.setRawMode(true);process.stdout.write('가나 READY');process.stdin.on('data',(d)=>String(d)==='q'?process.exit():process.stdout.write('<'+JSON.stringify(String(d))+'>'))";
  const p = pty.spawn(process.execPath, ['-e', kid], { cols: 90, rows: 20, useConpty: true });
  const r = new Reach();
  const ended = new Promise((done) => p.onExit(done));
  t.after(async () => {
    r.dispose();
    p.write('q');
    await Promise.race([ended, sleep(2000)]);
    p.kill();
  });
  let out = '';
  p.onData((d) => (out += d));
  while (!out.includes('READY')) await sleep(30);
  const at = execFileSync('powershell', ['-NoProfile', '-Command', '(Get-Process -Id ' + p.pid + ').StartTime.ToFileTimeUtc()'], { encoding: 'utf8' }).trim();
  const one = { pid: p.pid, born: at };
  const v = await r.look(one, true);
  assert.deepEqual([v.cols, v.rows, v.raw, v.lines[0], v.x], [90, 20, true, '가나 READY', 10]);
  assert.equal(v.painted.length, 20);
  await r.keys(one, '값😀\x1b[A\r');
  for (let i = 0; i < 100 && !out.includes('\\r'); i++) await sleep(30);
  assert(out.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').includes(JSON.stringify('값😀\x1b[A\r')), out.slice(-200));
  // The number alone is not enough: it can belong to another program by now.
  await assert.rejects(r.keys({ ...one, born: at.slice(0, -1) + ((+at.at(-1) + 1) % 10) }, 'x'), { code: 'gone' });
});

test('what a session in a terminal asks is told from its window, and only while it stands there', async () => {
  const shapes = require('./fixtures/prompts.json');
  let lines = shapes['outside three first'];
  let looks = 0;
  const d = desk({ reach: { look: async () => (looks++, lines instanceof Error ? Promise.reject(lines) : { lines }) } });
  const told = () => d.shown.findLast((m) => m.type === 'tabs').queue.map((q) => [q.sid[0], q.text]);
  const asks = () => d.shown.findLast((m) => m.type === 'asks')?.all || {};
  const waits = (n, more) => row(n, { status: 'waiting', waitingFor: 'input needed', statusAt: 70, ...more });
  d.live(row('a', { promptedAt: 5 }), waits('b'));
  await d.desk.peek();
  assert.match(told()[0][1], /^어느 방식으로 저장할까요/);
  assert.deepEqual([asks()[sid('b')][0].seen, asks()[sid('b')][0].steps.of], [true, 3]);
  // The next question of the same prompt. Then a window that cannot be read
  // for a moment changes nothing.
  lines = shapes['outside three many'];
  await d.desk.peek();
  assert.equal(told()[0][1], '어디에 적용할까요?');
  const shown = d.shown.length;
  lines = Object.assign(new Error('x'), { code: 'none' });
  await d.desk.peek();
  lines = ['half drawn'];
  await d.desk.peek();
  assert.equal(d.shown.length, shown);
  // A copy left by the session itself says more.
  d.desk.hear({ type: 'asks', all: { [sid('b')]: [{ id: 'x', sid: sid('b'), at: 80, kind: 'question', questions: [{ question: '사본의 물음', options: [] }] }] } });
  assert.equal(told()[0][1], '사본의 물음');
  d.desk.hear({ type: 'asks', all: {} });
  // Answered: it is gone, and nobody who works is looked at.
  d.live(row('a'), row('b', { status: 'busy', statusAt: 90 }));
  await d.desk.peek();
  assert.deepEqual([told(), asks()], [[], {}]);
  const before = looks;
  await d.desk.peek();
  assert.equal(looks, before);
  // Another prompt in the same window begins without the old words.
  lines = ['half drawn'];
  d.live(row('a'), waits('b', { statusAt: 99 }));
  await d.desk.peek();
  assert.equal(told()[0][1], '');
  assert.deepEqual(d.sent, []);
});

// --- what is said when something came in between -----------------------------
const once = (test, act) => {
  let done = false;
  return (w) => {
    if (!done && test(w)) {
      done = true;
      act(w);
    }
  };
};

test('words the person sent themselves are not called left behind', async () => {
  // All of them stand there and the person is faster with Enter.
  const all = window_({ meddle: once((w) => w.line === '배포 진행해', (w) => w.person('\r')) });
  const r = await all.say('배포 진행해');
  assert.deepEqual([r.sent, r.typed, !!r.entered, all.entered], [false, true, true, ['배포 진행해']]);
  assert.match(r.reason, /이미 들어갔을 수 있으니/);
  // Seen in the record by then: they went in.
  const seen = window_({ meddle: once((w) => w.line === '배포 진행해', (w) => w.person('\r')) });
  assert.equal((await seen.say('배포 진행해', { arrived: () => (seen.entered.length ? 'said' : '') })).sent, true);
  // Something added to them: they do stand there.
  const more = window_({ meddle: once((w) => w.line === '배포 진행해', (w) => w.person(' 아니다')) });
  const m = await more.say('배포 진행해');
  assert.deepEqual([m.sent, m.open, more.entered], [false, true, []]);
  assert.match(m.reason, /터미널에 남아 있습니다/);
  // A prompt took the place.
  const prompt = window_({ meddle: once((w) => w.line === '배포 진행해', (w) => (w.prompt = 'ask')) });
  const p = await prompt.say('배포 진행해');
  assert.deepEqual([p.sent, p.open, prompt.answered], [false, true, []]);
  assert.match(p.reason, /그 창에 들어갔을 수 있으니/);
});

test('nothing typed is nothing left, also when the helper breaks', async () => {
  const early = window_({ meddle: once(() => true, (w) => (w.fail = 'fault')) });
  const r = await early.say('배포 진행해');
  assert.deepEqual([r.sent, r.typed, early.log], [false, undefined, []]);
  // A key was on its way: it may have arrived.
  const late = window_({ meddle: once((w) => w.n > 1, (w) => (w.fail = 'fault')) });
  assert.equal((await late.say('배포 진행해')).typed, true);
});

test('other words are never taken for ours: another emoji, a shell line, a line begun', async () => {
  for (const [line, words] of [['배포 👎', '배포 👍'], ['배포 👍', '배포 👍']]) {
    const w = window_({ line });
    const r = await w.say(words);
    assert.deepEqual([r.sent, w.entered, w.line], [false, [], line]);
  }
  const added = window_({ meddle: once((w) => w.line === '배포 👍', (w) => w.person('🛑')) });
  assert.equal((await added.say('배포 👍')).sent, false);
  assert.deepEqual(added.entered, []);
  const two = window_();
  assert.equal((await two.say('좋아 😀😀 👩‍💻 진행')).sent, true);
  const begun = window_({ line: '\n' });
  assert.deepEqual([(await begun.say('/compact')).sent, begun.entered], [false, []]);
  // `!` alone: whatever follows would run as a command.
  assert(!stands({ raw: true, x: 2, y: 1, lines: [edge, '!', edge, ...foot] }, { rows: '', mark: '❯', x: 2, dy: 0 }));
});

test('a sign that something moved is not a sign that the words went in', async () => {
  // Enter is lost and the counter moves for another reason.
  const w = window_({ swallow: 9 });
  w.swallow = 9;
  w.after = (data) => data === '\r' && w.promptedAt++;
  const r = await w.say('배포 진행해');
  assert.deepEqual([r.sent, r.open, w.line, w.entered], [false, true, '배포 진행해', []]);
  assert.match(r.reason, /아직 Enter 를 받지 않았습니다/);
  const c = window_();
  c.swallow = 9;
  c.after = (data) => data === '\r' && (c.status = 'busy');
  assert.equal((await c.say('/compact')).sent, false);
  // Leaving is seen when the session stays away, not when the list blinks.
  const e = window_();
  e.swallow = 9;
  e.after = (data) => data === '\r' && ((e.gone = true), setTimeout(() => (e.gone = false), 80));
  assert.equal((await e.say('/exit')).sent, false);
});

test('on a slow screen only a letter it could not show yet slips in', async () => {
  // The person types one letter some time before our Enter would come.
  const runs = Array.from({ length: 24 }, async (_, i) => {
    let at = 0;
    const w = window_({ lag: 200, patience: 4000 });
    const wait = setInterval(() => {
      if (w.line !== '배포 진행해' || at) return;
      at = performance.now() + 1e9;
      setTimeout(() => ((at = performance.now()), w.person('x')), i * 30);
    }, 2);
    await w.say('배포 진행해', { confirm: 900 });
    clearInterval(wait);
    return w.entered[0]?.includes('x') ? w.pressed - at : 0;
  });
  // Only a letter the screen could not show yet can still slip in.
  const worst = Math.max(...(await Promise.all(runs)));
  assert(worst < 260, 'mixed ' + Math.round(worst) + 'ms after the letter');
});

test('the same words are held back until it is known, whatever was said between', async () => {
  const d = desk({ reach: {} });
  d.live(row('a'));
  const key = d.desk.front;
  const tab = d.desk.tab(key);
  const said = [];
  d.desk.host = {};
  // Each one is typed, and nobody sees it arrive.
  const w = window_();
  Object.assign(d.reach, { look: w.reach.look, step: w.reach.step });
  d.desk.confirm = 250;
  for (const text of ['배포 진행해', '상태 알려줘', '배포 진행해']) {
    said.push((await d.desk.say(key, text, sid('a'))).reason);
    w.status = 'idle';
  }
  assert.deepEqual(w.entered, ['배포 진행해', '상태 알려줘']);
  assert.match(said[2], /같은 말을 방금/);
  // A restart remembers that, but not the words.
  assert(!JSON.stringify(d.saved).includes('배포'));
  const again = desk({ saved: d.saved, reach: { look: w.reach.look, step: w.reach.step } });
  again.live(row('a'));
  assert.match((await again.desk.say(again.desk.front, '배포  진행해')).reason, /같은 말을 방금/);
  // After a minute the person decides, and is asked once.
  for (const l of tab.late) l.since -= 61000;
  assert.match((await d.desk.say(key, '배포 진행해')).reason, /한 번 더 보내세요/);
  await d.desk.say(key, '배포 진행해');
  assert.deepEqual(w.entered.length, 3);
  // The tab went on to another conversation.
  assert.match((await d.desk.say(key, '새 말', sid('b'))).reason, /다른 대화로 바뀌었습니다/);
  assert.equal(w.entered.length, 3);
});

test('a key is for the window on screen, as it is now', async () => {
  const d = desk({ reach: { look: async () => ({ cols: 80, rows: 1, x: 2, y: 0, painted: ['x'] }) } });
  const faults = () => d.shown.filter((m) => m.type === 'fault').map((m) => m.why);
  d.live(row('a'));
  const key = d.desk.front;
  void d.desk.mirror(key, true);
  await sleep(30);
  d.desk.type(key, '1');
  assert.equal(d.sent.length, 1);
  // That window closed. The same conversation is open in another one.
  d.live({ ...row('a'), pid: 500, born: '999' });
  d.desk.type(key, '2');
  assert.equal(d.sent.length, 1);
  assert.match(faults()[0], /들어가지 않았습니다/);
  // Not known who runs: said, not swallowed.
  d.desk.hear({ type: 'live', rows: null });
  d.desk.type(key, '3');
  assert.equal(faults().length, 2);
  d.live({ ...row('a'), pid: 500, born: '999' });
  await sleep(600);
  d.reach.keys = async () => Promise.reject(Object.assign(new Error('닿지 못함'), { code: 'fault' }));
  d.desk.type(key, '4');
  await sleep(5);
  assert.match(faults()[2], /들어갔는지 모릅니다/);
  await d.desk.mirror(key, false);
});

test('a helper that starts slowly is waited for, and nobody waits for one that is gone', async () => {
  let forks = 0;
  const child = new EventEmitter();
  const asked = [];
  Object.assign(child, { send: (m) => asked.push(m), kill: () => child.emit('exit'), disconnect() {} });
  const reach = new Reach({ start: () => (forks++, child), patience: 60, birth: 5000 });
  const first = reach.look(row('a'));
  await sleep(150);
  child.emit('message', { ready: true });
  child.emit('message', { id: asked[0].id, value: 'ok' });
  assert.deepEqual([await first, forks], ['ok', 1]);
  // Keys say until when they are worth anything.
  void reach.keys(row('a'), 'x').catch(() => {});
  assert(asked[1].until > Date.now() && asked[1].until < Date.now() + 2000);
  const open = reach.look(row('a'));
  reach.dispose();
  await assert.rejects(open, { code: 'fault' });
});

test('words still on the line are watched for, and pressing again enters them once', async () => {
  const w = window_({ swallow: 9 });
  w.swallow = 9;
  const d = desk({ reach: { look: w.reach.look, step: w.reach.step } });
  d.live(row('a'));
  d.desk.confirm = 250;
  const key = d.desk.front;
  const r = await d.desk.say(key, '배포 진행해', sid('a'));
  assert.deepEqual([r.sent, r.open, w.line], [false, true, '배포 진행해']);
  // Sent again: not typed a second time.
  w.swallow = 0;
  const typed = w.log.filter((k) => k !== '\r').length;
  await d.desk.say(key, '배포 진행해', sid('a'));
  assert.deepEqual([w.entered, w.log.filter((k) => k !== '\r').length], [['배포 진행해'], typed]);
  // Or the person presses Enter there: the desk notices.
  const said = (at) => d.desk.hear({ type: 'state', sid: sid('a'), now: { state: 'work' }, meta: { lastSaid: { at, text: '배포 진행해' } }, unread: 0 });
  said(Date.now() + 5);
  assert(d.shown.some((m) => m.type === 'arrived' && m.text === '배포 진행해'));
  assert.deepEqual(d.desk.tab(key).late, []);
});

test('words for one conversation do not hold back those for the next, nor for ever', async () => {
  const w = window_();
  const d = desk({ reach: { look: w.reach.look, step: w.reach.step } });
  d.live(row('a'));
  d.desk.confirm = 200;
  const key = d.desk.front;
  await d.desk.say(key, '진행해', sid('a'));
  w.status = 'idle';
  d.live({ ...row('a'), sid: sid('f') });
  await d.desk.say(key, '진행해', sid('f'));
  assert.equal(w.entered.length, 2);
  for (const l of d.desk.tab(key).late) l.since -= 86400001;
  d.desk.hear({ type: 'state', sid: sid('f'), now: { state: 'work' }, meta: { lastSaid: { at: Date.now(), text: '진행해' } }, unread: 0 });
  assert(!d.shown.some((m) => m.type === 'arrived'));
  assert.deepEqual(d.desk.tab(key).late, []);
});

test('a session that hangs gets its words late, not half of them', async () => {
  // Keys wait unread for a while. The window shows an empty line meanwhile.
  const w = window_({ patience: 6000 });
  let asleep = true;
  const waiting = [];
  const { look, step } = w.reach;
  w.reach.look = async () => ({ ...(await look()), held: asleep && waiting.length > 0 });
  w.reach.step = async (r, want, data) => {
    if (asleep && waiting.length) return { done: false, held: true, frame: await look() };
    if (!asleep || !data) return step(r, want, data);
    if (!(await step(r, want, '')).done) return { done: false, frame: await look() };
    waiting.push(data);
    return { done: true };
  };
  setTimeout(() => ((asleep = false), waiting.splice(0).forEach((k) => w.person(k))), 3600);
  assert.equal((await w.say('긴 지시 문장입니다. '.repeat(12))).sent, true);
  assert.deepEqual(w.entered, ['긴 지시 문장입니다. '.repeat(12).trim()]);
});

test('a line that became another one is not waited for', async () => {
  const w = window_({ patience: 12000, settle: 40, meddle: once((x) => x.line === '배포 진행해', (x) => ((x.line = '음 ' + x.line), (x.at += 2))) });
  const began = Date.now();
  const r = await w.say('배포 진행해');
  assert.deepEqual([r.sent, r.open, w.entered], [false, true, []]);
  assert(Date.now() - began < 3000);
});

test('an Enter that may have gone into a prompt is told as that', async () => {
  const w = window_({ swallow: 9 });
  w.swallow = 9;
  w.after = (data) => data === '\r' && (w.prompt = 'ask');
  const r = await w.say('배포 진행해');
  assert.deepEqual([r.sent, !!r.entered, !!r.open], [false, true, false]);
  assert.match(r.reason, /그 창에 들어갔을 수 있으니/);
  // Of a command only its own menu counts, not the prompt of a running turn.
  const c = window_({ status: 'busy' });
  c.swallow = 9;
  c.after = (data) => data === '\r' && ((c.prompt = 'ask'), (c.status = 'waiting'));
  assert.equal((await c.say('/compact')).sent, false);
});

test('one lost key takes those behind it along, until the person has looked', async () => {
  const late = {};
  const key = (at) => ({ at, until: at + 500 });
  // Typed at 0 ... 40, taken out of the line at 600.
  assert.deepEqual([0, 20, 40].map((at) => fresh(late, key(at), 600)), [false, false, false]);
  assert.equal(fresh(late, key(590), 600), false, 'pressed before anyone knew');
  assert.equal(fresh(late, key(700), 710), true);
  assert.equal(fresh({}, { at: 1 }, 9e9), true);

  const d = desk({ reach: { look: async () => ({ cols: 80, rows: 1, x: 2, y: 0, painted: ['x'] }) } });
  d.live(row('a'));
  const front = d.desk.front;
  void d.desk.mirror(front, true);
  await sleep(20);
  const { keys } = d.reach;
  d.reach.keys = async () => Promise.reject(Object.assign(new Error('늦음'), { code: 'late' }));
  d.desk.type(front, 'g');
  await sleep(5);
  d.reach.keys = keys;
  for (const k of ['i', 't', '\r']) d.desk.type(front, k);
  assert.deepEqual(d.sent, []);
  await sleep(950);
  d.desk.type(front, 'g');
  assert.equal(d.sent.length, 1);
  await d.desk.mirror(front, false);
});

test('a window that hangs is left alone for a while, and an old question goes away', async () => {
  const shapes = require('./fixtures/prompts.json');
  const looks = { a: 0, b: 0 };
  let lines = shapes['outside three first'];
  const d = desk({ reach: { look: async (r) => (looks[r.name]++, r.name === 'a' ? Promise.reject(Object.assign(new Error('x'), { code: 'fault' })) : { lines }) } });
  const waits = (n) => row(n, { status: 'waiting', statusAt: 70 });
  d.live(waits('a'), waits('b'));
  for (let i = 0; i < 6; i++) await d.desk.peek();
  assert.deepEqual(looks, { a: 1, b: 6 });
  // Nobody is looked at while words go in: one helper serves them all.
  d.desk.tabs[0].sending = true;
  await d.desk.peek();
  assert.equal(looks.b, 6);
  d.desk.tabs[0].sending = false;
  // The same window shows something not known here. After a few looks the
  // question from before is not the one being asked.
  lines = ['무언가 다른 창'];
  for (let i = 0; i < 5; i++) await d.desk.peek();
  assert.deepEqual(d.shown.findLast((m) => m.type === 'asks').all, {});
});

test('a card for a question in a terminal answers that window and no other', async () => {
  const shapes = require('./fixtures/prompts.json');
  // The first page. The number of a line chooses it and goes on.
  let lines = shapes['outside three first'];
  const typed = [];
  const step = async (r, want, data) => {
    if (!stands({ raw: true, x: 0, y: 0, lines }, want)) return { done: false, frame: { lines } };
    typed.push([r.pid, data]);
    if (data === '2') lines = shapes['outside three second'];
    return { done: true };
  };
  const d = desk({ reach: { look: async () => ({ lines }), step } });
  const waits = () => row('a', { status: 'waiting', waitingFor: 'input needed', statusAt: 70 });
  d.live(waits());
  await d.desk.peek();
  const key = d.desk.front;
  const asks = () => d.shown.findLast((m) => m.type === 'asks').all[sid('a')];
  const [ask] = asks();
  assert(ask.page);
  assert.match((await d.desk.reply(key, ask.id, { choices: [{ picked: ['없는 답'] }] })).reason, /선택지에 없습니다/);
  assert.deepEqual(typed, []);
  assert.deepEqual(await d.desk.reply(key, ask.id, { choices: [{ picked: ['저장을 합치기'] }] }), { done: true, spent: true });
  assert.deepEqual(typed, [[97, '2']]);
  // The next page is another card, and the old one is of no use any more.
  const [next] = asks();
  assert.notEqual(next.id, ask.id);
  assert.equal(next.questions[0].question, '어디에 적용할까요?');
  await assert.rejects(d.desk.reply(key, ask.id, { choices: [{ picked: ['저장을 합치기'] }] }), /이미 닫힌/);
  // The conversation is open in another window now: not that one.
  d.live({ ...waits(), pid: 500, born: '999' });
  await assert.rejects(d.desk.reply(key, next.id, { choices: [{ picked: ['서버'] }] }), /이미 닫힌/);
  assert.equal(typed.length, 1);
});

test('a card that got a key is over, also when nobody knows what came of it', async () => {
  const shapes = require('./fixtures/prompts.json');
  const lines = shapes['outside three first'];
  let steps = 0;
  const d = desk({ reach: { look: async () => ({ lines }), step: async () => (steps++, Promise.reject(Object.assign(new Error('닿지 못함'), { code: 'fault' }))) } });
  d.live(row('a', { status: 'waiting', statusAt: 70 }));
  await d.desk.peek();
  const asks = () => d.shown.findLast((m) => m.type === 'asks').all[sid('a')][0];
  const { id } = asks();
  const r = await d.desk.reply(d.desk.front, id, { choices: [{ picked: ['저장을 합치기'] }] });
  assert.deepEqual([r.done, r.spent, steps], [false, true, 1]);
  // The question is still told of, but no card can answer it a second time.
  await d.desk.peek();
  assert.deepEqual([asks().questions[0].options.length, asks().page], [2, undefined]);
  await assert.rejects(d.desk.reply(d.desk.front, id, { choices: [{ picked: ['저장을 합치기'] }] }), /이미 보냈습니다/);
  assert.equal(steps, 1);
  // The same conversation asks in two windows: the tab shows its own.
  const two = desk({ reach: { look: async (r) => ({ lines: shapes[r.pid === 97 ? 'outside three first' : 'outside one'] }) } });
  const other = { ...row('a', { status: 'waiting', statusAt: 70 }), pid: 5, born: '5' };
  two.live(row('a', { status: 'waiting', statusAt: 70 }));
  two.live(row('a', { status: 'waiting', statusAt: 70 }), other);
  await two.desk.peek();
  assert.match(two.shown.findLast((m) => m.type === 'asks').all[sid('a')][0].questions[0].question, /^어느 방식으로/);
});

test('the same question asked again is a new one', async () => {
  const shapes = require('./fixtures/prompts.json');
  const line = ['─'.repeat(60), '❯ ', '─'.repeat(60)];
  let lines = shapes['outside one'];
  let steps = 0;
  const d = desk({
    reach: {
      look: async () => ({ lines }),
      step: async (_, want, data) => {
        if (!stands({ raw: true, x: 0, y: 0, lines }, want)) return { done: false, frame: { lines } };
        if (data) {
          steps++;
          lines = line;
          d.rows = [row('a', { status: 'busy', statusAt: 80 })];
        }
        return { done: true };
      },
    },
  });
  const asked = async (statusAt) => {
    lines = shapes['outside one'];
    d.live(row('a', { status: 'waiting', statusAt }));
    await d.desk.peek();
    return d.shown.findLast((m) => m.type === 'asks').all[sid('a')][0];
  };
  const first = await asked(70);
  assert.deepEqual(await d.desk.reply(d.desk.front, first.id, { choices: [{ picked: ['점검 뒤에'] }] }), { done: true, spent: true });
  // Word for word the same, some time later.
  const second = await asked(90);
  assert(second.page);
  assert.notEqual(second.id, first.id);
  assert.deepEqual(await d.desk.reply(d.desk.front, second.id, { choices: [{ picked: ['점검 뒤에'] }] }), { done: true, spent: true });
  assert.equal(steps, 2);
  // While a card is answered the list can miss the session for a moment.
  const third = await asked(95);
  const { look } = d.reach;
  let hidden = 0;
  d.reach.look = async (r) => (hidden++ === 1 && ((d.rows = []), setTimeout(() => (d.rows = [row('a', { status: 'waiting', statusAt: 95 })]), 120)), look(r));
  const r = await d.desk.reply(d.desk.front, third.id, { choices: [{ picked: ['점검 뒤에'] }] });
  assert.deepEqual([r.done, steps], [true, 3]);
});
