'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { submit, pieces, hold, follow } = require('../src/desk/typing.cjs');
const { Host, cleanEnv, sharedLine } = require('../src/desk/host.cjs');
const { Desk, mark } = require('../src/desk/desk.cjs');
const { Service } = require('../src/sessions/service.cjs');

function terminal({ status = 'idle', accept = true, opens } = {}) {
  const t = { log: [], out: '', state: { status, promptedAt: 1 }, words: '' };
  t.port = {
    write(data) {
      t.log.push(data);
      if (data === '\r') {
        if (accept) t.state = { ...t.state, promptedAt: 2, status: 'busy' };
        return;
      }
      t.words += data;
      // The way a terminal repaints: colours, moves and a wrapped line.
      t.out += '\x1b[2K\x1b[38;5;12m' + data.replace(/(.{7})/gu, '$1\x1b[1C\r\n') + '\x1b[0m';
      if (opens && t.words.length >= opens) t.state = { status: 'waiting', waitingFor: 'permission prompt', promptedAt: 1 };
    },
    mark: () => t.out.length,
    since: (m) => t.out.slice(m),
    row: () => t.state,
    look: async () => (t.late ? (t.state = t.late) : t.state),
    draft: () => !!t.draft,
    arrived: () => t.arrived || '',
  };
  return t;
}
const quick = { echo: 1500, confirm: 400 };

test('words are typed in small pieces, exactly, with one Enter at the end', async () => {
  const text = '첫 줄입니다 👩‍💻\n둘째 줄\n' + '긴 지시 문장입니다. '.repeat(40);
  const t = terminal();
  assert.deepEqual(await submit(text, t.port, quick), { sent: true });
  assert.equal(t.words, text.trim());
  assert(t.log.length > 8 && t.log.every((d) => d.length <= 50));
  assert.equal(t.log.filter((d) => d.includes('\r')).length, 1);
  assert.equal(t.log.at(-1), '\r');
  // A tab would take a suggestion, control characters would act as keys.
  assert.deepEqual(pieces('a\tb'), ['a', '\x1b[200~\t\x1b[201~', 'b']);
  for (const sign of ['👍🏽', '👩‍💻', '🇰🇷']) for (let n = 40; n < 50; n++) assert(pieces('가'.repeat(n) + sign + '나').some((p) => p.includes(sign)), n + sign);
  const c = terminal();
  await submit('가\x03나\x1b[A다\r\n라', c.port, quick);
  assert.equal(c.words, '가나[A다\n라');
});

test('nothing is typed into a prompt, an unknown state or a half-written line', async () => {
  for (const state of [{ status: 'waiting', promptedAt: 1 }, { status: '', promptedAt: 1 }, null]) {
    const t = terminal();
    t.state = state;
    const r = await submit('진행해', t.port, quick);
    assert.equal(r.sent, false);
    assert(r.reason);
    assert.deepEqual(t.log, []);
  }
  const t = terminal();
  t.draft = true;
  assert.match((await submit('진행해', t.port, quick)).reason, /쓰다 만 글/);
  assert.match(hold({ status: 'idle', watched: false }, false), /벗어나/);
  assert.deepEqual(t.log, []);
  assert.equal(hold({ status: 'busy' }, false), '');
});

test('a prompt that opens while typing never receives Enter, and Enter is never repeated', async () => {
  const t = terminal({ opens: 60 });
  const r = await submit('가'.repeat(200), t.port, quick);
  assert.deepEqual([r.sent, r.typed], [false, true]);
  assert(!t.log.includes('\r'));

  // Opened in the last moment: only a fresh look can tell.
  const sudden = terminal();
  sudden.late = { status: 'waiting', waitingFor: 'permission prompt', promptedAt: 1 };
  assert.equal((await submit('짧은 말', sudden.port, quick)).sent, false);
  assert(!sudden.log.includes('\r'));

  const silent = terminal({ accept: false });
  const lost = await submit('답이 없는 세션', silent.port, quick);
  assert.deepEqual([lost.sent, lost.typed], [false, true]);
  assert.equal(silent.log.filter((d) => d === '\r').length, 1);
});

test('words sent during a turn are confirmed by the record', async () => {
  const t = terminal({ status: 'busy', accept: false });
  setTimeout(() => (t.arrived = 'queued'), 250);
  assert.deepEqual(await submit('끼워 넣는 말', t.port, { ...quick, confirm: 3000 }), { sent: true, waiting: true });
});

test('typing stops the moment the session is no longer safe to type into', async () => {
  const words = '가나다라 '.repeat(300);
  const prompt = { status: 'waiting', waitingFor: 'permission prompt', promptedAt: 1 };
  for (const [change, why] of [
    [prompt, /터미널에서 먼저 답하세요/],
    [{ status: 'idle', promptedAt: 1, watched: false }, /벗어나/],
    [{ status: 'idle', promptedAt: 1, sid: 'other' }, /대화가 바뀌었습니다/],
    [{ status: '', promptedAt: 1 }, /준비되지/],
  ]) {
    const t = terminal();
    const { write } = t.port;
    let n = 0;
    t.port.write = (d) => (write(d), ++n === 5 && (t.state = change));
    const r = await submit(words, t.port, quick);
    assert.deepEqual([r.sent, r.typed, n], [false, true, 5]);
    assert.match(r.reason, why);
    assert(!t.log.includes('\r'));
  }
  // Words that never showed up are not followed by Enter.
  const blank = terminal();
  blank.port.write = (d) => blank.log.push(d);
  assert.match((await submit('보이지 않는 글', blank.port, { echo: 300, confirm: 300 })).reason, /나타나지 않아/);
  assert(!blank.log.includes('\r'));
});

test('an Enter that a waking session swallowed is pressed again, and only then', async () => {
  const words = '이어서 진행해 주세요';
  const enters = (t) => t.log.filter((x) => x === '\r').length;
  const fast = { ...quick, confirm: 900, again: 60 };
  // Swallowed once, the words still stand there.
  let t = terminal();
  const { write } = t.port;
  let n = 0;
  t.port.write = (d) => (d === '\r' && n++ === 0 ? t.log.push(d) : write(d));
  t.port.holds = async (w) => w === words && n < 2;
  assert.deepEqual([(await submit(words, t.port, fast)).sent, enters(t)], [true, 2]);
  // Not when the line is gone, a prompt has opened or the words were taken.
  for (const change of [(p) => (p.holds = async () => false), (p, x) => (x.state = { status: 'waiting', waitingFor: 'permission prompt', promptedAt: 1 })]) {
    t = terminal({ accept: false });
    t.port.holds = async () => true;
    const put = t.port.write;
    t.port.write = (d) => (put(d), d === '\r' && change(t.port, t));
    const r = await submit(words, t.port, fast);
    assert.deepEqual([r.sent, enters(t)], [false, 1]);
  }
  // A session at work can be late to show the prompt it has opened.
  t = terminal({ accept: false, status: 'busy' });
  t.port.holds = async () => true;
  assert.deepEqual([(await submit(words, t.port, fast)).sent, enters(t)], [false, 1]);
  // The screen shows a prompt that the state does not know of yet.
  t = terminal();
  t.port.free = async () => false;
  assert.deepEqual([(await submit(words, t.port, fast)).sent, enters(t)], [false, 0]);
  // Never for ever.
  t = terminal({ accept: false });
  t.port.holds = async () => true;
  assert.deepEqual([(await submit(words, t.port, fast)).sent, enters(t)], [false, 3]);
  // Sent again by the person: the same words are not typed a second time.
  t = terminal();
  t.port.draft = () => true;
  t.port.holds = async (w) => w === words && !t.log.includes('\r');
  assert.equal((await submit(words, t.port, fast)).sent, true);
  assert.deepEqual(t.log, ['\r']);
  assert.match((await submit('다른 말', t.port, fast)).reason, /쓰다 만 글/);
});

test('a prompt that takes the Enter is not a delivery', async () => {
  const t = terminal({ accept: false });
  const { write } = t.port;
  t.port.write = (d) => (write(d), d === '\r' && (t.state = { status: 'waiting', waitingFor: 'permission prompt', promptedAt: 1 }));
  const r = await submit('보통의 말', t.port, quick);
  assert.deepEqual([r.sent, r.typed], [false, true]);
  // A closing backslash would have made Enter a new line.
  const path = terminal();
  await submit('D:\\폴더\\', path.port, quick);
  assert.equal(path.words, 'D:\\폴더\\ ');
});

test('an unsent line in the terminal is followed from the keys', () => {
  const line = (...keys) => keys.reduce((l, k) => follow(l, k, false), '');
  assert.equal(line('가', '나', '\x7f', '\x7f'), '');
  assert.equal(line('가나', '\r'), '');
  assert.equal(line('가나', '\x15'), '');
  assert.equal(line('가나', '\x03'), '');
  assert.equal(line('가나', '\x1b\x1b'), '');
  // Esc once clears nothing. A recalled, pasted or moved-in line is not empty.
  assert.notEqual(line('가나', '\x1b'), '');
  for (const keys of [['\x1b[A'], ['\x12'], ['\x1b[200~a\rb\x1b[201~'], ['가', '\x1b[D', '\x7f'], ['a\rb']]) assert.notEqual(line(...keys), '', JSON.stringify(keys));
  // Mouse, focus and answers to terminal questions are not writing.
  for (const key of ['\x1b[<35;10;3M', '\x1b[I', '\x1b[O', '\x1b[12;40R']) assert.equal(line(key), '');
  // In a prompt, choosing leaves the line behind it as it was.
  for (const key of ['\x1b[B', '\r', '\x1b']) assert.equal(follow('쓰던 글', key, true), '쓰던 글');
  assert.equal(follow('', '1', true), '1');
});

test('a command is confirmed by what it does, not by a turn', async () => {
  for (const [text, after] of [
    ['/clear', { status: 'idle', promptedAt: 1, sid: 'b' }],
    ['/compact', { status: 'busy', promptedAt: 1, sid: 'a' }],
    ['/model', { status: 'waiting', waitingFor: 'dialog open', promptedAt: 1, sid: 'a' }],
  ]) {
    const t = terminal({ accept: false });
    t.state = { ...t.state, sid: 'a' };
    const { write } = t.port;
    t.port.write = (d) => (write(d), d === '\r' && setTimeout(() => (t.state = after), 90));
    const r = await submit(text, t.port, { ...quick, confirm: 2000 });
    assert.deepEqual([r.sent, !!r.prompt], [true, text === '/model'], text);
  }
});

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-desk-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('sessions start detached, keep their id and edit the real folder', async (t) => {
  const dir = temp(t);
  const calls = [];
  const sid = randomUUID();
  const short = sid.slice(0, 8);
  let jobs = [];
  let reply = { code: 0, out: 'backgrounded · ' + short + ' (idle — send a prompt to start)\n  claude agents' };
  const run = async (args, cwd) => (calls.push({ args, cwd }), args[0] === 'agents' ? { code: 0, out: 'note\n' + JSON.stringify(jobs) } : reply);
  const host = new Host({ claude: 'claude.exe', dir, ptyFactory: (...a) => a, env: { PATH: 'x', CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'y', CLAUDE_CONFIG_DIR: 'z' }, run });
  assert.deepEqual(await host.start({ cwd: dir, resume: sid }), { id: short });
  assert.deepEqual(calls.at(-1).args, ['--bg', '--settings', host.settingsFor(dir), '--resume', sid]);
  assert.equal(JSON.parse(fs.readFileSync(host.settingsFor(dir), 'utf8')).worktree.bgIsolation, 'none');

  // One that ran in the background before is continued without options. Any
  // option would make Claude Code start a copy.
  jobs = [{ kind: 'background', id: '0a0b0c0d', sessionId: sid }];
  reply = { code: 0, out: 'backgrounded · 0a0b0c0d' };
  assert.deepEqual(await host.start({ cwd: dir, resume: sid }), { id: '0a0b0c0d' });
  assert.deepEqual(calls.at(-1).args, ['--bg', '--resume', sid]);
  // A copy made anyway is taken back, never shown as the conversation.
  reply = { code: 0, out: 'note: … started a copy as ffffffff\nbackgrounded · ffffffff' };
  await assert.rejects(host.start({ cwd: dir, resume: sid }), /사본/);
  assert.deepEqual(calls.slice(-2).map((c) => c.args), [['stop', 'ffffffff'], ['rm', 'ffffffff']]);
  // One that was there before is somebody's session.
  jobs.push({ kind: 'background', id: 'ffffffff', sessionId: randomUUID() });
  await assert.rejects(host.start({ cwd: dir, resume: sid }), /사본/);
  assert.equal(calls.at(-1).args[0], '--bg');
  // The person's own permission mode and account apply.
  assert(!calls.some((c) => c.args.some((a) => /permission|profile|model/.test(a))));
  assert.deepEqual(host.env, { PATH: 'x', CLAUDE_CONFIG_DIR: 'z' });
  assert.deepEqual(cleanEnv({ Claude_Code_X: 1, A: 2 }), { A: 2 });

  reply = { code: 1, out: 'Workspace not trusted. Run `claude` in …' };
  assert.deepEqual(await host.start({ cwd: dir }), { trust: true });
  reply = { code: 1, out: 'Background sessions are disabled by your organization\nmore' };
  await assert.rejects(host.start({ cwd: dir }), /disabled by your organization/);
  await assert.rejects(host.start({ cwd: 'relative' }), /폴더/);
  await assert.rejects(host.start({ cwd: dir, resume: '../x' }), /번호/);
  assert.throws(() => host.attach('--help', { cols: 80, rows: 24 }), /번호/);
});

const box = (text = '') => ['─'.repeat(60), '❯ ' + text, '─'.repeat(60)];
function desk({ rows = [], saved } = {}) {
  const d = { rows, said: [], shown: [], nudged: [], started: [], asked: [], counts: [] };
  d.pty = () => {
    const p = { pid: 1, out: [], write: (x) => (p.out.push(x), x === '\r' ? d.hear(d.rows.map((r) => ({ ...r, promptedAt: r.promptedAt + 1, status: 'busy' }))) : p.data?.('\x1b[0m' + x)), onData: (f) => (p.data = f), onExit: (f) => (p.exit = f), kill: () => p.exit?.(), resize: (...a) => (p.dims = a) };
    return p;
  };
  d.desk = new Desk({
    service: async (call, arg) => (d.asked.push([call, arg]), call === 'live' ? d.rows : call === 'list' ? d.list || [] : undefined),
    host: {
      start: async (o) => (d.started.push(o), d.trust ? { trust: true } : { id: (o.resume || 'eeeeeeee').slice(0, 8) }),
      attach: (id) => (d.attached = id, (d.last = d.pty())),
      trust: () => (d.last = d.pty()),
      stop: async (id) => (d.stopped = id),
    },
    store: { read: () => saved || null, write: (v) => (d.saved = v) },
    emit: (m) => d.shown.push(m),
    nudge: (v) => d.nudged.push(v.name),
    count: (what) => d.counts.push(what),
    focused: () => d.focus !== false,
    patience: 1500,
    // The input line with what was typed since the last Enter.
    screen: async () => (d.lines !== undefined ? d.lines : d.last ? box(d.last.out.slice(d.last.out.lastIndexOf('\r') + 1).join('')) : null),
  });
  d.hear = (rows) => ((d.rows = rows), d.desk.hear({ type: 'live', rows }));
  d.view = () => d.shown.findLast((m) => m.type === 'tabs').tabs;
  return d;
}
const running = (sid, more) => ({ watched: false, sid, job: sid.slice(0, 8), kind: 'background', status: 'idle', statusAt: 0, promptedAt: 1, pid: 9, ...more });

test('a session that a project of the workspace runs is only read here', async () => {
  const [own, other, wait, far] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const d = desk();
  const touched = [];
  const touch = (name) => async (row) => (touched.push([name, row.sid]), null);
  d.desk.reach = { look: touch('look'), keys: touch('keys'), step: touch('step') };
  d.desk.ours = (row) => row.sid === own;
  await d.desk.boot();
  const there = (sid, more) => running(sid, { kind: 'terminal', job: '', cwd: 'D:\\Work\\App', ...more });
  d.hear([
    there(own, { born: '134100000000000001', status: 'waiting', waitingFor: 'permission prompt' }),
    there(other, { born: '134100000000000002', cwd: 'd:\\work\\app\\api', statusAt: 5 }),
    there(wait, { born: '134100000000000003', status: 'waiting', statusAt: 1 }),
    there(far, { born: '134100000000000004', cwd: 'D:\\Work\\App2', statusAt: 9 }),
  ]);
  // It stands in the rail as its project. Here it comes only when it is asked for, to be read.
  assert.deepEqual(d.view().map((t) => [t.sid, t.hands]), [[other, 'reach'], [wait, 'reach'], [far, 'reach']]);
  d.list = [{ sid: own, start: 'D:\\Work\\App', cwd: 'D:\\Work\\App', name: 'own' }];
  await d.desk.open(own);
  const { key, hands } = d.view().find((t) => t.sid === own);
  assert.equal(hands, 'work');
  // Nor is it one of those that wait here: the workspace says so itself.
  assert.deepEqual(d.shown.at(-1).queue.map((q) => q.sid), [wait]);
  // Words, keys and answers have no way in, and its console is left alone.
  await assert.rejects(d.desk.say(key, '이어서 해 줘'), /먼저 세션을 연결하세요/);
  await assert.rejects(d.desk.connect(key), /다른 터미널/);
  await assert.rejects(d.desk.reply(key, 'x', {}));
  d.desk.type(key, 'y');
  await d.desk.peek();
  await d.desk.mirror(key, true);
  assert.deepEqual(touched.filter(([, sid]) => sid === own), []);
  assert(touched.some(([, sid]) => sid === wait), 'A question in any other terminal is still read');
  // Not on the list yet, as while it is being opened: nobody else opens it.
  d.hear(d.rows.filter((r) => r.sid !== own));
  assert.equal(d.desk.hands(d.desk.tab(key)), 'work');
});

test('a session that another program names is put among the tabs, behind the one in front', async () => {
  const [here, named] = [randomUUID(), randomUUID()];
  const d = desk();
  d.list = [here, named].map((sid) => ({ sid, start: 'D:\\work', cwd: 'D:\\work', name: sid.slice(0, 4) }));
  await d.desk.boot();
  await d.desk.open(here);
  const front = d.desk.front;
  for (let i = 0; i < 2; i++) assert.equal((await d.desk.open(named, true)).sid, named);
  assert.deepEqual([d.view().map((t) => t.sid), d.desk.front], [[here, named], front]);
  await assert.rejects(d.desk.open(randomUUID(), true), /기록을 찾지 못했습니다/);
});

test('the workspace lists what runs beside its projects, and nothing that ended', async () => {
  const [mine, open, ended, back, shut, asks] = Array.from({ length: 6 }, () => randomUUID());
  const d = desk();
  d.desk.ours = ({ sid }) => sid === mine;
  d.list = [mine, open, ended].map((sid) => ({ sid, start: 'D:\\work', cwd: 'D:\\work', name: sid.slice(0, 4) }));
  assert.deepEqual(d.desk.running(), [], 'Not known yet');
  await d.desk.boot();
  for (const sid of [mine, open, ended]) await d.desk.open(sid);
  const at = (sid, more) => running(sid, { cwd: 'D:\\work', ...more });
  d.desk.hidden.add('put away');
  d.hear([
    at(mine, { kind: 'terminal', job: '', born: '1' }),
    at(open, { kind: 'terminal', job: '', born: '2' }),
    at(back, { status: 'busy' }),
    at(back, { status: 'busy', pid: 10 }),
    at(shut, { status: 'idle', born: 'put away' }),
    at(asks, { status: 'waiting', born: 'put away' }),
  ]);
  assert.deepEqual(d.desk.running().map((v) => [v.sid, v.now?.state]).slice(1), [[back, 'work'], [asks, 'wait']]);
  assert.equal(d.desk.running()[0].sid, open);
});

test('several sessions of one folder open side by side, each with the right way in', async () => {
  const [a, b, c] = [randomUUID(), randomUUID(), randomUUID()];
  const d = desk();
  d.list = [a, b, c].map((sid, i) => ({ sid, start: 'D:\\work', cwd: 'D:\\work', name: '세션 ' + i }));
  await d.desk.boot();
  for (const sid of [a, b, c]) await d.desk.open(sid);
  // One that is on the desk is there at once. Its records are not looked for again.
  const names = [...d.desk.known];
  d.desk.known.clear();
  d.desk.list = () => assert.fail('The records were read');
  await d.desk.open(b);
  assert.equal(d.desk.tabs.find((t) => t.key === d.desk.front).sid, b);
  await d.desk.open(c);
  delete d.desk.list;
  for (const [sid, about] of names) d.desk.known.set(sid, about);
  d.hear([running(a, { kind: 'terminal', job: '' }), running(b)]);
  assert.deepEqual(d.view().map((t) => [t.name, t.hands]), [['세션 0', 'elsewhere'], ['세션 1', 'attach'], ['세션 2', 'closed']]);

  // One conversation never gets a second process.
  await assert.rejects(d.desk.connect(d.view()[0].key), /다른 터미널/);
  assert.equal(d.started.length, 0);
  await d.desk.connect(d.view()[1].key);
  assert.deepEqual([d.attached, d.started.length], [b.slice(0, 8), 0]);
  await d.desk.connect(d.view()[2].key);
  assert.deepEqual(d.started, [{ cwd: 'D:\\work', resume: c }]);
  // Not knowing what runs is not the same as nothing running.
  d.hear(null);
  assert.equal(d.view()[0].hands, 'unknown');
  await assert.rejects(d.desk.connect(d.view()[0].key), /목록을 읽지 못했습니다/);

  // Closing a tab ends the view, not the session.
  d.hear([running(b)]);
  await d.desk.close(d.view()[1].key);
  assert.equal(d.stopped, undefined);
  assert.deepEqual(d.saved.tabs.map((t) => t.sid), [a, c]);
});

test('words wait for a waking session and never join a half-written line', async () => {
  const sid = randomUUID();
  const d = desk({ rows: [running(sid, { status: '' })], saved: { tabs: [{ sid, cwd: 'D:\\ws', held: true }], front: 0 } });
  d.desk.hear({ type: 'live', rows: d.rows });
  await d.desk.boot(); // Held last time, so it is connected again.
  const [tab] = d.view();
  assert.deepEqual([tab.hands, tab.waking], ['on', true]);
  setTimeout(() => d.hear([running(sid, { watched: true })]), 400);
  assert.deepEqual(await d.desk.say(tab.key, '깨어나면 봐'), { sent: true });
  assert.equal(d.last.out.join(''), '깨어나면 봐\r');

  d.hear([running(sid, { watched: true })]);
  d.desk.type(tab.key, '쓰다 만');
  assert.match((await d.desk.say(tab.key, '다음')).reason, /쓰다 만 글/);
  d.desk.type(tab.key, '\x15');
  assert.equal((await d.desk.say(tab.key, '다음')).sent, true);
  // Moving the mouse or scrolling is not writing.
  d.hear([running(sid, { watched: true })]);
  d.desk.type(tab.key, '\x1b[<35;10;3M');
  assert.equal((await d.desk.say(tab.key, '또')).sent, true);
});

test('a key of the person never goes in between the words the desk is typing', async () => {
  const sid = randomUUID();
  const d = desk({ rows: [running(sid)], saved: { tabs: [{ sid, cwd: 'D:\\ws', held: true }], front: 0 } });
  d.desk.hear({ type: 'live', rows: d.rows });
  await d.desk.boot();
  const { key } = d.view()[0];
  d.hear([running(sid, { watched: true })]);
  const words = '같은 키로 중복 승인이 나지 않게 막아 주세요. '.repeat(12).trim();
  const faults = () => d.shown.filter((m) => m.type === 'fault').length;
  const sent = d.desk.say(key, words);
  await new Promise((r) => setTimeout(r, 40));
  assert(d.last.out.length > 0 && !d.last.out.includes('\r'));
  for (const data of ['X', '\r', '\x7f', '\x1b']) d.desk.type(key, data);
  // What was not taken is said. The mouse and the focus are no keys and go through.
  assert.equal(faults(), 4);
  d.desk.type(key, '\x1b[<35;10;3M');
  assert.equal(faults(), 4);
  assert.equal((await sent).sent, true);
  assert.equal(d.last.out.filter((x) => !x.startsWith('\x1b[<')).join(''), words + '\r');
  // Once the words are gone the terminal is the person's again.
  d.desk.type(key, 'X');
  assert.equal(d.last.out.at(-1), 'X');
  assert.equal(faults(), 4);
});

test('a prompt the state does not know of yet gets neither the words nor the Enter', async () => {
  const [sid, choices] = [randomUUID(), [' Do you want to proceed?', ' ❯ 1. Yes', "   2. Yes, and don't ask again for rm commands", '   3. No']];
  const asks = ['─'.repeat(80), ' Bash command', '╌'.repeat(80), ' rm -rf build', '╌'.repeat(80), ...choices];
  // Its top line has left the window, so nothing tells it from other text.
  const tall = [...Array.from({ length: 30 }, (_, i) => ' echo step ' + i), '╌'.repeat(80), ...choices];
  const open = async () => {
    const d = desk({ rows: [running(sid)], saved: { tabs: [{ sid, cwd: 'D:\\ws', held: true }], front: 0 } });
    d.desk.hear({ type: 'live', rows: d.rows });
    await d.desk.boot();
    d.hear([running(sid, { watched: true, status: 'busy' })]);
    return d;
  };
  const waits = () => [running(sid, { watched: true, status: 'waiting' })];
  // On screen before the first key: a number would be a choice there. The state
  // says so a moment later.
  for (const lines of [asks, tall]) {
    const d = await open();
    d.lines = lines;
    setTimeout(() => d.hear(waits()), 300);
    const r = await d.desk.say(d.view()[0].key, '2');
    assert.deepEqual([r.sent, !!r.typed, d.last.out], [false, false, []]);
  }
  // It opens behind the words, or the window does not say what it shows.
  for (const lines of [asks, tall, null]) {
    const d = await open();
    const { write } = d.last;
    d.last.write = (x) => (write(x), (d.lines = lines));
    const r = await d.desk.say(d.view()[0].key, '계속해 주세요');
    assert.deepEqual([r.sent, r.typed, d.last.out], [false, true, ['계속해 주세요']]);
  }
});

test('a tab follows its session through /clear and says when another window took it', async () => {
  const [sid, next] = [randomUUID(), randomUUID()];
  const d = desk({ rows: [running(sid)], saved: { tabs: [{ sid, cwd: 'D:\\ws', held: true }], front: 0 } });
  d.desk.hear({ type: 'live', rows: d.rows });
  await d.desk.boot();
  d.hear([running(next, { job: sid.slice(0, 8) })]);
  assert.equal(d.view()[0].sid, next);
  assert.equal(d.saved.tabs[0].sid, next);
  d.last.data('Session opened in another window');
  d.last.exit();
  assert.deepEqual([d.view()[0].taken, d.view()[0].hands], [true, 'attach']);
  // Starting the app again must not pull it back from there.
  assert.equal(d.saved.tabs[0].held, false);
});

test('a window that wandered off to the session list gets no words', async () => {
  const sid = randomUUID();
  const d = desk({ rows: [running(sid)], saved: { tabs: [{ sid, cwd: 'D:\\ws', held: true }], front: 0 } });
  d.desk.hear({ type: 'live', rows: d.rows });
  await d.desk.boot();
  const { key } = d.view()[0];
  const first = d.last;
  d.desk.tab(key).since -= 5000;
  d.hear([running(sid, { statusAt: 1 })]); // Attached for a while, yet nobody shows it.
  assert.equal(d.view()[0].hands, 'left');
  await assert.rejects(d.desk.say(key, '다른 데로 가면 안 되는 말'), /연결/);
  assert.deepEqual(first.out, []);
  await d.desk.connect(key);
  assert.notEqual(d.last, first);
  assert.equal(d.view()[0].hands, 'on');
  // /exit would lead there. It lets go instead, and the session runs on.
  assert.deepEqual(await d.desk.say(key, ' /exit '), { sent: true, left: true });
  assert.deepEqual(d.counts, [], 'leaving is not an instruction');
  assert.deepEqual([d.last.out, d.view()[0].hands, d.stopped], [[], 'attach', undefined]);
});

test('words left in the terminal are remembered across a restart, with the tab they belong to', async () => {
  const sid = randomUUID();
  const d = desk({ rows: [running(sid)], saved: { tabs: [{ sid, cwd: 'D:\\ws', held: true }], front: 0 } });
  d.desk.hear({ type: 'live', rows: d.rows });
  await d.desk.boot();
  const { key } = d.view()[0];
  // Words that answered a prompt in the terminal are not left on the line.
  d.hear([running(sid, { watched: true, status: 'waiting' })]);
  d.desk.type(key, '직접 쓴 답');
  d.desk.type(key, '\r');
  d.hear([running(sid, { watched: true, status: 'idle' })]);
  d.lines = ['─'.repeat(60), '❯ ', '─'.repeat(60)];
  assert.equal((await d.desk.say(key, '이어서 해 주세요')).sent, true);
  d.lines = null;
  d.hear([running(sid, { watched: true })]);
  d.desk.type(key, '반쯤');
  assert.deepEqual([d.saved.tabs[0].key, d.saved.tabs[0].line], [key, true]);
  const again = desk({ rows: [running(sid, { watched: true })], saved: d.saved });
  assert.equal(again.desk.tabs[0].key, key);
  // Shown by another window now, so it is left there.
  again.desk.hear({ type: 'live', rows: again.rows });
  await again.desk.boot();
  assert.deepEqual([again.attached, again.view()[0].shared], [undefined, true]);
  await again.desk.connect(key);
  again.lines = box('반쯤');
  assert.match((await again.desk.say(key, '새 말')).reason, /쓰다 만 글/);
});

test('words that arrive late are recognised and never given twice', async (t) => {
  const sid = randomUUID();
  const d = desk({ rows: [running(sid)], saved: { tabs: [{ sid, cwd: 'D:\\ws', held: true }], front: 0 } });
  d.desk.hear({ type: 'live', rows: d.rows });
  await d.desk.boot();
  const { key } = d.view()[0];
  d.hear([running(sid, { watched: true })]);
  // What a slow PC does: Enter is taken, and nothing tells us for a while.
  const tab = d.desk.tab(key);
  const said = d.last.write;
  d.last.write = (x) => (x === '\r' ? d.last.out.push(x) : said(x));
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const clock = setInterval(() => t.mock.timers.tick(400), 5);
  const r = await d.desk.say(key, '배포해 주세요');
  clearInterval(clock);
  t.mock.timers.reset();
  assert.deepEqual([r.sent, r.typed, tab.late[0]?.text], [false, true, '배포해 주세요']);
  const { since } = tab.late[0];
  d.last.out.length = 0;
  assert.match((await d.desk.say(key, '배포해 주세요 ')).reason, /같은 말을 방금/);
  assert.deepEqual(d.last.out, []);
  const state = (text, at) => d.desk.hear({ type: 'state', sid, now: { state: 'work' }, meta: { lastSaid: { at, text } }, unread: 0 });
  state('배포해 주세요', since - 9000); // The same words from before do not count.
  assert(!d.shown.some((m) => m.type === 'arrived'));
  state('배포해 주세요', since + 11000);
  assert.deepEqual(d.shown.filter((m) => m.type === 'arrived').map((m) => [m.key, m.text]), [[key, '배포해 주세요']]);
  assert.deepEqual([tab.late, d.last.out], [[], []]);
  // Something typed there meanwhile is not forgotten.
  d.lines = ['─'.repeat(60), '❯ 그사이 친 글', '─'.repeat(60)];
  assert.match((await d.desk.say(key, '다음 말')).reason, /쓰다 만 글/);
  // Alike for a long way is still something else.
  const long = '아래 순서대로 확인하고 결과를 표로 정리해 주세요. '.repeat(4);
  tab.late = [{ mark: mark(long + '대상은 Dev 입니다'), since }];
  state(long + '대상은 Dev 입니다', since + 12000);
  tab.late = [{ mark: mark(long + '대상은 Dev 입니다'), since }];
  d.lines = ['─'.repeat(60), '❯ ', '─'.repeat(60)];
  d.last.write = said;
  // Counted once each, also the one that was noticed late.
  assert.deepEqual(d.counts, ['say', 'say']);
  assert.equal((await d.desk.say(key, long + '대상은 QA 입니다')).sent, true);
  assert.equal(d.counts.length, 3);
  assert.match(d.last.out.join(''), /QA 입니다/);
});

test('a card is used once, and its prompt is left alone meanwhile', async () => {
  const sid = randomUUID();
  const d = desk({ rows: [running(sid)], saved: { tabs: [{ sid, cwd: 'D:\\ws', held: true }], front: 0 } });
  d.desk.hear({ type: 'live', rows: d.rows });
  await d.desk.boot();
  const { key } = d.view()[0];
  d.hear([running(sid, { watched: true, status: 'waiting', waitingFor: 'permission prompt', statusAt: 5 })]);
  const line = '─'.repeat(60);
  const cut = '╌'.repeat(60);
  d.lines = ['● Bash(git log)', line, ' Bash command', cut, ' git log', cut, ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No'];
  const card = (id, body) => ({ id, at: 10, kind: 'permission', tool: 'Bash', file: '', body });
  d.desk.hear({ type: 'asks', all: { [sid]: [card('a', 'git log'), card('b', 'p4 submit')] } });
  const cards = () => d.shown.findLast((m) => m.type === 'asks').all[sid]?.map((a) => a.id);
  assert.deepEqual(cards(), ['a', 'b']);
  // A copy from before this prompt opened stands for an earlier one.
  d.desk.hear({ type: 'asks', all: { [sid]: [{ ...card('a', 'git log'), at: -9000 }] } });
  await assert.rejects(d.desk.reply(key, 'a', { allow: true }), /다른 창이 열렸습니다/);
  d.desk.hear({ type: 'asks', all: { [sid]: [card('a', 'git log'), card('b', 'p4 submit')] } });
  // Not the one on screen: nothing is pressed and the card stays.
  const wrong = d.desk.reply(key, 'b', { allow: true });
  d.desk.type(key, '1');
  await assert.rejects(d.desk.reply(key, 'a', { allow: true }), /보내는 중/);
  assert.equal((await wrong).done, false);
  assert.deepEqual([d.last.out, cards()], [[], ['a', 'b']]);
  assert.equal((await d.desk.reply(key, 'a', { allow: true })).done, true);
  assert.deepEqual([d.last.out, cards()], [['\r'], ['b']]);
  // Its copy may still stand for a while. It never comes back.
  d.desk.hear({ type: 'asks', all: { [sid]: [card('a', 'git log'), card('b', 'p4 submit')] } });
  assert.deepEqual(cards(), ['b']);
  await assert.rejects(d.desk.reply(key, 'a', { allow: true }), /이미 닫힌/);
  // Enter went in and nothing confirmed it: that card is spent as well. The
  // reason went along with the refusal.
  d.hear([running(sid, { watched: true, status: 'waiting', waitingFor: 'permission prompt', statusAt: 9 })]);
  const draw = (at, no) => ['─'.repeat(60), ' Bash command', cut, ' p4 submit', cut, ' Do you want to proceed?', (at ? '   ' : ' ❯ ') + '1. Yes', (at ? ' ❯ ' : '   ') + '2. ' + no];
  let no = 'No';
  let at = 0;
  d.lines = draw(at, no);
  d.last.out.length = 0;
  d.last.write = (x) => {
    d.last.out.push(x);
    if (x === '\x1b[B') at = 1;
    else if (x === '\t') no = 'No, and tell Claude what to do differently';
    else if (x !== '\r') no = 'No, ' + x;
    d.lines = draw(at, no);
  };
  const r = await d.desk.reply(key, 'b', { allow: false, reason: '내가 직접 할게' });
  assert.deepEqual([r.done, r.spent, cards(), d.last.out], [false, true, undefined, ['\x1b[B', '\t', '내가 직접 할게', '\r']]);
});

test('a tab closed while its session starts leaves nothing running unseen', async () => {
  const d = desk();
  await d.desk.boot();
  const start = d.desk.host.start;
  d.desk.host.start = async (o) => (await d.desk.close(d.desk.tabs[0].key), start(o));
  await d.desk.create('D:\\ws');
  assert.deepEqual([d.attached, d.stopped], [undefined, 'eeeeeeee']);
});

test('only a real change of whose move it is calls the person', async () => {
  const [a, b] = [randomUUID(), randomUUID()];
  const d = desk({ rows: [running(a), running(b)], saved: { tabs: [{ sid: a, cwd: 'D:\\a', label: '가' }, { sid: b, cwd: 'D:\\b', label: '나' }], front: 0 } });
  d.desk.hear({ type: 'live', rows: d.rows });
  await d.desk.boot();
  const state = (sid, s) => d.desk.hear({ type: 'state', sid, now: { state: s }, meta: {} });
  state(a, 'done');
  state(b, 'done'); // First sight is not news.
  assert.deepEqual(d.nudged, []);
  state(a, 'work');
  state(a, 'done'); // On screen and looked at.
  state(b, 'work');
  state(b, 'wait');
  assert.deepEqual(d.nudged, ['나']);
  assert.deepEqual(d.view().map((t) => t.unseen), [false, true]);
  await d.desk.select(d.view()[1].key);
  assert.equal(d.view()[1].unseen, false);
  d.focus = false;
  state(b, 'work');
  state(b, 'done');
  assert.deepEqual(d.nudged, ['나', '나']);
});

test('the hook only copies, and only while there is a desk to read it', (t) => {
  const bash = process.platform === 'win32' ? 'C:\\Program Files\\Git\\bin\\bash.exe' : '/bin/bash';
  if (!fs.existsSync(bash)) return t.skip('no bash');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "weave hook's "));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const host = new Host({ claude: 'claude', dir, env: {}, bash: true });
  const { hooks } = JSON.parse(fs.readFileSync(host.settingsFor(dir), 'utf8'));
  const { command } = hooks.PermissionRequest[0].hooks[0];
  const run = () => spawnSync(bash, ['-c', command], { input: '{"tool_name":"도구"}', encoding: 'utf8' });
  let r = run();
  assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', '']);
  assert.deepEqual(fs.readdirSync(host.asks).map((n) => fs.readFileSync(path.join(host.asks, n), 'utf8')), ['{"tool_name":"도구"}']);
  host.dispose();
  r = run();
  assert.deepEqual([r.status, r.stdout, r.stderr, fs.existsSync(host.asks)], [0, '', '', false]);
});

test('the person’s status line gets its exact input while the limits are kept aside', (t) => {
  const dir = path.join(temp(t), "내 '폴더");
  fs.mkdirSync(dir);
  const bash = process.platform === 'win32' ? 'C:\\Program Files\\Git\\bin\\bash.exe' : '/bin/bash';
  if (!fs.existsSync(bash)) return t.skip('no bash');
  const input = JSON.stringify({ model: { display_name: '모델 $HOME `x`' }, rate_limits: { five_hour: { used_percentage: 42, resets_at: 2000000000 }, seven_day: { used_percentage: 6, resets_at: 2000000001 } } });
  for (const command of ['cat', 'cat; echo " 끝" # 메모']) {
    const line = sharedLine({ command, padding: 0, refreshInterval: 30 }, dir);
    assert.deepEqual([line.padding, line.refreshInterval], [0, 30]);
    fs.rmSync(path.join(dir, 'usage.at'), { force: true });
    // Nothing is kept, and no minute is spent, before there are limits.
    const early = spawnSync(bash, ['-c', line.command], { input: '{"model":1}', encoding: 'utf8' });
    assert(early.stdout.startsWith('{"model":1}'));
    assert(!fs.existsSync(path.join(dir, 'usage.at')));
    // The first refresh keeps a copy, the next ones only run the command.
    for (const copied of [true, false]) {
      const r = spawnSync(bash, ['-c', line.command], { input, encoding: 'utf8' });
      assert(r.stdout.startsWith(input), r.stderr);
      assert.equal(r.stderr, '');
      assert.equal(fs.existsSync(path.join(dir, 'usage.json')), copied);
      if (copied) fs.renameSync(path.join(dir, 'usage.json'), path.join(dir, 'kept'));
    }
    // A stamp is a number or nothing. It is never evaluated.
    fs.writeFileSync(path.join(dir, 'usage.at'), 'a[$(echo x > ran)]');
    spawnSync(bash, ['-c', line.command], { input, encoding: 'utf8', cwd: dir });
    assert.deepEqual(fs.readdirSync(dir).sort(), ['kept', 'usage.at', 'usage.json']);
  }
  const heard = [];
  const service = new Service((m) => heard.push(m), { projects: dir, running: '' }, () => [], path.join(dir, 'usage.json'));
  service.tick();
  service.tick();
  const [usage, ...more] = heard.filter((m) => m.type === 'usage');
  assert.deepEqual([usage.five, usage.week.used, more.length], [{ used: 42, resets: 2e12 }, 6, 0]);
  assert(!JSON.stringify(heard).includes('모델'));
});

test('a desk hears about the session on screen in full and about the others in brief', (t) => {
  const dir = temp(t);
  const bucket = path.join(dir, 'projects', 'D--ws');
  fs.mkdirSync(bucket, { recursive: true });
  const [a, b] = [randomUUID(), randomUUID()];
  const say = (sid, s, text) => fs.appendFileSync(path.join(bucket, sid + '.jsonl'), JSON.stringify({ type: 'user', timestamp: new Date(1e12 + s * 1000).toISOString(), promptSource: 'typed', cwd: 'D:\\ws', message: { content: text } }) + '\n');
  say(a, 1, '첫째 세션');
  say(b, 1, '둘째 세션');
  const heard = [];
  let rows = [{ sid: a, status: 'busy', statusAt: 0 }];
  const service = new Service((m) => heard.push(m), { projects: path.join(dir, 'projects'), running: '' }, () => rows);
  service.watch([a, b], a);
  const of = (type, sid) => heard.filter((m) => m.type === type && (!sid || m.sid === sid));
  assert.equal(of('lane', a)[0].items[0].text, '첫째 세션');
  assert.equal(of('lane', b).length, 0);
  assert.deepEqual([of('state', a)[0].now.state, of('state', b)[0].now.state], ['work', 'closed']);
  assert.equal(of('outline', a)[0].items[0].text, '첫째 세션');

  heard.length = 0;
  service.tick();
  assert.equal(heard.length, 0); // Nothing changed, nothing is sent.
  say(a, 2, '이어서');
  service.tick();
  assert.deepEqual(of('lane', a)[0].items.map((i) => i.text), ['이어서']);
  assert.equal(of('outline', a)[0].reset, false);

  heard.length = 0;
  service.watch([a, b], b);
  assert.equal(of('lane', b)[0].reset, true);
  // Losing the running list must not look like every session closed.
  heard.length = 0;
  rows = null;
  service.tick();
  assert.equal(of('live')[0].rows, null);
  assert.notEqual(of('state', a)[0]?.now.state, 'closed');
});

test('the window opens where it stood only while a screen still shows it there', () => {
  const { stood } = require('../src/desk/place.cjs');
  const screens = [{ x: 0, y: 0, width: 1920, height: 1040 }, { x: 1920, y: -200, width: 2560, height: 1400 }];
  const at = (x, y, more) => stood({ x, y, width: 1395, height: 960, ...more }, screens);
  assert.deepEqual(at(100, 40), { x: 100, y: 40 });
  // Snapped to an edge it stands a few pixels outside, and on the second screen its numbers can be below zero.
  assert.deepEqual(at(-7, 0), { x: -7, y: 0 });
  assert.deepEqual(at(2400, -200), { x: 2400, y: -200 });
  // That screen is gone, or too little of the title is left to take hold of.
  for (const [x, y] of [[5000, 100], [-1395, 0], [-1300, 0], [100, 1035], [100, -500]]) assert.deepEqual(at(x, y), {}, x + ',' + y);
  assert.deepEqual(stood({ x: 2400, y: 100, width: 1395, height: 960 }, screens.slice(0, 1)), {});
  // Nothing was kept, or something that is no place.
  for (const kept of [{}, { x: 10 }, { x: 'a', y: 0 }, { x: 1.5, y: 0 }]) assert.deepEqual(stood(kept, screens), {});
  // Kept without its size it opens at the usual one.
  assert.deepEqual(stood({ x: 10, y: 10 }, screens), { x: 10, y: 10 });
});
