'use strict';
// Real project views, sandbox, preload and IPC. Headless Electron has no desktop
// session, so drive its window and power events with controlled focus queries.
const { app, dialog, ipcMain, powerMonitor, BaseWindow } = require('electron');
const { setTimeout: wait } = require('node:timers/promises');
const { once } = require('node:events');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'Weave 복귀 '));
const projects = ['기본 작업', '분리 작업'].map((name) => {
  const cwd = path.join(temp, name);
  fs.mkdirSync(cwd);
  return cwd;
});
app.setPath('userData', path.join(temp, 'profile'));
if (process.platform === 'linux') app.requestSingleInstanceLock = () => true;
const policy = require('../src/core/policy.cjs');
policy.binaries = () => ({ claude: null, codex: null, git: null });
const hosts = [];
const requests = [];
const bind = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, handler) => {
  if (channel !== 'weave') return bind(channel, handler);
  bind(channel, (event, key, arg) => {
    requests.push(key);
    return handler(event, key, arg);
  });
};
const workspace = require('../src/core/workspace.cjs');
workspace.Workspace = class extends workspace.Workspace {
  constructor(opts) {
    super(opts);
    hosts.push(this);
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
const timeout = setTimeout(() => fail(Error('Presence test timed out')), 60000);
dialog.showErrorBox = (title, message) => fail(title + ' / ' + message);
dialog.showOpenDialogSync = () => [projects[hosts.length]];
dialog.showMessageBoxSync = () => 2;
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
function observe(wc) {
  const send = wc.send.bind(wc);
  const arrivals = [];
  let rosters = 0;
  Object.defineProperty(arrivals, 'rosters', { get: () => rosters });
  wc.send = (type, payload) => {
    if (type === 'arrival') arrivals.push(payload);
    if (type === 'roster') rosters++;
    return send(type, payload);
  };
  return arrivals;
}
async function run(win) {
  const root = win.webContents;
  const main = observe(root);
  let focused = win;
  Object.defineProperty(win, 'isFocused', { value: () => focused === win });
  const blur = () => {
    focused = null;
    win.emit('blur');
  };
  const focus = (window) => {
    focused = window;
    window.emit('focus');
  };
  await until(root, "document.querySelector('#welcome')?.offsetWidth > 0");
  await js(root, "document.querySelector('#choose').click()");
  await until(root, "!!document.querySelector('.xterm')");
  const [first] = hosts;
  const original = (await call(root, 'worklist')).self;
  await call(root, 'note', '자리를 비우기 전');
  const start = first.journal.data.seq;
  await js(root, "window.savedTerm = term; $('project').focus()");
  requests.length = 0;
  blur();
  first.record('PostToolUse', { tool: 'Edit' });
  blur();
  focus(win);
  assert.deepEqual(
    main.map(({ presence, since, through }) => [presence, since, through]),
    [
      ['away', start, start],
      ['back', start, start + 1],
    ]
  );
  await until(root, "!$('returnInfo').hidden && $('returnInfo').textContent.includes('새 기록 1건')");
  assert(await js(root, "window.savedTerm === term && document.activeElement === $('project')"));
  blur();
  first.record('ReviewFailed');
  focus(win);
  await until(root, "$('returnInfo').textContent.includes('새 기록 2건')");
  assert.equal(main.at(-1).since, start);
  assert.equal(first.journal.data.read, 0);
  assert.deepEqual(
    requests.filter((key) => !['init', 'worklist'].includes(key)),
    []
  );
  await call(root, 'read', { through: start + 1 });
  await until(root, "$('returnInfo').textContent.includes('새 기록 1건')");
  await call(root, 'read', { through: start + 2 });
  await until(root, "$('returnInfo').hidden");
  console.log(
    'PASS repeated window returns, original focus and terminal, explicit partial read, no Git or agent request'
  );

  // The journal can advance before the batched state update reaches the view.
  blur();
  win.emit('minimize');
  first.record('PostToolUse', { tool: 'Edit' }, true);
  win.emit('restore');
  assert.equal(main.at(-1).presence, 'away');
  focus(win);
  assert.equal(main.at(-1).through, start + 3);
  assert.equal(await js(root, 'state.seq'), start + 2);
  first.update();
  await until(root, "$('returnInfo').textContent.includes('새 기록 1건')");
  await call(root, 'read', { through: start + 3 });
  await until(root, "$('returnInfo').hidden");
  console.log('PASS focus after restore, delayed state catches up to host journal cursor');

  // Replace storage only. Use a real Director record with no journal event.
  const director = first.director;
  Object.defineProperty(director.store, 'available', { value: true, configurable: true });
  director.store.save = () => {};
  first.update();
  await until(root, '!!state.director.stream');
  const baseline = director.revision;
  powerMonitor.emit('lock-screen');
  powerMonitor.emit('suspend');
  assert.equal(main.at(-1).directorStream, director.stream);
  assert.equal(main.at(-1).directorRevision, baseline);
  assert(
    director.record('pilot', '자동 개입 종료', '시험용 승인 기한 경과', '자동 진행이 중단되었습니다.')
  );
  powerMonitor.emit('resume');
  focus(win);
  assert.equal(main.at(-1).presence, 'away');
  powerMonitor.emit('unlock-screen');
  assert.equal(main.at(-1).presence, 'back');
  assert.equal(main.at(-1).through, main.at(-1).since);
  assert.equal(main.at(-1).directorRevision, baseline + 1);
  assert.equal(await js(root, 'state.director.revision'), baseline);
  first.update();
  await until(root, "$('returnInfo').textContent.includes('판단 1건')");
  await js(root, "$('returnInfo').click()");
  assert(
    await js(
      root,
      "document.querySelector('.recapDecisions').textContent.includes('시험용 승인 기한 경과')"
    )
  );
  await js(root, "document.querySelector('.recapRead').click()");
  await until(root, "$('returnInfo').hidden");
  assert.equal(first.journal.data.read, start + 3);
  assert.equal(director.needsReview, true);
  console.log('PASS overlapping lock and suspend, decision-only return and delayed decision revision');

  await call(root, 'open');
  const view = win.contentView.children[0];
  const child = view.webContents;
  const second = hosts[1];
  await until(child, "!!document.querySelector('.xterm')");
  const peer = (await call(child, 'worklist')).self;
  assert.equal(main.at(-1).presence, 'away');
  await until(root, '!presented');
  const backgroundCount = main.rosters;
  const quiet = await call(root, 'worklist');
  assert.equal(quiet.presented, false);
  assert.equal(quiet.items.length, 2);
  // Hold the response after it leaves main, so it arrives after a later broadcast.
  const oldWorklist = root.send.bind(root);
  first.send('data', '\r\n원래 창의 출력만 보존\r\n');
  await until(root, "WeaveLens.screen(term.buffer.active).lines.includes('원래 창의 출력만 보존')");
  assert(await js(root, "!$('tailLine').textContent.includes('원래 창의 출력만 보존')"));
  assert(director.record('pilot', '자동 개입 종료', '다른 프로젝트를 읽는 동안', '시험용 판단'));
  first.update();
  // Both calls broadcast a changed roster synchronously to attached views.
  const visible = observe(child);
  assert.equal(await call(child, 'attentionCue', { previous: false, enabled: true }), true);
  assert.equal(await call(child, 'attentionCue', { previous: true, enabled: false }), false);
  assert(visible.rosters >= 2);
  assert.equal(main.rosters, backgroundCount, 'no repeated roster while hidden');
  await call(child, 'switchWork', { id: original });
  await until(root, "presented && $('tailLine').textContent.includes('원래 창의 출력만 보존')");
  oldWorklist('roster', quiet);
  assert(await js(root, "presented && $('workTotal').textContent==='2'"));
  assert(await js(child, "!$('tailLine').textContent.includes('원래 창의 출력만 보존')"));
  console.log('PASS background terminal catch-up, suppressed inactive roster and stale delivery');
  await until(root, "$('returnInfo').textContent.includes('판단 1건')");
  assert.equal(main.at(-1).since, start + 3);
  await call(root, 'switchWork', { id: peer });
  await call(child, 'floatWork', { id: peer });
  const side = BaseWindow.getAllWindows().find(
    (w) => w !== win && w.contentView.children.includes(view)
  );
  assert(side);
  await until(root, 'presented');
  await until(child, 'presented');
  Object.defineProperty(side, 'isFocused', { value: () => focused === side });
  focus(side);
  win.emit('blur');
  const floating = observe(child);
  await js(child, "window.savedTerm = term; $('demoInput').value = '작성 중인 초안'");
  first.record('ReviewFailed');
  await until(
    root,
    `document.querySelector('#timeline [data-seq="${first.journal.data.seq}"]')?.textContent.includes('보조 작업 오류')`
  );
  assert.equal((await call(child, 'worklist')).items.find((item) => item.id === original).delta, 1);
  focus(win);
  side.emit('blur');
  assert.equal(floating.at(-1).presence, 'away');
  second.record('PostToolUse', { tool: 'Edit' });
  await until(root, "$('returnInfo').textContent.includes('새 기록 1건')");
  assert(await js(root, "$('returnInfo').textContent.includes('판단 1건')"));
  focus(side);
  win.emit('blur');
  await until(child, "$('returnInfo').textContent.includes('새 기록 1건')");
  assert(!(await js(child, "$('returnInfo').textContent.includes('판단')")));
  assert.equal(floating.at(-1).since, 0);
  assert.equal(floating.at(-1).through, 1);
  assert.equal(floating.at(-1).presence, 'back');
  focus(win);
  side.emit('blur');
  second.record('ReviewFailed');
  side.close();
  await until(child, "$('returnInfo').textContent.includes('새 기록 2건')");
  assert.equal(win.contentView.children[0], view);
  assert(await js(child, "window.savedTerm === term && $('demoInput').value === '작성 중인 초안'"));
  assert.equal((await call(child, 'worklist')).detached, null);
  assert.equal((await call(child, 'worklist')).self, peer);
  console.log(
    'PASS internal and detached window returns, independent journals and decisions, redock with intact draft'
  );

  dialog.showMessageBoxSync = () => 1;
  assert.equal(await call(child, 'forget'), true);
  await until(child, "state.seq === 0 && $('returnInfo').hidden");
  blur();
  second.record('PostToolUse', { tool: 'Edit' });
  focus(win);
  await until(child, "$('returnInfo').textContent.includes('새 기록 1건')");
  assert.equal(floating.at(-1).since, 0);
  assert.equal(hosts.length, 2);
  assert(
    hosts.every((ws) => !ws.active && !ws.director.active && !ws.journal.data.policy.charges.length)
  );
  console.log('PASS reset starts a fresh interval without a session or budget debit');

  await call(child, 'read', { through: 1 });
  blur();
  second.record('PostToolUse', { tool: 'Edit' });
  const restart = once(child, 'did-finish-load');
  child.forcefullyCrashRenderer();
  await restart;
  await until(child, "$('dialog').open && $('title').textContent.includes('화면을 복구')");
  assert.equal(floating.at(-1).presence, 'away');
  assert.equal(floating.at(-1).since, 1);
  assert.equal(floating.at(-1).through, 2);
  second.record('ReviewFailed');
  focus(win);
  await until(child, "$('returnInfo').textContent.includes('새 기록 2건')");
  assert.equal(floating.at(-1).presence, 'back');
  assert.equal(floating.at(-1).since, 1);
  assert.equal(floating.at(-1).through, 3);
  assert.equal((await call(child, 'worklist')).self, peer);
  assert.equal(second.journal.data.read, 1);
  assert.equal(hosts.length, 2);
  assert(await js(child, "$('dialog').open && $('title').textContent.includes('화면을 복구')"));
  console.log('PASS preserved host cursor across renderer crash, recovery dialog stays open');
  done = true;
  clearTimeout(timeout);
  win.close();
}
app.once('browser-window-created', (_, win) => {
  win.webContents.once('did-finish-load', () => run(win).catch(fail));
});
require('../src/main.cjs');
