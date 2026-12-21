// Real Git, native views, sandboxed renderers and IPC. No live agent or account.
'use strict';
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');

// Chromium may flush its cache after the quit event. Keep the fixture owner
// outside the app process, and detect a premature exit even with status zero.
// Run the supervisor in Node. A second Electron instance can block on a
// Windows dialog before it has flushed the child failure or exited.
if (!process.versions.electron) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'Weave 병렬 '));
  const flags = process.platform === 'linux' ? ['--ozone-platform=headless', '--disable-gpu'] : [];
  try {
    const child = spawnSync(require('electron'), [...flags, __filename], {
      env: { ...process.env, WEAVE_SESSIONS_ROOT: tmp },
      stdio: 'inherit',
      timeout: 100000,
    });
    if (child.error) throw child.error;
    assert.equal(child.status, 0, 'Electron session test process failed');
    assert(fs.existsSync(path.join(tmp, 'passed')), 'App quit before checks finished');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
  }
  return;
}
const { app, BaseWindow, dialog } = require('electron');
process.on('uncaughtException', fail);
process.on('unhandledRejection', fail);
console.log('Session checks starting in Electron', process.versions.electron);
const dir = fs.realpathSync(process.env.WEAVE_SESSIONS_ROOT);
const project = path.join(dir, '결제 서비스');
const profile = path.join(dir, 'profile');
fs.mkdirSync(project);
fs.mkdirSync(profile);
app.setPath('userData', profile);
if (process.platform === 'linux') app.requestSingleInstanceLock = () => true;
function fail(reason) {
  console.error(reason);
  app.exit(1);
}
const timeout = setTimeout(() => fail('Session test timed out'), 90000);
dialog.showErrorBox = (title, message) => fail(title + ' / ' + message);
let selected = project;
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] });
const prompts = [];
let answer = 2; // Open the source folder once without remembering it.
dialog.showMessageBox = async (_, options) => {
  prompts.push(options);
  return { response: answer, checkboxChecked: false };
};

// Prevent even CLI capability probes on a developer machine with providers installed.
const policy = require('../src/core/policy.cjs');
const binaries = policy.binaries();
policy.binaries = () => ({ ...binaries, claude: null, codex: null });
const opened = new Map();
const production = require('../src/core/workspace.cjs');
production.Workspace = class ObservedWorkspace extends production.Workspace {
  constructor(options) {
    super(options);
    assert(!opened.has(options.cwd), 'Workspace recreated');
    opened.set(options.cwd, this);
  }
  start() {
    fail('Unexpected agent start');
  }
  review() {
    fail('Unexpected review start');
  }
};
function simulate(host) {
  const writes = [];
  const pty = {
    write: (data) => writes.push(data),
    resize() {},
    kill: () => {
      host.pty = null;
    },
  };
  const actor = Object.freeze({ kind: 'personal', reason: 'gmail' });
  host.routing.reset(Object.freeze({ scope: 'personal', profile: '', domain: '' }));
  host.routing.actor = actor;
  host.routing.same = (a, b) => a === actor && b === actor;
  host.coreAuthority = host.routing.pinClaude();
  host.pty = pty;
  host.seen = true;
  host.phase = 'ready';
  host.update();
  return { pty, writes };
}

// A test launched from a Git hook must never inherit its index or worktree.
for (const key of Object.keys(process.env)) if (/^GIT_/i.test(key)) delete process.env[key];
function git(cwd, ...args) {
  return execFileSync(
    binaries.git,
    [
      '-c',
      'user.name=Weave Test',
      '-c',
      'user.email=fixture@example.invalid',
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'commit.gpgSign=false',
      ...args,
    ],
    { cwd, windowsHide: true, encoding: 'utf8' }
  ).trim();
}
const js = (wc, expr) => wc.executeJavaScript(expr, true);
const call = (wc, method, arg) => js(wc, `desk.${method}(${JSON.stringify(arg)})`);
const click = (wc, selector) => js(wc, `document.querySelector(${JSON.stringify(selector)}).click()`);
const sideOf = (win, view) =>
  BaseWindow.getAllWindows().find((w) => w !== win && w.contentView.children.includes(view));
async function until(test, label) {
  for (let n = 0; n < 400; n++) {
    if (await test()) return;
    await wait(30);
  }
  throw Error('Timed out waiting for ' + label);
}
async function input(wc, text) {
  await call(wc, 'input', text);
  await call(wc, 'init'); // Drain the same renderer's direct IPC before switching focus.
}

async function openDesk(wc) {
  // Windows CI and a folded project rail may expose only the compact launcher.
  await until(
    () =>
      js(
        wc,
        "Number(document.querySelector('#workTotal').textContent)>0 && !document.querySelector('#workMenu').hidden"
      ),
    'session roster'
  );
  const layout = await js(
    wc,
    "({ width:innerWidth, rail: document.querySelector('#openSessions').offsetWidth, menu:document.querySelector('#workMenu').offsetWidth })"
  );
  console.log('Session launcher', layout);
  if (layout.rail) await click(wc, '#openSessions');
  else {
    assert(layout.menu > 0, 'Missing compact launcher');
    await click(wc, '#workMenu');
    assert(await js(wc, "!!document.querySelector('#sessionsJump')?.offsetWidth"));
    await click(wc, '#sessionsJump');
  }
  await until(
    () => js(wc, "document.querySelector('#dialog[open] #sessionDesk')?.offsetHeight > 0"),
    'session manager'
  );
}

async function checkSessions(child, source, root) {
  await openDesk(child);
  await until(
    () =>
      js(
        child,
        "document.querySelector('#dialog[open] #sessionDesk .sessionTotals b')?.textContent === '2 / 2'"
      ),
    'active session count'
  );
  assert.equal(await js(child, "document.querySelectorAll('.sessionRow').length"), 2);
  assert(await js(child, "!!document.querySelector('.sessionRow.current .sessionFloat')"));
  assert(!(await js(child, "!!document.querySelector('.sessionRow:not(.current) .sessionFloat')")));
  await js(child, "document.querySelector('.sessionForm input').value = '다음 작업'");
  source.record('PostToolUse', { tool: 'Edit' });
  const list = await call(child, 'worklist');
  assert.equal(list.items.find((item) => item.id === root).pulse.edits, 1);
  const counters = () =>
    js(
      child,
      "[...document.querySelectorAll('.sessionRow:not(.current) .sessionStats span')].map(el => el.textContent)"
    );
  await until(async () => (await counters()).includes('편집 도구 1'), 'live edit-tool count');
  assert.ok((await counters()).includes('턴 종료 0'));
  assert.equal(await js(child, "document.querySelector('.sessionForm input').value"), '다음 작업');
  assert.equal(await js(child, "document.querySelector('.sessionForm select').value"), 'codex');
  await click(child, '.sessionDiff');
  await until(() => js(child, "!!document.querySelector('.sessionCounts')"), 'worktree comparison');
  assert.deepEqual(
    await js(child, "[...document.querySelectorAll('.sessionCounts b')].map(el=>el.textContent)"),
    ['2개', '2개', '1개']
  );
  assert.equal(await js(child, "document.querySelector('.sessionCompare').dataset.tone"), 'warn');
  assert(
    await js(
      child,
      "['sessionDesk', 'body'].every(id => {const el=document.getElementById(id); return el.scrollWidth<=el.clientWidth+1})"
    ),
    'Session manager overflows horizontally'
  );
  const text = await js(child, "document.querySelector('#sessionDesk').textContent");
  assert(text.includes(path.basename(project)) && text.includes('Codex'));
  assert(!text.includes('private-') && !text.includes(path.basename(dir)));
  await click(child, '#close');
  console.log('PASS live session counts, unsent form, root action rules and path-free overlap warning');
}

async function checkPermission(main, child, host, focusPeer) {
  // The protocol is exercised in continuity20.test.cjs. Here the simulated
  // driver tests only native ownership, the one-use ticket and UI routing.
  const id = randomUUID();
  let reviews = 0;
  host.pty.pendingPermissionId = id;
  host.pty.pendingPermissionUntil = Date.now() + 120000;
  host.pty.reviewPending = (requested) => {
    if (requested !== host.pty.pendingPermissionId) return false;
    reviews++;
    host.pty.pendingPermissionId = null;
    host.phase = 'ready';
    host.update();
    return true;
  };
  host.phase = 'approval';
  host.update();
  await until(
    () => js(child, "!document.querySelector('#reviewPermission').hidden"),
    'permission review'
  );
  assert.match(
    await js(child, "document.querySelector('#reviewPermission').textContent"),
    /권한 검토 · \d+초/
  );
  assert(!JSON.stringify(await call(main, 'worklist')).includes(id));
  await assert.rejects(call(main, 'reviewPermission', { id }));
  await assert.rejects(call(child, 'reviewPermission', { id }));
  assert.equal(reviews, 0);
  focusPeer();
  await click(child, '#reviewPermission');
  await until(
    () => js(child, "document.querySelector('#reviewPermission').hidden"),
    'consumed permission'
  );
  assert.equal(reviews, 1);
  await assert.rejects(call(child, 'reviewPermission', { id }));
  console.log('PASS approval ticket stays in its session and requires explicit review with focus');
}

async function closePrimary(main) {
  answer = 1;
  const reloaded = new Promise((resolve) => main.once('did-finish-load', resolve));
  try {
    await js(main, 'void desk.closeWork()');
  } catch (error) {
    if (error.message !== 'Render frame was disposed before the request completed') throw error;
  }
  await reloaded;
  assert.equal((await call(main, 'init')).state, null);
}

async function checkCapacity(win, view, target, b) {
  const main = win.webContents,
    child = view.webContents;
  const id = (await call(child, 'worklist')).self;
  let current = child;
  const slots = [];
  answer = 2;
  for (let n = 2; n <= 5; n++) {
    selected = path.join(dir, '추가 업무 ' + n);
    fs.mkdirSync(selected);
    await call(current, 'open');
    current = n === 2 ? main : win.contentView.children[0].webContents;
    const list = await call(current, 'worklist');
    assert.equal(list.items.length, n);
    assert.equal((await call(current, 'init')).state.cwd, selected);
    slots.push({ id: list.self, wc: current, host: opened.get(selected) });
  }
  await call(current, 'floatWork', { id });
  const side = sideOf(win, view);
  assert(side);
  Object.defineProperty(side, 'isFocused', { value: () => false });
  const count = prompts.length;
  selected = path.join(dir, '여섯 번째');
  fs.mkdirSync(selected);
  await assert.rejects(call(current, 'open'), /최대 5개/);
  await assert.rejects(call(current, 'forkWork', { label: '초과', provider: 'claude' }));
  assert.equal(prompts.length, count);
  assert(!opened.has(selected));
  // Also exercise the compact route on wide displays.
  if (await js(current, "!!document.querySelector('#openSessions').offsetWidth"))
    await click(current, '#toggleRail');
  await openDesk(current);
  assert.equal(await js(current, "document.querySelectorAll('.sessionRow').length"), 5);
  assert(await js(current, "document.querySelector('.sessionForm button').disabled"));
  await click(current, '#close');
  const previous = b.writes.slice();
  for (const slot of [slots[1], slots[2], slots[0]]) {
    await call(current, 'switchWork', { id: slot.id });
    current = slot.wc;
    assert.equal(win.contentView.children[0]?.webContents || main, current);
    assert.equal(sideOf(win, view), side);
    const p = simulate(slot.host);
    await input(current, 'local');
    await input(child, 'unfocused');
    assert.deepEqual(p.writes, ['local']);
  }
  assert.deepEqual(b.writes, previous);
  answer = 0;
  win.close();
  await until(() => prompts.length === count + 1, 'cancelled main window close');
  assert.equal((await call(main, 'worklist')).items.length, 5);
  await closePrimary(main);
  const left = await call(child, 'worklist');
  assert.equal(left.items.length, 4);
  assert.equal(left.detached, id);
  assert(!left.items.some((s) => s.id === slots[0].id));
  assert.equal(sideOf(win, view), side);
  assert.equal(target.pty, b.pty);
  assert(
    await js(
      child,
      "window.savedTerminal===term && term.buffer.active.getLine(0).translateToString(true)==='private-B'"
    )
  );
  console.log(
    'PASS five sessions, rejected sixth, detached terminal survives main switches and primary close'
  );
}

async function createParallel(win) {
  const main = win.webContents;
  const shared = 'private-shared.txt';
  const extra = 'private-untracked.txt';
  git(project, 'init', '--template=', '--initial-branch=main');
  git(project, 'config', 'core.excludesFile', '/dev/null');
  fs.writeFileSync(path.join(project, shared), 'base');
  git(project, 'add', '--', shared);
  git(project, 'commit', '-m', 'base');
  console.log('Session repository initialized');
  const head = git(project, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(project, shared), 'private-source');
  fs.writeFileSync(path.join(project, extra), 'private-extra');
  const before = git(project, 'status', '--porcelain');

  await until(() => js(main, "document.querySelector('#welcome')?.offsetWidth > 0"), 'launcher');
  await click(main, '#choose');
  await until(() => js(main, "!!document.querySelector('.xterm')"), 'source terminal');
  assert.equal((await call(main, 'init')).state.cwd, project);
  await call(main, 'note', 'private-note');
  const root = (await call(main, 'worklist')).self;
  const fork = { label: '검토', provider: 'codex' };
  answer = 0;
  await assert.rejects(call(main, 'forkWork', { ...fork, cwd: project }));
  assert.equal(prompts.length, 1);
  console.log('Session source opened');
  await openDesk(main);
  assert.equal(await js(main, "document.querySelector('.sessionForm select').value"), 'claude');
  await js(
    main,
    "document.querySelector('.sessionForm input').value='검토'; document.querySelector('.sessionForm select').value='codex'"
  );
  const create = () => click(main, '.sessionForm button');
  await create();
  await until(
    () =>
      prompts.length === 2 &&
      js(main, "!!document.querySelector('#dialog[open] .sessionForm button:enabled')"),
    'cancelled creation'
  );
  assert.equal(await js(main, "document.querySelector('.sessionForm input').value"), fork.label);
  assert.equal(await js(main, "document.querySelector('.sessionForm select').value"), fork.provider);
  assert.equal(prompts.length, 2);
  const confirm = prompts.at(-1);
  assert.equal(confirm.defaultId, 0);
  assert.equal(confirm.cancelId, 0);
  assert(confirm.detail.includes(head.slice(0, 12)) && confirm.detail.includes('Codex'));
  assert.match(confirm.detail, /커밋하지 않은/);
  assert.equal(git(project, 'branch', '--format=%(refname:short)'), 'main');
  assert.deepEqual(
    fs.readdirSync(dir).filter((name) => name.startsWith('weave-')),
    []
  );
  assert.equal(win.contentView.children.length, 0);
  assert.equal(opened.size, 1);
  console.log(
    'PASS native dirty-tree warning, rejected path injection and retained form on cancellation'
  );

  answer = 1;
  await create();
  await until(
    () => win.contentView.children.length === 1 && js(main, "!document.querySelector('#dialog').open"),
    'confirmed creation'
  );
  assert.equal(prompts.length, 3);
  answer = 0;
  assert.equal(win.contentView.children.length, 1);
  const view = win.contentView.children[0];
  const child = view.webContents;
  await until(() => js(child, "!!document.querySelector('.xterm')"), 'parallel terminal');
  const { state } = await call(child, 'init');
  const peer = state.cwd;
  assert.equal(path.dirname(peer), dir);
  assert.notEqual(project, peer);
  assert.equal(state.provider, 'codex');
  assert.equal(state.active, false);
  assert.equal(state.session, null);
  assert(!JSON.stringify(state).includes('private-note'));
  assert.deepEqual(await call(child, 'recents'), []);
  assert.equal(git(peer, 'rev-parse', 'HEAD'), head);
  assert.match(git(peer, 'branch', '--show-current'), /^weave\/검토-/);
  assert.equal(fs.readFileSync(path.join(peer, shared), 'utf8'), 'base');
  assert(!fs.existsSync(path.join(peer, extra)));
  const list = await call(child, 'worklist');
  const id = list.self;
  assert.notEqual(id, root);
  assert.equal(list.root, root);
  assert.deepEqual(list.related, [root]);
  assert.equal(list.detached, null);
  assert.equal(list.items.length, 2);
  assert(list.items.every((item) => item.pulse));
  assert(!JSON.stringify(list).includes(path.basename(dir)));
  assert(!JSON.stringify(list).includes('private-'));
  await assert.rejects(call(main, 'forkWork', fork));
  await assert.rejects(call(child, 'floatWork', { id: root }));
  await assert.rejects(call(child, 'compareWork', { id }));
  assert.equal(prompts.length, 3);
  assert.deepEqual(await call(child, 'compareWork', { id: root }), {
    local: 0,
    peer: 2,
    ahead: 0,
    behind: 0,
    overlap: 0,
  });
  fs.writeFileSync(path.join(peer, shared), 'private-peer');
  git(peer, 'commit', '-am', 'peer');
  fs.writeFileSync(path.join(peer, 'private-peer.txt'), 'peer-only');
  assert.deepEqual(await call(child, 'compareWork', { id: root }), {
    local: 2,
    peer: 2,
    ahead: 1,
    behind: 0,
    overlap: 1,
  });
  assert.equal(git(project, 'rev-parse', 'HEAD'), head);
  assert.equal(git(project, 'status', '--porcelain'), before);
  assert.equal(fs.readFileSync(path.join(project, shared), 'utf8'), 'private-source');
  console.log('PASS clean Codex worktree, no agent start or recents, committed and dirty path overlap');
  return { root, id, view, peer };
}

async function run(win) {
  const { root, id, view, peer } = await createParallel(win);
  const main = win.webContents,
    child = view.webContents;
  const source = opened.get(project);
  const target = opened.get(peer);
  const a = simulate(source);
  const b = simulate(target);
  await checkSessions(child, source, root);
  await input(main, 'hidden');
  await input(child, 'B');
  const firstLine = 'term.buffer.active.getLine(0).translateToString(true)';
  target.send('data', 'private-B\r\n');
  await until(async () => (await js(child, firstLine)) === 'private-B', 'child output');
  await js(
    child,
    'window.savedTerminal=term; document.querySelector("#demoInput").value="미전송 초안"'
  );
  assert.equal(await call(child, 'floatWork', { id }), true);
  assert.equal(win.contentView.children.length, 0);
  const side = sideOf(win, view);
  assert(side && side !== win && side.isVisible());
  assert.equal(view.webContents, child);
  assert.equal((await call(main, 'worklist')).detached, id);

  // Headless workers have no reliable OS focus. Only mock the focus query.
  let focus = side;
  for (const w of [win, side]) Object.defineProperty(w, 'isFocused', { value: () => focus === w });
  await input(main, 'wrong A');
  await input(child, 'B2');
  await assert.rejects(call(main, 'note', 'wrong A'));
  source.send('data', 'private-A\r\n');
  await until(async () => (await js(main, firstLine)) === 'private-A', 'source output');
  focus = win;
  await input(child, 'wrong B');
  await input(main, 'A');
  await assert.rejects(call(child, 'note', 'wrong B'));
  assert.deepEqual(await call(main, 'compareWork', { id }), {
    local: 2,
    peer: 2,
    ahead: 0,
    behind: 1,
    overlap: 1,
  });
  const output = "WeaveLens.screen(term.buffer.active).lines.join('\\n')";
  assert(!(await js(main, output)).includes('private-B'));
  assert(!(await js(child, output)).includes('private-A'));
  assert.deepEqual(a.writes, ['A']);
  assert.deepEqual(b.writes, ['B', 'B2']);
  console.log('PASS moved live view, focused-only input and independent terminal output');

  await checkPermission(main, child, target, () => {
    focus = side;
  });
  focus = win;

  side.close();
  await until(() => side.isDestroyed(), 'native window close');
  assert.equal(win.contentView.children[0], view);
  assert.equal(view.webContents, child);
  assert.equal((await call(child, 'worklist')).detached, null);
  assert(await js(child, 'window.savedTerminal === term'));
  assert.equal(await js(child, 'document.querySelector("#demoInput").value'), '미전송 초안');
  assert.equal(await js(child, firstLine), 'private-B');
  await input(main, 'hidden again');
  await input(child, 'B3');
  assert.deepEqual(a.writes, ['A']);
  assert.deepEqual(b.writes, ['B', 'B2', 'B3']);
  assert.equal(source.pty, a.pty);
  assert.equal(target.pty, b.pty);
  assert.equal(opened.size, 2);
  assert.equal(prompts.length, 3);
  console.log('PASS window close redocks the same terminal and routes input to the active session');

  // Closing the original project while split must keep the other session alive.
  await call(child, 'switchWork', { id: root });
  await openDesk(main);
  await click(main, '.sessionRow:not(.current) .sessionFloat');
  await until(() => sideOf(win, view), 'detached peer');
  const second = sideOf(win, view);
  Object.defineProperty(second, 'isFocused', { value: () => false });
  await closePrimary(main);
  assert.equal(win.contentView.children[0], view);
  await until(() => second.isDestroyed(), 'automatic redock after project close');
  assert(source.disposed);
  assert.equal(target.pty, b.pty);
  assert.equal((await call(child, 'worklist')).items.length, 1);
  await input(child, 'B4');
  assert.deepEqual(b.writes, ['B', 'B2', 'B3', 'B4']);
  console.log('PASS closing the source project preserves the detached session in the main window');
  await checkCapacity(win, view, target, b);
  // The close question is answered after the close event returns. Cancelling
  // keeps every running session. The final quit answers it with approval.
  const running = () => [...opened.values()].filter((w) => !w.disposed && w.pty).length;
  const before = running();
  assert(before > 0);
  answer = 0;
  const asked = prompts.length;
  win.close();
  await until(() => prompts.length === asked + 1, 'close question');
  assert.match(prompts.at(-1).message, /실행 중인 작업을 모두 종료/);
  await wait(100);
  assert(!win.isDestroyed());
  assert.equal(running(), before);
  answer = 1;
  console.log('PASS a cancelled close question keeps the window and every running session');
}

app.once('browser-window-created', (_, win) => {
  win.webContents.once('did-finish-load', async () => {
    try {
      await run(win);
      fs.writeFileSync(path.join(dir, 'passed'), '');
      clearTimeout(timeout);
      app.quit();
    } catch (error) {
      fail(error);
    }
  });
});
require('../src/main.cjs');
