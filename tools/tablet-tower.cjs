'use strict';
// 신뢰하는 로컬 소스에서만 실행하세요. node tools/tablet-tower.cjs ../centaur-tower
// 인자 대신 WEAVE_TEST_TOWER로 폴더를 지정해도 됩니다. Linux에서는 X 화면이 필요합니다.
// 실제 작업실과 관제탑 데모를 붙인다. 세션 데스크나 사용자 프로젝트, 모델은 열지 않는다.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { setTimeout: wait } = require('node:timers/promises');

// As in desk-test.cjs, let Node own the temporary profile until Chromium exits.
// Never relay a Chromium error or dump an assertion containing a one-use link.
if (!process.versions.electron) {
  const dir = process.argv[2] || process.env.WEAVE_TEST_TOWER;
  if (!dir || !fs.existsSync(path.resolve(dir, 'src/cli/tower.js'))) {
    console.error('신뢰하는 Centaur Tower 소스 폴더를 지정하세요. node tools/tablet-tower.cjs ../centaur-tower');
    process.exitCode = 2;
    return;
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-tablet-'));
  const flags = process.platform === 'linux' ? ['--ozone-platform=x11', '--disable-gpu'] : [];
  try {
    const child = require('node:child_process').spawnSync(require('electron'), [...flags, __filename], {
      env: {
        ...process.env, WEAVE_TEST_TOWER: path.resolve(dir), WEAVE_TABLET_ROOT: tmp,
        HOME: tmp, USERPROFILE: tmp, TEMP: tmp, TMP: tmp, TMPDIR: tmp, XDG_CONFIG_HOME: tmp,
        CLAUDE_CONFIG_DIR: path.join(tmp, 'claude'), CODEX_HOME: path.join(tmp, 'codex'),
      },
      timeout: 70000,
      encoding: 'utf8',
    });
    if (child.error) throw child.error;
    for (const line of child.stdout.split(/\r?\n/))
      if (/^(?:PASS|FAIL) [가-힣 ·]+(?: \(line [0-9.]+\))?$/.test(line)) console.log(line);
    assert.equal(child.status, 0, 'Electron 통합 검사 실패');
    assert(fs.existsSync(path.join(tmp, 'passed')), '통합 검사 도중 앱이 종료되었습니다.');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
  }
  return;
}

const { app, dialog } = require('electron');
let stage = '작업실 시작';
function fail(error) {
  const frames = error?.stack?.matchAll(/tablet-tower\.cjs:(\d+)/g) || [];
  const at = Array.from(frames, (match) => match[1]).join('.') || '0';
  console.log('FAIL ' + stage + ' (line ' + at + ')');
  app.exit(1);
}
process.on('uncaughtException', fail);
process.on('unhandledRejection', fail);
dialog.showErrorBox = fail;
setTimeout(fail, 60000).unref();
const temp = fs.realpathSync(process.env.WEAVE_TABLET_ROOT);
const project = path.join(temp, '검증 작업');
fs.mkdirSync(project);
app.setPath('userData', path.join(temp, 'profile'));
if (process.platform === 'linux') app.requestSingleInstanceLock = () => true;
require('../src/core/policy.cjs').binaries = () => ({ claude: null, codex: null, git: null });
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [project] });

const js = (wc, code) => wc.executeJavaScript(code, true);
async function until(wc, expr) {
  const end = Date.now() + 10000;
  while (Date.now() < end) {
    const found = await js(wc, expr);
    if (found) return found;
    await wait(30);
  }
  throw Error('Timed out');
}
const field = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
async function click(wc, sel) {
  const point = await until(wc, `(() => {
    const b = ${field(sel)};
    if (!b?.offsetWidth || b.disabled || b.getAttribute('aria-disabled') === 'true') return;
    b.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    const r = b.getBoundingClientRect();
    const x = Math.floor(r.left + r.width / 2), y = Math.floor(r.top + r.height / 2);
    return b.contains(document.elementFromPoint(x, y)) && { x, y };
  })()`);
  for (const type of ['mouseDown', 'mouseUp'])
    wc.sendInputEvent({ type, ...point, button: 'left', clickCount: 1 });
}
async function type(wc, sel, text) {
  await click(wc, sel);
  await until(wc, `document.activeElement === ${field(sel)}`);
  await wc.insertText(text);
  assert((await js(wc, `${field(sel)}.value`)) === text);
}

async function run(win, tower) {
  const root = win.webContents;
  const [request] = tower.desk.pendingApprovals();
  const id = request.sessionId;
  const writes = [];
  tower.tower.server.on('request', (req) => {
    if (req.method !== 'GET') writes.push(req.method + ' ' + req.url.split('?')[0]);
  });
  const confirmations = [];
  dialog.showMessageBox = async (owner, options) => {
    assert(owner === win && options.cancelId === 0 && options.defaultId === 0);
    if (options.buttons[2] === '한 번만 열기' && options.detail.startsWith(project))
      return { response: 2 };
    const action = options.buttons[1];
    assert(action === '연결' ? options.detail.startsWith(tower.base + '\n') :
      action === '연결 끊기' && options.detail.includes('초안'));
    assert(!JSON.stringify(options).includes('ticket='));
    confirmations.push(action);
    return { response: 1 };
  };
  const settings = async () => {
    await click(root, '#display');
    await click(root, '#tabletSettings');
  };
  const shown = "document.body.classList.contains('inTower')";
  const active = field('.pad-row[aria-pressed=true]');
  const join = async (link) => {
    assert(link.startsWith(tower.base + '/#ticket=') && link.endsWith('&next=%2Fpad'));
    await click(root, '#openTower');
    await until(root, "$('dialog').open && $('towerLink')?.type === 'password'");
    await type(root, '#towerLink', link);
    await click(root, '#towerJoin');
    await until(root, shown + " && !$('dialog').open && !$('towerLink')?.value");
    const page = win.contentView.children.at(-1).webContents;
    await until(page, `${field('.pad-online')} && ${active} && !!${field('.pad-overview')}`);
    assert(await js(page, `location.hash === '#/pad/' + ${active}.dataset.id && typeof desk === 'undefined' && typeof require === 'undefined'`));
    assert(!page.session.isPersistent() && page.session !== root.session);
    const n = await until(root, "Number($('towerCount').textContent)");
    assert.equal(page.getTitle(), '(' + n + ') Centaur Tower');
    return page;
  };
  const toggle = async (visible) => {
    await click(root, '#openTower');
    await until(root, visible ? shown : '!' + shown);
  };
  // A detached page can still run scripts, even if its controls already
  // stopped sending on visibilitychange. Check the client and server ends.
  const blocked = async (page, send) => {
    assert(!win.contentView.children.some((view) => view.webContents === page));
    const n = writes.length;
    assert(await js(page, `import('/js/api.js').then(({ api }) =>
      ${send}.then(() => false, (e) => e.status === 0))`));
    assert.equal(writes.length, n);
  };
  const disconnect = async (page) => {
    await toggle(false);
    await settings();
    await until(root, "$('tabletOff')?.disabled && !!$('towerManage')");
    const ended = new Promise((resolve) => page.once('destroyed', resolve));
    await click(root, '#towerManage');
    await ended;
    await until(root, "!$('tabletOff').disabled");
  };
  stage = '임시 프로젝트와 태블릿 모드';
  win.focus();
  await click(root, '#choose');
  await until(root, "!!document.querySelector('.xterm')");
  await settings();
  await click(root, '#tabletHere');
  await until(root, "document.body.classList.contains('tablet') && !$('dialog').open");
  win.setContentSize(1280, 800);
  await until(root, 'innerWidth === 1280 && innerHeight === 800');

  stage = '데모 관제탑 연결과 세션 선택';
  // Ask the same API as Tower's Weave button. On the second visit use the button itself.
  const res = await fetch(tower.base + '/api/tickets', {
    method: 'POST', redirect: 'error',
    headers: { 'x-centaur-token': tower.token, origin: tower.base, 'content-type': 'application/json' },
    body: JSON.stringify({ kind: 'page', label: 'Weave', next: '/pad' }),
  });
  assert.equal(res.status, 201);
  const page = await join((await res.json()).link);
  assert.equal(await js(page, active + '.dataset.id'), id);
  assert.deepEqual(writes, ['POST /api/tickets', 'POST /api/claim']);
  console.log('PASS 태블릿 모드에서 일회용 링크로 관제탑 연결');

  stage = '한글 초안 보존과 숨은 화면 쓰기 차단';
  const draft = '추가 검증 후 결과와 근거를 정리해 주세요.';
  const composer = '.pad-console .compose textarea';
  await click(page, '[data-pad=write]');
  await type(page, composer, draft);
  await until(page, "!!document.querySelector('.compose .send-hold:enabled')");
  await toggle(false);
  const before = tower.desk.listDirectives(id);
  await js(page, "document.querySelector('.compose .send-hold').click()");
  await blocked(page, `api.directive(${active}.dataset.id, ${field(composer)}.value, { when: 'hold' })`);
  await blocked(page, 'api.presence()');
  assert.equal(writes.length, 2);
  assert.deepEqual(tower.desk.listDirectives(id), before);
  await toggle(true);
  assert(win.contentView.children.at(-1).webContents === page);
  assert.equal(await js(page, active + '.dataset.id'), id);
  assert.equal(await js(page, field(composer) + '.value'), draft);
  await click(page, '.compose .send-hold');
  await until(page, field(composer) + ".value === ''");
  const held = tower.desk.listDirectives(id);
  assert.equal(held.length, before.length + 1);
  assert.equal(held.at(-1).text, draft);
  assert.equal(held.at(-1).when, 'hold');
  assert.equal(held.at(-1).attempts, 0);
  console.log('PASS 작업실 왕복과 한글 초안 보존 · 숨은 동안 쓰기 차단 · 복귀 후 한 번만 보류');

  stage = '승인 요청 원문과 거절 기록';
  await click(page, '[data-pad=overview]');
  await click(page, '.pad-request');
  await until(page, "document.querySelector('.approval .cmd')?.offsetWidth");
  assert.equal(await js(page, "document.querySelector('.approval').dataset.approval"), request.id);
  assert.equal(await js(page, "document.querySelector('.approval .cmd').textContent"), request.command);
  const reason = '원격 이력 보존을 위해 거절합니다.';
  await type(page, '.approval input', reason);
  await toggle(false);
  await blocked(page, `api.decide(${field('.approval')}.dataset.approval, 'deny',
    ${field('.approval input')}.value, ${field('.approval .cmd')}.textContent.length)`);
  await toggle(true);
  assert.equal(tower.desk.getApproval(request.id).decision, null);
  assert.equal(await js(page, "document.querySelector('.approval input').value"), reason);

  // Use Chromium's actual touch-to-click path. The release comes after even
  // the new settling period. It still belongs to the previous visit.
  stage = '터치 중 작업실 왕복';
  page.debugger.attach('1.3');
  try {
    const dev = page.debugger;
    await dev.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
    const button = field('.approval .is-deny');
    const point = await until(page, `(() => {
      const b = ${button};
      if (!b || b.disabled || b.getAttribute('aria-disabled') === 'true') return;
      b.scrollIntoView({ block: 'center', behavior: 'instant' });
      const r = b.getBoundingClientRect();
      const x = Math.floor(r.left + r.width / 2), y = Math.floor(r.top + r.height / 2);
      if (!b.contains(document.elementFromPoint(x, y))) return;
      window.sequence = [];
      for (const e of ['pointerdown', 'pointerup', 'click'])
        window.addEventListener(e, (event) => {
          if (b.contains(event.target)) sequence.push(e);
        }, { capture: true, once: true });
      return { x, y, id: 1 };
    })()`);
    const beforeTouch = writes.length;
    await dev.sendCommand('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await until(page, "sequence.includes('pointerdown')");
    page.sendInputEvent({ type: 'keyDown', keyCode: '5', modifiers: ['alt'] });
    await until(root, '!' + shown);
    await until(page, 'document.hidden');
    await toggle(true);
    await until(page, '!document.hidden');
    await wait(1250);
    await dev.sendCommand('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await until(page, "sequence.includes('click')");
    assert.deepEqual(await js(page, 'sequence'), ['pointerdown', 'pointerup', 'click']);
    await wait(200);
    assert.equal(writes.length, beforeTouch);
    assert.equal(tower.desk.getApproval(request.id).decision, null);
    console.log('PASS 누른 채 작업실로 갔다가 돌아와 손을 떼도 결정 없음');
  } finally {
    page.debugger.detach();
  }
  stage = '같은 카드에 새로 누른 거절';
  await click(page, '.approval .is-deny');
  await until(page, "/기록됐|Decision recorded/.test(document.querySelector('.pad-choice [role=status]')?.textContent)");
  const result = tower.desk.getApproval(request.id);
  assert.deepEqual([result.decision, result.note], ['deny', reason]);
  console.log('PASS 승인 요청 원문 대조 · 숨은 동안 응대와 결정 차단 · 한글 거절 사유 기록');

  stage = '연결 끊기와 새 링크로 재연결';
  await click(page, '[data-pad=write]');
  await type(page, composer, '이 화면에서만 남길 초안');
  await click(page, '.pad-pair');
  await click(page, '.pad-mint');
  // Read the one-time field directly to leave the operator's clipboard alone.
  const link = await until(page, "document.querySelector('.pad-invite input[type=password]')?.value");
  const partition = page.session;
  await disconnect(page);
  await click(root, '#close');
  await until(root, "!$('dialog').open");
  win.setContentSize(1024, 640);
  await until(root, 'innerWidth === 1024 && innerHeight === 640');
  const fresh = await join(link);
  assert(partition !== fresh.session);
  await click(fresh, `.pad-row[data-id="${id}"]`);
  await until(fresh, `${active}.dataset.id === ${JSON.stringify(id)} && !!${field('.pad-overview')}`);
  await click(fresh, '[data-pad=write]');
  await until(fresh, field(composer) + "?.value === ''");
  await disconnect(fresh);
  await click(root, '#tabletOff');
  await until(root, "!document.body.classList.contains('tablet') && $('openTower').hidden");
  assert.deepEqual(confirmations, ['연결', '연결 끊기', '연결', '연결 끊기']);
  assert.deepEqual(writes, [
    'POST /api/tickets', 'POST /api/claim', 'POST /api/sessions/' + id + '/directives',
    'POST /api/approvals/' + request.id, 'POST /api/tickets', 'POST /api/claim',
  ]);
  console.log('PASS 연결 해제 후 새 링크로 재연결 · 이전 초안 폐기와 태블릿 모드 해제');
}

app.once('browser-window-created', (_event, win) => {
  win.webContents.once('did-finish-load', async () => {
    stage = '관제탑 데모 시작';
    const entry = path.join(process.env.WEAVE_TEST_TOWER, 'src/cli/tower.js');
    const { runTower } = await import(pathToFileURL(entry).href);
    const tower = await runTower({ demo: true, port: 0, quiet: true, pad: true });
    try {
      assert.equal(tower.host, '127.0.0.1');
      await run(win, tower);
    } finally {
      await tower.stop();
    }
    fs.writeFileSync(path.join(temp, 'passed'), '');
    win.close();
  });
});
require('../src/main.cjs');
