// Two independent Electron launches share only the temporary profile and project.
'use strict';
const { app, dialog } = require('electron');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');

function restartTest() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'Weave 복귀 '));
  const flags = process.platform === 'linux' ? ['--ozone-platform=headless', '--disable-gpu'] : [];
  try {
    fs.mkdirSync(path.join(dir, 'profile'));
    fs.mkdirSync(path.join(dir, '결제 승인'));
    for (const phase of ['save', 'restore']) {
      const child = spawnSync(process.execPath, [...flags, __filename], {
        env: { ...process.env, WEAVE_RECENTS_PHASE: phase, WEAVE_RECENTS_ROOT: dir },
        stdio: 'inherit',
        timeout: 60000,
      });
      if (child.error) throw child.error;
      assert.equal(child.status, 0, phase + ' process failed');
      assert(fs.existsSync(path.join(dir, phase)), phase + ' quit before completing checks');
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

function launch(dir, phase) {
  assert(['save', 'restore'].includes(phase));
  const profile = path.join(dir, 'profile');
  const cwd = fs.realpathSync(path.join(dir, '결제 승인'));
  app.setPath('userData', profile);
  if (process.platform === 'linux') {
    app.requestSingleInstanceLock = () => true;
    // Headless workers have no keyring. Only this index gets a reversible test encoding.
    // Windows exercises the production safeStorage implementation across processes.
    const store = require('../src/core/recents.cjs');
    store.Recents = class extends store.Recents {
      constructor(base) {
        super(base, {
          isAsyncEncryptionAvailable: async () => true,
          encryptStringAsync: async (s) => Buffer.from(Buffer.from(s).toString('base64')),
          decryptStringAsync: async (b) => ({
            result: Buffer.from(b.toString(), 'base64').toString(),
            shouldReEncrypt: false,
          }),
        });
      }
    };
  }
  const fail = (reason) => {
    console.error(phase, reason);
    app.exit(1);
  };
  const timeout = setTimeout(() => fail('Electron launch timed out'), 50000);
  dialog.showErrorBox = (title, message) => fail(title + ' / ' + message);
  const { Workspace } = require('../src/core/workspace.cjs');
  Workspace.prototype.start = () => fail('Unexpected agent session start');
  Workspace.prototype.review = () => fail('Unexpected review start');
  let answer = 1;
  let picks = 0;
  let selected = cwd;
  let moveAtPrompt = false;
  const prompts = [];
  dialog.showOpenDialog = async () => {
    picks++;
    return { canceled: false, filePaths: [selected] };
  };
  dialog.showMessageBox = async (_, options) => {
    prompts.push(options);
    if (moveAtPrompt) fs.renameSync(cwd, cwd + '.moved');
    return { response: answer, checkboxChecked: false };
  };

  app.once('browser-window-created', (_, win) => {
    const wc = win.webContents;
    const js = (expr) =>
      wc.executeJavaScript(expr, true).catch((error) => {
        throw Error('Renderer failed: ' + expr, { cause: error });
      });
    const click = (selector) => js(`document.querySelector(${JSON.stringify(selector)}).click()`);
    const row = "document.querySelector('#recentList .recentOpen')";
    const title = '승인 중복 방지 검토';
    async function until(expr) {
      for (let n = 0; n < 400; n++) {
        if (await js(expr)) return;
        await wait(30);
      }
      throw Error('UI condition failed: ' + expr);
    }
    async function launcher() {
      await until("document.querySelector('#welcome')?.offsetWidth > 0");
      assert.equal((await js('desk.init()')).state, null);
    }
    async function close() {
      answer = 1;
      const loaded = new Promise((resolve) => wc.once('did-finish-load', resolve));
      try {
        await wc.executeJavaScript('void desk.closeWork()', true);
      } catch (e) {
        if (e.message !== 'Render frame was disposed before the request completed') throw e;
      }
      await loaded;
      await launcher();
    }
    async function recent() {
      await until(row + '?.offsetWidth > 0');
      const list = await js('desk.recents()');
      assert.equal(list.length, 1);
      assert.equal(list[0].name, path.basename(cwd));
      assert.equal(typeof list[0].id, 'string');
      assert(Number.isSafeInteger(list[0].at));
      assert.deepEqual(Object.keys(list[0]).sort(), ['at', 'id', 'name', 'opened']);
      assert.equal(list[0].opened, false);
      const html = await js("document.querySelector('#recentList').outerHTML");
      assert(html.includes(path.basename(cwd)));
      assert(!html.includes(path.basename(dir)) && !html.includes(title));
      return list[0].id;
    }
    async function manage(selector, remaining) {
      await click('#manageRecent');
      const items = "document.querySelectorAll('#dialog[open] .recentManager .recentItem')";
      await until(`${items}.length === ${remaining + 1}`);
      await click(selector);
      await until(`document.querySelectorAll('#recentList .recentOpen').length === ${remaining}`);
      await until(
        remaining
          ? `${items}.length === ${remaining}`
          : "document.querySelector('#dialog[open] .recentManager')?.textContent.includes('없습니다')"
      );
      await click('#close');
    }
    async function run() {
      await launcher();
      assert.equal(prompts.length, 0);
      if (phase === 'save') {
        assert.deepEqual(await js('desk.recents()'), []);
        assert.equal(await js('!!' + row), false);
        await click('#choose');
        await until("document.querySelector('#welcome').hidden && !!document.querySelector('.xterm')");
        assert.equal(picks, 1);
        assert.equal(prompts.length, 1);
        assert(prompts[0].detail.includes(cwd));
        assert.equal(prompts[0].buttons.length, 3);
        assert.equal(prompts[0].defaultId, 0);
        assert.equal((await js('desk.recents()'))[0].opened, true);
        await js(`desk.task({op:'add',title:${JSON.stringify(title)},reason:'',waiting:false})`);
        await close();
        await recent();
        assert(!fs.readFileSync(path.join(profile, 'recents.enc')).includes(path.basename(cwd)));
        console.log('PASS clean start, chosen folder, close and path-free launcher');
        return;
      }
      const id = await recent();
      const arg = JSON.stringify({ id });
      const rejected = (input) =>
        js(`desk.openRecent(${JSON.stringify(input)}).then(()=>false,()=>true)`);
      assert(await rejected({ id: randomUUID() }));
      assert(await rejected({ id: cwd }));
      assert(await rejected({ id, cwd }));
      assert.equal(prompts.length, 0);
      answer = 0;
      assert.equal(await js(`desk.openRecent(${arg})`), null);
      assert.equal(prompts.length, 1);
      assert(prompts[0].detail.includes(cwd));
      await launcher();
      answer = 1;
      moveAtPrompt = true;
      const failure = await js(`desk.openRecent(${arg}).then(()=>'', e=>e.message)`);
      moveAtPrompt = false;
      assert.match(failure, /이동/);
      assert(!failure.includes(path.basename(dir)));
      assert.equal(prompts.length, 2);
      await launcher();
      fs.renameSync(cwd + '.moved', cwd);
      assert.equal(await recent(), id);
      console.log('PASS forged ID, extra path, denied trust and moved folder leave launcher idle');
      await js(row + '.click()');
      await until(
        `document.querySelector('#workTasks .workTask')?.textContent.includes(${JSON.stringify(title)})`
      );
      assert.equal(picks, 0);
      assert.equal(prompts.length, 3);
      assert(prompts[2].detail.includes(cwd));
      const { state } = await js('desk.init()');
      assert.equal(state.cwd, cwd);
      assert.equal(state.active, false);
      assert.equal(state.session, null);
      assert.deepEqual(
        state.tasks.map((task) => task.title),
        [title]
      );
      console.log('PASS process restart, fresh trust and task restore with no agent start');

      await close();
      assert.equal(await recent(), id);
      answer = 0;
      assert.equal(await js(`desk.removeRecent(${arg})`), false);
      assert.equal(await recent(), id);
      answer = 1;
      selected = path.join(dir, '다른 위치', path.basename(cwd));
      fs.mkdirSync(selected, { recursive: true });
      await js('desk.open()');
      await close();
      selected = cwd;
      await until("document.querySelectorAll('#recentList .recentOpen').length === 2");
      const labels = await js(
        "[...document.querySelectorAll('#recentList .recentOpen b')].map(b=>b.textContent)"
      );
      assert.equal(new Set(labels).size, 2);
      assert(labels.every((s) => s.includes(path.basename(cwd)) && !s.includes('다른 위치')));
      const [other, original] = await js('desk.recents()');
      assert.equal(original.id, id);
      await manage('.recentManager .recentItem:last-child > .plain', 1);
      assert.deepEqual(await js('desk.recents()'), [other]);
      assert(await rejected({ id }));
      answer = 2;
      const once = await js('desk.open()');
      assert.equal(once.tasks[0].title, title);
      await close();
      assert.equal(await recent(), other.id);
      console.log('PASS same-named folders, remove one, saved tasks and one-time open');
      answer = 0;
      assert.equal(await js('desk.clearRecents()'), false);
      assert.equal(await recent(), other.id);
      answer = 1;
      await manage('#actions .danger', 0);
      assert.deepEqual(await js('desk.recents()'), []);
      assert.equal(await js("document.querySelector('#recentShelf').hidden"), true);
      console.log('PASS clear cancellation and confirmation update both management and launcher');
    }
    wc.once('did-finish-load', async () => {
      try {
        await run();
        fs.writeFileSync(path.join(dir, phase), '');
        clearTimeout(timeout);
        app.quit();
      } catch (error) {
        fail(error);
      }
    });
  });
  require('../src/main.cjs');
}

if (process.env.WEAVE_RECENTS_ROOT) {
  launch(process.env.WEAVE_RECENTS_ROOT, process.env.WEAVE_RECENTS_PHASE);
} else {
  try {
    restartTest();
    app.exit(0);
  } catch (error) {
    console.error(error);
    app.exit(1);
  }
}
