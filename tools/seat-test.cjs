'use strict';
// The place the workspace gives to one more view in its main window, with real
// projects behind it. A plain page stands in for the sessions: no record of
// Claude Code is read, no session is started and no model is called.
const { app, dialog, ipcMain, BaseWindow, WebContentsView, screen } = require('electron');
const { setTimeout: wait } = require('node:timers/promises');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'Weave 자리 '));
const projects = ['기본 작업', '다음 작업', '셋째 작업', '넷째 작업'].map((name) => {
  const cwd = path.join(temp, name);
  fs.mkdirSync(cwd);
  return cwd;
});
app.setPath('userData', path.join(temp, 'profile'));
if (process.platform === 'linux') app.requestSingleInstanceLock = () => true;
require('../src/core/policy.cjs').binaries = () => ({ claude: null, codex: null, git: null });
const hosts = [];
// What a page asks by itself can hide that nobody told it.
let deaf = false;
const bind = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, handler) =>
  bind(channel, (event, key, arg) =>
    deaf && key === 'seat' ? { ok: true } : handler(event, key, arg)
  );
const workspace = require('../src/core/workspace.cjs');
workspace.Workspace = class extends workspace.Workspace {
  constructor(opts) {
    super(opts);
    this.typed = [];
    hosts.push(this);
  }
  input(data) {
    this.typed.push(data);
  }
  start() {
    assert.fail('Unexpected agent launch');
  }
  review() {
    assert.fail('Unexpected model request');
  }
};
function fail(error) {
  // Also while the expected crashes keep the console quiet.
  process.stderr.write((error?.stack || error) + '\n');
  app.exit(1);
}
let done = false;
process.on('uncaughtException', fail);
process.on('unhandledRejection', fail);
const timeout = setTimeout(() => fail(Error('Seat test timed out')), 60000);
dialog.showErrorBox = (title, message) => fail(title + ' / ' + message);
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [projects[hosts.length]] });
const questions = [];
let answer = 2;
let pause = null;
dialog.showMessageBox = async (_window, options) => {
  questions.push(options);
  await pause;
  return { response: answer, checkboxChecked: false };
};
app.once('quit', () => {
  if (!done) process.exitCode = 1;
  try {
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 4 });
  } catch (error) {
    // Chromium may still own its cache files until the Windows process exits.
    if (process.platform !== 'win32' || !['EBUSY', 'EPERM', 'ENOTEMPTY'].includes(error.code))
      throw error;
    console.warn('Temporary Chromium profile still in use:', error.code);
  }
});
const js = (wc, code) => wc.executeJavaScript(code, true);
const call = (wc, method, arg) => js(wc, `desk.${method}(${JSON.stringify(arg)})`);
async function until(wc, expr) {
  for (let i = 0; i < 300; i++) {
    if (await js(wc, expr)) return;
    await wait(25);
  }
  throw Error('Timed out waiting for ' + expr);
}
async function reached(check, what) {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await wait(25);
  }
  throw Error('Not reached: ' + what);
}

const EARLY = '--open=0a1b2c3d-0000-4000-8000-00000000000e';
// A page that breaks down twice in a minute closes its project.
async function breakDown(page, host) {
  const say = console.error;
  console.error = () => {};
  for (let i = 0; i < 2 && !page.isDestroyed(); i++) {
    const loaded = new Promise((resolve) => page.once('did-finish-load', resolve));
    page.forcefullyCrashRenderer();
    await Promise.race([loaded, reached(() => host.disposed, 'the project closed')]);
    await wait(100);
  }
  await reached(() => host.disposed, 'the project closed after a second crash');
  console.error = say;
}
// What src/app.cjs seats, reduced to what the window asks of it.
const part = { waits: [], rows: [], usage: null, shared: [], read: [], turned: [], themes: [], letters: [], asked: [], put: [], said: [], ended: 0 };
const guest = {
  begin(given) {
    part.given = given;
    part.view = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true } });
    part.view.webContents.loadURL('data:text/html,<title>seat</title><input autofocus>');
    return {
      view: part.view,
      waits: () => part.waits,
      rail: (folder) => part.rows.map((r) => ({ ...r, near: r.at === folder })),
      usage: () => part.usage,
      share: (next) => part.shared.push(next),
      async read(sid) {
        if (sid === 'sgone') throw Error('세션 기록을 찾지 못했습니다.');
        if (sid === 'slong') await new Promise((resolve) => (part.opened = resolve));
        part.read.push(sid);
      },
      road: () => part.road || null,
      turned: () => part.turned.push(given.shown()),
      interrupt() {},
      asked: (argv) => part.asked.push(argv),
      async put(sid) {
        part.put.push(sid);
        return '부른 세션';
      },
      say: (why) => part.said.push(why),
      wear({ dark, font, tablet }) {
        part.tablet = tablet;
        part.themes.push(dark);
        part.letters.push(font);
      },
      end: () => part.ended++,
    };
  },
};

async function run(win) {
  const root = win.webContents;
  let focused = win;
  // While a page of it loads, the main window says that it has the focus too.
  let both = false;
  Object.defineProperty(win, 'isFocused', { value: () => focused === win || both });
  const on = () => win.contentView.children.includes(part.view);
  const top = () => win.contentView.children.at(-1);
  const alt = (wc, keyCode) => wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers: ['alt'] });
  const seated = "document.body.classList.contains('seated')";
  await until(root, "document.querySelector('#welcome')?.offsetWidth > 0");
  await until(root, "!$('openSeat').hidden");
  assert.equal(part.given.dir, path.join(temp, 'profile', 'desk'));
  // A second start that came before they were there is not lost.
  assert.deepEqual(part.given.argv, ['Weave.exe', EARLY]);
  assert.deepEqual(part.themes, [false], 'It is told the theme from the start');
  assert.equal(on(), false);
  // What waits in the sessions is in sight before a project is open, and one press away.
  const opened = Date.now();
  const waits = (n, kind, minutes) => ({ id: 's:s' + n, session: 's' + n, kind, name: '세션 ' + n, text: '상태 ' + n, since: opened - minutes * 60000 });
  const turn = "!$('allIssues').hidden && $('allIssues').innerText.replace(/\\s+/g, ' ').trim()";
  assert.equal(await js(root, "$('allIssues').hidden"), true);
  part.waits = [waits(1, 'ask', 3)];
  part.given.tell();
  await until(root, turn + " === '내 차례 1'");
  await js(root, "$('allIssues').click()");
  await until(root, seated);
  assert.deepEqual(part.read.splice(0), ['s1']);
  alt(part.view.webContents, '5');
  await until(root, '!' + seated);
  part.waits = [];
  part.given.tell();
  await until(root, "$('allIssues').hidden");
  part.turned.length = 0;

  // Only the active local project can move its own window. Re-read the
  // work area on selection and put the desktop back on exit.
  const before = win.getNormalBounds();
  const display = (await call(root, 'tablet', { op: 'list' })).find((d) => d.current);
  assert(display);
  const area = screen.getDisplayMatching(before).workArea;
  assert.deepEqual([display.width, display.height], [area.width, area.height]);
  assert.equal(display.split, display.width >= 1204 && display.height >= 600);
  await assert.rejects(call(root, 'tower', { op: 'show' }), /기본 창/);
  await assert.rejects(call(root, 'tablet', { op: 'right', target: display.target + 'x' }));
  await assert.rejects(call(root, 'tablet', { op: 'left', target: display.target, x: 10 }));
  await assert.rejects(call(root, 'tablet', { op: 'other' }));
  assert.deepEqual(win.getNormalBounds(), before);
  focused = null;
  await assert.rejects(call(root, 'tablet', { op: 'here' }));
  focused = win;
  await js(root, "$('display').click(); $('tabletSettings').click()");
  await until(root, "!!$('tabletRight')");
  assert.equal(await js(root, "$('tabletRight').disabled"), !display.split);
  await js(root, display.split ? "$('tabletRight').click()" : "$('tabletHere').click()");
  await until(root, "document.body.classList.contains('tablet') && !$('dialog').open");
  assert.deepEqual(win.getMinimumSize(), [780, 600]);
  assert.equal(part.tablet, true);
  await until(root, "!$('openTower').hidden");
  await js(root, "$('openTower').click()");
  await until(root, "$('dialog').open && $('towerLink')?.type === 'password'");
  await js(root, "$('dialog').close()");
  if (display.split) {
    const split = win.getNormalBounds();
    assert.ok(split.width >= 780 && split.width <= display.width - 424);
    assert.equal(split.x + split.width, area.x + area.width);
  } else assert.deepEqual(win.getNormalBounds(), before);
  await call(root, 'tablet', { op: 'off' });
  await until(root, "!document.body.classList.contains('tablet')");
  assert.deepEqual(win.getMinimumSize(), [1030, 700]);
  // The original desktop can be larger than today's work area on a CI VM.
  const restored = win.getNormalBounds();
  for (const [pos, size, min] of [['x', 'width', 1030], ['y', 'height', 700]]) {
    const extent = Math.max(min, Math.min(area[size], before[size]));
    const end = area[pos] + area[size] - extent;
    assert.equal(restored[size], extent);
    assert.equal(restored[pos], Math.max(area[pos], Math.min(end, before[pos])));
  }
  assert.equal(part.tablet, false);
  console.log('PASS the current display offers only layouts that fit and restores the desktop within its work area');

  await js(root, "document.querySelector('#choose').click()");
  await until(root, "!!document.querySelector('.xterm')");
  const [first] = hosts;
  await call(root, 'note', '자리를 비우기 전');
  const arrivals = [];
  const send = root.send.bind(root);
  root.send = (type, payload) => {
    if (type === 'arrival') arrivals.push(payload.presence || 'arrival');
    return send(type, payload);
  };
  await js(root, "desk.input('before')");
  await reached(() => first.typed.length === 1, 'input to the project in front');

  // Going to the sessions is leaving the project.
  await js(root, "$('openSeat').click()");
  await until(root, seated);
  assert(on());
  assert.deepEqual([arrivals, part.turned], [['away'], [true]]);
  assert.equal(first.isCurrent(), false);
  assert.equal(first.isForeground(), false);
  await js(root, "desk.input('behind')");
  // The page behind can take the focus, by a click on an empty place of the
  // header or by loading again. The keys go back to where the person types.
  const given = [];
  const guestPage = part.view.webContents;
  const take = guestPage.focus.bind(guestPage);
  await wait(300);
  guestPage.focus = () => (given.push('focus'), take());
  root.emit('focus');
  await reached(() => given.length > 0, 'the keys back at the sessions');
  for (const key of ['open', 'start', 'goal', 'autopilot', 'delegate', 'reveal'])
    await assert.rejects(call(root, key, {}), /현재 프로젝트에서 다시 요청하세요/, key);
  first.record('PostToolUse', { tool: 'Edit' });
  await wait(100);
  assert.deepEqual(first.typed, ['before']);
  // A return: the project says what happened meanwhile.
  alt(part.view.webContents, '5');
  await until(root, '!' + seated);
  assert.equal(on(), false);
  await until(root, "!$('returnInfo').hidden && $('returnInfo').textContent.includes('새 기록 1건')");
  assert.deepEqual(part.turned, [true, false]);
  assert.equal(first.isForeground(), true);
  await js(root, "desk.input('after')");
  await reached(() => first.typed.length === 2, 'input after the return');
  assert.deepEqual(first.typed, ['before', 'after']);
  console.log('PASS behind the sessions a project is away: no input, no request, and a return with what is new');

  // The number of what waits stays in the header over the sessions, too.
  part.waits = [waits(1, 'ask', 3), waits(2, 'done', 9), waits(3, 'stuck', 1)];
  part.given.tell();
  await until(root, turn + " === '내 차례 3'");
  alt(root, '9');
  await until(root, seated + ' && ' + turn + " === '내 차례 3'");
  part.waits = [];
  part.given.tell();
  // The rest of the header belongs to the project and goes back to it first.
  await js(root, "$('workMenu').click()");
  await until(root, '!' + seated + " && $('dialog').open");
  // Left open, that dialog makes the header deaf. A press on it still leads back.
  await part.given.bring();
  await until(root, seated);
  for (const type of ['mouseDown', 'mouseUp'])
    root.sendInputEvent({ type, x: 500, y: 12, button: 'left', clickCount: 1 });
  await until(root, '!' + seated + " && $('dialog').open");
  await js(root, "$('dialog').close()");
  await js(root, "$('theme').click()");
  await reached(() => part.themes.at(-1) === true, 'one theme');
  const dressed = part.themes.length;
  await js(root, "localStorage.setItem('weave-ui-size', '17'); seat.letters()");
  await reached(() => part.letters.at(-1) === 17, 'one size of letters');
  const sized = part.letters.length;
  console.log('PASS the header counts who waits, leads back to the project for its own things and passes the theme on');

  await require('./tablet-seat.cjs')({
    win, root, first, part, arrivals, js, call, until, reached, alt, top,
    focus: (active) => { focused = active ? win : null; },
  });

  // A session the project itself runs belongs to it: known by its process, or by the
  // conversation. The way there leads to its terminal.
  const row = { pid: 4242, sid: '0a1b2c3d-0000-4000-8000-00000000000a' };
  assert.equal(part.given.ours(row), false);
  first.pty = { pid: 4242 };
  assert.equal(part.given.ours(row), true);
  first.pty = { pid: 1 };
  first.pending = row.sid;
  assert.equal(part.given.ours(row), true);
  first.seen = true;
  const elsewhere = { ...row, pid: 7 };
  assert.equal(part.given.ours(elsewhere), false, 'What it waited for is not what it runs');
  first.journal.data.session = row.sid;
  assert.equal(part.given.ours(row), true);
  // The same process after /clear, and another one with a number of its own.
  assert.equal(part.given.ours({ pid: row.pid, sid: 'x' }), true);
  assert.equal(part.given.ours({ pid: 4243, sid: 'x' }), false);
  // Its conversation can be read on the other screen.
  first.pty.pid = 4242;
  part.given.tell();
  await until(root, "!$('readTalk').hidden");
  // The records of another Claude profile are not read there.
  const configured = first.routing.settings;
  first.routing.settings = { ...configured, profile: path.join(temp, 'another') };
  part.given.tell();
  await until(root, "$('readTalk').hidden");
  first.routing.settings = configured;
  part.given.tell();
  await until(root, "!$('readTalk').hidden");
  await js(root, "$('readTalk').click()");
  await until(root, seated);
  assert.deepEqual(part.read.splice(0), [row.sid]);
  await part.given.bring();
  part.given.work({ row, cwd: projects[0] });
  assert.equal(on(), false);
  assert.equal(first.isForeground(), true);
  first.pty = null;
  first.seen = false;
  first.pending = first.journal.data.session = null;
  // Others that run in its folder are one step away.
  const other = (n, more) => ({ sid: 's' + n, name: '세션 ' + n, tone: 'rest', state: '쉬는 중', folder: 'api', at: '', ...more });
  part.rows = [other(1), other(2, { tone: 'wait', state: '답 필요' }), other(3, { at: projects[0] })];
  part.usage = { at: Date.now(), rows: [{ label: '5시간', left: 62, reset: Date.now() + 3600000 }] };
  part.given.tell();
  const rail = "[...document.querySelectorAll('#besideList .railRow')].map((b) => [b.className.split('tone-')[1], b.innerText.replace(/\\s+/g, ' ').trim()])";
  await until(root, "document.querySelectorAll('#besideList .railRow').length === 3");
  // A window of 1020 pixels or less has no room for the rail. On a small screen
  // the page is made smaller instead.
  root.setZoomFactor(Math.min(1, win.getContentSize()[0] / 1480));
  await until(root, "$('besideList').getBoundingClientRect().width > 0");
  assert.deepEqual(await js(root, rail), [['rest', '✓ 세션 1 api'], ['wait', '! 세션 2 api'], ['rest', '✓ 세션 3 이 폴더']]);
  assert.match(await js(root, "$('railLimits').innerText"), /구독 잔여\s*5시간\s*62%/);
  // The other screen gets the same: the projects by name and state, and what is left.
  assert.deepEqual(part.shared.at(-1).projects.map((p) => [p.name, p.tone]), [['기본 작업', 'off']]);
  assert.equal(part.shared.at(-1).limits.rows[0].left, 62);
  assert.equal(first.flight.meter.windows.five_hour, undefined, 'What is shown is no reading for the autopilot');
  // A status line names no account. A project whose account is known does not show it.
  const { settings } = first.routing;
  first.routing.settings = { ...settings, scope: 'personal' };
  part.given.tell();
  await until(root, "$('railLimits').hidden");
  first.routing.settings = settings;
  part.given.tell();
  await until(root, "!$('railLimits').hidden");
  // The keyboard stays on the same session when the list is drawn again.
  // The project takes the focus itself once, a moment after it came to the front.
  await until(root, "document.activeElement.id === 'setupRouting'");
  await js(root, "globalThis.kept = document.querySelectorAll('#besideList .railRow')[2]; kept.focus()");
  part.rows = [other(3, { at: projects[0], tone: 'work' }), other(1)];
  part.given.tell();
  await until(root, "document.querySelectorAll('#besideList .railRow').length === 2");
  assert.equal(await js(root, 'document.activeElement.dataset.row'), 's3');
  // The row is the same one, so a press that is on its way reaches it.
  assert(await js(root, 'document.activeElement === kept'));
  // A session that cannot be opened leaves the person where they are and says why.
  part.rows = [other('gone')];
  part.given.tell();
  await until(root, "$('besideList').children.length === 1");
  await js(root, "$('besideList').firstChild.click()");
  await until(root, "document.body.innerText.includes('세션 기록을 찾지 못했습니다')");
  assert.equal(await js(root, seated), false);
  // One that takes long to open does not fetch back a person who went on.
  part.rows = [other('long')];
  part.given.tell();
  await until(root, "$('besideList').firstChild.dataset.row === 'slong'");
  await js(root, "$('besideList').firstChild.click()");
  await reached(() => part.opened, 'the session on its way');
  part.given.project(part.shared.at(-1).projects[0].id);
  part.opened();
  await reached(() => part.read.includes('slong'), 'the session opened');
  assert.equal(await js(root, seated), false);
  // The site answers from here, without a network.
  const { Reader } = require('../src/core/browser.cjs');
  const make = Reader.prototype.create;
  Reader.prototype.create = function () {
    make.call(this);
    const page = () =>
      new Response('<input autofocus>', { headers: { 'content-type': 'text/html' } });
    this.view.webContents.session.protocol.handle('https', page);
  };
  await call(root, 'browse', {
    address: 'https://example.com/',
    bounds: { x: 300, y: 300, width: 200, height: 200 },
  });
  const site = win.contentView.children.at(-1);
  assert.equal(site.webContents.getURL(), 'https://example.com/');
  // Nor one who began to type where they are. A key that goes there waits with
  // the page, and the other one gives the wait up.
  const press = (keyCode, ...modifiers) => {
    if (keyCode === 'web') site.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'a' });
    else if (keyCode === 'mouse')
      for (const type of ['mouseDown', 'mouseUp'])
        root.sendInputEvent({ type, x: 700, y: 400, button: 'left', clickCount: 1 });
    else if (keyCode === 'HangulMode')
      root.emit('before-input-event', {}, { type: 'keyDown', key: keyCode, code: 'Lang1' });
    else
    for (const type of ['keyDown', 'keyUp']) root.sendInputEvent({ type, keyCode, modifiers });
    return wait(60);
  };
  // The key that gives up means nothing to the project, whose own Alt+5 moves the focus.
  await js(root, "globalThis.heard = []; addEventListener('keydown', (e) => heard.push(e.code), true); 0");
  for (const [keys, comes] of [
    [[['a']], false],
    [[['9', 'alt']], true],
    [[['9', 'alt'], ['9', 'alt']], true],
    [[['5', 'alt']], false],
    [[['9', 'alt'], ['b']], false],
    [[['mouse']], false],
    // The page in the built-in browser is a view of its own.
    [[['web']], false],
    // The keyboard is only made ready for what comes.
    [[['HangulMode']], true],
  ]) {
    let there;
    part.opened = null;
    part.road = new Promise((resolve) => (there = resolve));
    await js(root, "$('besideList').firstChild.click()");
    await reached(() => part.opened, 'the session on its way');
    for (const key of keys) await press(...key);
    assert.equal(on(), false, 'Nothing comes before the page is there');
    part.opened();
    part.road = null;
    there();
    await wait(60);
    assert.equal(on(), comes, JSON.stringify(keys));
    if (comes) part.given.project(part.shared.at(-1).projects[0].id);
  }
  assert.deepEqual(await js(root, 'heard.filter((code) => /^Digit/.test(code))'), []);
  await call(root, 'hide');
  // Another program that names a session waits like a press, and a failure is
  // told where the person is.
  for (const typed of [false, true]) {
    let there;
    const brought = part.given.bring(new Promise((resolve) => (there = resolve)));
    if (typed) await press('c');
    there();
    await brought;
    assert.equal(on(), !typed);
    if (!typed) part.given.project(part.shared.at(-1).projects[0].id);
  }
  await part.given.bring(Promise.reject(Error('없는 세션입니다.')));
  assert.equal(on(), false);
  await until(root, "document.body.innerText.includes('없는 세션입니다')");
  part.read.length = 0;
  // One session in two processes is one row, however often it is drawn.
  for (const state of ['a', 'b', 'c']) {
    part.rows = [other(1, { state }), other(1, { state }), other(3, { state })];
    part.given.tell();
    await until(root, `$('besideList').lastChild.title.includes('\\n${state}\\n')`);
    assert.equal(await js(root, "$('besideList').children.length"), 2);
  }
  // More than the rail holds: those who wait and those of this folder stay.
  part.rows = [...Array(12)].map((_, i) => other(i, i === 10 ? { tone: 'wait' } : i === 11 ? { at: projects[0] } : {}));
  part.given.tell();
  await until(root, "document.querySelectorAll('#besideList .railRow').length === 8 && !$('besideMore').hidden");
  assert.match(await js(root, "$('beside').innerText"), /세션 10[\s\S]*세션 11[\s\S]*외 4개/);
  await js(root, "[...document.querySelectorAll('#besideList .railRow')].find((b) => b.innerText.includes('세션 10')).click()");
  await until(root, seated);
  assert.deepEqual(part.read, ['s10']);
  part.given.project(part.shared.at(-1).projects[0].id);
  await until(root, '!' + seated);
  assert.equal(first.isForeground(), true);
  assert.throws(() => part.given.project('x'), /닫힌 프로젝트/);
  root.setZoomFactor(1);
  await part.given.bring();
  console.log('PASS both screens list the projects, the sessions beside them and what is left, and lead to each');
  // The folder of a session opens as a project only when the person says so.
  answer = 0;
  questions.length = 0;
  part.given.work({ row: null, cwd: projects[1] });
  await reached(() => questions.length === 1, 'the question about the folder');
  assert.match(questions[0].message + questions[0].detail, new RegExp('신뢰하나요[\\s\\S]*' + path.basename(projects[1])));
  await wait(150);
  assert.equal(hosts.length, 1);
  answer = 2;
  assert.throws(() => part.given.work({ row: null, cwd: path.join(temp, '없는 폴더') }), /지금은 없습니다/);
  assert.throws(() => part.given.work({ row: null, cwd: '\\\\server\\share' }), /이 PC의 폴더가 아닙니다/);
  assert.throws(() => part.given.work({ row: null, cwd: '//server/share' }), /이 PC의 폴더가 아닙니다/);
  await assert.rejects(call(root, 'openFolder', { id: 'x' }), /세션에서 다시 여세요/);
  // A dialog the person left open keeps what is in it.
  await js(root, "$('workMenu').click()");
  await until(root, "$('dialog').open");
  part.given.work({ row: null, cwd: projects[1] });
  await wait(150);
  assert.equal(questions.length, 1);
  assert.equal(await js(root, "$('dialog').open"), true);
  await js(root, "$('dialog').close()");
  console.log('PASS a session of a project is spoken to there, and the folder of another opens only with consent');

  // Another project comes in front of the sessions when the person picks it.
  // Until it is open the window stays with it. The sessions come after.
  let go;
  pause = new Promise((resolve) => (go = resolve));
  part.given.work({ row: null, cwd: projects[1] });
  await reached(() => questions.length === 2, 'the question about the second folder');
  await part.given.bring();
  await wait(100);
  assert.equal(on(), false);
  pause = null;
  go();
  await reached(() => hosts.length === 2 && on(), 'the folder of a session as a second project, and then the sessions');
  const second = hosts[1];
  part.given.work({ row: null, cwd: projects[1] });
  await reached(() => second.isForeground(), 'the second project in front');
  const beside = win.contentView.children.at(-1).webContents;
  await until(beside, "!$('openSeat').hidden && document.documentElement.dataset.theme === 'dark'");
  // What waits in the projects and in the sessions is one list, first in both rails:
  // an answer, what is stuck, a decision, and turns that ended.
  first.phase = 'failed';
  part.waits = [waits(1, 'ask', 3), waits(2, 'done', 9)];
  part.given.tell();
  const list = (box) => "[...document.querySelectorAll('" + box + " .railRow')].map((b) => [...b.children].map((n) => n.textContent).join('|'))";
  const lines = ['!|세션 1|3분 전|상태 1', '✕|기본 작업|방금|프로젝트 · 세션 멈춤', '✓|세션 2|9분 전|상태 2'];
  await until(beside, "document.querySelectorAll('#waits .railRow').length === 3 && !$('waits').hidden");
  assert.deepEqual(await js(beside, list('#waits')), lines);
  assert.equal(await js(beside, turn), '내 차례 3');
  // The other screen gets those of the projects, and puts its own beside them.
  assert.deepEqual(part.shared.at(-1).waits.map((r) => [r.kind, r.name, r.signal]), [['stuck', '기본 작업', 'stopped']]);
  part.read.length = 0;
  // The dialog has them first, with every other state of the projects after them.
  await js(beside, "$('allIssues').click()");
  await until(beside, "$('dialog').open && document.querySelectorAll('#inboxRows .issue').length === 3");
  assert.deepEqual(await js(beside, "[...document.querySelectorAll('#inboxRows .issue')].map((b) => b.querySelector('.issueNo').textContent + '|' + b.querySelector('.issueText').firstElementChild.textContent)"), ['내 차례|세션 1 · 세션', '내 차례|기본 작업 · 미분류 Claude', '내 차례|세션 2 · 세션']);
  await js(beside, "document.querySelectorAll('#inboxRows .issue')[2].click()");
  await until(beside, seated);
  assert.deepEqual(part.read.splice(0), ['s2']);
  // Ctrl+0 goes from one to the next on any page, and to those it passed after the others.
  const ctrl = (wc) => wc.sendInputEvent({ type: 'keyDown', keyCode: '0', modifiers: ['control'] });
  alt(part.view.webContents, '5');
  await until(beside, '!' + seated);
  ctrl(beside);
  await until(beside, seated);
  assert.deepEqual(part.read.splice(0), ['s1']);
  arrivals.length = 0;
  assert.equal((await part.given.next()).project, part.shared.at(-1).projects.find((p) => p.name === '기본 작업').id);
  assert.equal(on(), false);
  assert.equal(first.isForeground(), true);
  // The project on screen is not in its own list. It is in that of the others.
  part.given.tell();
  await until(root, "document.querySelectorAll('#waits .railRow').length === 2");
  assert.deepEqual(await js(root, list('#waits')), [lines[0], lines[2]]);
  assert.deepEqual(await js(beside, list('#waits')), lines);
  ctrl(root);
  await until(root, seated);
  assert.deepEqual(part.read.splice(0), ['s2'], 'The one that was passed comes after the others');
  part.waits = [waits(1, 'ask', 3)];
  assert.equal((await part.given.next()).session, 's1');
  // What it waited for can be over by the time of the press. The project is still there.
  const gone = { ...part.shared.at(-1).waits[0] };
  first.phase = 'idle';
  await part.given.meet(gone);
  assert.equal(first.isForeground(), true);
  // Who gives up a return is not told that it was missed.
  const { flight } = first;
  let told = null;
  flight.cancel = () => (told = first.left);
  first.left = true;
  await call(root, 'autopilot', false);
  assert.equal(told, false);
  delete flight.cancel;
  part.waits = [];
  part.given.tell();
  await until(root, "$('waits').hidden && $('allIssues').hidden");
  part.said.length = 0;
  ctrl(root);
  await until(root, "document.body.innerText.includes('나를 기다리는 것이 없습니다.')");
  part.given.project(part.shared.at(-1).projects.find((p) => p.name !== '기본 작업').id);
  await reached(() => second.isForeground(), 'the second project again');
  console.log('PASS what waits in the projects and in the sessions is one list, and one key goes through it');
  // A page that is covered has no use for the keys.
  await wait(300);
  let back = 0;
  const own = beside.focus.bind(beside);
  beside.focus = () => (back++, own());
  root.emit('focus');
  await reached(() => back > 0, 'the keys back at the project in front');
  await js(beside, "$('openSeat').click()");
  await until(beside, seated);
  assert.equal(top(), part.view);
  await call(beside, 'switchWork', { id: (await call(beside, 'worklist')).items[0].id }).catch(() => {});
  assert.equal(on(), true, 'A page behind the sessions cannot take the window');

  // The project behind it breaks down for good. The person who types to a
  // session stays there, and the other project waits behind.
  const errors = console.error;
  console.error = () => {};
  const id = beside.id;
  given.length = 0;
  deaf = true;
  for (let i = 0; i < 2 && !beside.isDestroyed(); i++) {
    const loaded = new Promise((resolve) => beside.once('did-finish-load', resolve));
    beside.forcefullyCrashRenderer();
    await Promise.race([loaded, reached(() => second.disposed, 'the project closed')]);
    // After the first time it is back, and its header knows about the sessions.
    if (!i) await until(beside, "typeof $ === 'function' && !$('openSeat').hidden && " + seated);
    await wait(100);
  }
  await reached(() => second.disposed, 'the project closed after a second crash');
  deaf = false;
  console.error = errors;
  assert(beside.isDestroyed() || beside.id === id);
  assert.equal(top(), part.view);
  assert(given.length > 0, 'The keys were given back to the sessions');
  assert.match(part.said.at(-1), /화면이 중단되어/);
  assert.equal(first.isForeground(), false);
  await js(root, "desk.input('late')");
  await wait(50);
  assert.deepEqual(first.typed, ['before', 'after']);
  alt(part.view.webContents, '9');
  await reached(() => first.isForeground(), 'the first project again');
  assert.equal(on(), false);
  console.log('PASS a project that breaks down behind the sessions does not take the keys of the person');

  // A project in a window of its own keeps working beside the sessions.
  await js(root, 'safe(() => desk.open())()');
  await reached(() => hosts.length === 3, 'a third project');
  const third = hosts[2];
  await reached(() => third.isForeground(), 'the third project in front');
  const aside = win.contentView.children.at(-1).webContents;
  await until(aside, "!!document.querySelector('.xterm') && !$('openSeat').hidden");
  await call(aside, 'floatWork', { id: (await call(aside, 'worklist')).self });
  const side = BaseWindow.getAllWindows().find((w) => w !== win);
  assert(side, 'The project has a window of its own');
  Object.defineProperty(side, 'isFocused', { value: () => focused === side });
  await part.given.bring();
  assert(on());
  focused = side;
  side.focus();
  aside.focus();
  // The guest just took Chromium focus in the other window. Let its
  // pending OS focus event pass before setting the controlled winner.
  await until(aside, 'document.hasFocus()');
  side.emit('focus');
  assert.equal(third.isForeground(), true);
  assert.equal(first.isForeground(), false);
  await reached(() => side.isVisible() && !side.isMinimized(), 'the detached window on screen');
  await call(aside, 'tablet', { op: 'here' });
  await until(aside, "document.body.classList.contains('tablet')");
  assert.equal(await js(aside, "$('openTower').hidden"), true);
  await assert.rejects(call(aside, 'tower', { op: 'show' }), /기본 창/);
  await call(aside, 'tablet', { op: 'off' });
  await js(aside, "$('openSeat').click()");
  await wait(50);
  assert(on(), 'Its button shows the sessions and never puts them away');
  // Projects came and went in the dark. A page that has not said its theme yet
  // did not turn the light on.
  assert(part.themes.length >= dressed && !part.themes.slice(dressed - 1).includes(false));
  // Nor did one that had no place in the window yet change the size of the letters.
  assert(part.letters.slice(sized - 1).every((size) => size === 17), String(part.letters));
  // Its header is its own, and its theme too.
  const { y } = part.view.getBounds();
  const worn = part.themes.at(-1);
  await call(aside, 'seat', { top: y - 9, theme: worn ? 'light' : 'dark' });
  assert.equal(part.view.getBounds().y, y);
  assert.equal(part.themes.at(-1), worn);
  // The size that one project gives up is gone for all of them. From here on it
  // goes by the width of the window, which a page without a place does not have.
  const free = await js(root, "localStorage.getItem('weave-ui-size') === '17' && (innerWidth < 1200 ? 13 : 14)");
  await js(aside, "localStorage.removeItem('weave-ui-size')");
  await reached(() => part.letters.at(-1) === free, 'the size of the window');
  const freed = part.letters.length;
  // Another project breaks down behind the sessions. Nothing comes between the
  // person and the window they type in.
  focused = win;
  part.given.work({ row: null, cwd: projects[3] });
  await reached(() => hosts.length === 4 && hosts[3].isForeground(), 'a fourth project');
  const fourth = hosts[3];
  const under = win.contentView.children.at(-1).webContents;
  await until(under, "!!document.querySelector('.xterm') && !$('openSeat').hidden");
  await part.given.bring();
  assert(on());
  focused = side;
  side.emit('focus');
  await breakDown(under, fourth);
  assert.equal(side.isDestroyed(), false);
  assert(on(), 'The sessions stay on screen');
  assert.equal(third.isForeground(), true);
  assert.equal(first.isForeground(), false);
  // The same without the sessions: the next project waits in the main window
  // and leaves the keys where they are.
  focused = win;
  part.given.work({ row: null, cwd: projects[3] });
  await reached(() => hosts.length === 5 && hosts[4].isForeground(), 'the fourth project again');
  const again = win.contentView.children.at(-1).webContents;
  await until(again, "!!document.querySelector('.xterm') && !$('openSeat').hidden");
  assert.equal(on(), false);
  assert(part.letters.slice(freed - 1).every((size) => size === free), String(part.letters));
  focused = side;
  side.emit('focus');
  let taken = 0;
  const pull = win.focus.bind(win);
  win.focus = () => (taken++, pull());
  const lead = root.focus.bind(root);
  root.focus = () => (taken++, lead());
  await breakDown(again, hosts[4]);
  assert.equal(taken, 0, 'Neither the main window nor its next project takes the keys');
  assert.equal(third.isForeground(), true);
  assert.equal(first.isForeground(), false);
  // The first project uses the page of the window itself, which loads again as
  // the start page and takes the focus while it does. Another one waits behind it.
  focused = win;
  part.given.work({ row: null, cwd: projects[3] });
  await reached(() => hosts.length === 6 && hosts[5].isForeground(), 'one more project');
  const last = hosts[5];
  const lastPage = win.contentView.children.at(-1).webContents;
  part.given.project(part.shared.at(-1).projects.find((p) => p.name === '기본 작업').id);
  assert.equal(first.isForeground(), true);
  focused = side;
  side.emit('focus');
  let lured = 0;
  const lure = lastPage.focus.bind(lastPage);
  lastPage.focus = () => (lured++, lure());
  // Hold the replacement welcome page open in navigation until a project
  // asks to reuse it. The two loads must never cancel one another.
  const load = root.loadURL.bind(root);
  const waiting = Promise.withResolvers();
  const restoring = Promise.withResolvers();
  let resetting = false;
  let overlap = false;
  root.loadURL = async (...args) => {
    if (!first.disposed) return load(...args);
    if (resetting) overlap = true;
    if (!resetting) {
      resetting = true;
      restoring.resolve();
      await waiting.promise;
    }
    try {
      return await load(...args);
    } finally {
      resetting = false;
    }
  };
  both = true;
  await breakDown(root, first);
  await wait(300);
  both = false;
  assert.equal(lured, 0, 'The next project does not get the keys');
  assert.equal(third.isForeground(), true);
  // It is there when the person comes back to that window.
  focused = win;
  side.emit('blur');
  win.emit('focus');
  assert.equal(last.isForeground(), true);
  await part.given.bring();
  focused = side;
  side.emit('focus');
  console.log('PASS a project in its own window stays in use while the sessions are on screen');

  // A second start of the app does not move who works in one of its windows, and
  // says there what it was asked for. From elsewhere it hands it over.
  const named = EARLY.replace(/e$/, 'f');
  const real = BaseWindow.getFocusedWindow;
  const moved = [];
  win.focus = () => moved.push('focus');
  BaseWindow.getFocusedWindow = () => side;
  app.emit('second-instance', {}, ['Weave.exe', named]);
  await until(aside, "document.body.innerText.includes('「부른 세션」')");
  assert.deepEqual([part.put, part.asked, moved], [[named.slice(7)], [], []]);
  BaseWindow.getFocusedWindow = () => null;
  app.emit('second-instance', {}, ['Weave.exe', named]);
  assert.deepEqual([part.put.length, part.asked, moved], [1, [['Weave.exe', named]], ['focus']]);
  BaseWindow.getFocusedWindow = real;

  // A project that is closed leaves the number of what waits in its header.
  part.waits = [waits(1, 'ask', 3)];
  focused = win;
  side.emit('blur');
  win.emit('focus');
  await restoring.promise;
  const asked = questions.length;
  part.given.work({ row: null, cwd: projects[0] });
  await reached(() => questions.length > asked, 'the question to open the project again');
  await wait(100);
  waiting.resolve();
  root.loadURL = load;
  assert.equal(overlap, false, 'one navigation at a time for the main window');
  await reached(() => hosts.length === 7, 'the first project once more');
  await until(root, "!!state && !$('allIssues').hidden");
  answer = 1;
  await call(root, 'closeWork');
  await reached(() => hosts[6].disposed, 'the project closed');
  await until(root, '!state && ' + turn + " === '내 차례 1'");
  console.log('PASS the first screen says how many wait, also after a project');
  clearTimeout(timeout);
  await new Promise((resolve) => {
    win.once('closed', resolve);
    win.close();
  });
  assert.equal(part.ended, 1);
  const kept = JSON.parse(fs.readFileSync(path.join(temp, 'profile', 'window.json'), 'utf8'));
  assert(kept.width >= 1030 && kept.height >= 700 && kept.max === false);
  console.log('PASS the app ends the sessions view once and remembers where its window stood');
  done = true;
  app.quit();
}
app.once('browser-window-created', (_event, win) => {
  app.emit('second-instance', {}, ['Weave.exe', EARLY]);
  app.emit('second-instance', {}, ['Weave.exe']);
  win.webContents.once('did-finish-load', () => run(win).catch(fail));
});
require('../src/main.cjs').seat(guest);
