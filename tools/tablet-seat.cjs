'use strict';
// Walk all three pages in the real workspace window. This loopback fixture
// only serves a field, accepts the test ticket and keeps a count on screen.
const assert = require('node:assert/strict');
const { dialog, powerMonitor } = require('electron');
const http = require('node:http');
const { once } = require('node:events');

module.exports = async function tabletSeat({
  win, root, first, part, arrivals, js, call, until, reached, alt, top, focus,
}) {
  const ticket = 'fixture_'.repeat(4);
  let claims = 0;
  const writes = [];
  let expired = false;
  let stream;
  const server = http.createServer((req, res) => {
    if (req.url === '/') {
      res.setHeader('Content-Type', 'text/html');
      return res.end('<title>Centaur Tower</title><textarea id="draft"></textarea><script src="main.js"></script>');
    }
    if (req.url === '/main.js') {
      res.setHeader('Content-Type', 'text/javascript');
      return res.end([
        'const link = new URLSearchParams(location.hash.slice(1));',
        'history.replaceState(null, "", "#" + link.get("next"));',
        'const listen = () => fetch("/api/stream");',
        'fetch("/api/claim", {method: "POST", headers: {"x-centaur-ticket":link.get("ticket")}})',
        '.then(async r => { if (r.ok) { await listen(); document.title = "(7) Centaur Tower"; } });',
      ].join('\n'));
    }
    if (req.url === '/api/claim') {
      claims++;
      res.statusCode = !expired && req.method === 'POST' && req.headers['x-centaur-ticket'] === ticket ? 200 : 403;
      return res.end('{}');
    }
    if (req.url === '/api/stream') {
      stream = res;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      return res.write('data: {}\n\n');
    }
    if (req.method === 'POST') {
      writes.push(req.url);
      res.writeHead(204);
      return res.end();
    }
    res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const connect = { op: 'connect', value: origin + '/#ticket=' + ticket };
  const tower = (arg) => call(root, 'tower', arg);
  const here = (op) => call(root, 'tablet', { op });
  const click = (id) => js(root, '$(' + JSON.stringify(id) + ').click()');
  const visible = "document.body.classList.contains('inTower')";
  const seated = "document.body.classList.contains('seated')";
  const ready = visible + " && $('towerCount').textContent === '7'";
  const ask = dialog.showMessageBox;
  const asked = [];
  let answer = 0;
  let pause;
  dialog.showMessageBox = async (parent, options) => {
    assert.equal(parent, win);
    assert.equal(options.cancelId, 0);
    assert.equal(options.defaultId, 0);
    assert(!JSON.stringify(options).includes(ticket));
    asked.push(options);
    await pause;
    return { response: answer };
  };
  async function interrupted(request, event) {
    const n = asked.length;
    const gate = Promise.withResolvers();
    pause = gate.promise;
    answer = 1;
    const result = tower(request);
    await reached(() => asked.length === n + 1, 'pending tower ' + request.op);
    if (event === 'minimize') {
      win.emit('minimize');
      win.emit('restore');
    } else {
      powerMonitor.emit('lock-screen');
      powerMonitor.emit('unlock-screen');
    }
    gate.resolve();
    pause = null;
    assert.equal(await result, false, 'late ' + request.op + ' after ' + event);
  }
  try {
    await here('here');
    await until(root, "!$('openTower').hidden");
    // A session can start or finish waiting without the project roster changing.
    const count = "Number($('tabletDecide').querySelector('b').textContent)";
    const original = await js(root, count);
    const waits = part.waits;
    part.waits = [...waits, {
      id: 's:tablet', session: 'tablet', kind: 'ask', name: '확인할 세션',
      text: '판단할 상태', since: Date.now() - 60000,
    }];
    part.given.tell();
    await until(root, count + ' === ' + (original + 1));
    await click('tabletDecide');
    const rows = "document.querySelectorAll('#inboxRows .issue[data-lane=decide]').length";
    await until(root, "$('dialog').open && $('inboxRows')?.textContent.includes('확인할 세션')");
    assert.equal(await js(root, rows), original + 1);
    part.waits = waits;
    part.given.tell();
    await until(root, count + ' === ' + original + ' && ' + rows + ' === ' + original);
    await click('close');
    console.log('PASS 태블릿에서 프로젝트·세션 내 차례를 같은 수로 표시하고 열린 목록도 함께 갱신');
    for (const bad of [null, {}, { ...connect, top: 0 }, { op: 'connect', value: origin }, { op: 'show' }])
      await assert.rejects(tower(bad));
    focus(false);
    await assert.rejects(tower(connect), /기본 창/);
    await assert.rejects(call(root, 'seat', { show: true }), /화면이 바뀌었습니다/);
    focus(true);
    assert.equal(asked.length, 0);
    assert.equal(await tower(connect), false);
    assert.ok(asked[0].detail.includes(origin));
    let release;
    pause = new Promise((resolve) => { release = resolve; });
    answer = 1;
    const pending = tower(connect);
    await reached(() => asked.length === 2, 'tower consent');
    await click('openSeat');
    await until(root, seated);
    release();
    pause = null;
    assert.equal(await pending, false);
    assert.equal(claims, 0);
    await click('openTower');
    await until(root, '!' + seated + " && $('dialog').open && !!$('towerJoin')");
    await interrupted(connect, 'minimize');
    await interrupted(connect, 'lock-screen');
    assert.equal(claims, 0);
    answer = 0;
    await js(root, "$('towerLink').value = " + JSON.stringify(connect.value));
    await click('towerJoin');
    await until(root, "$('dialog').open && !$('towerJoin').disabled && !$('towerLink').value");
    assert.equal(claims, 0);
    answer = 1;
    await js(root, "$('towerLink').value = " + JSON.stringify(connect.value));
    const turns = arrivals.length;
    await click('towerJoin');
    await until(root, ready + " && !$('dialog').open");
    assert.equal(claims, 1);
    assert.equal(await js(root, "$('towerLink')?.value || ''"), '');
    const view = top();
    assert.notEqual(view, part.view);
    const page = view.webContents;
    assert.equal(await js(page, 'typeof desk'), 'undefined');
    const header = await js(root, "Math.round(document.querySelector('body > header').getBoundingClientRect().bottom)");
    const [width, height] = win.getContentSize();
    assert.deepEqual(view.getBounds(), { x: 0, y: header, width, height: height - header });
    for (const top of [0, 47, 241, 94.5, '100']) await call(root, 'seat', { top });
    assert.equal(view.getBounds().y, header);
    await call(root, 'seat', { top: header + 8 });
    assert.equal(view.getBounds().y, header + 8);
    await call(root, 'seat', { top: header });
    win.setContentSize(920, 660);
    await reached(() => view.getBounds().width === 920, 'the resized tablet page');
    await until(root, 'innerWidth === 920');
    const resized = await js(root, "Math.round(document.querySelector('body > header').getBoundingClientRect().bottom)");
    await reached(() => view.getBounds().y === resized, 'the resized header');
    assert.equal(view.getBounds().height + resized, win.getContentSize()[1]);
    win.setContentSize(width, height);
    await reached(() => view.getBounds().width === width, 'the previous tablet size');
    assert.equal(first.isCurrent(), false);
    assert.equal(first.isForeground(), false);
    const before = first.typed.slice();
    await js(root, "desk.input('늦은 입력'); desk.input('\\r')");
    for (const key of ['start', 'codexSend', 'reviewPermission', 'autopilot', 'switchWork', 'reveal'])
      await assert.rejects(call(root, key, {}), /현재 프로젝트에서 다시 요청하세요/);
    assert.deepEqual(first.typed, before);
    await assert.rejects(tower(connect));
    console.log('PASS only the present tablet can connect with consent and the project behind Tower has no input or permissions');

    await js(page, "draft.focus(); draft.value = '한글 초안'; draft.setSelectionRange(1, 3)");
    let restored = 0;
    const take = page.focus.bind(page);
    page.focus = () => { restored++; take(); };
    root.emit('focus');
    await reached(() => restored > 0, 'keys back to the tower');
    await click('openSeat');
    await until(root, seated + ' && !' + visible);
    assert.equal(top(), part.view);
    await click('openTower');
    await until(root, ready + ' && !' + seated);
    assert.equal(top(), view);
    alt(page, '9');
    await until(root, seated + ' && !' + visible);
    await click('openTower');
    await until(root, ready);
    assert.equal(part.given.shown(), false);
    assert.deepEqual(arrivals.slice(turns), ['away']);
    assert.equal(first.isForeground(), false);
    stream.end();
    await until(root, visible + " && $('towerCount').textContent === '!'");
    await js(page, 'listen().then(r => r.ok)');
    await until(root, ready);
    assert.deepEqual(await js(page, '[draft.value, draft.selectionStart, draft.selectionEnd]'), ['한글 초안', 1, 3]);
    assert.equal(claims, 1);
    alt(page, '5');
    await until(root, '!' + visible);
    assert.equal(first.isForeground(), true);
    await assert.rejects(here('off'), /연결을 먼저/);
    // A late completion of an earlier session request cannot take the page.
    const arriving = part.given.bring(new Promise((resolve) => { release = resolve; }));
    await click('openTower');
    await until(root, ready);
    release();
    await arriving;
    assert.equal(top(), view);
    await click('openTower');
    await until(root, '!' + visible);
    assert(first.isForeground());
    await click('openTower');
    await until(root, ready);
    await click('workMenu');
    await until(root, '!' + visible + " && $('dialog').open");
    await js(root, "$('dialog').close()");
    // A fast round trip can fit between two polls of a native question.
    // Its answer still belongs only to the visit that asked for it.
    const question = asked.length;
    pause = new Promise((resolve) => { release = resolve; });
    const approval = first.codexConfirm('권한 요청', '시험', '허용');
    await reached(() => asked.length > question, 'a Codex permission question');
    await tower({ op: 'show' });
    await tower({ op: 'hide' });
    release();
    pause = null;
    assert.equal(await approval, false, 'A permission from the previous visit is no longer valid');
    console.log('PASS header, shortcuts and a delayed session switch keep the Tower draft and only one page in front');

    await interrupted({ op: 'close' }, 'minimize');
    await interrupted({ op: 'close' }, 'lock-screen');
    const paths = ['/api/presence', '/api/sessions/fixture/directives', '/api/approvals/fixture'];
    const post = () => js(page, 'Promise.all(' + JSON.stringify(paths) +
      ".map(path => fetch(path, {method:'POST'}).then(r=>r.ok,()=>false)))");
    for (const [start, end] of [['lock-screen', 'unlock-screen'], ['suspend', 'resume']]) {
      await tower({ op: 'show' });
      await until(root, ready);
      assert.equal(top(), view);
      powerMonitor.emit(start);
      assert(!win.contentView.children.includes(view), start + ' must detach Tower immediately');
      await until(root, '!' + visible);
      await assert.rejects(tower({ op: 'show' }), /기본 창/);
      assert.deepEqual(await post(), [false, false, false]);
      powerMonitor.emit(end);
      assert(!win.contentView.children.includes(view));
      assert.deepEqual(await post(), [false, false, false]);
      assert.deepEqual(writes, []);
      await click('openTower');
      await until(root, ready);
      assert.equal(top(), view);
      assert.equal(claims, 1);
      assert.equal(await js(page, 'draft.value'), '한글 초안');
      assert.deepEqual(await post(), [true, true, true]);
      assert.deepEqual(writes.splice(0).sort(), paths.toSorted());
      await tower({ op: 'hide' });
    }
    console.log('PASS lock and suspend detach Tower, block writes and retain the draft for explicit return');

    answer = 0;
    const last = asked.length;
    win.close();
    await reached(() => asked.length > last, 'consent to lose the draft on exit');
    assert.match(asked.at(-1).detail, /초안/);
    assert.equal(await tower({ op: 'close' }), false);
    assert.equal(page.isDestroyed(), false);
    answer = 1;
    await click('display');
    await click('tabletSettings');
    await until(root, "!!$('towerManage') && $('tabletOff').disabled");
    await click('towerManage');
    await reached(() => page.isDestroyed(), 'the detached tower ended');
    await until(root, "!$('tabletOff').disabled");
    await js(root, "$('dialog').close()");
    expired = true;
    assert.equal(await tower(connect), true);
    await until(root, '!' + visible + " && $('towerCount').textContent === '!'");
    assert(first.isForeground());
    assert.equal(claims, 2);
    await js(root, "desk.input('끊긴 뒤'); desk.input('\\r')");
    await here('off');
    assert.deepEqual(first.typed, before);
    await until(root, "$('openTower').hidden");
    // Selecting a destination by a key ends the interruption guard.
    alt(root, '9');
    await until(root, seated);
    alt(part.view.webContents, '5');
    await until(root, '!' + seated);
    console.log('PASS disconnection and shutdown ask about the draft and failed sign-in does not forward trailing keys');
  } finally {
    dialog.showMessageBox = ask;
    stream?.end();
    server.close();
    server.closeAllConnections();
  }
};
