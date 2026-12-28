'use strict';
// A loopback-only Tower stand-in and a second port that must receive nothing.
// Neither a live tower nor an agent is needed. The credentials are test data.
const { app, BrowserWindow, session } = require('electron');
const { TowerView } = require('../src/core/tower-view.cjs');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'Weave Tower '));
app.setPath('userData', path.join(temp, 'profile'));
app.enableSandbox();
app.disableHardwareAcceleration();
const ticket = 'test_-A1'.repeat(4);
const token = 'mock_123'.repeat(4);
const requests = [];
let foreign = 0;
let stream;
let stalled;
let mode = 'normal';
let stage = 'start';
const boot = String.raw`(async () => {
  const link = new URLSearchParams(location.hash.slice(1));
  history.replaceState(null, "", "#" + link.get("next"));
  const claim = new XMLHttpRequest();
  claim.open("POST", "api/claim", false);
  claim.setRequestHeader("x-centaur-ticket", link.get("ticket"));
  claim.send();
  if (claim.status !== 200) return;
  window.fresh = localStorage.length === 0;
  localStorage.setItem("test", JSON.parse(claim.responseText).token);
  window.listen = () => fetch("api/stream", {headers: {"x-centaur-token": localStorage.test}});
  window.beat = (path = "api/presence") => fetch(path, {method: "POST"}).then(r => r.ok, () => false);
  await listen();
  document.title = "(17) Centaur Tower";
})();`;
const server = http.createServer((req, res) => {
  requests.push(req.url);
  function send(code, type, body) {
    res.writeHead(code, { 'content-type': type });
    res.end(body);
  }
  switch (req.url) {
    case '/':
      if (mode === 'stalled') {
        stalled = res;
        return;
      }
      if (mode === 'redirect') {
        res.writeHead(302, { location: '/moved' });
        return res.end();
      }
      if (mode === 'unavailable') return send(503, 'text/html', 'unavailable');
      if (mode === 'not a page') return send(200, 'text/plain', 'wrong service');
      if (mode === 'oversized') return send(200, 'text/html', 'x'.repeat(65537));
      res.setHeader('content-security-policy', "default-src 'self'; script-src 'self'");
      return send(
        200,
        'text/html; charset=utf-8',
        '<title>Centaur Tower</title><script src="boot.js"></script><textarea id="draft"></textarea>'
      );
    case '/boot.js':
      return send(200, 'text/javascript', boot);
    case '/api/claim':
      if (mode === 'expired' || req.headers['x-centaur-ticket'] !== ticket)
        return send(403, 'application/json', '{}');
      return send(200, 'application/json', JSON.stringify({ token }));
    case '/api/stream':
      if (req.headers['x-centaur-token'] !== token) return send(401, 'application/json', '{}');
      stream = res;
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
      return res.write('data: {}\n\n');
    case '/api/redirect':
      res.writeHead(302, { location: '/api/private' });
      return res.end();
    case '/api/download':
      res.writeHead(200, { 'content-disposition': 'attachment; filename=test.txt' });
      return res.end('download');
    default:
      return send(200, 'application/json', '{}');
  }
});
const trap = http.createServer((_req, res) => {
  foreign++;
  res.end('wrong port');
});

async function open(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}
async function until(check) {
  for (let n = 0; n < 200; n++) {
    if (await check()) return;
    await wait(25);
  }
  assert.fail('condition did not become true');
}
const fail = (error) => {
  const message = String(error?.stack || error)
    .replaceAll(ticket, '(ticket)').replaceAll(token, '(token)').replace(/https?:\S+/g, '(address)');
  console.error('Tower view ' + stage + ' failed', message);
  app.exit(1);
};
process.on('uncaughtException', fail);
process.on('unhandledRejection', fail);
const timeout = setTimeout(() => fail(Error('Test timed out')), 60000);
app.once('quit', () => {
  try {
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 4 });
  } catch (error) {
    if (process.platform !== 'win32' || !['EBUSY', 'EPERM', 'ENOTEMPTY'].includes(error.code))
      throw error;
    console.warn('Temporary Chromium profile still in use:', error.code);
  }
});

async function run() {
  const link = (await open(server)) + '/#ticket=' + ticket;
  const other = await open(trap);
  const win = new BrowserWindow({ width: 1280, height: 860, webPreferences: { sandbox: true } });
  win.removeMenu();
  await win.loadURL('about:blank');
  const reports = [];
  let typed = 0;
  let pressed = 0;
  const tower = new TowerView(win, {
    changed: () => reports.push(tower.info()),
    typed: () => typed++,
    pressed: () => pressed++,
  });
  const count = (url) => requests.filter((request) => request === url).length;
  const js = (code) => tower.view.webContents.executeJavaScript(code, true);
  const draft = () => js('[draft.value, draft.selectionStart, draft.selectionEnd]');
  const before = { connected: false, visible: false, status: 'off', waiting: null };
  stage = 'delayed navigation';
  assert.deepEqual(tower.info(), before);
  assert.throws(() => tower.connect(link + '&token=unwanted'));
  tower.connect(link);
  const view = tower.view;
  const wc = view.webContents;
  const warnings = [];
  process.on('warning', (warning) => {
    if (/http:|#ticket/.test(warning.message)) warnings.push(warning.name);
  });
  assert.notEqual(wc.session, session.defaultSession);
  const downloads = path.join(temp, 'downloads');
  wc.session.setDownloadPath(downloads);
  assert.equal(wc.session.isPersistent(), false);
  assert.deepEqual(tower.info(), { ...before, connected: true, status: 'loading' });
  assert.throws(() => tower.show(NaN));
  assert.equal(win.contentView.children.includes(view), false);
  await wait(50);
  assert.equal(requests.length, 0);
  stage = 'claim and stream';
  tower.show(20);
  await until(() => tower.info().waiting === 17);
  assert.equal(view.getBounds().y, 48);
  assert.equal(tower.info().status, 'ready');
  assert.equal(await js('location.hash'), '#/pad');
  assert.equal(await js('fresh'), true);
  assert.equal(await js('beat()'), true);
  assert.equal(await js('beat("api/decision")'), true);
  assert.equal(await js('beat("api/claim")'), false);
  assert.equal(count('/api/claim'), 1);
  stage = 'draft and input';
  wc.sendInputEvent({ type: 'mouseDown', x: 12, y: 20, button: 'left', clickCount: 1 });
  wc.sendInputEvent({ type: 'mouseUp', x: 12, y: 20, button: 'left', clickCount: 1 });
  wc.sendInputEvent({ type: 'keyDown', keyCode: 'A' });
  wc.sendInputEvent({ type: 'keyUp', keyCode: 'A' });
  await until(() => typed > 0 && pressed > 0);
  await js('draft.focus(); draft.value = ""');
  await wc.insertText('한글 지시 초안');
  await js('draft.setSelectionRange(3, 5)');
  const saved = ['한글 지시 초안', 3, 5];
  assert.deepEqual(await draft(), saved);
  win.setContentSize(1030, 700);
  await until(() => win.getContentSize()[0] === 1030);
  tower.resize(65.5);
  assert.deepEqual(view.getBounds(), { x: 0, y: 66, width: 1030, height: 634 });
  tower.resize(1000);
  assert.equal(view.getBounds().height, 0);
  assert.equal(await js('beat()'), false);
  tower.hide();
  assert.equal(win.contentView.children.includes(view), false);
  assert.equal(tower.info().visible, false);
  stage = 'detached';
  assert.equal(await js('beat()'), false);
  assert.equal(await js('fetch("api/presence").then(() => true, () => false)'), false);
  assert.equal(await js('beat("api/%70resence?q=1")'), false);
  assert.equal(await js('beat("api/decision")'), false);
  assert.throws(() => tower.connect(link));
  tower.show(65);
  tower.show(65);
  assert.equal(win.contentView.children.filter((v) => v === view).length, 1);
  assert.equal(await js('document.activeElement === draft'), true);
  assert.deepEqual(await draft(), saved);
  assert.equal(count('/'), 1);
  assert.equal(count('/api/claim'), 1);
  stage = 'hidden';
  view.setVisible(false);
  assert.equal(await js('beat()'), false);
  view.setVisible(true);
  win.hide();
  await until(() => !win.isVisible());
  assert.equal(await js('beat()'), false);
  win.show();
  await until(() => win.isVisible());
  stage = 'minimized';
  win.minimize();
  await wait(150);
  const simulated = !win.isMinimized() && process.platform === 'linux';
  if (simulated) {
    // Bare Xvfb has no window manager. Exercise the minimize guard independently.
    Object.defineProperty(win, 'isMinimized', { configurable: true, value: () => true });
  } else await until(() => win.isMinimized());
  assert.equal(await js('beat()'), false);
  if (simulated) delete win.isMinimized;
  win.restore();
  win.show();
  await until(() => win.isVisible() && !win.isMinimized());
  assert.equal(count('/api/presence'), 1);
  assert.equal(await js('beat()'), true);
  assert.deepEqual(await draft(), saved);
  stage = 'title';
  await js('document.title = "(18) Not Tower"');
  await until(() => tower.info().waiting === null);
  await js('document.title = "Centaur Tower"');
  await until(() => tower.info().waiting === 0);
  await js('document.title = "(12345) Centaur Tower"');
  await until(() => tower.info().waiting === null);
  await js('document.title = "(1234) Centaur Tower"');
  await until(() => tower.info().waiting === 1234);
  stage = 'isolation';
  const absent = [
    'showOpenFilePicker', 'showDirectoryPicker', 'showSaveFilePicker', 'webkitRequestFileSystem',
    'process', 'require', 'desk', 'weave', 'ipcRenderer',
  ];
  assert.equal(await js(JSON.stringify(absent) + '.every(k => !(k in window))'), true);
  assert.equal(wc.getWebRTCIPHandlingPolicy(), 'disable_non_proxied_udp');
  assert.equal(await js('window.open("about:blank") === null'), true);
  assert.equal(await js('Notification.requestPermission()'), 'denied');
  assert.equal(await js('confirm("page")'), false);
  assert.equal(await js('document.fullscreenEnabled'), false);
  const fullscreen = js('document.documentElement.requestFullscreen().then(()=>true,()=>false)');
  assert.equal(await Promise.race([fullscreen, wait(2000, 'timeout')]), false);
  const request = 'fetch(' + JSON.stringify(other) + ',{mode:"no-cors"})';
  assert.equal(await js(request + '.then(()=>true,()=>false)'), false);
  assert.equal(await js('fetch("/api/redirect").then(()=>true,()=>false)'), false);
  await js('location.assign("/moved")');
  await js('location.reload()');
  await js('const a=document.createElement("a"); a.href="/api/download"; a.download="test"; a.click()');
  await wait(100);
  assert.equal(count('/moved'), 0);
  assert.equal(count('/api/private'), 0);
  assert.equal(count('/api/download'), 0);
  assert.deepEqual(fs.existsSync(downloads) ? fs.readdirSync(downloads) : [], []);
  assert.equal(foreign, 0);
  assert.equal(BrowserWindow.getAllWindows().length, 1);
  assert.equal(count('/'), 1);
  stage = 'stream interrupted';
  stream.end();
  await until(() => tower.info().status === 'failed');
  assert.equal(tower.info().connected, true);
  assert.equal(tower.info().waiting, null);
  assert.equal(await js('beat()'), false);
  assert.equal(await js('beat("api/decision")'), false);
  assert.equal(count('/api/decision'), 1);
  assert.deepEqual(await draft(), saved);
  await js('listen().then(r => r.ok)');
  await until(() => tower.info().status === 'ready');
  assert.equal(tower.info().waiting, 1234);
  assert.equal(await js('beat()'), true);
  assert.deepEqual(await draft(), saved);
  stage = 'close';
  await js('onbeforeunload = () => false; void 0');
  tower.close();
  assert.deepEqual(tower.info(), before);
  await until(() => wc.isDestroyed());
  assert.equal(win.contentView.children.includes(view), false);
  stage = 'closed during first response';
  mode = 'stalled';
  tower.connect(link);
  tower.show(55);
  await until(() => stalled);
  tower.close();
  await until(() => stalled.destroyed);
  assert.equal(count('/api/claim'), 1);
  mode = 'normal';
  stage = 'fresh partition';
  tower.connect(link);
  tower.show(55);
  await until(() => tower.info().status === 'ready');
  assert.equal(await js('fresh'), true);
  stage = 'crashed guest';
  tower.view.webContents.forcefullyCrashRenderer();
  await until(() => !tower.info().connected);
  assert.deepEqual(tower.info(), { ...before, status: 'failed' });
  assert.equal(win.webContents.isCrashed(), false);
  tower.close();
  stage = 'guest closed itself';
  tower.connect(link);
  tower.show(55);
  await until(() => tower.info().status === 'ready');
  tower.view.webContents.close();
  await until(() => !tower.info().connected);
  assert.deepEqual(tower.info(), { ...before, status: 'failed' });
  assert.equal(win.isDestroyed(), false);
  tower.close();
  for (mode of ['expired', 'redirect', 'unavailable', 'not a page', 'oversized', 'closed port']) {
    stage = mode;
    if (mode === 'closed port') server.close();
    tower.connect(link);
    tower.show(60);
    await until(() => !tower.info().connected);
    assert.deepEqual(tower.info(), { ...before, status: 'failed' });
    assert.equal(count('/moved'), 0);
    tower.close();
  }
  stage = 'public state';
  assert.deepEqual(warnings, []);
  assert.ok(reports.length > 0);
  for (const report of reports) {
    assert.deepEqual(Object.keys(report), Object.keys(before));
    assert.doesNotMatch(JSON.stringify(report), /ticket|token|127\.0\.0\.1|http|Not Tower/);
  }
  trap.close();
  clearTimeout(timeout);
  console.log('Tower view passed in Electron ' + process.versions.electron +
    ' (minimize ' + (simulated ? 'simulated' : 'native') + ')' +
    ': one-shot link, input, draft, hidden writes, isolation, reconnect, crash and failed starts');
  app.quit();
}
app.whenReady().then(run).catch(fail);
