'use strict';
// Real project views, sandbox, preload and IPC. Headless Electron has no desktop
// session, so drive its window and power events with controlled focus queries.
const { app, dialog, ipcMain, powerMonitor, BaseWindow } = require('electron');
const { setTimeout: wait } = require('node:timers/promises');
const { once } = require('node:events');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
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
// Native questions can blur their parent. A window that actually left the
// screen cannot reuse the answer, even if it returned before the next poll.
async function approvals(owner, host, peer, focus) {
  const original = dialog.showMessageBox;
  try {
    for (const event of ['blur', 'hide', 'minimize', 'lock-screen', 'suspend']) {
      focus(owner);
      const asked = Promise.withResolvers();
      const reply = Promise.withResolvers();
      dialog.showMessageBox = (parent) => {
        asked.resolve(parent);
        return reply.promise;
      };
      const same = host.captureVisit();
      const other = peer.captureVisit();
      const decision = host.codexConfirm('모의 권한 요청', '테스트용', '한 번 허용');
      assert.equal(await asked.promise, owner);
      const system = event === 'lock-screen' || event === 'suspend';
      if (system) {
        powerMonitor.emit(event);
        assert.equal(host.isCurrent(), false);
        powerMonitor.emit(event === 'suspend' ? 'resume' : 'unlock-screen');
      } else {
        owner.emit(event);
        if (event !== 'blur') owner.emit(event === 'hide' ? 'show' : 'restore');
      }
      focus(owner);
      reply.resolve({ response: 1 });
      assert.equal(await decision, event === 'blur', 'native answer after ' + event);
      assert.equal(same(), event === 'blur', 'visit after ' + event);
      assert.equal(other(), !system, 'peer visit after ' + event);
    }
  } finally {
    dialog.showMessageBox = original;
  }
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
  assert.equal(first.isCurrent(), false, 'resuming does not unlock the screen');
  powerMonitor.emit('unlock-screen');
  assert.equal(main.at(-1).presence, 'back');
  assert.equal(first.isCurrent(), true);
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
  await approvals(win, first, second, focus);
  await approvals(side, second, first, focus);
  console.log('PASS native blur, hidden and minimized owners, power events and independent visits');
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

  dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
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

  await js(child, "$('dialog').close()");
  await call(child, 'floatWork', { id: peer });
  const peerWindow = BaseWindow.getAllWindows().find((w) => w.contentView.children.includes(view));
  Object.defineProperty(peerWindow, 'isFocused', { value: () => focused === peerWindow });
  await checkEditor(root, child, win, peerWindow, focus);
  await call(root, 'floatWork', { id: peer });
  done = true;
  clearTimeout(timeout);
  win.close();
}

// Start another detached visit after the recovery checks. Navigate from
// the other window's session desk while the destination is editing a note.
async function checkEditor(root, child, win, peerWindow, focus) {
  const [first] = hosts;
  focus(win);
  peerWindow.emit('blur');
  await call(root, 'read', { through: first.journal.data.seq });
  const beforeJump = requests.length;
  const editor = `$('dialog').open && memo.isConnected && memo.value === '작업 중 한글 메모'
    && memo.selectionStart === 2 && memo.selectionEnd === 6`;
  async function jumpFromPeer(label) {
    focus(peerWindow);
    win.emit('blur');
    await js(child, "$('openSessions').click()");
    const action = "document.querySelector('.sessionRow:not(.current) .sessionSignal')";
    await until(child, `${action}?.textContent.includes('${label}')`);
    await js(child, `${action}.click()`);
    await until(child, "!$('dialog').open");
    await until(root, "$('pendingJump')?.offsetWidth > 0");
    focus(win);
    peerWindow.emit('blur');
  }
  async function jumpWhileEditing(label) {
    await js(
      root,
      `$('project').focus(); $('note').click();
      window.memo = document.querySelector('#body textarea');
      memo.value = '작업 중 한글 메모';
      memo.setSelectionRange(2, 6)`
    );
    assert(await js(root, editor));
    await jumpFromPeer(label);
    assert(await js(root, editor), label + ' must preserve the draft and selection');
    assert(await js(root, 'document.activeElement === memo'));
    assert(await js(root, `$('pendingJump').textContent.includes('${label}')`));
  }
  async function dismissWithoutJump() {
    assert(await js(root, editor));
    // Let the dialog's close handler and terminal focus callbacks run.
    await js(
      root,
      `new Promise(resolve => {
      $('dialog').addEventListener('close', () =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())), { once: true });
      $('close').click();
    })`
    );
    assert(await js(root, "!$('dialog').open && $('pendingJump').hidden"));
    assert(await js(root, "document.activeElement === $('project')"));
  }

  await jumpWhileEditing('오토파일럿 확인');
  await js(root, "document.querySelector('#actions .primary').click()");
  await until(root, "$('dialog').open && !!$('directorPanel')");
  assert.equal(first.journal.data.events.at(-1).message, '작업 중 한글 메모');
  await js(root, "$('close').click()");
  await jumpWhileEditing('오토파일럿 확인');
  const point = await js(
    root,
    `(() => {
    const b = $('cancelJump').getBoundingClientRect();
    return {x: Math.floor(b.x + b.width / 2), y: Math.floor(b.y + b.height / 2)};
  })()`
  );
  for (const type of ['mouseDown', 'mouseUp'])
    root.sendInputEvent({ type, ...point, button: 'left', clickCount: 1 });
  await until(root, "$('pendingJump').hidden");
  assert(await js(root, 'document.activeElement === memo'));
  await dismissWithoutJump();
  await jumpWhileEditing('오토파일럿 확인');
  assert(first.director.record('user', '직접 확인', '검토 완료', '대기 종료'));
  first.update();
  // Resolve and replace the signal inside one roster broadcast interval.
  assert(first.director.record('pilot', '자동 개입 종료', '새 사례', '다시 확인'));
  first.update();
  await until(root, "state.director.needsReview && $('pendingJump').hidden");
  await dismissWithoutJump();
  console.log(
    'PASS detached navigation preserves the editor and ignores cancelled or resolved signals'
  );

  first.selectProvider('codex');
  first.pty = { resize() {}, kill() {} };
  first.phase = 'ready';
  first.account = { state: 'connected' };
  Object.defineProperty(first.director.store, 'available', { value: true, configurable: true });
  first.director.store.save = () => {};
  const routing = first.routing.snapshot.bind(first.routing);
  first.routing.snapshot = (...args) => ({ ...routing(...args), scope: 'personal' });
  assert(first.director.record('pilot', '자동 개입 종료', '인계 검토', '대기'));
  first.update();
  await until(
    root,
    "state?.provider === 'codex' && state.director?.needsReview && state.account?.state === 'connected'"
  );
  await js(root, "$('handoff').click()");
  await until(root, "!!$('shareScope')");
  await jumpFromPeer('오토파일럿 확인');
  await js(
    root,
    `new Promise(resolve => {
    $('dialog').addEventListener('close', () => requestAnimationFrame(() => resolve()), { once: true });
    [...$('actions').children].find(b => b.textContent.includes('Codex 입력창에 넣기')).click();
  })`
  );
  assert(
    await js(root, "tab === 'term' && !$('dialog').open && document.activeElement === $('demoInput')")
  );
  const draft = await js(root, "$('demoInput').value");
  assert(draft.trim());

  first.pty = {
    pendingPermissionId: randomUUID(),
    pendingPermissionUntil: Date.now() + 120000,
    resize() {},
    kill() {},
  };
  first.phase = 'approval';
  first.update();
  const roster = JSON.stringify(await call(child, 'worklist'));
  assert(!roster.includes(first.pty.pendingPermissionId) && !roster.includes('작업 중 한글 메모'));
  await js(root, "$('workMenu').click()");
  await jumpFromPeer('권한 확인');
  await js(
    root,
    `new Promise(resolve => {
    $('dialog').addEventListener('close', () => requestAnimationFrame(() => resolve()), { once: true });
    document.querySelector('[data-key$="-기록 보기"]').click();
  })`
  );
  assert(await js(root, "tab === 'log' && !$('dialog').open"));
  await jumpWhileEditing('권한 확인');
  await js(root, "$('close').click()");
  await until(root, "document.activeElement === $('reviewPermission')");
  async function replaceTicket() {
    // Same project, deadline and signal, but a different private ticket.
    first.pty.pendingPermissionId = randomUUID();
    first.update();
    await until(root, `state.pendingPermissionId === '${first.pty.pendingPermissionId}'`);
  }
  await replaceTicket();
  assert(await js(root, "document.activeElement !== $('reviewPermission')"), 'stale review focus');
  await js(root, "$('reviewPermission').focus(); $('workMenu').click()");
  await jumpFromPeer('권한 확인');
  await replaceTicket();
  await js(root, "$('close').click()");
  assert(await js(root, "document.activeElement !== $('reviewPermission')"), 'stale restored focus');
  await jumpWhileEditing('권한 확인');
  await replaceTicket();
  await dismissWithoutJump();
  await jumpWhileEditing('권한 확인');
  await js(root, 'window.realNow = Date.now; Date.now = () => state.pendingPermissionUntil; void 0');
  await dismissWithoutJump();
  await js(root, 'Date.now = window.realNow; void 0');
  await jumpWhileEditing('권한 확인');
  // Returning to the same account cannot resurrect the queued navigation.
  const snap = first.snapshot();
  first.send('state', { ...snap, routing: { ...snap.routing, epoch: (snap.routing.epoch ?? 0) + 1 } });
  await until(root, "!$('demoInput').value && $('priorInput').hidden");
  first.update();
  await until(root, "$('pendingJump').hidden");
  await dismissWithoutJump();
  await js(root, "$('reviewPermission').focus(); $('workMenu').click()");
  await jumpFromPeer('권한 확인');
  await js(
    root,
    `Date.now = () => state.pendingPermissionUntil; $('close').click();
    $('reviewPermission').click(); Date.now = window.realNow; void 0`
  );
  assert(
    await js(root, "$('reviewPermission').disabled && document.activeElement !== $('reviewPermission')")
  );
  assert.equal(await js(root, "$('demoInput').value"), draft);
  assert.deepEqual(
    requests.slice(beforeJump).filter((k) => ['read', 'reviewPermission', 'codexSend'].includes(k)),
    []
  );
  first.pty = null;
  first.phase = 'idle';
  first.update();
  console.log('PASS only the original live ticket receives focus, no review or read IPC');
}
app.once('browser-window-created', (_, win) => {
  win.webContents.once('did-finish-load', () => run(win).catch(fail));
});
require('../src/main.cjs');
