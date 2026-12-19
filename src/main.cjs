'use strict';
const { app, BrowserWindow, dialog, ipcMain, protocol, session } = require('electron');
const fs = require('node:fs'),
  path = require('node:path');
const { Workspace } = require('./core/workspace.cjs');
const { Reader } = require('./core/browser.cjs');
const { binaries, capabilities, text, check } = require('./core/policy.cjs');
const git = require('./core/git.cjs');
const origin = 'weave://desk/';
const assets = {
  '/': ['ui/index.html', 'text/html'],
  '/app.js': ['ui/app.js', 'text/javascript'],
  '/demo.js': ['ui/demo.js', 'text/javascript'],
  '/app.css': ['ui/app.css', 'text/css'],
  '/terminal.js': ['../node_modules/@xterm/xterm/lib/xterm.js', 'text/javascript'],
  '/fit.js': ['../node_modules/@xterm/addon-fit/lib/addon-fit.js', 'text/javascript'],
  '/terminal.css': ['../node_modules/@xterm/xterm/css/xterm.css', 'text/css'],
};
protocol.registerSchemesAsPrivileged([
  { scheme: 'weave', privileges: { standard: true, secure: true } },
]);
app.enableSandbox();
if (!app.requestSingleInstanceLock()) app.quit();
let win, ws, reader, info;
const bin = binaries();
function send(name, data) {
  if (win && !win.isDestroyed()) win.webContents.send(name, data);
}
function local(e) {
  return (
    win &&
    !win.isDestroyed() &&
    e.sender === win.webContents &&
    e.senderFrame === win.webContents.mainFrame &&
    e.senderFrame.url === origin
  );
}
function confirm(message, detail, action) {
  return (
    dialog.showMessageBoxSync(win, {
      type: 'question',
      buttons: ['취소', action],
      defaultId: 0,
      cancelId: 0,
      message,
      detail,
      noLink: true,
      title: 'Weave',
    }) === 1
  );
}
async function open() {
  check(!ws?.active, '다른 폴더를 열려면 실행 중인 세션과 검토를 먼저 종료하세요.');
  reader.close();
  const result = dialog.showOpenDialogSync(win, {
    title: '신뢰하는 로컬 프로젝트 폴더 선택',
    properties: ['openDirectory'],
  });
  if (!result) return null;
  const cwd = fs.realpathSync(result[0]);
  check(!/^\\\\/.test(cwd), '로컬 프로젝트 폴더를 선택하세요.');
  if (
    !confirm(
      '이 폴더의 코드와 설정을 신뢰하나요?',
      cwd +
        '\n\nClaude Code와 Git은 이 저장소의 설정을 사용할 수 있습니다. 신뢰할 수 있는 프로젝트만 여세요.',
      '프로젝트 열기'
    )
  )
    return null;
  const next = new Workspace({
    cwd,
    base: app.getPath('userData'),
    bin,
    cap: info,
    send,
    ptyFactory: (...args) => require('node-pty').spawn(...args),
  });
  ws?.dispose();
  ws = next;
  return ws.snapshot();
}
const cost =
  'Claude Code가 프로젝트 파일을 읽고 모델에 전송할 수 있습니다. 조직 정책과 요금제가 적용됩니다. 요청별 CLI 예산 옵션은 USD 1, 실행 제한은 180초입니다. 시스템 전체 비용 한도는 아닙니다.';
async function handle(key, arg) {
  if (key === 'init') return { info, state: ws?.snapshot() || null };
  if (key === 'open') return open();
  check(ws, '먼저 프로젝트를 여세요.');
  switch (key) {
    case 'git':
      return git.status(bin.git, ws.cwd);
    case 'diff':
      return git.diff(bin.git, ws.cwd, text(arg, 2048));
    case 'start':
      check(process.platform === 'win32' && process.arch === 'x64', 'Windows x64 환경이 필요합니다.');
      return ws.start(arg);
    case 'stop':
      if (
        ws.pty &&
        confirm(
          '핵심 세션을 종료할까요?',
          '진행 중인 작업이 중단됩니다. 파일 변경은 자동 복구되지 않습니다.',
          '종료'
        )
      )
        ws.kill();
      break;
    case 'arm':
      if (
        arg === false ||
        confirm(
          '다음 편집 턴 종료 후 한 번 검토할까요?',
          cost + '\nHooks에서 편집과 Stop이 모두 확인된 경우에만 호출합니다.',
          '한 번 예약'
        )
      )
        ws.arm(arg === true);
      break;
    case 'review':
      check(process.platform === 'win32' && process.arch === 'x64', 'Windows x64 환경이 필요합니다.');
      if (confirm('독립적인 읽기 전용 검토를 시작할까요?', cost, '실행'))
        return ws.review(text(arg.role, 12), text(arg.request, 1000));
      break;
    case 'cancel':
      ws.helpers.get(text(arg, 64))?.cancel();
      break;
    case 'note': {
      const msg = text(arg, 800);
      check(msg);
      ws.record('Note', { message: msg });
      break;
    }
    case 'goal':
      ws.journal.set({ goal: text(arg, 300) });
      ws.update();
      break;
    case 'read':
      ws.journal.set({ read: ws.journal.data.seq });
      ws.update();
      break;
    case 'forget':
      check(!ws.active, '실행 중인 작업을 종료한 후 기록을 지울 수 있습니다.');
      if (
        confirm(
          '이 프로젝트의 Weave 기록을 삭제할까요?',
          '목표, 메모, 최근 세션 연결이 사라집니다. Claude Code 자체 기록과 코드는 유지됩니다.',
          '삭제'
        )
      ) {
        ws.journal.clear();
        ws.helpers.clear();
        ws.problem = '';
        ws.seen = false;
        ws.update();
        return true;
      }
      break;
    case 'browse':
      return reader.browse(arg);
    case 'hide':
      reader.hide();
      break;
    case 'previous':
      reader.view?.webContents.navigationHistory.goBack();
      break;
    case 'refresh':
      reader.view?.webContents.reload();
      break;
    default:
      throw Error('허용되지 않은 요청입니다.');
  }
}
app.on('second-instance', () => {
  if (win) {
    win.restore();
    win.focus();
  }
});
app
  .whenReady()
  .then(async () => {
    protocol.handle('weave', (req) => {
      const u = new URL(req.url);
      if (u.host !== 'desk' || !Object.hasOwn(assets, u.pathname))
        return new Response('Missing', { status: 404 });
      const [file, type] = assets[u.pathname];
      return new Response(fs.readFileSync(path.join(__dirname, file)), {
        headers: { 'Content-Type': type + '; charset=utf-8', 'X-Content-Type-Options': 'nosniff' },
      });
    });
    session.defaultSession.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    info = {
      platform: process.platform,
      arch: process.arch,
      ...Object.fromEntries(Object.keys(bin).map((k) => [k, !!bin[k]])),
      ...(await capabilities(bin)),
    };
    win = new BrowserWindow({
      title: 'Weave',
      backgroundColor: '#101317',
      width: 1480,
      height: 944,
      minWidth: 1030,
      minHeight: 700,
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webviewTag: false,
        webSecurity: true,
        devTools: !app.isPackaged,
        navigateOnDragDrop: false,
      },
    });
    win.removeMenu();
    reader = new Reader(win, send);
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    // The offline example exits by reloading only our exact shell, before a workspace exists.
    win.webContents.on('will-navigate', (e) => {
      if (ws || e.url !== origin) e.preventDefault();
    });
    win.webContents.on('before-input-event', (e, k) => {
      if (
        (k.control && ['r', '+', '=', '-', '0'].includes(k.key.toLowerCase())) ||
        ['F5', 'F11'].includes(k.key)
      )
        e.preventDefault();
    });
    win.webContents.on('render-process-gone', () => {
      ws?.dispose();
      ws = null;
      reader.close();
    });
    ipcMain.handle('weave', async (e, key, arg) => {
      try {
        check(local(e));
        return { ok: true, value: await handle(key, arg) };
      } catch (err) {
        return {
          ok: false,
          error:
            key === 'diff'
              ? '변경 내용을 읽을 수 없습니다. 1MB 제한과 저장소 상태를 확인하세요.'
              : String(err.message).slice(0, 350),
        };
      }
    });
    ipcMain.on('direct', (e, key, arg) => {
      if (!local(e)) return;
      try {
        if (key === 'input') ws?.input(arg);
        if (key === 'size') ws?.resize(arg);
        if (key === 'bounds') reader.resize(arg);
      } catch {
        send('fault', '터미널 또는 브라우저 연결을 확인하세요.');
      }
    });
    win.on('close', (e) => {
      if (
        ws?.active &&
        !confirm('실행 중인 작업을 모두 종료할까요?', '핵심 세션과 보조 작업이 중단됩니다.', '종료')
      ) {
        e.preventDefault();
        return;
      }
      ws?.dispose();
      reader.close();
    });
    await win.loadURL(origin);
  })
  .catch((error) => {
    dialog.showErrorBox('Weave', error.message);
    app.quit();
  });
app.on('window-all-closed', () => app.quit());
