// Loaded by ui-test.cjs while its in-memory Codex app-server is connected.
'use strict';
const assert = require('node:assert/strict');
const { dialog, powerMonitor } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');

async function observe(check, label) {
  for (let i = 0; i < 250; i++) {
    const value = check();
    if (value) return value;
    await wait(20);
  }
  throw Error('Did not observe ' + label);
}

function pauseAccount(server) {
  let release;
  server.onRead = (reply) => {
    release = reply;
  };
  return () => observe(() => release, 'account/read');
}

async function hideAndReturn(win) {
  win.hide();
  await observe(() => !win.isVisible(), 'hidden workspace');
  win.show();
  win.focus();
  await observe(() => win.isVisible() && win.isFocused(), 'restored workspace');
}

module.exports = async ({ win, dir, js, click, until, closeAndObserve, workspace, server, id }) => {
  const { showOpenDialog, showMessageBox } = dialog;
  const input = () => js("$('demoInput').value");
  const key = (code, modifiers, target = 'demoInput') => {
    const init = { key: code, code, bubbles: true, cancelable: true, ...modifiers };
    return js("$('" + target + "').dispatchEvent(new KeyboardEvent('keydown'," + JSON.stringify(init) + '))');
  };
  const point = async (selector) => {
    const target = 'document.querySelector(' + JSON.stringify(selector) + ')';
    const hit = await js(
      '((b) => { const r=b.getBoundingClientRect();' +
        'const at=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);' +
        'return {width:r.width,height:r.height,disabled:b.disabled,center:b.contains(at),' +
        'x:Math.floor(r.x+r.width/2),y:Math.floor(r.y+r.height/2),over:at?.id || at?.tagName} })(' +
        target + ')'
    );
    assert(
      !hit.disabled && hit.width >= 44 && hit.height >= 44 && hit.center,
      'Unreachable touch target ' + selector + ' ' + JSON.stringify(hit)
    );
    return { x: hit.x, y: hit.y };
  };
  const tap = async (selector) => {
    await point(selector);
    await click(selector);
  };
  const notice = async (text) => {
    await until("$('dialogNotice')?.textContent.includes(" + JSON.stringify(text) + ')');
    assert(await js(
      "(()=>{const n=$('dialogNotice'),r=n.getBoundingClientRect();" +
      "return $('dialog').contains(n) && n.getAttribute('role')==='status' && " +
      "$('toast').hidden && !$('toast').textContent && r.height>0 && " +
      "r.top>=$('body').getBoundingClientRect().bottom && r.bottom<=$('actions').getBoundingClientRect().top && " +
      "n.contains(document.elementFromPoint(r.left+r.width/2, r.top+r.height/2))})()"
    ), 'Feedback must be readable in the open dialog');
  };
  // Use Chromium's real pointer and compatibility mouse sequence. A scripted
  // .click() would skip the press that started on the previous visit.
  const touch = async (selector, leave) => {
    const at = await point(selector);
    const dev = win.webContents.debugger;
    dev.attach('1.3');
    try {
      await dev.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
      await js(
        "window.gesture={}; for(const event of ['pointerdown','pointerup','click']) " +
          "window.addEventListener(event,e=>gesture[event]=e.defaultPrevented,{capture:true,once:true})"
      );
      await dev.sendCommand('Input.dispatchTouchEvent', {
        type: 'touchStart', touchPoints: [{ ...at, id: 1 }],
      });
      await until("'pointerdown' in gesture");
      if (leave) await leave();
      await dev.sendCommand('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await until("'click' in gesture");
      const events = await js('gesture');
      assert.equal(events.pointerup, false);
      assert.equal(events.click, !!leave, 'touch across visits: ' + selector);
    } finally {
      dev.detach();
      await js('delete window.gesture');
    }
  };
  const questions = [];
  async function question(message, action) {
    const q = await observe(() => questions.shift(), message);
    assert.equal(q.parent, win);
    assert.equal(q.options.message, message);
    assert.deepEqual(q.options.buttons, ['취소', action]);
    assert.equal(q.options.cancelId, 0);
    assert.equal(q.options.defaultId, 0);
    return q;
  }

  try {
    win.focus();
    await observe(() => win.isFocused(), 'focused workspace');
    // Use the real side-by-side width when supported. A small desktop can
    // still exercise all actions without assuming a second monitor exists.
    const display = (await js("desk.tablet({op:'list'})")).find((item) => item.current);
    assert(display);
    const layout = display.split ? { op: 'right', target: display.target } : { op: 'here' };
    await js('desk.tablet(' + JSON.stringify(layout) + ')');
    await until("document.body.classList.contains('tablet') && $('tabletWrite').offsetWidth>0");
    const viewport = await js("innerWidth+'x'+innerHeight");
    const folder = path.join(dir, '두 번째 태블릿 작업실');
    fs.mkdirSync(folder);
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
    dialog.showMessageBox = async () => ({ response: 2 });
    const first = (await js('desk.worklist()')).self;
    await js('desk.open()');
    const child = win.contentView.children.at(-1).webContents;
    const peer = (code) => child.executeJavaScript(code, true);
    const second = (await peer('desk.worklist()')).self;
    const away = () => js('desk.switchWork({id:' + JSON.stringify(second) + '})');
    const back = () => peer('desk.switchWork({id:' + JSON.stringify(first) + '})');
    assert.notEqual(first, second);
    await back();

    // Hold the result at the native API. The host still validates the owner,
    // visit and request on both sides of each asynchronous question.
    dialog.showMessageBox = (parent, options) =>
      new Promise((resolve) => {
        const answer = (response) => resolve({ response });
        options.signal.addEventListener('abort', () => answer(options.cancelId), { once: true });
        questions.push({ parent, options, answer });
      });
    // Settings and pairing reuse a single modal. An earlier notice belongs
    // to neither the replacement panel nor the project after closing.
    await js("tell('프로젝트 상태')");
    await click('#display');
    await click('#tabletSettings');
    await until("!!$('towerManage')");
    await js("tell('배치 확인')");
    await notice('배치 확인');
    await js(
      "(()=>{const pending=Promise.withResolvers(), b=button('확인',()=>pending.promise);" +
        "window.failLater=pending.reject; $('actions').append(b); b.click()})()"
    );
    await click('#towerManage');
    await js("failLater(Error('이전 작업의 오류')); delete window.failLater");
    assert(await js("!!$('towerLink') && !$('dialogNotice').textContent"));
    await tap('#towerJoin');
    await notice('새 링크를 복사');
    await js(
      "$('towerLink').value='invalid'; $('towerLink').dispatchEvent(new Event('input',{bubbles:true}));" +
        "$('towerJoin').focus()"
    );
    assert.equal(await js("$('dialogNotice').textContent"), '');
    await tap('#towerJoin');
    await notice('새 페이지 링크');
    assert(await js("$('dialog').contains(document.activeElement) && !$('towerLink').value"));
    await click('#close');
    await until("!$('dialogNotice').textContent && $('toast').hidden");
    await js("$('demoInput').value='기존 한글 요청'");
    const write = await point('#tabletWrite');
    for (const type of ['mouseDown', 'mouseUp'])
      win.webContents.sendInputEvent({ type, ...write, button: 'left', clickCount: 1 });
    await until("$('dialog').open && !!$('tabletDraft')");
    const target = await js("document.querySelector('.tabletTarget').textContent");
    assert(target.includes(path.basename(workspace.cwd)));
    assert.match(target, /Codex.*입력 대기/);
    const preset = (label) =>
      js(
        "[...document.querySelectorAll('.tabletPrompts button')].find(b=>b.textContent===" +
          JSON.stringify(label) + ').click()'
      );
    const draft = () => js("$('tabletDraft').value");
    const put = '#actions .primary';
    await js("$('tabletDraft').focus()");
    await tap(put);
    await notice('전달할 지시를 입력하세요.');
    assert(await js("document.activeElement===$('tabletDraft')"));
    await js("tell('긴 오류 ' + 'x'.repeat(2500))");
    await notice('긴 오류');
    assert(await js(
      "$('dialogNotice').tabIndex===0 && $('dialogNotice').scrollHeight>$('dialogNotice').clientHeight && " +
      "$('dialogNotice').scrollWidth<=$('dialogNotice').clientWidth"
    ));
    await point(put);
    await point('#close');
    assert.equal(questions.length, 0);
    assert.deepEqual(
      await js("Array.from(document.querySelectorAll('.tabletPrompts button'), b=>b.textContent)"),
      ['현황', '설계', '재현', '구현', '반례', '검증']
    );
    assert.match(await js("$('tabletContext').textContent"), /테스트 실패/);
    await tap('#tabletContext');
    assert.match(await draft(), /^첫 실패.*재현.*완료 기준/);
    await js("$('tabletDraft').value='가'.repeat(789); $('tabletDraft').focus()");
    await preset('검증');
    assert.equal(await draft(), '가'.repeat(789));
    await js("$('tabletDraft').value='초안본문'; $('tabletDraft').setSelectionRange(0,2)");
    await preset('검증');
    const a = await draft();
    assert.match(a, /^초안 관련 검사.*미확인 조건.* 주세요\. 본문$/);
    assert(await js("document.activeElement===$('tabletDraft')"));
    await preset('반례');
    const text = await draft();
    assert.match(text, /^초안 관련 검사.* 주세요\. 현재 변경.*반례.*권한.* 주세요\. 본문$/);
    await click('#close');
    await until("!$('dialogNotice').textContent && $('toast').hidden");
    assert.match(await js("$('tabletWrite').textContent"), /작성 중.*Codex/);
    await away();
    assert.equal(await peer("$('tabletWrite').click(); $('tabletDraft').value"), '');
    assert.match(await peer("document.querySelector('.tabletTarget').textContent"), /두 번째.*Claude/);
    await peer("$('close').click()");
    await back();
    await js("$('tabletWrite').focus()");
    await until("document.hasFocus() && document.activeElement===$('tabletWrite')");
    for (const type of ['keyDown', 'keyUp'])
      win.webContents.sendInputEvent({ type, keyCode: 'Space' });
    await until("$('dialog').open && !!$('tabletDraft')");
    assert.equal(await draft(), text);
    await tap(put);
    await notice('작성 중인 입력');
    assert.equal(await input(), '기존 한글 요청');
    assert.equal(questions.length, 0);
    assert.equal(await draft(), text);
    await js("$('demoInput').value=''");
    await touch(put, async () => {
      powerMonitor.emit('lock-screen');
      powerMonitor.emit('unlock-screen');
      await js('desk.init()');
    });
    assert.equal(questions.length, 0);
    assert.equal(await draft(), text);
    const askDraft = async () => {
      await js("$('demoInput').value=''");
      await touch(put);
      const q = await question('핵심 터미널에 초안을 입력할까요?', '입력');
      assert(q.options.detail.startsWith('작업 지시 · ' + text + '\n\n'));
      return q;
    };
    const stale = await askDraft();
    await away();
    await back();
    stale.answer(1);
    await until("$('dialog').open && !document.querySelector('#actions .primary').disabled");
    assert.equal(await input(), '');
    assert.equal(await draft(), text);
    const changed = await askDraft();
    await js("$('demoInput').value='확인 중에 추가된 요청'; $('dialogNotice').textContent=''");
    changed.answer(1);
    await notice('작성 중인 입력');
    assert.equal(await input(), '확인 중에 추가된 요청');
    assert.equal(await draft(), text);
    // A valid prompt can be under native review when a later, longer
    // instruction arrives. Only the captured text may reach the input.
    const firstApproval = await askDraft();
    const later = '추가 지시 ' + '가'.repeat(790) + ' 삭제 및 배포 금지';
    const disabled = "Array.from($('actions').querySelectorAll('button')).every(b=>b.disabled)";
    const replace = async (next) => {
      await js("$('tabletDraft').focus(); $('tabletDraft').select()");
      await win.webContents.insertText(next);
      assert.equal(await draft(), next);
    };
    await replace('추가 편집 중');
    assert(await js(disabled), 'Editing must not release the pending review');
    await replace(later);
    firstApproval.answer(1);
    await notice('수정 전 내용만 입력했습니다.');
    assert.equal(await input(), '작업 지시 · ' + text);
    assert(await js(disabled), 'Finishing review must not release an oversized draft');
    await click('#close');
    await tap('#tabletWrite');
    assert.equal(await draft(), later);
    assert(await js(disabled));
    await js("for(const b of $('actions').querySelectorAll('button')) b.click()");
    assert.equal(questions.length, 0);
    assert.equal(await draft(), later);
    await replace(text);
    const approved = await askDraft();
    approved.answer(1);
    await until("!$('dialog').open && !!$('demoInput').value");
    const message = '작업 지시 · ' + text;
    assert.equal(await input(), message);
    assert.doesNotMatch(await js("$('tabletWrite').textContent"), /작성 중/);
    assert.equal(server.turns.length, 1);
    console.log(
      'PASS tablet Korean draft insertion, selection, length, native review and existing input, ' + viewport
    );

    // Synthetic key events exercise Chromium handlers, including the legacy
    // composition code. Count both immediate submits and app-server turns.
    await js(
      "window.submitted=false; $('demoSubmit').addEventListener('click',()=>submitted=true,{once:true});" +
        "$('demoInput').focus()"
    );
    const ignored = [{ isComposing: true }, { keyCode: 229 }, { repeat: true }];
    for (const modifiers of [...ignored, { shiftKey: true }]) {
      await key('Enter', modifiers);
      assert.equal(await js('submitted'), false, 'unexpected submit on ' + JSON.stringify(modifiers));
      assert.equal(await input(), message);
    }
    assert.equal(server.turns.length, 1);
    server.hold = true;
    // Chromium activates the focused button on Space release. The document
    // can retain both focus and visibility throughout a desktop lock.
    await js(
      "$('demoSubmit').focus(); window.space=[]; " +
        "for(const event of ['keydown','keyup']) $('demoSubmit').addEventListener(event," +
        "e=>space.push(e.key),{once:true})"
    );
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Space' });
    await until("space.length===1 && space[0]===' '");
    powerMonitor.emit('lock-screen');
    powerMonitor.emit('unlock-screen');
    await js('desk.init()');
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Space' });
    await until("space.length===2 && space[1]===' '");
    assert.equal(await js('delete window.space; submitted'), false, 'Space held through a lock');
    assert.equal(await js("$('demoSubmit').matches(':active')"), false, 'Space release left button pressed');
    for (const modifiers of ignored)
      assert.equal(await key('Enter', modifiers, 'demoSubmit'), false, 'held or composing Enter on a button');
    await touch('#demoSubmit', async () => {
      await away();
      await back();
      await until('document.hasFocus()');
    });
    assert.equal(await js('submitted'), false);
    assert.equal(server.turns.length, 1);
    assert.equal(await input(), message);
    const reading = pauseAccount(server);
    await touch('#demoSubmit');
    assert.equal(await js('submitted'), true);
    const resume = await reading();
    await away();
    resume();
    await until("state.phase==='ready' && $('toast').textContent.includes('세션 전환')");
    await key('Enter');
    await until("$('toast').textContent.includes('현재 프로젝트')");
    assert.equal(server.turns.length, 1);
    assert.equal(await input(), message);
    assert.equal(await peer("$('demoInput').value"), '');
    await back();

    for (const leave of ['project', 'window']) {
      const checking = pauseAccount(server);
      await js("$('toast').textContent=''");
      await key('Enter');
      const release = await checking();
      if (leave === 'project') {
        await away();
        await back();
      } else await hideAndReturn(win);
      release();
      await observe(() => workspace.phase !== 'checking', 'submit after return to ' + leave);
      assert.equal(server.turns.length, 1, 'Codex sent a prompt after leaving the ' + leave);
      assert.equal(workspace.phase, 'ready');
      await until(
        "state.phase==='ready' && !$('demoSubmit').disabled && $('toast').textContent.includes('세션 전환')"
      );
    }
    // The brief switch warning must leave the next action visible, even if
    // hit testing happens to ignore a transparent overlay.
    assert(
      await js(
        "$('toast').getBoundingClientRect().bottom <= $('tabletKeys').getBoundingClientRect().top"
      ),
      'Switch warning covers the tablet keys'
    );
    assert.equal(await input(), message);
    const sending = pauseAccount(server);
    await js("$('demoSubmit').click(); $('demoSubmit').click()");
    const send = await sending();
    await js("$('demoInput').value='전송 도중 작성한 다음 지시'");
    send();
    await until("state.phase==='busy'");
    const { turnId, threadId, input: sent } = await observe(() => server.turns[1], 'tablet turn');
    assert.equal(server.turns.length, 2);
    assert.equal(threadId, id);
    assert.deepEqual(sent, [{ type: 'text', text: message, text_elements: [] }]);
    for (const modifiers of ignored) await key('Escape', modifiers);
    assert.equal((await js('desk.init()')).state.phase, 'busy');
    assert(!workspace.pty.turn.interrupt);
    console.log('PASS tablet mouse, keyboard, interrupted and fresh touch, IME and a single Codex turn');

    await permissions({
      win, workspace, server, js, peer, until, tap, touch, away, back, question, questions, threadId, turnId,
    });
    server.write({
      method: 'turn/completed',
      params: { threadId, turn: { id: turnId, status: 'completed' } },
    });
    await until("state.phase==='ready' && state.events.at(-1).kind==='Stop'");
    assert.equal(server.turns.length, 2);
    assert.equal(questions.length, 0);
    assert.equal(await input(), '전송 도중 작성한 다음 지시');
    await js("$('demoInput').value=''; delete window.submitted; delete window.priorReview");
    dialog.showMessageBox = showMessageBox;
    await away();
    await closeAndObserve(child);
    await js("desk.tablet({op:'off'})");
    await until("!document.body.classList.contains('tablet')");
    // Retire this scenario's pending attention before the next project's
    // independent single-event unread counter test.
    await js('desk.read({through:state.seq})');
    await until('state.read===state.seq');
  } finally {
    Object.assign(dialog, { showOpenDialog, showMessageBox });
  }
};

async function permissions({
  win, workspace, server, js, peer, until, tap, touch, away, back, question, questions, threadId, turnId,
}) {
  const send = (method, data, id) =>
    server.write({ method, id, params: { threadId, turnId, ...data } });
  const replies = [];
  let previous;
  async function review(id) {
    const cwd = workspace.cwd;
    const command = 'echo 검토-' + id;
    const item = { id: 'item-' + id, type: 'commandExecution', command, cwd };
    await away();
    send('item/started', { item });
    send('item/commandExecution/requestApproval', { itemId: item.id, command, cwd }, id);
    const ticket = await observe(() => workspace.pty.pendingPermissionId, 'deferred Codex permission');
    const api = (token) =>
      'desk.reviewPermission({id:' + JSON.stringify(token) + '}).then(()=>false,()=>true)';
    assert(await js(api(ticket)));
    assert(await peer(api(ticket)));
    assert(await peer("$('tabletPermission').hidden"));
    assert(!JSON.stringify(await peer('desk.worklist()')).includes(command));
    await back();
    await until("!$('tabletPermission').hidden && state.pendingPermissionId===" + JSON.stringify(ticket));
    assert.match(await js("$('tabletPermission').textContent"), /^권한 검토 · [1-9]\d*초$/);
    if (previous) {
      assert.notEqual(previous, ticket);
      assert(await js("!priorReview.isConnected && priorReview!==$('tabletPermission')"));
      await js('priorReview.click()');
      assert(await js(api(previous)));
    }
    previous = ticket;
    await js("window.priorReview=$('tabletPermission'); void 0");
    assert.equal(questions.length, 0);
    if (id === 9701) {
      await touch('#tabletPermission', async () => {
        powerMonitor.emit('suspend');
        powerMonitor.emit('resume');
        await js('desk.init()');
      });
      assert.equal(questions.length, 0);
      assert.equal(workspace.pty.pendingPermissionId, ticket);
      await touch('#tabletPermission');
    } else await tap('#tabletPermission');
    const q = await question('Codex에 이번 작업을 허용할까요?', '한 번 허용');
    assert.equal(q.options.detail, [cwd, '명령 실행', cwd, command].join('\n\n'));
    assert(await js(api(ticket)));
    assert.deepEqual(server.replies, replies);
    return {
      ...q,
      async finish(decision) {
        await until("$('tabletPermission').hidden && state.phase==='busy' && !state.pendingPermissionId");
        if (decision) replies.push({ id, result: { decision } });
        assert.deepEqual(server.replies, replies, 'authority for request ' + id);
        send('item/completed', { item });
      },
    };
  }
  const declined = await review(9701);
  declined.answer(0);
  await declined.finish('decline');

  const withdrawn = await review(9702);
  send('serverRequest/resolved', { requestId: 9702 });
  await observe(() => withdrawn.options.signal.aborted, 'withdrawn native question');
  await withdrawn.finish();

  const stale = await review(9703);
  await away();
  await back();
  stale.answer(1);
  await stale.finish('decline');

  const checking = await review(9704);
  const reading = pauseAccount(server);
  checking.answer(1);
  const resume = await reading();
  await away();
  await back();
  resume();
  await checking.finish('decline');

  const hidden = await review(9705);
  await hideAndReturn(win);
  hidden.answer(1);
  await hidden.finish('decline');

  const delayed = await review(9706);
  const pending = pauseAccount(server);
  delayed.answer(1);
  const release = await pending();
  await hideAndReturn(win);
  release();
  await delayed.finish('decline');

  const current = await review(9707);
  current.answer(1);
  await current.finish('accept');
  console.log(
    'PASS tablet Codex request binding, decline, withdrawal, project and window visits, one-use approval'
  );
}
