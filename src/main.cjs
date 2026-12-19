'use strict';
const { safeStorage, app, BrowserWindow, dialog, ipcMain, protocol, session } = require('electron');
const fs = require('node:fs'),
  path = require('node:path');
const { Workspace } = require('./core/workspace.cjs');
const { Reader } = require('./core/browser.cjs');
const { binaries, capabilities, text, check } = require('./core/policy.cjs');
const git = require('./core/git.cjs');
const recall = require('./core/recall.cjs');
const { catalog } = require('./core/batch.cjs');
const { selfTest } = require('./core/selftest.cjs');
let diagnosing = false,
  opening = false;
const origin = 'weave://desk/';
const assets = {
  '/': ['ui/index.html', 'text/html'],
  '/lens.js': ['core/lens.js', 'text/javascript'],
  '/monitor.js': ['ui/monitor.js', 'text/javascript'],
  '/monitor.css': ['ui/monitor.css', 'text/css'],
  '/flow.js': ['core/flow.js', 'text/javascript'],
  '/board.js': ['ui/board.js', 'text/javascript'],
  '/board.css': ['ui/board.css', 'text/css'],
  '/scenario.js': ['ui/scenario.js', 'text/javascript'],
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
async function open(pilot = false) {
  check(!ws?.active, '다른 폴더를 열려면 실행 중인 세션과 검토를 먼저 종료하세요.');
  reader.close();
  const result = dialog.showOpenDialogSync(win, {
    title: pilot ? '새 실습 폴더를 만들 로컬 위치 선택' : '신뢰하는 로컬 프로젝트 폴더 선택',
    properties: ['openDirectory'],
  });
  if (!result) return null;
  let cwd = fs.realpathSync(result[0]);
  check(!/^\\\\/.test(cwd), '로컬 프로젝트 폴더를 선택하세요.');
  if (pilot) {
    check(!ws && !diagnosing && !opening, '첫 화면에서 다시 시작하세요.');
    if (
      !confirm(
        '독립된 Git 실습 폴더를 만들까요?',
        cwd +
          '\\Weave-Lab-…\n\n예제와 고정 테스트를 새 로컬 저장소에 커밋합니다. 기존 프로젝트에 넣지 마세요. 지금은 모델에 전송하지 않습니다.',
        '실습 만들기'
      )
    )
      return null;
    opening = true;
    try {
      cwd = await require('./core/pilot.cjs').createPilot(cwd, bin.git);
    } finally {
      opening = false;
    }
  } else if (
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
    coachStore: require('./core/coach.cjs').preferences(
      path.join(app.getPath('userData'), 'direction.wvr'),
      safeStorage
    ),
    send,
    ptyFactory: (...args) => require('node-pty').spawn(...args),
  });
  ws?.dispose();
  ws = next;
  if (pilot) ws.pilot = require('./core/pilot.cjs').seed;
  return ws.snapshot();
}
const cost =
  'Claude Code가 프로젝트 파일을 읽고 모델에 전송할 수 있습니다. 조직 정책과 요금제가 적용됩니다. 요청별 CLI 예산 옵션은 USD 1, 실행 제한은 180초입니다. 시스템 전체 비용 한도는 아닙니다.';
async function handle(key, arg) {
  if (key === 'init') return { info, state: ws?.snapshot() || null };
  if (key === 'probe') {
    check(!diagnosing, '진단이 진행 중입니다.');
    diagnosing = true;
    try {
      return await selfTest(bin, info, safeStorage);
    } finally {
      diagnosing = false;
    }
  }
  if (key === 'open' || key === 'pilot') {
    check(!opening, '실습 폴더를 만드는 중입니다.');
    return open(key === 'pilot');
  }
  check(ws, '먼저 프로젝트를 여세요.');
  switch (key) {
    case 'configureCoach':
      if (
        ['global', 'reset'].includes(arg.scope) &&
        !confirm(
          '전역 개입 설정을 변경할까요?',
          arg.scope === 'reset'
            ? '저장한 전역 방향과 현재 세션 설정을 지웁니다.'
            : '이 PC의 모든 프로젝트에 사용할 방향을 암호화해 저장합니다. 현재 설정도 교체됩니다. AI 호출은 별도로 승인합니다.',
          '확인'
        )
      )
        return false;
      return ws.coach.configure(arg);
    case 'reserveCoach':
      if (arg === 0) return ws.coach.reserve(0);
      check(
        process.platform === 'win32' && process.arch === 'x64' && info.batch,
        'Windows용 제한 모드가 필요합니다.'
      );
      ws.drain();
      return ws.coach.reserve(
        arg.n,
        (settings, n) =>
          confirm(
            '30분 동안 조건을 만족하는 턴에 AI 브리핑을 요청할까요?',
            '브리핑 최대 ' +
              n +
              '회 · 최근 Hooks 종류와 도구명, 세션 단계, 아래 목표와 설정을 전송합니다. 터미널 원문은 제외합니다.\n\n' +
              (settings.investigation
                ? '추가 독립 조사 최대 1회도 허용합니다. 이 호출은 프로젝트의 파일을 읽고 모델에 전송할 수 있습니다.\n\n'
                : '') +
              '호출당 CLI 예산 옵션 USD 1 · 합계 USD ' +
              (n + Number(settings.investigation)) +
              '. 실제 청구 한도는 다를 수 있습니다.\n\n' +
              JSON.stringify(settings),
            '예약'
          ),
        Date.now(),
        arg.investigation
      );
    case 'briefCoach':
      check(
        process.platform === 'win32' && process.arch === 'x64' && info.batch,
        'Windows용 제한 모드와 구조화 출력이 필요합니다.'
      );
      ws.drain();
      return ws.coach.run(arg, (input) =>
        confirm(
          'AI 브리핑을 한 번 요청할까요?',
          '아래 정보를 Claude Code에 전송합니다. 도구 없이 1회 호출하며 CLI 예산 옵션은 USD 1입니다. 실제 청구 한도는 다를 수 있습니다.\n\n' +
            JSON.stringify(input),
          '전송'
        )
      );
    case 'cancelCoach':
      ws.coach.clear('AI 브리핑과 예약을 중단했습니다.');
      ws.update();
      return true;
    case 'listScope':
      return [...(await catalog(bin.git, ws.cwd)).keys()];
    case 'delegate': {
      check(
        process.platform === 'win32' && process.arch === 'x64' && info.batch,
        'Windows x64와 구조화 출력 및 제한 모드를 지원하는 Claude Code가 필요합니다.'
      );
      return ws.batch.launch(arg, (snap, limit) =>
        confirm(
          '선택한 코드와 목표를 Claude Code에 전송할까요?',
          snap.files.map((f) => f.name).join('\n') +
            '\n\n' +
            snap.bytes +
            ' bytes · 총 ' +
            (arg.repair === true ? '최대 9' : '5') +
            '회 호출 · CLI 예산 옵션 합계 USD ' +
            limit +
            '. 실제 청구 한도는 아닙니다.\n선택한 파일의 전체 내용이 전송됩니다. 기밀 정보와 조직 정책을 확인하세요. 기존 변경안이 교체되며 이전 작업의 되돌리기는 종료됩니다.',
          '위임 시작'
        )
      );
    }
    case 'halt':
      ws.batch.match(arg);
      ws.batch.engine.stop();
      return;
    case 'recheck':
      return ws.batch.refresh(arg);
    case 'merge':
      return ws.batch.integrate(arg.id, arg.reverse === true, (run) =>
        confirm(
          arg.reverse ? '적용을 되돌릴까요?' : '검토한 변경안을 파일에 적용할까요?',
          run.diffs.map((f) => f.name).join('\n') +
            '\n\n작업 트리만 바꿉니다. 테스트는 실행하지 않았습니다. 커밋과 스테이징은 수행하지 않습니다.',
          arg.reverse ? '되돌리기' : '패치 적용'
        )
      );
    case 'saveRun': {
      const r = ws.batch.match(arg);
      if (
        !confirm(
          '검토 기록을 이 PC에 암호화해 보관할까요?',
          '코드 조각과 이전 검토 의견이 포함됩니다. 이 프로젝트의 이전 보관본은 교체됩니다.',
          '저장'
        )
      )
        return false;
      recall.save(ws.archive, safeStorage, r);
      return true;
    }
    case 'recall':
      return recall.load(ws.archive, safeStorage);
    case 'draft': {
      ws.drain();
      const before = ws.journal.data.seq;
      const draft = text(arg, 800).replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ');
      check(ws.pty && ws.phase === 'ready' && draft, '핵심 세션에서 입력 대기 상태를 확인하세요.');
      if (
        !confirm(
          '핵심 터미널에 초안을 입력할까요?',
          draft + '\n\n대화 입력란이 비어 있는지 확인하세요. Enter는 보내지 않습니다.',
          '입력'
        )
      )
        return false;
      ws.drain();
      check(
        ws.phase === 'ready' && ws.journal.data.seq === before && !ws.closing,
        '세션 상태가 변했습니다. 다시 확인하세요.'
      );
      ws.input('검토 메모 · ' + draft);
      return true;
    }
    case 'git':
      return git.status(bin.git, ws.cwd);
    case 'diff':
      return git.diff(bin.git, ws.cwd, text(arg, 2048));
    case 'start':
      check(
        process.platform === 'win32' && process.arch === 'x64',
        'Windows x64 환경이 필요합니다.'
      );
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
    case 'arm': {
      if (arg === false) {
        ws.arm(false);
        break;
      }
      check([1, 3, 5].includes(arg));
      if (
        confirm(
          '30분 동안 최대 ' + arg + '번 편집 결과를 검토할까요?',
          cost +
            '\n편집 도구 성공과 Stop이 함께 관찰된 턴마다 한 번 호출합니다. 최대 예산 옵션 합계는 USD ' +
            arg +
            '입니다.',
          '예약'
        )
      )
        ws.arm(true, arg);
      break;
    }
    case 'review':
      check(
        process.platform === 'win32' && process.arch === 'x64',
        'Windows x64 환경이 필요합니다.'
      );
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
      ws.coach.clear('목표 변경 · 기존 AI 예약과 결과를 초기화했습니다.');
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
          '목표, 암호화한 변경안, 메모, 최근 세션 연결이 사라집니다. Claude Code 자체 기록과 코드는 유지됩니다.',
          '삭제'
        )
      ) {
        ws.journal.clear();
        ws.coach.end();
        ws.coach.since = 1;
        recall.remove(ws.archive);
        ws.batch.engine.current = null;
        send('flow', null);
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
      if (ws?.batch.locked) {
        e.preventDefault();
        send('fault', '패치 적용 중입니다.');
        return;
      }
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
