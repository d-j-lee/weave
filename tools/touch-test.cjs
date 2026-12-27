'use strict';

// Run inside test:seat with the real project pages, preload and main process.
// A loopback fixture stands in for Centaur Tower. The OS focus, the consent
// answer and the selected projects' classification are test inputs.
const { BaseWindow, dialog, powerMonitor } = require('electron');
const assert = require('node:assert/strict');
const { createHash, randomUUID, randomBytes } = require('node:crypto');
const http = require('node:http');
const path = require('node:path');

module.exports = async function touch({ win, root, beside, first, second, js, call, until, reached, focus }) {
  const traces = [], touched = [];
  let next, socket, token, secret, code, pause = true;
  const tower = http.createServer(async (req, res) => {
    assert.equal(req.socket, socket ??= req.socket);
    res.setHeader('Content-Type', 'application/json');
    const chunks = [];
    for await (const part of req) chunks.push(part);
    const data = JSON.parse(Buffer.concat(chunks));
    if (req.url === '/api/weave/pair') {
      assert.equal(req.headers['x-centaur-weave'], secret);
      if (pause) return;
      return res.end(JSON.stringify({ version: 1, token }));
    }
    assert.equal(req.headers['x-centaur-weave'], token);
    if (req.url === '/api/weave/leave') {
      traces.push('leave');
      return res.end('{"ok":true}');
    }
    assert.equal(req.url, '/api/weave/sync');
    assert.equal(data.projects.length, 1);
    const [p] = data.projects;
    assert.equal(p.label, '회귀 검사');
    const entry = first.entry('local', 0);
    assert.deepEqual([p.tasks, p.workers, p.reserved],
      [entry.count, entry.pulse.helpers + entry.pulse.workers, entry.reserved]);
    assert.equal(p.secondary.length, Math.min(2, p.more));
    assert(!JSON.stringify(data).includes(path.basename(first.cwd)));
    traces.push(data);
    const command = next && { ...next, ref: p.ref, rev: p.rev, expires: Date.now() + 2700 };
    next = null;
    res.end(JSON.stringify({ command: command || null }));
  });
  await new Promise((resolve) => tower.listen(0, '127.0.0.1', resolve));
  async function request(view, result) {
    const id = randomUUID();
    next = { id, view };
    const ack = () => traces.find((e) => e.ack?.id === id)?.ack;
    await reached(ack, view + ' acknowledged');
    assert.equal(ack().result, result, view);
  }
  const ask = dialog.showMessageBox;
  const get = BaseWindow.getFocusedWindow;
  const raise = win.focus;
  const show = win.showInactive;
  const settings = first.routing.settings;
  const otherSettings = second.routing.settings;
  const firstInput = first.typed.slice();
  const before = first.journal.data.read;
  let allowed = false, question;
  try {
    first.routing.settings = { ...settings, scope: 'personal' };
    first.update();
    const other = (await call(beside, 'worklist')).self;
    await assert.rejects(call(root, 'touchDeck', { op: 'status' }), /현재 프로젝트/);
    dialog.showMessageBox = async (_, options) => {
      question = options;
      return { response: allowed ? 1 : 0 };
    };
    second.routing.settings = { ...otherSettings, scope: 'personal' };
    second.update();
    const list = (await call(beside, 'worklist')).items;
    await js(beside, "$('display').click(); $('touchDeckSettings').click()");
    await until(beside, "!!$('touchDeckCode')");
    assert.deepEqual(await js(beside,
      "Array.from(document.querySelectorAll('.touchChoices label span'), e => e.firstChild.nodeValue)"),
      list.map((p) => '[' + p.id.slice(0, 6) + '] ' + p.name));
    const aliases = "Array.from(document.querySelectorAll('.touchChoices input:not([type=checkbox])'))";
    assert.deepEqual(await js(beside, aliases + '.map(el => el.value)'), list.map((p) => p.name));
    assert(!await js(beside, "$('touchDeckPanel').textContent.includes(" + JSON.stringify(first.cwd) + ")"));
    await js(beside, [
      "document.querySelectorAll('.touchChoices input[type=checkbox]').forEach(el => el.click())",
      "$('touchDeckCode').value = 'example'",
      "$('touchDeckCode').dispatchEvent(new Event('input'))",
    ].join(';'));
    const duplicate = "!$('touchDeckDuplicate').hidden && $('touchDeckConnect').disabled";
    assert(await js(beside, duplicate));
    const edit = (index, label) => js(beside, [
      aliases + '[' + index + '].value=' + JSON.stringify(label),
      aliases + '[' + index + "].dispatchEvent(new Event('input',{bubbles:true}))",
    ].join(';'));
    await edit(0, 'API 검토');
    assert(await js(beside, "$('touchDeckDuplicate').hidden && !$('touchDeckConnect').disabled"));
    await edit(1, 'ａｐｉ＿ｋｅｙ＝dummy');
    assert(await js(beside, "$('touchDeckConnect').disabled && $('touchDeckPanel').innerText.includes('인증 정보')" +
      " && document.querySelectorAll('.touchChoices [aria-invalid]').length===1"));
    await edit(1, ' ａpi　 검토 ');
    assert(await js(beside, duplicate + " && document.querySelectorAll('.touchChoices [aria-invalid]').length===2"));
    assert(!socket && !question);
    await js(beside, "$('close').click()");
    await until(beside, "!$('touchDeckPanel')");
    second.routing.settings = otherSettings;
    second.update();
    async function prepare() {
      token = randomBytes(32).toString('base64url');
      secret = createHash('sha256').update(token).digest('base64url');
      code = 'CT1.' + tower.address().port + '.' + secret;
      await js(beside, "$('display').click(); $('touchDeckSettings').click()");
      await until(beside, "!!$('touchDeckCode')");
      assert(await js(beside, "document.querySelectorAll('.touchChoices input[type=checkbox]').length === 1 && $('touchDeckConnect').disabled"));
      assert(await js(beside, "$('touchDeckCode').type === 'password' && !$('touchDeckCode').value"));
      await js(beside, [
        "document.querySelector('.touchChoices input').click()",
        "document.querySelector('.touchChoices input:not([type=checkbox])').value='회귀 검사'",
        "document.querySelector('.touchChoices input:not([type=checkbox])').dispatchEvent(new Event('input',{bubbles:true}))",
        "$('touchDeckCode').focus()",
      ].join(';'));
    }
    await prepare();
    for (const [keyCode, modifiers] of [['9', ['alt']], ['P', ['control', 'shift']]])
      for (const type of ['keyDown', 'keyUp']) beside.sendInputEvent({ type, keyCode, modifiers });
    assert(await js(beside, "!document.body.classList.contains('seated') && $('dialog').open"));
    assert(await js(beside, "document.querySelector('.touchChoices input:not([type=checkbox])').value === '회귀 검사'"));
    assert(await js(beside, "$('touchDeckPanel').scrollWidth <= $('touchDeckPanel').clientWidth"));
    if (process.env.WEAVE_TOUCH_SHOT) {
      await js(beside,
        'new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 180))))');
      const shot = await beside.capturePage();
      require('node:fs').writeFileSync(process.env.WEAVE_TOUCH_SHOT, shot.toPNG());
    }
    const submit = () => js(beside,
      "$('touchDeckCode').value=" + JSON.stringify(code) +
      ";$('touchDeckCode').dispatchEvent(new Event('input'));$('touchDeckConnect').click()");
    await submit();
    await until(beside, "$('touchDeckPanel')?.innerText.includes('연결하지 않았습니다')");
    assert(!socket);
    assert(question.detail.includes('회귀 검사') && question.detail.includes(first.cwd));
    const publicFields = ['신호 최대 3개', '할 일', '실행 중인 보조·위임 작업', '예약 수'];
    for (const field of publicFields) assert(question.detail.includes(field));
    assert(!question.detail.includes(secret) && !question.detail.includes(second.cwd));
    assert.equal(question.defaultId, 0);
    allowed = true;
    await submit();
    await reached(() => socket, 'pair in flight');
    await js(beside, "$('close').click()");
    await reached(() => socket.destroyed, 'closing the form aborts the socket');
    assert.equal(traces.length, 0);
    assert.equal((await call(beside, 'touchDeck', { op: 'status' })).state, 'off');
    socket = null;
    pause = false;
    await prepare();
    await submit();
    await until(beside, "!!$('touchDeckStop') && !$('touchDeckCode')");
    const connected = await js(beside, "$('touchDeckPanel').innerText");
    for (const field of publicFields) assert(connected.includes(field));
    await until(beside, "$('display').classList.contains('deckLinked')");
    await reached(() => traces.length, 'first project snapshot');
    assert(!JSON.stringify(await call(beside, 'touchDeck', { op: 'status' })).includes(token));
    assert(!JSON.stringify(await js(beside, 'Object.entries(localStorage)')).includes(secret));
    BaseWindow.getFocusedWindow = () => null;
    focus(false);
    await request('validation', 'busy'); // settings still open
    await js(beside, "$('close').click()");
    focus(true);
    await request('validation', 'busy'); // the person is still working here
    assert.equal(win.contentView.children.at(-1).webContents, beside);
    focus(false);
    // A Windows test desktop may keep the actual window focused even when
    // the fixture above switches the main process to another application.
    await js(root, 'document.hasFocus = () => false; true');
    win.focus = () => touched.push('focus');
    win.showInactive = () => touched.push('showInactive');
    const afterLayout = () => js(root,
      'new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))');
    const neutral = async () => {
      await afterLayout();
      const active = await js(root, "document.activeElement.closest('#term,input,textarea,select,[contenteditable]')?.id");
      assert.equal(active, undefined, 'touch must not give the terminal or approval controls focus');
    };
    // A hidden project can retain a terminal animation frame across detachment.
    await js(root, "switchTab('term'); true");
    await request('term', 'requested');
    await neutral();
    assert.deepEqual(touched, ['showInactive']);
    await js(root, "$('setupRouting').focus(); true");
    assert.equal(await js(root, "document.activeElement.id"), 'setupRouting');
    await request('term', 'requested');
    await neutral();
    // Simulate a prior user visit with the permission-focus frame still queued.
    await js(root, [
      'window.priorProject = state',
      "state = {...state, provider:'codex',active:true,account:{state:'connected'},phase:'approval',inputBlocked:false," +
        "pendingPermission:true,pendingPermissionId:'ticket',pendingPermissionUntil:Date.now()+90000}",
      'updateConnection(state, priorProject); sessionUI.permission(state)',
    ].join(';'));
    await afterLayout();
    await js(root, [
      'window.savedFrame = window.requestAnimationFrame',
      'window.framesForReview = []',
      'window.requestAnimationFrame = (fn) => framesForReview.push(fn)',
      'true',
    ].join(';'));
    root.send('arrival', { target: 'term' });
    await until(root, 'framesForReview.length >= 2');
    await js(root, 'window.requestAnimationFrame = savedFrame; true');
    await request('attention', 'requested');
    await afterLayout();
    await js(root, 'framesForReview.forEach((fn) => fn(performance.now()))');
    await neutral();
    await js(root, "$('reviewPermission').focus(); true");
    assert.equal(await js(root, 'document.activeElement.id'), 'reviewPermission');
    await request('term', 'requested');
    await neutral();
    await js(root, [
      "state = {...state,phase:'ready',pendingPermission:false,pendingPermissionId:null,pendingPermissionUntil:null}",
      'sessionUI.permission(state)',
      'delete window.framesForReview; delete window.savedFrame',
      "$('demoInput').value = '한글 작성 중'",
      "window.priorSubmit = $('demoSubmit').onclick; window.sends = 0",
      "$('demoSubmit').onclick = () => { window.sends++ }; $('demoSubmit').disabled = false",
      "$('demoInput').focus(); $('demoInput').setSelectionRange(1,4)",
    ].join(';'));
    assert.equal(await js(root, 'document.activeElement.id'), 'demoInput');
    await request('attention', 'requested');
    await neutral();
    const enter = () => js(root,
      "document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true})); window.sends");
    assert.equal(await enter(), 0);
    await js(root, "$('demoInput').focus(); true");
    await request('criteria', 'requested');
    await until(root, "$('dialog').open && $('title').textContent === '완료 기준'");
    await js(root, "$('close').click()");
    await neutral();
    assert.equal(await enter(), 0);
    assert.deepEqual(await js(root,
      "[$('demoInput').value, $('demoInput').selectionStart, $('demoInput').selectionEnd]"),
      ['한글 작성 중', 1, 4]);
    await js(root, [
      "$('demoInput').value=''; $('demoSubmit').onclick=priorSubmit",
      '[state,window.priorProject]=[priorProject,state]',
      'updateConnection(state,priorProject); sessionUI.permission(state)',
      'delete window.priorProject; delete window.priorSubmit; delete window.sends',
    ].join(';'));
    await request('validation', 'requested');
    await until(root, "tab === 'validation' && $('validation').offsetWidth > 0");
    assert(!await js(root, "$('dialog').open"));
    await request('term', 'requested');
    await until(root, "tab === 'term' && !$('term').hidden");
    await neutral();
    assert.deepEqual(touched, Array(8).fill('showInactive'));
    // An inactive view is not the person at that project. Even a stray
    // terminal response or a late renderer message cannot act on this visit.
    await js(root, "desk.input('inactive')");
    await call(root, 'worklist');
    assert.equal(first.journal.data.read, before);
    assert.deepEqual(first.typed, firstInput);
    assert.equal(first.isCurrent(), false);
    await assert.rejects(call(root, 'note', 'inactive'), /현재 프로젝트/);
    focus(true);
    await js(root, 'delete document.hasFocus');
    assert.equal(first.isCurrent(), true);
    // test:seat has already loaded a local fixture through the reader's
    // intercepted HTTPS protocol. No page navigation is needed on return.
    const reader = () => win.contentView.children.find((v) => v.webContents.getURL() === 'https://example.com/');
    await js(root, "switchTab('web'); true");
    await reached(reader, 'existing web page attached');
    const page = reader();
    await page.webContents.executeJavaScript("document.querySelector('input').value = '읽던 문서'");
    await js(root, 'document.hasFocus = () => false; true');
    const send = root.send;
    root.send = (name, data) => send.call(root, name,
      name === 'arrival' && data?.glance ? { ...data, glance: Date.now() - 1 } : data);
    const self = (await call(root, 'worklist')).self;
    for (const detached of [false, true]) {
      if (detached) {
        await call(root, 'switchWork', { id: other });
        assert(!reader());
      }
      focus(false);
      await request('validation', 'requested');
      await afterLayout();
      assert.equal(await js(root, 'tab'), 'web');
      await reached(reader, 'expired touch keeps the attached web page');
      focus(true);
      assert.equal(reader(), page);
      assert.equal(await page.webContents.executeJavaScript("document.querySelector('input').value"), '읽던 문서');
    }
    root.send = send;
    focus(false);
    await request('tasks', 'requested');
    await until(root, "$('dialog').open && $('body').innerText.includes('남은 할 일이 없습니다')");
    assert(!reader());
    focus(true);
    await js(root, "$('close').click()");
    await reached(reader, 'web page returns after closing the empty task list');
    await call(root, 'switchWork', { id: other });
    await call(beside, 'switchWork', { id: self });
    await reached(reader, 'switching back restores the same reader');
    assert.equal(reader(), page);
    focus(false);
    await request('term', 'requested');
    await until(root, "tab === 'term' && !$('term').hidden");
    await reached(() => !reader(), 'real navigation hides the existing web page');
    focus(true);
    await js(root, 'delete document.hasFocus');
    await js(root, "$('display').click(); $('touchDeckSettings').click()");
    await until(root, "!!$('touchDeckStop')");
    await js(root, "$('touchDeckStop').click()");
    await reached(() => traces.includes('leave'), 'the connection left explicitly');
    await until(root, "!$('touchDeckStop')");
    await until(root, "!$('display').classList.contains('deckLinked')");
    await js(root, "$('close').click()");
    await call(root, 'switchWork', { id: other });
    await reached(() => socket.destroyed, 'first link closed');
    socket = null;
    await prepare();
    await submit();
    await until(beside, "!!$('touchDeckStop')");
    powerMonitor.emit('lock-screen');
    await reached(() => socket.destroyed, 'screen lock terminates the link');
    await assert.rejects(call(beside, 'touchDeck', { op: 'status' }));
    powerMonitor.emit('unlock-screen');
    assert.equal((await call(beside, 'touchDeck', { op: 'status' })).state, 'off');
    await until(beside, "!$('touchDeckStop')");
    await js(beside, "$('close').click()");
    assert.deepEqual(second.typed, []);
    console.log('PASS local touch deck, private scope, unique labels, busy windows, preserved drafts and reader, inactive navigation, cancellation and lock');
  } finally {
    focus(true);
    BaseWindow.getFocusedWindow = get;
    win.focus = raise;
    win.showInactive = show;
    dialog.showMessageBox = ask;
    first.routing.settings = settings;
    second.routing.settings = otherSettings;
    first.update();
    tower.close();
    tower.closeAllConnections();
  }
};
