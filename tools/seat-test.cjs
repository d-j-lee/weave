'use strict';
// The place the workspace gives to one more view in its main window, with real
// projects behind it. A plain page stands in for the sessions: no record of
// Claude Code is read, no session is started and no model is called.
const { app, dialog, ipcMain, BaseWindow, WebContentsView } = require('electron');
const { setTimeout: wait } = require('node:timers/promises');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'Weave 자리 '));
const projects = ['기본 작업', '다음 작업', '셋째 작업'].map((name) => {
  const cwd = path.join(temp, name);
  fs.mkdirSync(cwd);
  return cwd;
});
app.setPath('userData', path.join(temp, 'profile'));
if (process.platform === 'linux') app.requestSingleInstanceLock = () => true;
require('../src/core/policy.cjs').binaries = () => ({ claude: null, codex: null, git: null });
const hosts = [];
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
  console.error(error);
  app.exit(1);
}
let done = false;
process.on('uncaughtException', fail);
process.on('unhandledRejection', fail);
const timeout = setTimeout(() => fail(Error('Seat test timed out')), 60000);
dialog.showErrorBox = (title, message) => fail(title + ' / ' + message);
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [projects[hosts.length]] });
dialog.showMessageBox = async () => ({ response: 2, checkboxChecked: false });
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

// What src/app.cjs seats, reduced to what the window asks of it.
const part = { waiting: 0, turned: [], themes: [], asked: [], ended: 0 };
const guest = {
  begin(given) {
    part.given = given;
    part.view = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true } });
    part.view.webContents.loadURL('data:text/html,<title>seat</title><input autofocus>');
    return {
      view: part.view,
      waiting: () => part.waiting,
      turned: () => part.turned.push(given.shown()),
      asked: (argv) => part.asked.push(argv),
      theme: (dark) => part.themes.push(dark),
      end: () => part.ended++,
    };
  },
};

async function run(win) {
  const root = win.webContents;
  let focused = win;
  Object.defineProperty(win, 'isFocused', { value: () => focused === win });
  const on = () => win.contentView.children.includes(part.view);
  const top = () => win.contentView.children.at(-1);
  const alt = (wc, keyCode) => wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers: ['alt'] });
  const seated = "document.body.classList.contains('seated')";
  await until(root, "document.querySelector('#welcome')?.offsetWidth > 0");
  await until(root, "!$('openSeat').hidden");
  assert.equal(part.given.dir, path.join(temp, 'profile', 'desk'));
  assert.equal(on(), false);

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

  // The number of those who wait shows in the header, and not over the sessions themselves.
  part.waiting = 3;
  part.given.tell();
  await until(root, "$('seatCount').textContent === '3' && !$('seatCount').hidden");
  alt(root, '9');
  await until(root, seated + " && $('seatCount').hidden");
  // The rest of the header belongs to the project and goes back to it first.
  await js(root, "$('workMenu').click()");
  await until(root, '!' + seated + " && $('dialog').open");
  await js(root, "$('dialog').close()");
  await js(root, "$('theme').click()");
  await reached(() => part.themes.at(-1) === true, 'one theme');
  console.log('PASS the header counts who waits, leads back to the project for its own things and passes the theme on');

  // Another project comes in front of the sessions when the person picks it.
  await js(root, 'safe(() => desk.open())()');
  await reached(() => hosts.length === 2, 'a second project');
  const second = hosts[1];
  await reached(() => second.isForeground(), 'the second project in front');
  const beside = win.contentView.children.at(-1).webContents;
  await until(beside, "!$('openSeat').hidden && document.documentElement.dataset.theme === 'dark'");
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
  for (let i = 0; i < 2 && !beside.isDestroyed(); i++) {
    const loaded = new Promise((resolve) => beside.once('did-finish-load', resolve));
    beside.forcefullyCrashRenderer();
    await Promise.race([loaded, reached(() => second.disposed, 'the project closed')]);
    await wait(100);
  }
  await reached(() => second.disposed, 'the project closed after a second crash');
  console.error = errors;
  assert(beside.isDestroyed() || beside.id === id);
  assert.equal(top(), part.view);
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
  part.given.show();
  assert(on());
  focused = side;
  side.emit('focus');
  assert.equal(third.isForeground(), true);
  assert.equal(first.isForeground(), false);
  await js(aside, "$('openSeat').click()");
  await wait(50);
  assert(on(), 'Its button shows the sessions and never puts them away');
  console.log('PASS a project in its own window stays in use while the sessions are on screen');

  // A second start of the app hands over what it was asked for.
  app.emit('second-instance', {}, ['Weave.exe', '--open=x']);
  assert.deepEqual(part.asked, [['Weave.exe', '--open=x']]);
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
  win.webContents.once('did-finish-load', () => run(win).catch(fail));
});
require('../src/main.cjs').seat(guest);
