'use strict';
// Native launcher, real sandbox/preload and a renderer restart. Only temporary
// local projects, never a live login, model, or a human workspace.
const { app, dialog, safeStorage } = require('electron');
const { setTimeout: wait } = require('node:timers/promises');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const assert = require('node:assert/strict');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'Weave 연속성 '));
const profile = path.join(temp, 'profile');
const dirs = ['결제 승인', '검증 도구', '내부 문서'].map((name) => {
  const dir = path.join(temp, name);
  fs.mkdirSync(dir);
  return fs.realpathSync(dir);
});
app.setPath('userData', profile);
const recent = require('../src/core/recents.cjs');
if (process.platform === 'linux') {
  app.requestSingleInstanceLock = () => true;
  recent.Recents = class extends recent.Recents {
    constructor(base) {
      super(base, {
        isEncryptionAvailable: () => true,
        encryptString: (s) => Buffer.from(Buffer.from(s).toString('base64')),
        decryptString: (b) => Buffer.from(b.toString(), 'base64').toString(),
      });
    }
  };
}
const instances = [];
const mod = require('../src/core/workspace.cjs');
mod.Workspace = class extends mod.Workspace {
  constructor(opts) {
    super(opts);
    instances.push(this);
  }
  start() {
    throw Error('Unexpected agent launch');
  }
  review() {
    throw Error('Unexpected review');
  }
};
const fail = (e) => {
  console.error(e);
  app.exit(1);
};
const timeout = setTimeout(() => fail(Error('resilience test timed out')), 80000);
let choice = 0;
const prompts = [];
dialog.showMessageBox = async (_, opts) => {
  prompts.push(opts);
  return { response: choice, checkboxChecked: false };
};
dialog.showOpenDialog = async () => assert.fail('unexpected folder dialog');
dialog.showErrorBox = (title, m) => fail(title + ' / ' + m);
const ready = app.whenReady().then(async () => {
  const index = new recent.Recents(profile, safeStorage);
  for (const dir of dirs) await index.remember(dir);
});
app.once('browser-window-created', (_, win) => {
  const wc = win.webContents;
  const js = (s) => wc.executeJavaScript(s, true);
  const click = (s) => js('document.querySelector(' + JSON.stringify(s) + ').click()');
  async function until(expr) {
    for (let i = 0; i < 480; i++) {
      try {
        if (await js(expr)) return;
      } catch {}
      await wait(35);
    }
    throw Error('timed out ' + expr);
  }
  async function run() {
    await ready;
    await until("document.querySelector('#welcome')?.offsetWidth && typeof workUI==='object'");
    await js('workUI.loadShelf()');
    await until("document.querySelector('#openGroup')?.offsetWidth");
    await click('#openGroup');
    await until("document.querySelectorAll('.reopenChoices input').length===3");
    assert.equal(await js("document.querySelector('#actions .primary').disabled"), true);
    await click('.reopenChoices label:nth-child(3) input');
    await click('.reopenChoices label:nth-child(1) input');
    await click('#actions .primary');
    await until("!document.querySelector('#actions .primary').disabled");
    assert.equal(prompts.length, 1);
    assert.equal(prompts[0].defaultId, 0);
    assert.ok(prompts[0].detail.includes(dirs[0]) && prompts[0].detail.includes(dirs[2]));
    assert.ok(!prompts[0].detail.includes(dirs[1]));
    assert.equal(instances.length, 0);
    assert.equal((await js('desk.init()')).state, null);
    console.log('PASS ordered multi-project trust, cancellation leaves no new hosts');
    choice = 1;
    await click('#actions .primary');
    await until(
      "!document.getElementById('dialog').open && document.querySelector('.xterm') && state?.name==='결제 승인'"
    );
    const before = await js('desk.worklist()');
    assert.deepEqual(
      before.items.map((i) => i.name),
      ['결제 승인', '내부 문서']
    );
    assert.equal(instances.length, 2);
    assert.equal(prompts.length, 2);
    assert.ok(instances.every((x) => !x.active && !x.director.active && !x.flight.armed));
    assert.equal(await js('desk.openSet({ids:[]}).then(()=>false,()=>true)'), true);
    await js("desk.task({op:'add',title:'단위별 확인',reason:'',waiting:false})");
    console.log('PASS scoped group restore, first selection focused, no charge or session');
    const [first, peer] = instances;
    const beforeCharges = first.journal.data.policy.charges.length;
    const cancel = first.director.cancel.bind(first.director);
    let revoked = 0;
    first.director.cancel = (...args) => {
      revoked++;
      return cancel(...args);
    };
    const initialGeneration = first.generation;
    const crashed = new Promise((resolve) => wc.once('render-process-gone', resolve));
    wc.forcefullyCrashRenderer();
    await crashed;
    assert.equal(first.isCurrent(), false);
    assert.equal(first.isForeground(), false);
    assert.equal(await first.codexConfirm('불허', '대기', '확인'), false);
    assert.equal(prompts.length, 2);
    await until(
      "document.querySelector('#dialog[open] #title')?.textContent.includes('화면을 복구') && state?.name==='결제 승인'"
    );
    assert.equal(instances.length, 2);
    assert(!first.disposed && !peer.disposed);
    assert.ok(revoked >= 1 && first.generation > initialGeneration);
    assert.equal(first.journal.data.policy.charges.length, beforeCharges);
    const restored = await js('desk.init()');
    assert.equal(restored.incident, undefined);
    assert.equal(restored.state.tasks[0].title, '단위별 확인');
    const after = await js('desk.worklist()');
    assert.equal(after.self, before.self);
    assert.deepEqual(
      after.items.map((x) => x.id),
      before.items.map((x) => x.id)
    );
    assert.equal(await js("desk.viewReady('invalid').then(()=>false,()=>true)"), true);
    await click('#close');
    await js("desk.task({op:'add',title:'복구 후 새 업무',reason:'',waiting:false})");
    assert.equal(first.journal.data.tasks.length, 2);
    assert.equal(peer.journal.data.tasks.length, 0);
    console.log(
      'PASS renderer process restart preserves both project hosts and task isolation, revokes pending automation'
    );
    clearTimeout(timeout);
    win.close();
  }
  wc.once('did-finish-load', () => run().catch(fail));
});
app.once('quit', () => {
  try {
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
  } catch {}
});
require('../src/main.cjs');
