// Opens the app on made-up session records and walks what a person does first with the
// sessions of this PC: goes to them from the project workspace, finds them in the rail, reads one, sees where it stands, looks at what it changed,
// looks over all of them and folds the screen to what matters. No Claude Code is started, no
// model is called and no console of another process is touched.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

// Chromium still holds its profile when the app quits. The folder is made and
// removed by a supervisor in Node, as in sessions-test.cjs, and a mark tells a
// finished run from an early exit.
if (!process.versions.electron) {
  const { spawnSync } = require('node:child_process');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-desk-'));
  const flags = process.platform === 'linux' ? ['--ozone-platform=headless', '--disable-gpu'] : [];
  try {
    const child = spawnSync(require('electron'), [...flags, __filename], { env: { ...process.env, WEAVE_DESK_ROOT: tmp }, stdio: 'inherit', timeout: 170000 });
    if (child.error) throw child.error;
    assert.equal(child.status, 0, 'Electron desk scenario failed');
    assert(fs.existsSync(path.join(tmp, 'passed')), 'App quit before checks finished');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
  }
  return;
}
const { app, dialog, ipcMain, nativeImage, session: stores } = require('electron');
function fail(reason) {
  console.error(reason);
  app.exit(1);
}
// A failure is a line and an exit code, never a dialog on someone's screen.
process.on('uncaughtException', fail);
process.on('unhandledRejection', fail);
dialog.showErrorBox = (title, message) => fail(title + ' / ' + message);

const dir = fs.realpathSync(process.env.WEAVE_DESK_ROOT);
const config = path.join(dir, 'claude');
// The desk reads Claude Code's own records. Here they are made up and live in a folder of their own.
process.env.CLAUDE_CONFIG_DIR = config;
app.setPath('userData', path.join(dir, 'profile'));

const A = '0a1b2c3d-0000-4000-8000-00000000000a';
const B = '0a1b2c3d-0000-4000-8000-00000000000b';
const C = '0a1b2c3d-0000-4000-8000-00000000000c';
const D = '0a1b2c3d-0000-4000-8000-00000000000d';
const at = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();
function session(sid, cwd, title, rows) {
  const who = { sessionId: sid, cwd };
  const lines = [{ type: 'custom-title', customTitle: title, sessionId: sid }];
  for (const [minutes, kind, a, b, c] of rows) {
    const row = { timestamp: at(minutes), uuid: randomUUID(), ...who };
    if (kind === 'me') lines.push({ ...row, type: 'user', promptSource: 'typed', origin: { kind: 'human' }, message: { role: 'user', content: a } });
    else if (kind === 'ai') lines.push({ ...row, type: 'assistant', message: { id: 'm' + lines.length, model: 'claude-opus-5-6', role: 'assistant', stop_reason: b || 'tool_use', content: a } });
    else lines.push({ ...row, type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: a, content: b }] }, ...(c ? { toolUseResult: c } : {}) });
  }
  const file = path.join(config, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'), sid + '.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
}
const ledger = 'C:\\work\\ledger-api';
const plan = '# 계획\n\n1. 키를 먼저 선점한다\n2. 승인한 뒤 기록한다\n';
session(A, ledger, '결제 중복 승인 막기', [
  [30, 'me', '결제 재시도에서 같은 키로 중복 승인이 나지 않게 막아 줘.'],
  [29, 'ai', [{ type: 'text', text: '승인 경로와 키를 보관하는 순서를 먼저 확인하겠습니다.' }, { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: ledger + '\\src\\authorize.ts' } }]],
  [29, 'back', 't1', 'export async function authorize(req) {}'],
  [27, 'ai', [{ type: 'tool_use', id: 't2', name: 'Write', input: { file_path: ledger + '\\docs\\plan.md', content: plan } }]],
  [27, 'back', 't2', 'File created', { type: 'create', filePath: ledger + '\\docs\\plan.md', content: plan, structuredPatch: [], originalFile: null }],
  [26, 'ai', [{ type: 'tool_use', id: 't3', name: 'Edit', input: { file_path: ledger + '\\src\\authorize.ts', old_string: 'charge', new_string: 'claim' } }]],
  [26, 'back', 't3', 'ok', { filePath: ledger + '\\src\\authorize.ts', oldString: 'a', newString: 'b', originalFile: '', userModified: false, structuredPatch: [{ oldStart: 10, oldLines: 2, newStart: 10, newLines: 3, lines: [' const key = idempotencyKey(req);', '-  await gateway.charge(req);', '+  await claim(key);', '+  await gateway.charge(req);'] }] }],
  [25, 'ai', [{ type: 'tool_use', id: 't4', name: 'Write', input: { file_path: ledger + '\\ops\\plan.md', content: '# 배포 순서\n' } }]],
  [25, 'back', 't4', 'File created', { type: 'create', filePath: ledger + '\\ops\\plan.md', content: '# 배포 순서\n', structuredPatch: [], originalFile: null }],
  [25, 'ai', [{ type: 'tool_use', id: 't5', name: 'Bash', input: { command: 'code docs/plan.md' } }]],
  [25, 'back', 't5', ''],
  [24, 'ai', [{ type: 'text', text: '## 결과\n\n같은 키의 요청 네 건을 겹쳐 보내도 승인은 한 번만 납니다.\n\n- 승인하기 전에 키를 선점합니다\n- 계획은 `docs/plan.md` 에 있습니다' }], 'end_turn'],
]);
session(B, 'C:\\work\\storefront-web', '설정 화면 문구', [
  [90, 'me', '설정 화면의 문구를 점검해 줘.'],
  [88, 'ai', [{ type: 'text', text: '문구 세 곳을 고쳤습니다.' }], 'end_turn'],
]);
// Two of them are running now. Claude Code keeps one small file for each, by the
// number of its process: here the two processes of this check, alive while it runs.
const running = (pid, sid, cwd, more) => fs.writeFileSync(path.join(config, 'sessions', pid + '.json'), JSON.stringify({ pid, procStart: '134100000000000000', sessionId: sid, cwd, kind: 'interactive', startedAt: Date.now() - 30000, statusUpdatedAt: Date.now() - 240000, ...more }));
fs.mkdirSync(path.join(config, 'sessions'), { recursive: true });
running(process.pid, A, ledger, { status: 'idle' });
// This one is in a window the desk cannot reach: it is read here and answered there.
running(process.ppid, B, 'C:\\work\\storefront-web', { status: 'waiting', waitingFor: 'input needed', procStart: undefined });
// Long enough to read in the middle of, and every word tells where it stands.
const logs = (from) => Array.from({ length: 160 }, (_, n) => '작업' + String(from + n)).join(' ');
session(C, 'C:\\work\\batch-jobs', '배치 로그 정리', [
  [200, 'me', '지난달 배치 로그에서 실패한 작업만 추려 줘.'],
  [195, 'ai', [{ type: 'text', text: logs(1000) + '\n\n' + logs(2000) }, { type: 'tool_use', id: 't6', name: 'Bash', input: { command: 'npm run logs' } }]],
  [195, 'back', 't6', 'ok'],
  [190, 'ai', [{ type: 'text', text: '실패한 작업 일곱 건을 날짜순으로 정리했습니다.\n\n' + logs(3000) }], 'end_turn'],
]);
// The tabs a person left open the last time.
const kept = path.join(dir, 'profile', 'desk', 'sessions', 'desk.json');
fs.mkdirSync(path.dirname(kept), { recursive: true });
const folders = { [A]: ledger, [B]: 'C:\\work\\storefront-web', [C]: 'C:\\work\\batch-jobs' };
fs.writeFileSync(kept, JSON.stringify({ tabs: [A, B, C].map((sid) => ({ key: randomUUID(), sid, cwd: folders[sid], label: '', held: false })), front: 0, hidden: [] }));
// What the status line last said of the limits.
fs.writeFileSync(path.join(path.dirname(kept), 'usage.json'), JSON.stringify({ rate_limits: { five_hour: { used_percentage: 38, resets_at: Math.round(Date.now() / 1000) + 7200 }, seven_day: { used_percentage: 21, resets_at: Math.round(Date.now() / 1000) + 4 * 86400 } } }));
// The last boards. One is of a version that did not write down what the person settled.
const { take } = require('../src/desk/board.cjs');
const spot = [{ off: 0, at: Date.now() - 30 * 60000 }];
const board = take({
  purpose: '결제 재시도의 중복 승인을 막는다',
  kept: [{ t: '배포는 내가 말할 때까지 하지 않는다', ref: 1 }],
  flow: [{ t: '승인 순서를 바꿈', st: 'done', ref: 1 }, { t: '배포 순서 정하기', st: 'now', ref: 1 }],
  now: { t: '배포 순서를 정하면 된다', ref: 1 },
  best: [{ k: 'care', t: '실제 결제 창에서는 보지 않았다', why: '지어낸 응답으로만 확인했다', says: [{ label: '확인 순서', text: '확인할 순서를 적어 줘.' }], ref: 1 }],
  aim: { k: 'align', t: '시킨 일을 했다' },
  sure: [{ t: '승인은 한 번만 난다', g: 'derived', close: '실제 결제 창', ref: 1 }],
  note: null,
  unseen: [],
}, spot);
const eyes = { [A]: board, [C]: { ...board, kept: undefined } };
fs.writeFileSync(path.join(path.dirname(kept), 'eyes.json'), JSON.stringify(Object.fromEntries(Object.entries(eyes).map(([sid, b]) => [sid, { on: false, board: b, at: Date.now() - 60000 }]))));

// Nothing here may reach a real terminal or a model.
// The thread that reads the records, to end it once as a fault would.
const threads = require('node:worker_threads');
let reading;
threads.Worker = class extends threads.Worker {
  constructor(...args) {
    super(...args);
    reading = this;
  }
};
const { Reach } = require('../src/desk/reach.cjs');
for (const name of ['look', 'keys', 'step']) Reach.prototype[name] = () => Promise.reject(Object.assign(new Error('test'), { code: 'fault' }));
const { Host } = require('../src/desk/host.cjs');
Host.prototype.think = async () => {
  throw new Error('test');
};
// The sign-in is asked of Claude Code itself. Here nobody is asked.
Host.prototype.account = async () => ({ ok: true, name: 'dev@example.com' });
dialog.showMessageBox = async () => ({ response: 1 });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Run in the sessions page with its real input controls. The last step, sending
// words or answering a prompt, ends here instead of going to a terminal.
async function tryAnswers() {
  const host = document.createElement('section');
  host.hidden = true;
  document.body.append(host);
  const sent = [];
  const place = () => host.appendChild(document.createElement('div'));
  const ask = (id) => ({ id, kind: 'permission', tool: 'Read', target: '예시', body: '예시' });
  const card = (prompt) => {
    const c = new Card(place(), {
      act: async (a, reply) => {
        sent.push([a.id, reply]);
        return { done: true };
      },
    });
    c.show(prompt);
    return c;
  };
  const confirm = (c) => c.node.querySelector('.cardFoot button');
  const point = (button, type) => button.dispatchEvent(new PointerEvent(type, { pointerType: 'touch', pointerId: 3, bubbles: true }));
  const question = card({ id: 'q', kind: 'question', questions: [{ question: '범위는?', options: [{ label: '전체' }] }] });
  const decline = card(ask('no'));
  const early = card(ask('early'));
  point(confirm(early), 'pointerdown');
  const replaced = card(ask('old'));
  const covered = card(ask('covered'));
  const yes = card(ask('yes'));
  const over = new Over(place(), { draft: () => '', say: async (key, text) => sent.push([key, text]) });
  over.show([{ key: 'over', name: '예시', hands: 'on', now: { state: 'done' } }]);
  const fields = [over.node.querySelector('textarea'), question.node.querySelector('.own'), decline.node.querySelector('.own')];
  const enter = (n, more) => n.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...more }));
  const blocked = [{ keyCode: 229 }, { isComposing: true }, { repeat: true }];
  const settle = () => new Promise((done) => setTimeout(done, 750));
  await settle();
  for (const n of fields) {
    n.value = '한글 조합';
    n.dispatchEvent(new Event('input'));
    for (const key of blocked) enter(n, key);
  }
  const buttons = [document.getElementById('send'), over.node.querySelector('.oneSay button'), confirm(question), confirm(decline)];
  const protectedButtons = buttons.every((b) => blocked.every((key) => !enter(b, key)));
  point(confirm(early), 'pointerup');
  confirm(early).click();
  const old = confirm(replaced);
  point(old, 'pointerdown');
  replaced.show(ask('replacement'));
  point(confirm(covered), 'pointerdown');
  covered.expose(false);
  covered.expose(true);
  await settle();
  point(confirm(covered), 'pointerup');
  confirm(covered).click();
  point(confirm(replaced), 'pointerup');
  confirm(replaced).click();
  old.click();
  const unintended = sent.splice(0);
  fields.forEach((n) => enter(n));
  point(confirm(yes), 'pointerdown');
  point(confirm(yes), 'pointerup');
  confirm(yes).click();
  confirm(early).click(); // activation without a pointer, e.g. an accessibility action
  host.remove();
  return { unintended, sent, protectedButtons };
}
function unreachable(selectors) {
  return selectors.split(', ').filter((selector) => {
    const nodes = document.querySelectorAll(selector);
    return !nodes.length || [...nodes].some((node) => {
      node.scrollIntoView({ block: 'nearest' });
      const { x, y, width, height } = node.getBoundingClientRect();
      return width < 44 || height < 44 || !node.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    });
  });
}
const guard = setTimeout(() => fail('Desk scenario timed out'), 150000);
// The app draws its projects in the window itself. The sessions are a page of
// their own in it, with their own storage.
let win = null;
let page = null;
app.once('browser-window-created', (_event, window) => {
  win = window;
  page = win.webContents;
});
app.on('web-contents-created', (_event, wc) => {
  if (wc.session === stores.defaultSession) return;
  const errors = [];
  for (const one of [wc, page]) one.on('console-message', (event) => event.level === 'error' && errors.push(event.message));
  // What the desk tells its window goes through here, so that the last step can have a question come in.
  const send = wc.send.bind(wc);
  let told = null;
  let works = null;
  let asking = null;
  wc.send = (channel, message) => {
    if (message?.type === 'tabs') told = message;
    if (message?.type === 'beside') works = message;
    if (!asking) return send(channel, message);
    if (message?.type === 'asks') return;
    send(channel, message?.type === 'tabs' ? asking(message) : message);
  };
  const js = (code) => wc.executeJavaScript(code, true);
  const above = (code) => page.executeJavaScript(code, true);
  const key = (code, ...modifiers) => wc.sendInputEvent({ type: 'keyDown', keyCode: code, modifiers });
  // Escape first leaves the box a person writes in, and the box takes the focus when a session is ready.
  const leave = async () => {
    await js('document.activeElement?.blur()');
    key('Escape');
  };
  async function until(code, what, where = js) {
    for (let i = 0; i < 400; i++) {
      if (await where(code).catch(() => false)) return;
      await sleep(50);
    }
    throw new Error('Not reached: ' + (what || code));
  }
  const text = (selector) => js(`document.querySelector(${JSON.stringify(selector)})?.innerText || ''`);
  wc.once('did-finish-load', async () => {
    try {
      // The size it opens at, also where the screen is too small for it.
      win.setContentSize(1395, 960);
      // The projects open first. Their header has the way to the sessions, and says how many of them wait.
      await until(`!document.getElementById('openSeat').hidden && /^내 차례\\s*1$/.test(document.getElementById('allIssues').innerText.trim())`, 'the way to the sessions, and how many wait', above);
      const place = () => win.contentView.children.find((v) => v.webContents === wc)?.getBounds();
      assert.equal(place(), undefined);
      await above(`document.getElementById('openSeat').click()`);
      await until(`document.body.classList.contains('seated')`, 'the sessions on screen', above);
      const head = await above(`Math.round(document.querySelector('body > header').getBoundingClientRect().bottom)`);
      const [wide, high] = win.getContentSize();
      assert.deepEqual(place(), { x: 0, y: head, width: wide, height: high - head });
      // Behind them a project gets nothing: no input, and no question to the person.
      await assert.rejects(above(`desk.open({})`), /현재 프로젝트에서 다시 요청하세요/);
      assert.equal(await js('typeof window.desk.open + typeof window.desk.input'), 'functionundefined');
      console.log('PASS the sessions open under the header of the workspace, and the project behind them is away');

      await until(`!document.body.classList.contains('slim')`, 'the full form');
      // The rail: the sessions left open are there by name, and the build number is in sight.
      await until(`document.querySelectorAll('#tabs .tab').length === 3`, 'three sessions in the rail');
      assert.equal(await js('typeof window.require'), 'undefined');
      assert.match(await text('#tabs'), /결제 중복 승인 막기[\s\S]*설정 화면 문구/);
      await until(`document.getElementById('ver').textContent === ${JSON.stringify(require('../package.json').version)}`, 'the build number');
      // Two of them are running: one has come to its end, one waits for an answer, and that one is in the line of what waits for me.
      await until(`document.getElementById('queue').innerText.includes('설정 화면 문구')`, 'what waits for me');
      assert.match(await text('#queue'), /질문에 답을 기다립니다/);
      // The projects of the workspace wait in the same list, in one order with the
      // sessions. What does not fit is one press away.
      const beside = (...list) => send('desk', { ...works, waits: list });
      const work = (n, kind, words) => ({ id: 'p:' + n, project: n, kind, name: '프로젝트 ' + n, text: words, since: kind === 'done' ? Date.now() - 7200000 : 0, ...(kind === 'done' ? {} : { signal: 'proposal' }) });
      const line = `[...document.querySelectorAll('#queue .railRow')].map((b) => b.children[0].textContent + b.children[1].textContent + '|' + b.children[3].textContent)`;
      const asks = '!설정 화면 문구|질문에 답을 기다립니다';
      beside(work('b', 'done', '턴이 끝났습니다'), work('a', 'decide', '변경안 최종 검토'), work('c', 'stuck', '세션 점검'));
      await until(`document.querySelectorAll('#queue .railRow').length === 4`, 'the projects in the same list');
      assert.deepEqual(await js(line), [asks, '✕프로젝트 c|프로젝트 · 세션 점검', '?프로젝트 a|프로젝트 · 변경안 최종 검토', '✓프로젝트 b|프로젝트 · 턴이 끝났습니다']);
      assert.equal(await js(`document.querySelector('#queue .waitRest').hidden`), true);
      beside(...['a', 'b', 'c', 'd', 'e'].map((n) => work(n, 'done', '턴이 끝났습니다')));
      await until(`document.querySelector('#queue .waitRest').textContent === '외 2개'`, 'the number of the rest');
      assert.equal(await js(`document.querySelectorAll('#queue .railRow').length`), 4);
      await js(`document.querySelector('#queue .waitRest').click()`);
      assert.deepEqual(await js(`[document.querySelectorAll('#queue .railRow').length, document.querySelector('#queue .waitRest').textContent]`), [6, '접기']);
      // While the pointer is on its way over the rail the rows stay where they are.
      await js(`document.getElementById('works').dispatchEvent(new PointerEvent('pointermove', { bubbles: true }))`);
      beside();
      await sleep(150);
      assert.equal(await js(`document.querySelectorAll('#queue .railRow').length`), 6);
      await until(`document.querySelectorAll('#queue .railRow').length === 1`, 'the list as it is, once the pointer rests');
      // A project that is gone by then says so, and nothing else happens.
      beside(work('x', 'decide', '변경안 최종 검토'));
      await until(`document.querySelectorAll('#queue .railRow').length === 2`, 'a project that waits');
      await js(`document.querySelectorAll('#queue .railRow')[1].click()`);
      await until(`document.getElementById('notice').innerText.includes('프로젝트가 닫혔습니다')`, 'the word about it');
      // A pointer that never rests does not hold the list for good.
      const row = `document.querySelectorAll('#queue .railRow').length`;
      const move = `document.getElementById('works').dispatchEvent(new PointerEvent('pointermove', { bubbles: true }))`;
      const queue = `document.getElementById('queue')`;
      await js(move);
      beside();
      await sleep(100);
      assert.equal(await js(row), 2);
      await js(`${queue}.held -= 4001; ${move}`);
      beside(work('y', 'decide', '변경안 최종 검토'), work('z', 'decide', '변경안 최종 검토'));
      await sleep(100);
      assert.equal(await js(row), 3);
      // The number of the rest is pressed while the list holds still. It shows what is.
      beside(...['a', 'b', 'c', 'd', 'e'].map((n) => work(n, 'done', '턴이 끝났습니다')));
      await until(`document.querySelector('#queue .waitRest').textContent === '외 2개'`, 'the rest again');
      await js(move);
      beside();
      await sleep(100);
      await js(`document.querySelector('#queue .waitRest').click()`);
      assert.equal(await js(row), 1);
      // In the rail of marks there is room for the number only.
      beside(...['a', 'b', 'c'].map((n) => work(n, 'done', '턴이 끝났습니다')));
      await until(`${row} === 4`, 'the turns that ended');
      await js(`document.getElementById('focus').click()`);
      const rest = `document.querySelector('#queue .waitRest')`;
      await until(`document.body.classList.contains('slim') && ${rest}.offsetWidth > 0`, 'the number in the short form');
      assert.deepEqual(await js(`[${row}, ${rest}.textContent, ${rest}.title]`), [1, '+3', '외 3개']);
      await js(`document.getElementById('focus').click()`);
      await until(`!document.body.classList.contains('slim')`, 'the names again');
      beside();
      // Ctrl+0 goes from one session to another, once however long it is held.
      const ctrl = (...more) => wc.sendInputEvent({ type: 'keyDown', keyCode: '0', modifiers: ['control', ...more] });
      const name = `document.querySelector('#who h1')?.textContent`;
      const was = await js(name);
      assert.notEqual(was, '설정 화면 문구');
      ctrl('isAutoRepeat');
      await sleep(200);
      assert.equal(await js(name), was);
      ctrl();
      await until(`${name} === '설정 화면 문구'`, 'the session that waits');
      await js(`document.querySelectorAll('#tabs .tab')[0].click()`);
      await until(`${name} === ${JSON.stringify(was)}`, 'the one before');
      console.log('PASS the projects wait in one list with the sessions');

      const answers = await js('(' + tryAnswers.toString() + ')()');
      assert.deepEqual(answers.unintended, []);
      assert.equal(answers.protectedButtons, true);
      assert.deepEqual(answers.sent, [
        ['over', '한글 조합'],
        ['q', { choices: [{ picked: [], own: '한글 조합' }] }],
        ['no', { allow: false, reason: '한글 조합' }],
        ['yes', { allow: true }],
        ['early', { allow: true }],
      ]);
      console.log('PASS composition, repeated Enter and a press begun too soon or on another card never send an answer');
      // The limits come from what the status line last said. The sign-in is asked
      // only where Claude Code is installed, so it is not looked for here.
      await until(`/구독 잔여[\\s\\S]*5시간[\\s\\S]*62%[\\s\\S]*7일[\\s\\S]*79%/.test(document.getElementById('meter').innerText)`, 'the limits');
      assert.match(await js('document.title'), /결제 중복 승인 막기 · Weave$/);
      console.log('PASS the rail lists the sessions left open, by name, with the build in sight');

      // The work: the person's words, what the session said, and what it came to.
      await until(`document.querySelector('.lane.front')?.innerText.includes('승인은 한 번만')`, 'the conversation');
      const lane = await text('.lane.front');
      assert.match(lane, /중복 승인이 나지 않게 막아 줘/);
      assert.match(await text('#who'), /결제 중복 승인 막기[\s\S]*ledger-api/);
      // Beside it, from the record alone: my last words and what came of them.
      await until(`!document.getElementById('brief').hidden`, 'where things stand');
      const brief = await text('#brief');
      assert.match(brief, /중복 승인이 나지 않게 막아 줘/);
      assert.match(brief, /승인은 한 번만/);
      console.log('PASS the conversation reads in the middle, and where it stands is kept beside it');

      // The board a model wrote the last time, with what the person settled in it.
      const leaf = (name) => js(`[...document.querySelectorAll('.leafTab')].find((b) => b.textContent.includes('${name}')).click()`);
      await leaf('현황판');
      await until(`!document.getElementById('board').hidden`, 'the board');
      assert(!(await text('#board')).includes('이 대화를 처음부터'));
      await js(`document.querySelector('#board summary').click()`);
      const written = await text('#board');
      for (const part of ['정해 둔 것', '배포는 내가 말할 때까지 하지 않는다', '배포 순서를 정하면 된다', '실제 결제 창에서는 보지 않았다', '승인은 한 번만 난다']) assert(written.includes(part), part);
      // Words it offers go into the box and no further.
      await js(`[...document.querySelectorAll('#board button')].find((b) => b.textContent.endsWith('확인 순서')).click()`);
      await until(`document.getElementById('words').value === '확인할 순서를 적어 줘.'`, 'the words in the box');
      await js(`(() => { const w = document.getElementById('words'); w.value = ''; w.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await js(`document.querySelectorAll('#tabs .tab')[2].click()`);
      await until(`document.querySelector('#who h1').innerText === '배치 로그 정리'`, 'the other session');
      await leaf('현황판');
      await until(`document.getElementById('board').innerText.includes('배포 순서를 정하면 된다')`, 'a board of an earlier version');
      assert(!(await text('#board')).includes('정해 둔 것'));
      // It was written from less than what is sent now, so that is said before the next one.
      assert((await text('#board')).includes('이 대화를 처음부터'));
      await js(`document.querySelectorAll('#tabs .tab')[0].click()`);
      await until(`document.querySelector('#who h1').innerText === '결제 중복 승인 막기'`, 'the first session again');
      console.log('PASS a board shows what is settled, and offers words without sending them');

      // What it changed, from the record, and a closer look that gives the conversation back.
      await js(`[...document.querySelectorAll('.leafTab')].find((b) => b.textContent.includes('고친 파일')).click()`);
      await until(`document.querySelectorAll('#files .file').length === 3`, 'three changed files');
      // The one it put before me says so.
      assert.deepEqual(await js(`[...document.querySelectorAll('#files .file')].map((b) => [b.querySelector('b').textContent, [...b.querySelectorAll('.tag')].map((t) => t.textContent).join()])`), [['plan.md', '새 파일'], ['authorize.ts', ''], ['plan.md', '새 파일,띄움']]);
      await js(`[...document.querySelectorAll('#files .file')].find((b) => b.textContent.includes('authorize.ts')).click()`);
      await until(`!document.getElementById('deep').hidden && document.getElementById('deep').innerText.includes('claim(key)')`, 'the change itself');
      await leave();
      await until(`document.getElementById('deep').hidden`, 'back to the conversation');
      console.log('PASS changed files come from the record, and a closer look opens over the work and closes');

      // Its documents since my words are one step away: the one it put before me
      // first, then the one it only wrote, told apart by folder as both are plan.md.
      const pages = `[...document.querySelectorAll('#brief .pages')].map((row) => row.innerText.replace(/\\s+/g, ' ').trim())`;
      await until(`${pages}.join() === '띄운 문서 docs/plan.md,쓴 문서 ops/plan.md'`, 'the documents beside the work');
      const shown = `[...document.querySelectorAll('#brief .pages .btn')].find((b) => b.textContent === 'docs/plan.md')`;
      assert.equal(await js(`${shown}.classList.contains('read')`), false);
      // It reads as a page. This one is not on this PC, so it reads from the record and says so.
      await js(`${shown}.click()`);
      await until(`document.querySelector('#deep .page .h1')?.textContent === '계획'`, 'the document as a page');
      assert.match(await text('#deep .page'), /기록에서 보입니다[\s\S]*키를 먼저 선점한다/);
      await js(`[...document.querySelectorAll('#deep .deepBar .btn')].find((b) => b.textContent === '고친 곳 보기').click()`);
      await until(`document.querySelector('#deep .diff')?.innerText.includes('# 계획')`, 'what was changed in it');
      await leave();
      await until(`document.getElementById('deep').hidden`, 'back from the document');
      // Read here: it steps back, and the other one stays to be read.
      assert.deepEqual(await js(`[...document.querySelectorAll('#brief .pages .btn')].map((b) => b.classList.contains('read'))`), [true, false]);
      console.log('PASS a document the session wrote is one step away and reads as a page');

      // The picture the guides show is this window, on these made-up records.
      if (process.env.WEAVE_DESK_SHOT) {
        win.setContentSize(1320, 780);
        await js(`document.getElementById('notice').hidden = true`);
        // A window that has just been resized can refuse a few times.
        const shoot = async (one) => {
          for (let left = 8; left; left--) {
            await sleep(500);
            const image = await one.capturePage().then((got) => (got.isEmpty() ? null : got), () => null);
            if (image) return image;
          }
          throw new Error('The window gave no picture');
        };
        // Two pages make this window: the sessions lie over the workspace, under its header.
        const [below, over] = [await shoot(page), await shoot(wc)];
        const { width, height } = below.getSize();
        const all = below.toBitmap();
        over.toBitmap().copy(all, (height - over.getSize().height) * width * 4);
        const image = nativeImage.createFromBitmap(all, { width, height });
        fs.writeFileSync(process.env.WEAVE_DESK_SHOT, image.toPNG());
      }

      // Only what matters: the rail folds to marks and the work keeps the room.
      key('J', 'control');
      await until(`document.body.classList.contains('short') && document.body.classList.contains('slim')`, 'the short form');
      assert.equal(await js(`getComputedStyle(document.getElementById('side')).display`), 'none');
      assert((await js(`document.getElementById('bar').offsetWidth`)) < 80);
      key('J', 'control');
      await until(`!document.body.classList.contains('short') && !document.body.classList.contains('slim')`, 'the full form again');
      console.log('PASS the short form folds the rail and gives it back');

      // Every session at once, then the other session.
      key('H', 'control');
      await until(`!document.getElementById('over').hidden && document.querySelectorAll('#over .one').length === 3`, 'the overview');
      assert.match(await text('#over'), /설정 화면의 문구를 점검해 줘[\s\S]*|문구 세 곳을 고쳤습니다/);
      // A running terminal can replace its conversation without changing
      // its tab id. In the overview it need not be the selected tab.
      const background = { ...told.tabs.find((t) => t.sid === B), key: randomUUID(), name: '전환할 대화' };
      const change = (sid) => send('desk', { ...told, tabs: [...told.tabs, {
        ...background, sid, hands: 'reach', now: { ...background.now, state: 'rest' },
      }] });
      const down = () => js(`{
        const row = [...document.querySelectorAll('#over .one')].find(n => n.querySelector('.oneHead b').textContent === '전환할 대화');
        const b = row.querySelector('.oneSay:not([hidden]) button');
        window.testSend = b;
        window.delivered = false;
        b.addEventListener('click', e => { e.preventDefault(); window.delivered = true; }, { once: true });
        b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 9, isPrimary: true, pointerType: 'touch' }));
      }`);
      const release = () => js(`{
        for (const type of ['pointerup', 'click']) window.testSend.dispatchEvent(new PointerEvent(type, {
          bubbles: true, cancelable: true, pointerId: 9, pointerType: 'touch', isPrimary: true,
        }));
        window.delivered;
      }`);
      change(randomUUID());
      await until(`!!document.querySelector('#over .oneSay:not([hidden])')`, 'overview composer');
      await down();
      change(randomUUID());
      assert.equal(await release(), false, 'press from a different conversation');
      await down();
      await js(`document.getElementById('overall').click(); document.getElementById('overall').click()`);
      assert.equal(await release(), false, 'press from an earlier visit to the overview');
      await down();
      assert.equal(await release(), true, 'a fresh press on the same row');

      // A draft follows the terminal. A new conversation in it needs a
      // fresh choice of destination, even if the name and folder match.
      const { Desk } = require('../src/desk/desk.cjs');
      const originalSay = Desk.prototype.say;
      const deliveries = [];
      Desk.prototype.say = async (...args) => {
        deliveries.push(args);
        return { sent: true };
      };
      const dev = wc.debugger;
      dev.attach('1.3');
      try {
        const row = `[...document.querySelectorAll('#over .one')].find(n => n.querySelector('.oneHead b').textContent === '전환할 대화')`;
        const field = `document.getElementById('words')`;
        // Wait for each input to reach the page. Also exercise an older
        // key delivered *after* confirmation, regardless of IPC timing.
        const enter = async (timestamp) => {
          for (const type of ['rawKeyDown', 'keyUp'])
            await dev.sendCommand('Input.dispatchKeyEvent', {
              type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13,
              ...(timestamp ? { timestamp } : {}),
            });
        };
        const before = Date.now() / 1000;
        const revision = (sid, selected) => {
          asking = (m) => ({ ...m, front: selected ? background.key : m.front, tabs: [...m.tabs, {
            ...background, sid, hands: 'reach', now: { ...background.now, state: 'done' },
          }] });
          wc.send('desk', told);
        };
        revision(randomUUID(), false);
        await js(`{ const w = ${row}.querySelector('textarea'); w.focus(); w.value = '이전 대화용'; w.dispatchEvent(new Event('input')); }`);
        const overviewTarget = randomUUID();
        revision(overviewTarget, false);
        await until(`${row}.querySelector('.draftReview:not([hidden])') !== null`, 'changed overview destination');
        await enter();
        await js(`${row}.querySelector('.draftReview button').click()`);
        await enter(before);
        assert.equal(await js(`${row}.querySelector('textarea').value`), '이전 대화용');
        assert.deepEqual(deliveries, [], 'a late Enter cannot send the overview draft');
        assert.equal(await js(`document.activeElement === ${row}.querySelector('textarea') && !${row}.querySelector('.oneSay button.main').disabled`), true);
        await enter();
        await until(`${row}.querySelector('textarea').value === ''`, 'explicit send from the overview');
        assert.deepEqual(deliveries.splice(0), [[background.key, '이전 대화용', overviewTarget]]);
        await js(`{ const w = ${row}.querySelector('textarea'); w.value = '이어서 쓸 글'; w.dispatchEvent(new Event('input')); }`);
        await js(`document.getElementById('overall').click()`);
        revision(randomUUID(), true);
        await until(`${field}.value === '이어서 쓸 글' && !document.getElementById('draftReview').hidden`, 'same draft after leaving the overview');
        await js(`{ const w = ${field}; w.focus(); w.value = ''; w.dispatchEvent(new Event('input')); }`);
        assert.equal(await js(`document.getElementById('send').disabled`), false);
        await dev.sendCommand('Input.insertText', { text: '새 초안 ' });
        await dev.sendCommand('Input.imeSetComposition', { text: '한', selectionStart: 1, selectionEnd: 1 });
        const target = randomUUID();
        revision(target, true);
        await until(`document.getElementById('draftReview').dataset.sid === '${target}'`, 'changed destination during composition');
        await dev.sendCommand('Input.insertText', { text: '한' });
        await enter();
        await until(`document.getElementById('send').disabled && ${field}.value === '새 초안 한'`, 'Korean draft retained');
        await js(`document.querySelector('#draftReview button').click()`);
        await enter(before);
        assert.equal(await js(`${field}.value`), '새 초안 한', 'a late Enter cannot send the session draft');
        assert.equal(await js(`document.activeElement === ${field} && !document.getElementById('send').disabled`), true);
        // Both views share the draft. Crossing over and back must not
        // turn a key from the preceding view into permission to send.
        const cross = Date.now() / 1000;
        await js(`document.getElementById('overall').click(); ${row}.querySelector('textarea').focus()`);
        await enter(cross);
        assert.equal(await js(`${row}.querySelector('textarea').value`), '새 초안 한');
        const back = Date.now() / 1000;
        await js(`document.getElementById('overall').click()`);
        await enter(back);
        assert.equal(await js(`${field}.value`), '새 초안 한');
        assert.deepEqual(deliveries, [], 'choosing a destination never sends');
        await enter();
        await until(`${field}.value === ''`, 'explicit send to the chosen conversation');
        assert.deepEqual(deliveries, [[background.key, '새 초안 한', target]]);

        // When a different tab takes the shared textarea, even a delayed
        // commit followed by Enter must leave that tab's own draft alone.
        await dev.sendCommand('Input.insertText', { text: '원래 탭의 ' });
        await dev.sendCommand('Input.imeSetComposition', { text: '글', selectionStart: 1, selectionEnd: 1 });
        revision(target, false);
        send('desk', { type: 'opened' });
        await until(`document.querySelector('#who h1').textContent === '결제 중복 승인 막기'`, 'a different tab');
        await dev.sendCommand('Input.insertText', { text: '글' });
        await enter();
        assert.equal(await js(`${field}.value`), '');
        revision(target, true);
        await until(`${field}.value === '원래 탭의 글'`, 'the entire composition in its original tab');
        assert.equal(deliveries.length, 1);
      } finally {
        dev.detach();
        asking = null;
        Desk.prototype.say = originalSay;
      }
      await js(`document.getElementById('overall').click()`);
      console.log('PASS both composers preserve drafts and require a separate choice and send after a conversation change');
      send('desk', told);
      key('H', 'control');
      await until(`document.getElementById('over').hidden`, 'out of the overview');
      await js(`document.querySelectorAll('#tabs .tab')[1].click()`);
      await until(`document.querySelector('#who h1')?.textContent === '설정 화면 문구'`, 'the other session');
      await until(`document.querySelector('.lane.front')?.innerText.includes('문구 세 곳을 고쳤습니다')`, 'its conversation');
      console.log('PASS the overview shows every session, and the rail goes to another one');

      // Any session on this PC can be found and opened.
      key('T', 'control');
      await until(`document.getElementById('picker').open && document.querySelectorAll('#found .hit').length >= 2`, 'the list of sessions');
      key('Escape');
      await until(`!document.getElementById('picker').open`, 'the list closed');

      // A window narrower than the app allows, for a small screen: marks in the rail, and what is kept beside the work opens over it.
      win.setMinimumSize(600, 400);
      win.setContentSize(820, 700);
      await until(`document.body.classList.contains('slim') && getComputedStyle(document.getElementById('more')).display !== 'none'`, 'the narrow form');
      await js(`document.getElementById('more').click()`);
      await until(`getComputedStyle(document.getElementById('side')).position === 'fixed'`, 'the side over the work');
      key('Escape');
      await until(`!document.body.classList.contains('panel')`, 'the side closed');
      console.log('PASS sessions are found from the list, and a narrow window keeps everything in reach');

      // A question comes while a document is read. The document stays, and the line
      // over the box says where the card is and leads to it.
      win.setContentSize(1395, 960);
      await js(`document.querySelectorAll('#tabs .tab')[0].click()`);
      await until(`document.querySelector('#who h1')?.textContent === '결제 중복 승인 막기' && ${shown}`, 'the first session again');
      await js(`${shown}.click()`);
      await until(`document.querySelector('#deep .page .h1')?.textContent === '계획'`, 'the document again');
      const since = Date.now() - 60000;
      asking = (message) => ({ ...message, tabs: message.tabs.map((t) => (t.sid === A ? { ...t, hands: 'reach', now: { open: [], trail: [], side: [], ...t.now, state: 'wait', waiting: 'question', since } } : t)) });
      send('desk', { type: 'asks', all: { [A]: [{ id: 'q1', sid: A, at: since, kind: 'question', seen: true, page: 'x', sheet: 's1', steps: { of: 1, done: 0 }, questions: [{ header: '방식', question: '키를 언제 선점할까요?', many: false, options: [{ label: '승인 전에', about: '' }, { label: '승인 뒤에', about: '' }] }] }] } });
      wc.send('desk', told);
      await until(`!document.getElementById('card').hidden`, 'the card of the question');
      await until(`document.getElementById('hand').innerText.includes('이 화면 뒤의 대화')`, 'the word about where the card is');
      assert.equal(await js(`document.getElementById('deep').hidden`), false);
      await js(`[...document.querySelectorAll('#hand .btn')].find((b) => b.textContent === '카드 보기').click()`);
      await until(`document.getElementById('deep').hidden && document.getElementById('hand').innerText.includes('위의 카드에서')`, 'the card itself');
      assert.match(await text('#card'), /키를 언제 선점할까요/);
      // What it asks is read here. The workspace gets that it waits, and no more.
      assert.match(await above(`document.getElementById('waits').textContent`), /결제 중복 승인 막기|설정 화면 문구/);
      assert(!(await above(`document.documentElement.textContent`)).includes('키를 언제 선점할까요'));
      await js(`{
        const words = document.getElementById('words');
        const before = words.value;
        words.value = '답하기 전의 초안';
        words.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        words.value = before;
      }`);
      assert.equal(await text('#notice'), '답하기 전에는 보내지 않습니다.');
      console.log('PASS a question that comes while a document is read says where its card is');

      // On a tablet the name, the choice and the way out need to be reachable
      // without hover or a keyboard. Changing mode must not replace the draft.
      const reach = async (selectors) => assert.deepEqual(await js('(' + unreachable.toString() + ')(' + JSON.stringify(selectors) + ')'), []);
      const wear = (op) => {
        require('../src/core/tablet.cjs').apply(win, require('electron').screen, { op });
        return above('desk.seat({})');
      };
      await wear('here');
      for (const [w, h] of [[800, 620], [1100, 960]]) {
        win.setContentSize(w, h);
        await until(`document.body.classList.contains('tablet') && Math.abs(innerWidth - ${w}) < 2`, 'touch sizing');
        await reach('#overall, #focus, #tabs .tab, #tabs .x, #add, #card .choice, #card .own, #card .cardFoot button, #hand button, #words, #keep, #send');
        assert.equal(await js(`['head','stage','card','say'].every(id => {const n = document.getElementById(id); return n.scrollWidth <= n.clientWidth + 1})`), true);
        if (w === 800) {
          beside(...['a', 'b', 'c', 'd', 'e'].map((n) => work(n, 'done', '턴이 끝났습니다')));
          await until(`!${rest}.hidden`, 'more waiting in the touch rail');
          await reach('#queue .railRow, #queue .waitRest');
          await js(rest + '.click()');
          await reach('#queue .waitRest');
          beside();
          await js(`document.getElementById('more').click()`);
          await reach('#closeSide');
          await js(`document.getElementById('closeSide').click(); document.getElementById('add').click()`);
          await until(`document.querySelector('#picker[open] .hit') !== null`, 'touch session picker');
          await reach('#find, #fresh, #closePicker, #picker .hit');
          await js(`document.getElementById('closePicker').click(); document.getElementById('overall').click()`);
          // A notice may still be present when the overview is opened. On
          // Windows even a single line covered the first session's title.
          // Check geometry in the same task, independent of the hide timer.
          assert.equal(await js(`(() => {
            const notice = document.getElementById('notice');
            notice.hidden = false;
            const head = document.querySelector('.oneHead');
            head.scrollIntoView({ block: 'nearest' });
            const r = head.getBoundingClientRect(), n = notice.getBoundingClientRect();
            return n.width > 0 && n.height > 0 && n.bottom <= innerHeight &&
              (r.bottom <= n.top || r.top >= n.bottom || r.left >= n.right || r.right <= n.left);
          })()`), true, 'the visible status message must leave the first title clear');
          await reach('.oneHead');
          await js(`document.getElementById('overall').click()`);
        }
      }
      // A keyboard can take most of the available height in the sessions
      // view. Check the hit targets as they are, without scrolling to them.
      const originalReply = Desk.prototype.reply;
      const unexpected = [];
      Desk.prototype.reply = async (...args) => {
        unexpected.push(args);
        return { done: true };
      };
      dev.attach('1.3');
      try {
        const size = async (height) => {
          await dev.sendCommand('Emulation.setDeviceMetricsOverride', { width: 780, height, deviceScaleFactor: 1, mobile: false });
          await until(`innerWidth === 780 && innerHeight === ${height}`, 'keyboard height ' + height);
        };
        await size(505);
        await js(`document.querySelector('#card .own').focus()`);
        await dev.sendCommand('Input.insertText', { text: '작성 ' });
        await dev.sendCommand('Input.imeSetComposition', { text: '중', selectionStart: 1, selectionEnd: 1 });
        for (const height of [380, 310, 280, 210, 505]) {
          await js(`document.getElementById('notice').hidden = false`);
          await size(height);
          await until(`['#card .own', '#card .cardFoot .main'].every(q => {
            const n = document.querySelector(q), r = n.getBoundingClientRect();
            const visible = y => n.contains(document.elementFromPoint(r.x + r.width / 2, y));
            return r.height >= 44 && visible(r.top + 3) && visible(r.bottom - 3);
          })`, 'answer and its button above the keyboard at ' + height);
          assert.equal(await js(`document.activeElement === document.querySelector('#card .own') && document.activeElement.value`), '작성 중');
        }
        await dev.sendCommand('Input.insertText', { text: '중' });
        await sleep(750);
        await dev.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: true });
        const point = await js(`(() => {
          const b = document.querySelector('#card .cardFoot .main'), r = b.getBoundingClientRect();
          window.answerPress = {};
          for (const type of ['pointerdown', 'click']) window.addEventListener(type, function read(e) {
            if (e.target !== b) return;
            window.removeEventListener(type, read, true);
            answerPress[type] = e.defaultPrevented;
          }, true);
          return { x: r.x + r.width / 2, y: r.y + r.height / 2, id: 1 };
        })()`);
        await dev.sendCommand('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
        await until(`'pointerdown' in answerPress`, 'answer press');
        await js(`document.getElementById('more').click()`);
        await until(`document.body.classList.contains('panel')`, 'the covering panel');
        key('Escape');
        await until(`!document.body.classList.contains('panel')`, 'the panel gone');
        await dev.sendCommand('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await until(`'click' in answerPress`, 'release after leaving the panel');
        assert.equal(await js('answerPress.click'), true, 'the earlier press was canceled');
        await js('delete window.answerPress');
        await size(210);
        await js(`document.getElementById('notice').hidden = false`);
        await reach('#card .cardFoot button:last-child');
        await js(`document.querySelector('#card .cardFoot button:last-child').click()`);
        await until(`document.getElementById('views').dataset.face === 'screen'`, 'the terminal above the keyboard');
        assert.equal(await js(`(() => {
          const screens = document.getElementById('screens');
          screens.scrollIntoView({ block: 'nearest' });
          const r = screens.getBoundingClientRect();
          return r.height >= 120 && screens.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
        })()`), true, 'there is room to see the terminal');
        // A mirror keeps the external console's rows even when they cannot
        // fit above the keyboard. The last prompt must still be reachable.
        const tabKey = told.tabs.find((t) => t.sid === A).key;
        send('desk', { type: 'mirror', key: tabKey, cols: 80, rows: 24, data: '\x1b[2J\x1b[Hfirst\x1b[24;1H> last' });
        const row = `document.querySelector('.screen.front .xterm-rows > div:last-child')`;
        await until(`${row}?.textContent.includes('last')`, 'the last line of the mirror');
        const promptInView = (scroll) => js(`(() => {
          const pane = document.querySelector('.screen.front');
          if (!['auto', 'scroll'].includes(getComputedStyle(pane).overflowY)) return false;
          if (${scroll}) pane.scrollTop = pane.scrollHeight;
          const p = pane.getBoundingClientRect(), r = ${row}.getBoundingClientRect();
          return r.height > 0 && r.top >= p.top && r.bottom <= p.top + pane.clientHeight + 1;
        })()`);
        assert.equal(await promptInView(true), true, 'can scroll the last line of the mirror into view');
        send('desk', { type: 'mirror', key: tabKey, stale: true });
        await until(`document.querySelector('.screen.front.stale') &&
          getComputedStyle(document.getElementById('screens'), '::after').content.includes('다시 읽는 중') &&
          document.getElementById('screens').scrollTop === 0`, 'the stale warning stays over the visible pane');
        await reach('#hand button:last-child');
        await js(`document.querySelector('#hand button:last-child').click()`);
        await until(`document.getElementById('views').dataset.face === 'flow'`, 'the conversation again');
        // The answer card is taller than the terminal. It must not pull a
        // mirror away from the prompt while the conversation covers it.
        await js(`document.querySelector('#card .cardFoot button:last-child').click()`);
        await until(`document.getElementById('views').dataset.face === 'screen'`, 'back to the same prompt');
        assert.equal(await promptInView(false), true, 'the prompt is still visible after reading the conversation');
        const otherKey = told.tabs.find((t) => t.sid === B).key;
        send('desk', asking({ ...told, front: otherKey }));
        await until(`!document.querySelector('.screen.front.stale') &&
          document.getElementById('views').clientHeight > 0`, 'the other session');
        send('desk', asking({ ...told, front: tabKey }));
        await until(`document.querySelector('.screen.front.stale') &&
          document.getElementById('views').dataset.face === 'screen'`, 'the same mirror again');
        assert.equal(await promptInView(false), true, 'the prompt survives a session change');
        await js(`document.querySelector('#hand button:last-child').click()`);
        await until(`document.getElementById('views').dataset.face === 'flow'`, 'back to the card');
        await size(505);
        assert.deepEqual(unexpected, []);
      } finally {
        dev.detach();
        Desk.prototype.reply = originalReply;
      }
      assert.equal(await js(`document.querySelector('#card .own').value`), '작성 중');
      await js(`document.querySelector('#card .own').focus()`);
      console.log('PASS a reduced keyboard viewport keeps a composing answer in reach and an overlay cancels its earlier touch');
      await wear('off');
      await until(`!document.body.classList.contains('tablet')`, 'ordinary sizing');
      assert.equal(await js(`document.activeElement === document.querySelector('#card .own') && document.activeElement.value`), '작성 중');
      win.setContentSize(1395, 960);
      console.log('PASS tablet sessions keep touch targets reachable and a Korean answer in focus across modes');

      // The sessions page stays alive behind the workspace. Neither the time
      // there nor a press in the previous visit can answer a question.
      const front = told.tabs.find((t) => t.sid === A).key;
      const seat = async (show) => {
        await above(`desk.seat({ show: ${show} })`);
        await until(`document.hidden === ${!show}`, 'sessions visibility');
      };
      const reply = Desk.prototype.reply;
      const replies = [];
      Desk.prototype.reply = async (...args) => {
        replies.push(args);
        return { done: true };
      };
      try {
        await seat(false);
        await sleep(750);
        await seat(true);
        const answer = `document.querySelector('#card .cardFoot .main')`;
        assert.equal(await js(`document.querySelector('#card .own').value`), '작성 중');
        await js(answer + '.click()');
        await sleep(750);
        assert.deepEqual(replies, []);
        await js(answer + '.click()');
        await until(`document.querySelector('#card .cardSay')?.textContent === '전했습니다'`, 'answer after the pause');
        assert.deepEqual(replies, [[front, 'q1', { choices: [{ picked: [], own: '작성 중' }] }]]);
      } finally {
        Desk.prototype.reply = reply;
      }
      console.log('PASS returning to the sessions keeps the answer and starts a fresh pause');

      // A native dialog can answer before the window gets the keyboard back.
      // The answer is for this visit only, even if another visit is focused.
      const stop = Desk.prototype.stop;
      const stopped = [];
      const question = dialog.showMessageBox;
      const focused = win.isFocused.bind(win);
      let active = true;
      Object.defineProperty(win, 'isFocused', { configurable: true, value: () => active && focused() });
      Desk.prototype.stop = async (key) => stopped.push(key);
      try {
        for (const away of [false, true]) {
          let restore;
          dialog.showMessageBox = async () => {
            active = false;
            restore = sleep(80).then(async () => {
              active = true;
              if (away) {
                await seat(false);
                await seat(true);
              }
              win.emit('focus');
            });
            return { response: 1 };
          };
          const ended = await js('desk.stop(' + JSON.stringify(front) + ')');
          await restore;
          assert.equal(ended, !away);
          assert.deepEqual(stopped, [front]);
        }
        // A power event need not change Electron's idea of focus or visibility.
        for (const [emitter, start, end] of [
          [require('electron').powerMonitor, 'lock-screen', 'unlock-screen'],
          [require('electron').powerMonitor, 'suspend', 'resume'],
          [win, 'minimize', 'restore'],
        ]) {
          dialog.showMessageBox = async () => {
            emitter.emit(start);
            emitter.emit(end);
            return { response: 1 };
          };
          assert.equal(await js('desk.stop(' + JSON.stringify(front) + ')'), false, start);
          assert.deepEqual(stopped, [front]);
        }
        dialog.showMessageBox = async () => {
          const other = told.tabs.find((t) => t.sid === B).key;
          for (const key of [other, front]) await js('desk.select(' + JSON.stringify(key) + ')');
          return { response: 1 };
        };
        assert.equal(await js('desk.stop(' + JSON.stringify(front) + ')'), false);
        assert.deepEqual(stopped, [front]);
      } finally {
        delete win.isFocused;
        dialog.showMessageBox = question;
        Desk.prototype.stop = stop;
      }
      console.log('PASS stop waits for focus and discards a confirmation from an earlier visit');

      // A key of the desk stays with the desk, also when it is pressed in the terminal.
      const typed = [];
      ipcMain.on('desk:type', (_event, _key, data) => typed.push(data));
      send('desk', { type: 'mirror', key: front, cols: 80, rows: 24, data: '> ' });
      await js(`[...document.querySelectorAll('#hand .btn')].find((b) => b.textContent === '터미널 보기').click()`);
      await until(`document.querySelector('.screen.front .xterm-helper-textarea')`, 'the terminal');
      await js(`document.querySelector('.screen.front .xterm-helper-textarea').focus()`);
      wc.sendInputEvent({ type: 'char', keyCode: 'a' });
      for (let i = 0; i < 100 && !typed.length; i++) await sleep(20);
      assert.deepEqual(typed, ['a']);
      for (const name of ['J', 'J', 'H', 'H', '0']) key(name, 'control');
      await until(`!document.body.classList.contains('short') && document.getElementById('over').hidden`, 'the desk as it was');
      await sleep(200);
      assert.deepEqual(typed, ['a']);
      console.log('PASS a key of the desk does not go into the terminal it is pressed in');

      // Until the page was drawn twice: what a new size leads to is over by then.
      const drawn = () => js(`new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(() => done(0))); setTimeout(() => done(0), 2000); })`);
      // Who reads the newest line keeps it in view when the width changes, also when
      // the scrolling of a moment ago is only told now.
      key('5', 'alt');
      page.sendInputEvent({ type: 'keyDown', keyCode: '9', modifiers: ['alt'] });
      const gap = `(() => { const l = document.querySelector('.lane.front'); return Math.round(l.scrollHeight - l.scrollTop - l.clientHeight); })()`;
      await js(`[...document.querySelectorAll('#hand .btn')].find((b) => b.textContent === '대화 보기')?.click()`);
      await js(`document.getElementById('views').style.height = '160px'; document.getElementById('views').style.flex = 'none'; document.querySelector('.lane.front').scrollTop = 1e9`);
      await drawn();
      const long = await js(`document.querySelector('.lane.front').scrollHeight`);
      await js(`document.getElementById('views').style.width = '130px'; document.querySelector('.lane.front').dispatchEvent(new Event('scroll'))`);
      await drawn();
      const longer = await js(`document.querySelector('.lane.front').scrollHeight`);
      assert(longer > long + 40, 'The lines got longer: ' + long + ' to ' + longer);
      assert((await js(gap)) < 3, 'The end is in view');
      // Who scrolls up in the moment it changes has left it.
      await js(`document.getElementById('views').style.height = '120px'; document.querySelector('.lane.front').scrollTop -= 60`);
      await drawn();
      assert(await js(gap) >= 60, 'The person stays where they went');
      // And who goes there in the moment it changes has arrived.
      await js(`document.querySelector('.lane.front').scrollTop = 0`);
      await until(`!document.getElementById('toEnd').hidden`, 'the way to the end');
      await js(`document.getElementById('views').style.height = '190px'; document.querySelector('.lane.front').scrollTop = 1e9`);
      await until(`document.getElementById('toEnd').hidden`, 'nothing more to go to');
      await js(`document.getElementById('views').removeAttribute('style')`);
      await drawn();
      console.log('PASS the newest line stays in view when the width changes');

      // The line a person reads is where they left it, whatever happened to the width
      // or the form while it was out of sight. A letter in it is the mark.
      await js(`(() => {
        const lane = () => document.querySelector('.lane.front');
        const words = () => { const w = document.createTreeWalker(lane(), NodeFilter.SHOW_TEXT); const all = []; for (let n; (n = w.nextNode()); ) all.push(n); return all; };
        const down = (n, o) => { const r = document.createRange(); r.setStart(n, o); r.setEnd(n, o + 1); const b = r.getBoundingClientRect(); return b.height ? b.top - lane().getBoundingClientRect().top : null; };
        window.reading = null;
        window.takeLine = () => {
          for (const n of words()) for (let o = 0; o < n.length; o++) { const y = down(n, o); if (y !== null && y >= 0 && /[^\\s]/.test(n.data[o])) return (window.reading = { data: n.data, o, y }).data.slice(o, o + 12); }
        };
        window.lineMoved = () => { const n = words().find((one) => one.data === reading.data); return n ? Math.round(down(n, reading.o) - reading.y) : 'gone'; };
        window.wide = (w, h = 160) => { const s = document.getElementById('views').style; s.flex = 'none'; s.height = h + 'px'; s.width = w + 'px'; };
      })()`);
      const visit = async (n, name) => {
        await js(`document.querySelectorAll('#tabs .tab')[${n}].click()`);
        await until(`document.querySelector('#who h1')?.textContent === '${name}'`, name);
      };
      const batch = () => visit(2, '배치 로그 정리');
      await batch();
      await until(`document.querySelector('.lane.front').textContent.includes('작업3159')`, 'its conversation');
      const seen = async (what, away, back) => {
        await js(`wide(300)`);
        await drawn();
        await js(`document.querySelector('.lane.front').scrollTop = 700`);
        await drawn();
        assert.match(await js(`takeLine()`), /[작업0-9 ]/, 'A line to read');
        await away();
        await drawn();
        await js(`wide(640)`);
        await drawn();
        await back();
        await drawn();
        const far = await js(`lineMoved()`);
        assert(Math.abs(far) <= 1, what + ': the line moved by ' + far + ' px');
      };
      await seen('another session', () => visit(1, '설정 화면 문구'), batch);
      await seen('the overview', () => key('H', 'control'), () => key('H', 'control'));
      await seen('while it is read', () => {}, () => {});
      await seen('the short form and back', () => key('J', 'control'), () => key('J', 'control'));
      // Near the end a taller window shows the end, and the line is still the one read.
      const near = async (what, w, h, from, ...ways) => {
        await js(`wide(${w}, ${h})`);
        await drawn();
        await js(`{ const l = document.querySelector('.lane.front'); l.scrollTop = ${from} < 0 ? l.scrollHeight - l.clientHeight + ${from} : ${from}; }`);
        await drawn();
        await js(`takeLine()`);
        for (const way of ways) {
          await way();
          await drawn();
        }
        const far = await js(`lineMoved()`);
        assert(Math.abs(far) <= 1, what + ': the line moved by ' + far + ' px');
      };
      const J = () => key('J', 'control');
      const H = () => key('H', 'control');
      const ended = async () => assert((await js(gap)) < 3, 'The end is in view');
      const early = `void document.querySelector('.lane.front').scrollHeight; document.querySelector('.lane.front').dispatchEvent(new Event('scroll'))`;
      await near('taller and back', 300, 160, -60, () => js(`wide(300, 400); ${early}`), ended, () => js(`wide(300)`));
      // A scroll can be told before the new size is, and then it is the person's own.
      await near('up and down again while the width changes', 300, 160, 700, () => js(`wide(640); document.querySelector('.lane.front').scrollTop -= 90; ${early}`), async () => assert(Math.abs((await js(`lineMoved()`)) - 90) <= 1, 'The person went 90 px up from the line they read, not ' + (await js(`lineMoved()`))), () => js(`document.querySelector('.lane.front').scrollTop += 90`));
      // More than a screen in that moment is not the person's.
      await near('thrown far while the width changes', 300, 160, 700, () => js(`wide(640); document.querySelector('.lane.front').scrollTop = 0; ${early}`));
      // One size after another, faster than the screen is drawn.
      await near('many sizes at once', 640, 420, 300, J, () => js(`wide(640, 700); ${early}; wide(640, 640); ${early}; wide(500, 420); ${early}; wide(640, 420); ${early}`), J);
      // The short form can be all there is to see. That is not where the person went.
      // `left` is how much of it stays above. The line that was read stood lower than that.
      const fit = (left) => js(`{ const l = document.querySelector('.lane.front'); const s = document.getElementById('views').style; s.height = parseFloat(s.height) + l.scrollHeight - l.clientHeight - ${left} + 'px'; }`);
      await near('the overview from the short form', 640, 420, 300, J, () => fit(60), ended, H, H, ended, J);
      await near('a longer answer in the short form', 640, 420, 300, J, () => fit(60), ended, () => fit(80), ended, () => js(`wide(640, 420)`), J);
      // The end can go out of sight while nothing scrolls, and there is a way to it.
      let scrolled = 0;
      const button = (shown) => until(`document.getElementById('toEnd').hidden === ${!shown}`, shown ? 'the way to the end' : 'the end in sight');
      await near('the end out of sight', 640, 420, 300, J, () => fit(300), async () => (scrolled = await js(`document.querySelector('.lane.front').scrollTop`)), () => fit(scrolled + 20), () => button(false), () => fit(scrolled + 120), () => button(true), () => js(`wide(640, 420)`), J);
      await near('another size in the short form', 640, 420, 300, J, () => fit(60), () => js(`wide(400, 300)`), () => js(`wide(640, 420)`), J);
      // Who opens a stretch in the short form reads there from then on.
      const at = `Math.round(document.querySelector('.lane.front .stretch').getBoundingClientRect().top - document.querySelector('.lane.front').getBoundingClientRect().top)`;
      await js(`wide(300)`);
      await js(`document.querySelector('.lane.front').scrollTop = 700`);
      await drawn();
      key('J', 'control');
      await drawn();
      const stood = await js(at);
      await js(`document.querySelector('.lane.front .stretch').click()`);
      await js(`wide(640)`);
      await drawn();
      const stands = await js(at);
      assert(stood >= 0 && Math.abs(stands - stood) <= 1, 'The line that was pressed moved from ' + stood + ' to ' + stands);
      await js(`document.querySelector('.lane.front .stretch').click()`);
      key('J', 'control');
      await drawn();
      await js(`document.getElementById('views').removeAttribute('style')`);
      await visit(1, '설정 화면 문구');
      // A lane by itself, for what these records do not hold.
      await js(`(() => {
        window.beat = () => new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done))); setTimeout(done, 2000); });
        window.alone = (more) => {
          const view = new LaneView({ onOlder: async () => null, onEnd() {}, ...more });
          const box = document.createElement('div');
          box.style.cssText = 'position:fixed;inset:0 auto auto 0;width:400px;height:200px;display:grid;grid-template:minmax(0,1fr)/minmax(0,1fr)';
          box.append(view.node);
          document.body.append(box);
          view.show(true);
          return { view, box, node: view.node };
        };
        // Where the block with these words stands.
        window.stands = (view, words) => [...view.drawn.values()].find((d) => !d.node.hidden && d.node.textContent.includes(words)).node.getBoundingClientRect().top - view.node.getBoundingClientRect().top;
        window.item = (n, kind, more) => ({ id: n + ':0', at: 1e12 + n * 1000, rev: 1, kind, ...more });
        window.long = (n, words = 160) => Array.from({ length: words }, (_, i) => '말' + (n * 1000 + i)).join(' ');
      })()`);
      // An earlier time is read page by page. The bottom of what is loaded is no end.
      const jumped = await js(`(async () => {
        const page = (n) => ({ start: n, end: n + 1, more: true, items: Array.from({ length: 20 }, (_, i) => item(n * 100 + i, 'say', { text: '지난 말 ' + n + '.' + i })) });
        const { view, box, node } = alone({ onNewer: async (n) => (n < 3 ? page(n) : new Promise(() => {})) });
        await view.open(1, 1e12);
        await beat();
        node.scrollTop = 1e9;
        await beat();
        const from = node.scrollTop;
        const more = node.scrollHeight - from - node.clientHeight;
        box.style.height = '160px';
        await beat();
        const by = node.scrollTop - from;
        box.remove();
        return { more, by };
      })()`);
      assert(jumped.more > 100, 'More was loaded below: ' + jumped.more);
      assert.equal(jumped.by, 0, 'An earlier time stays where it is read');
      // The short form can be so short that earlier words come by themselves. The line that
      // was read in the long one is still the one to go back to.
      const earlier = await js(`(async () => {
        let asked = 0;
        const before = { start: 0, items: Array.from({ length: 12 }, (_, i) => item(1 + i, 'say', { closes: true, text: long(1 + i, 60) })) };
        const { view, box, node } = alone({ onOlder: async () => (asked++ ? null : before) });
        const work = Array.from({ length: 5 }, (_, i) => [item(100 + 2 * i, 'say', { text: long(100 + i) }), item(101 + 2 * i, 'tool', { name: 'Bash', state: 'ok', target: 'a', call: 'c' + i })]).flat();
        view.apply({ reset: true, start: 100, items: [item(90, 'me', { text: '해 줘' }), ...work, ...Array.from({ length: 4 }, (_, i) => item(120 + i, 'say', { closes: true, text: long(120 + i, 60) }))] });
        await beat();
        const line = () => stands(view, '말104000');
        node.scrollTop += line() + 40;
        await beat();
        const from = line();
        view.form(true);
        await beat();
        await beat();
        view.form(false);
        await beat();
        const by = line() - from;
        box.remove();
        return { asked, by: Math.round(by) };
      })()`);
      assert(earlier.asked > 0 && Math.abs(earlier.by) <= 1, 'Earlier words do not take the line away: ' + JSON.stringify(earlier));
      // It is read from its moment, also when the page went away and came back while it was fetched.
      const fetched = await js(`(async () => {
        let give;
        const { view, box, node } = alone({ onNewer: () => new Promise((done) => (give = done)) });
        const opening = view.open(100, 1e12);
        for (const on of [false, true]) {
          view.show(on);
          await beat();
        }
        give({ start: 100, end: 200, more: true, items: Array.from({ length: 9 }, (_, i) => item(100 + i, 'say', { closes: true, text: long(i, 60) })) });
        await opening;
        await beat();
        const at = () => view.drawn.get('100:0').node.getBoundingClientRect().top - node.getBoundingClientRect().top;
        const back = at();
        // And when it came while the page was away.
        const again = view.open(100, 1e12);
        view.show(false);
        give({ start: 100, end: 200, more: true, items: Array.from({ length: 9 }, (_, i) => item(100 + i, 'say', { closes: true, text: long(i, 60) })) });
        await again;
        await beat();
        view.show(true);
        await beat();
        const away = at();
        box.remove();
        return [back, away].map(Math.round);
      })()`);
      assert(fetched.every((one) => Math.abs(one - 12) <= 1), 'The moment asked for is at the top, not at ' + fetched.join(' '));
      // Who has just gone up from the end stays there, also when something new comes
      // before the scroll is told.
      const went = await js(`(async () => {
        const { view, box, node } = alone();
        view.apply({ reset: true, start: 0, items: [item(1, 'say', { closes: true, text: long(1) }), item(2, 'say', { closes: true, text: long(2) })] });
        await beat();
        const by = [];
        for (const comes of [() => view.apply({ items: [item(3, 'say', { closes: true, text: '새 글' })] }), () => view.waiting([{ at: 1e12, text: '보낸 말' }])]) {
          view.toEnd();
          await beat();
          node.scrollTop -= 90;
          const from = node.scrollTop;
          comes();
          await beat();
          by.push(node.scrollTop - from);
        }
        box.remove();
        return by;
      })()`);
      assert(went.every((one) => Math.abs(one) <= 1), 'Who went up is not taken back to the end: ' + went.join(' '));
      // What changes above the line does not move it: longer words, a mark, less of them.
      const steady = await js(`(async () => {
        const { view, box, node } = alone();
        const say = (n, words, rev = 1) => ({ ...item(n, 'say', { closes: true, text: long(n, words) }), rev });
        view.apply({ reset: true, start: 0, items: [say(1, 40), say(2, 160), say(3, 160), say(4, 160)] });
        await beat();
        const at = () => view.drawn.get('3:0').node.getBoundingClientRect().top - node.getBoundingClientRect().top;
        node.scrollTop += at() + 60;
        await beat();
        const from = at();
        const by = [];
        for (const change of [() => view.apply({ items: [say(1, 160, 2)] }), () => view.mark(1e12 + 1500), () => view.mark(0), () => view.apply({ items: [say(1, 10, 3)] })]) {
          change();
          await beat();
          by.push(Math.round(at() - from));
        }
        // Words that wait to be read stand below all blocks. They are read in their place too.
        view.waiting([{ at: 1e12, text: long(8, 400) }]);
        await beat();
        const words = view.ghosts.firstChild;
        const down = () => words.getBoundingClientRect().top - node.getBoundingClientRect().top;
        node.scrollTop += down() + 60;
        await beat();
        const stood = down();
        view.apply({ items: [say(1, 160, 4)] });
        await beat();
        by.push(Math.round(down() - stood));
        // The words are broken anew as well, so the letter at the top is what counts.
        const letter = () => { const r = document.createRange(); r.setStart(words.querySelector('.mine').firstChild, 600); r.setEnd(words.querySelector('.mine').firstChild, 601); return r.getBoundingClientRect().top - node.getBoundingClientRect().top; };
        node.scrollTop += letter() - 4;
        await beat();
        box.style.width = '330px';
        await beat();
        by.push(Math.abs(letter() - 4) <= 24 ? 0 : Math.round(letter() - 4));
        box.style.width = '400px';
        await beat();
        // A mark comes above who is at the end.
        view.waiting([]);
        view.toEnd();
        await beat();
        view.mark(1e12 + 3500);
        await beat();
        by.push(Math.round(node.scrollHeight - node.scrollTop - node.clientHeight));
        view.mark(0);
        await beat();
        // Gone in the frame in which something was opened, and back.
        node.scrollTop = 200;
        await beat();
        view.apply({ items: [item(5, 'agent', { state: 'ok', call: 'x', title: '하위 작업', answer: long(9, 600) }), say(6, 160), say(7, 160)] });
        const line = node.querySelector('summary');
        node.scrollTop += line.getBoundingClientRect().top - node.getBoundingClientRect().top - 20;
        await beat();
        const place = line.getBoundingClientRect().top;
        line.click();
        view.show(false);
        await beat();
        view.show(true);
        await beat();
        by.push(Math.round(line.getBoundingClientRect().top - place));
        // Words that are gone leave the page where it is.
        const parts = (n, rev) => ({ ...say(6, 1, rev), text: Array.from({ length: n }, (_, i) => long(60 + i, 60)).join('\\n\\n') });
        view.apply({ items: [parts(4, 2)] });
        await beat();
        const third = view.drawn.get('6:0').node.querySelectorAll('p')[2];
        node.scrollTop += third.getBoundingClientRect().top - node.getBoundingClientRect().top - 2;
        await beat();
        const left = node.scrollTop;
        view.apply({ items: [parts(1, 3)] });
        await beat();
        by.push(Math.round(node.scrollTop - left));
        // A block that takes another shape takes the letter with it. What stands there is
        // the line from then on.
        view.waiting([{ at: 1e12, text: long(75, 400) }]);
        view.apply({ items: [item(8, 'notice', { status: 'completed', text: long(76, 3) })] });
        await beat();
        node.scrollTop += stands(view, '말76000') - 2;
        await beat();
        view.apply({ items: [item(9, 'tool', { name: 'Bash', state: 'run', target: 'a', call: 'z' })] });
        await beat();
        const under = () => view.ghosts.getBoundingClientRect().top - node.getBoundingClientRect().top;
        const shape = under();
        view.apply({ items: [say(1, 10, 7)] });
        await beat();
        by.push(Math.round(under() - shape));
        view.apply({ items: [say(1, 160, 8)] });
        await beat();
        // The first of three that wait was read by now, and the person is at the second.
        const wait = (n) => ({ at: 1e12 + n, text: long(70 + n, 300) });
        view.waiting([wait(1), wait(2), wait(3)]);
        await beat();
        const second = () => view.ghosts.childNodes[1].getBoundingClientRect().top - node.getBoundingClientRect().top;
        node.scrollTop += second() + 100;
        await beat();
        view.waiting([wait(2), wait(3)]);
        await beat();
        const waits = node.scrollTop;
        view.apply({ items: [say(1, 160, 9)] });
        view.apply({ items: [say(1, 160, 10)] });
        await beat();
        by.push(Math.round(node.scrollTop - waits));
        box.remove();
        return by;
      })()`);
      assert(steady.every((one) => Math.abs(one) <= 1), 'What changes above the line does not move it: ' + steady.join(' '));
      // A stretch of work that stands open is drawn anew with every tool that starts or
      // ends, and its summary has other words each time. Who reads in it, or below, stays.
      const working = await js(`(async () => {
        const tool = (n, state, rev) => ({ ...item(n, 'tool', { name: 'Bash', family: 'shell', state, target: long(n, 1 + (n % 5) * 6), command: 'npm test ' + n, call: 'c' + n }), rev });
        const by = [];
        for (const below of [false, true]) {
          const { view, box, node } = alone();
          const first = [item(1, 'say', { closes: true, text: long(1) }), ...Array.from({ length: 30 }, (_, i) => tool(10 + i, 'ok', 1))];
          view.apply({ reset: true, start: 0, items: below ? [...first, item(90, 'say', { closes: true, text: long(90) }), item(91, 'say', { closes: true, text: long(91) })] : first });
          await beat();
          node.querySelector('.b.run > details > summary').click();
          await beat();
          const line = () => (below ? view.drawn.get('91:0').node : node.querySelector('.b.run .tools').children[20]).getBoundingClientRect().top - node.getBoundingClientRect().top;
          node.scrollTop += line() - 30;
          await beat();
          const from = line();
          for (let n = 0; n < 6; n++) {
            view.apply({ items: below ? [tool(12 + n, 'failed', 2 + n)] : [tool(50 + n, 'run', 1)] });
            await beat();
            if (!below) view.apply({ items: [tool(50 + n, 'ok', 2)] });
            await beat();
            by.push(Math.round(line() - from));
          }
          box.remove();
        }
        return by;
      })()`);
      assert(working.every((one) => Math.abs(one) <= 1), 'Who reads in open work stays while it goes on: ' + working.join(' '));
      // Details that a person opens are what they read next, also when their first line was cut.
      const opened = await js(`(async () => {
        const { view, box, node } = alone();
        const says = (from) => Array.from({ length: 5 }, (_, i) => item(from + i, 'say', { closes: true, text: long(from + i) }));
        view.apply({ reset: true, start: 0, items: [...says(1), item(10, 'agent', { state: 'ok', call: 'x', title: '하위 작업', answer: long(10, 600) }), ...says(20)] });
        await beat();
        const line = node.querySelector('summary');
        const top = () => line.getBoundingClientRect().top - node.getBoundingClientRect().top;
        node.scrollTop += top() + 10;
        await beat();
        line.click();
        await beat();
        const from = top();
        view.show(false);
        await beat();
        view.show(true);
        await beat();
        const by = top() - from;
        // At the end too: what was opened is read from its first line.
        line.click();
        view.apply({ reset: true, start: 0, items: [...says(1), item(10, 'agent', { state: 'ok', call: 'x', title: '하위 작업', answer: long(10, 600) })] });
        await beat();
        const last = node.querySelector('summary');
        const stood = last.getBoundingClientRect().top;
        last.click();
        await beat();
        box.style.height = '170px';
        await beat();
        const end = last.getBoundingClientRect().top - stood;
        box.remove();
        return { from, by, end };
      })()`);
      assert(Math.abs(opened.from + 10) <= 1 && Math.abs(opened.by) <= 1 && Math.abs(opened.end) <= 1, 'Opened details stay: ' + JSON.stringify(opened));
      // The form alone, with no other size to tell of it. All of the short form is in
      // sight, and neither that nor a queue without words is a wish to be at the end.
      const formed = await js(`(async () => {
        const { view, box, node } = alone();
        box.style.height = '400px';
        const work = Array.from({ length: 4 }, (_, i) => [item(10 + 2 * i, 'say', { text: long(i + 1) }), item(11 + 2 * i, 'tool', { name: 'Bash', state: 'ok', target: 'a', call: 'c' + i })]).flat();
        view.apply({ reset: true, start: 0, items: [item(1, 'me', { text: '해 줘' }), ...work, item(30, 'say', { closes: true, text: '다 했습니다' })] });
        await beat();
        node.scrollTop = 900;
        await beat();
        view.form(true);
        await beat();
        const all = node.scrollHeight === node.clientHeight;
        view.waiting([]);
        await beat();
        view.form(false);
        await beat();
        const at = node.scrollTop;
        // With more to read below, the width stays and says nothing.
        view.apply({ items: Array.from({ length: 6 }, (_, i) => item(40 + i, 'say', { closes: true, text: long(40 + i) })) });
        await beat();
        view.form(true);
        const line = node.querySelector('.b.work').getBoundingClientRect().top - node.getBoundingClientRect().top;
        view.form(false);
        const again = node.scrollTop;
        box.remove();
        return { all, at, line: Math.round(line), again };
      })()`);
      assert.deepEqual(formed, { all: true, at: 900, line: 12, again: 900 }, 'The form gives the place back');
      // A folded line under the last, cut line of a long answer is the first whole one.
      const folded = await js(`(async () => {
        const { view, box, node } = alone();
        view.form(true);
        const turn = (n) => [item(n, 'say', { closes: true, text: long(n) }), item(n + 1, 'say', { text: '하는 중' }), item(n + 2, 'tool', { name: 'Bash', state: 'ok', target: 'a', call: 'c' + n })];
        view.apply({ reset: true, start: 0, items: [...turn(1), ...turn(11), ...turn(21), ...turn(31)] });
        await beat();
        const line = node.querySelectorAll('.b.work')[1];
        const top = () => line.getBoundingClientRect().top - node.getBoundingClientRect().top;
        const moved = [];
        for (let above = 4; above < 40; above += 4) {
          node.scrollTop += top() - above;
          await beat();
          const from = top();
          box.style.width = '330px';
          await beat();
          moved.push(Math.round(top() - from));
          box.style.width = '400px';
          await beat();
        }
        box.remove();
        return moved;
      })()`);
      assert(folded.every((by) => Math.abs(by) <= 24), 'A folded line stays: ' + folded.join(' '));
      await drawn();
      console.log('PASS the line a person reads is where they left it');

      // To the project and back, by key and from the header. What was open here is as it was.
      const here = await text('#who h1');
      const input = Desk.prototype.type;
      const heard = [];
      Desk.prototype.type = (_key, data) => heard.push(data);
      const type = (text) => js('desk.type(' + JSON.stringify(told.front) + ',' + JSON.stringify(text) + ')');
      await type('앞');
      key('5', 'alt');
      await until(`!document.body.classList.contains('seated')`, 'the project', above);
      assert.equal(place(), undefined);
      // A late composition or answer cannot reach even the method that
      // selects a terminal or decides which session would get it.
      await type('뒤');
      await type('\r');
      await type('\x1b[?1;2c\r');
      for (const method of ['say', 'reply', 'stop', 'project', 'work', 'connect', 'select', 'create'])
        await assert.rejects(js('desk.' + method + '("gone")'), /세션 화면/);
      assert.deepEqual(heard, ['앞']);
      Desk.prototype.type = input;
      console.log('PASS the hidden sessions page cannot type, send, answer, switch or launch');
      page.sendInputEvent({ type: 'keyDown', keyCode: '9', modifiers: ['alt'] });
      await until(`document.body.classList.contains('seated')`, 'the sessions again', above);
      assert.equal(await text('#who h1'), here);
      await above(`document.getElementById('display').click()`);
      await until(`!document.body.classList.contains('seated') && document.getElementById('dialog').open`, 'what the header asked of the workspace', above);
      await above(`document.getElementById('dialog').close(); document.getElementById('theme').click()`);
      await until(`document.documentElement.style.colorScheme === 'dark'`, 'one theme for both');
      console.log('PASS the way to the project and back keeps the place and wears one theme');

      // The workspace lists what runs, also what has no tab here because nobody
      // opened it, and drops it when it ends. Nothing else happens meanwhile.
      const listed = `[...document.querySelectorAll('#besideList [data-row]')].map((b) => b.dataset.row)`;
      const quiet = await above(listed);
      assert(quiet.length && !quiet.includes(D));
      const alive = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'ignore' });
      running(alive.pid, D, 'C:\\work\\nightly', { kind: 'bg', jobId: 'dddddddd', status: 'busy' });
      await until(`${listed}.includes('${D}')`, 'a session behind the scenes in the list of the workspace', above);
      // Its records are not among the last ones. It opens all the same, and the keys
      // are in its box before the first of them is pressed: an input method needs that.
      await above(`document.querySelector('#besideList [data-row="${D}"]').click()`);
      await until(`document.body.classList.contains('seated')`, 'the session of the row', above);
      assert.equal(await js(`document.querySelector('#who .btn') && document.activeElement.id`), 'words');
      assert.equal(await js(`document.querySelector('#tabs .front').getBoundingClientRect().bottom <= document.getElementById('tabs').getBoundingClientRect().bottom + 1`), true);
      key('5', 'alt');
      await until(`!document.body.classList.contains('seated')`, 'the project again', above);
      fs.rmSync(path.join(config, 'sessions', alive.pid + '.json'));
      alive.kill();
      await until(`!${listed}.includes('${D}')`, 'the end of it', above);
      console.log('PASS the workspace lists a session without a tab while it runs');

      // A way to a session that cannot end by itself does not close the others. The
      // thread that reads begins again after a second, and the page after it broke down.
      const way = (sid) => above(`desk.seat({ session: '${sid}' }).then(() => 'there', (error) => error.message)`);
      reading.terminate();
      await sleep(100);
      assert.match(await Promise.race([way(C), sleep(3000)]), /작업이 멈췄습니다/);
      assert.equal(place(), undefined);
      await sleep(1200);
      page.sendInputEvent({ type: 'keyDown', keyCode: '9', modifiers: ['alt'] });
      await until(`document.body.classList.contains('seated')`, 'the sessions after the thread ended', above);
      key('5', 'alt');
      await until(`!document.body.classList.contains('seated')`, 'the project after it', above);
      wc.forcefullyCrashRenderer();
      await sleep(15);
      assert.equal(await Promise.race([way(C), sleep(8000)]), 'there');
      assert.notEqual(place(), undefined);
      assert.equal(await text('#who h1'), '배치 로그 정리');
      console.log('PASS a way to a session always ends, and leaves the next one free');

      assert.deepEqual(errors, []);
      clearTimeout(guard);
      fs.writeFileSync(path.join(dir, 'passed'), '');
      app.exit(0);
    } catch (error) {
      if (errors.length) console.error('Renderer errors:', errors);
      fail(error);
    }
  });
});
require('../src/app.cjs');
