// Use the actual preload and packaged renderer. No Claude or network calls.
'use strict';
const { app, dialog, Menu } = require('electron');
const assert = require('node:assert/strict'),
  path = require('node:path'),
  fs = require('node:fs'),
  os = require('node:os');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-ui-'));
app.setPath('userData', dir);
const wait = (n) => new Promise((r) => setTimeout(r, n));
// A Linux headless worker does not have a desktop single-instance transport.
if (process.platform === 'linux') app.requestSingleInstanceLock = () => true;
const timeout = setTimeout(() => {
  console.error('Renderer timed out');
  app.exit(1);
}, 95000);
app.once('browser-window-created', (_, win) => {
  const js = (expr) => win.webContents.executeJavaScript(expr, true);
  const click = (id) => js('document.querySelector(' + JSON.stringify(id) + ').click()');
  async function until(expr) {
    for (let i = 0; i < 700; i++) {
      if (await js(expr)) return;
      await wait(50);
    }
    throw Error('Condition failed: ' + expr);
  }
  win.webContents.once('did-finish-load', async () => {
    try {
      await until("!document.querySelector('#welcome').hidden");
      assert.equal(await js('typeof window.require'), 'undefined');
      assert.equal(await js('typeof window.desk.init'), 'function');
      await click('#examples');
      await until("!!document.querySelector('.xterm')");
      await until("!!document.querySelector('#lensStream .has-fail.expanded')");
      assert.equal(await js("document.querySelectorAll('.output-block').length"), 6);
      await click('#freezeTail');
      await click('#fixTrace');
      await until("document.querySelector('#lensBrief').textContent.includes('성공 표시')");
      assert.equal(await js("document.querySelectorAll('.output-block').length"), 6);
      await click('#freezeTail');
      await until("document.querySelectorAll('.output-block').length===10");
      await click('#lensActions .primary');
      await click('#actions .primary');
      await until("document.querySelector('#lensBrief').innerText.includes('고정 응답')");
      console.log(
        'PASS terminal grouping, live guidance, pinned view, second turn and simulated briefing'
      );
      await click('#openBoard');
      await until("!!document.querySelector('.flow-node.block')");
      await click('#lab');
      await until(
        "document.querySelector('.before .trial-count strong')?.textContent==='4' && document.querySelector('.after .trial-count strong')?.textContent==='1'"
      );
      await click('#close');
      await click('[data-step=audit]');
      await click('#inspectBody .source-link');
      await until("!!document.querySelector('.line-focus')");
      await click('.judge-actions .primary');
      await click('#actions .primary');
      await until("document.querySelector('#judgment').innerText.includes('예시 변경안 적용')");
      await click('.judge-actions .primary');
      await click('#actions .primary');
      await until("document.querySelector('#judgment').innerText.includes('적용 되돌리기')");
      await click('#openTerm');
      console.log(
        'PASS DAG, contention lab, review veto, evidence, repair and approved demo apply'
      );
      assert.equal(await js('document.querySelector("#count").textContent'), '4');
      await click('[data-tab=git]');
      await until("document.querySelector('#patch').textContent.includes('gateway.charge')");
      await click('[data-tab=term]');
      await click('#arm');
      await js("document.querySelector('#demoInput').value='/edit'");
      await click('#demoSubmit');
      await until(
        "document.querySelectorAll('#helpers button').length===3 && document.querySelector('#arm').getAttribute('aria-checked')==='false'"
      );
      await click('#helpers button');
      await until("document.querySelector('#worker').innerText.includes('예약된 검토')");
      await click('#mark');
      await until("document.querySelector('#brief').innerText.includes('최신 기록')");
      console.log('PASS example, Git, one-shot, result isolation and read cursor');
      await click('#demoLabel');
      const ready = new Promise((r) => win.webContents.once('did-finish-load', r));
      await click('#actions .primary');
      await ready;
      await until("!document.querySelector('#welcome').hidden");
      // Also work from a source archive with no .git metadata and no project selected.
      const cwd = path.join(dir, 'UI 검증');
      fs.mkdirSync(cwd);
      dialog.showOpenDialogSync = () => [cwd];
      dialog.showMessageBoxSync = () => 1;
      await click('#pilot');
      await until("document.querySelector('#dialog').innerText.includes('동시 요청 8개')");
      await click('#actions .primary');
      await until("!!document.querySelector('.scope-picker input:checked')");
      assert.equal(
        await js(
          "document.querySelector('.scope-picker input:checked').parentElement.innerText.trim()"
        ),
        'once.cjs'
      );
      await click('#close');
      await click('#openMonitor');
      await click('#lensPolicy');
      await js("document.querySelector('#dialog textarea').value='검토 먼저'");
      await click('#actions .primary');
      await until("document.querySelector('#lensBrief').textContent.includes('검토 먼저')");
      await click('#openBoard');
      console.log('PASS session preference via sandboxed preload');
      console.log('PASS fresh pilot repository, user guide and scoped delegation defaults');
      dialog.showOpenDialogSync = () => [path.join(cwd, fs.readdirSync(cwd)[0])];
      await click('#project');
      await until(
        "document.querySelector('#guide').hidden && !document.querySelector('#board').hidden"
      );
      await click('#newRun');
      await until(
        "document.querySelector('#dialog').open && !!document.querySelector('.scope-picker label')"
      );
      await click('#close');
      await click('#openTerm');
      await click('#note');
      await js("document.querySelector('#dialog textarea').value='한글 판단 기록 <img src=x>'");
      await click('#actions button');
      await until("document.querySelector('#timeline').innerText.includes('한글 판단 기록')");
      assert.equal(await js('!!document.querySelector("#timeline img")'), false);
      await click('[data-tab=log]');
      await until("document.querySelector('#log').innerText.includes('한글 판단 기록')");
      assert(
        await js("window.desk.browse({address:'file:///C:/',bounds:{}}).then(()=>false,()=>true)")
      );
      // Supply an offline HTTPS response only inside the next isolated partition.
      app.once('session-created', (s) => {
        s.protocol.handle(
          'https',
          () =>
            new Response('<title>Local fixture</title><h1>Read only</h1>', {
              headers: { 'Content-Type': 'text/html' },
            })
        );
      });
      await click('[data-tab=web]');
      await js("document.querySelector('#url').value='https://docs.weave.invalid/'");
      await click('#go');
      for (let n = 0; n < 75 && win.contentView.children.length === 0; n++) await wait(40);
      const wc = win.contentView.children[0].webContents;
      if (wc.isLoading()) await new Promise((r) => wc.once('did-stop-loading', r));
      assert.equal(await wc.executeJavaScript('document.title'), 'Local fixture');
      assert.equal(await wc.executeJavaScript('typeof window.desk'), 'undefined');
      assert.equal(await wc.executeJavaScript('typeof window.require'), 'undefined');
      assert.notEqual(win.webContents.session, wc.session);
      let items;
      const originalMenu = Menu.buildFromTemplate;
      try {
        Menu.buildFromTemplate = (tpl) => ({
          popup: () => {
            items = tpl;
          },
        });
        wc.emit('context-menu', {}, { selectionText: '<img src=x> 근거', frameURL: wc.getURL() });
        assert(items);
        items.at(-1).click();
        await until(
          "document.querySelector('#dialog').open && !!document.querySelector('.reference-quote')"
        );
        assert.equal(
          await js("document.querySelector('.reference-quote').textContent"),
          '<img src=x> 근거'
        );
        assert.equal(await js("!!document.querySelector('.reference-quote img')"), false);
        await click('#actions .primary');
        await until(
          "document.querySelector('#dialog textarea')?.value.includes('https://docs.weave.invalid')"
        );
        await click('#close');
        console.log(
          'PASS explicit browser selection, literal quote, domain attribution and optional excerpt'
        );
      } finally {
        Menu.buildFromTemplate = originalMenu;
      }
      await click('#openTerm');
      await click('[data-tab=term]');
      for (let n = 0; n < 75 && win.contentView.children.length !== 0; n++) await wait(40);
      assert.equal(win.contentView.children.length, 0);
      console.log('PASS isolated HTTPS fixture, no desktop bridge and detach');
      await click('#health');
      await click('#actions button:last-child');
      await until("!document.querySelector('#timeline').innerText.includes('한글 판단 기록')");
      console.log('PASS local IPC, project open, literal text, journal, URL rejection and purge');
      await click('#health');
      await click('#actions button:first-child');
      await click('#actions .primary');
      await until("document.querySelector('.diagnose')?.textContent.includes('PASS · 변경안')");
      console.log('PASS integrated offline patch diagnostic through Electron');
      await click('#close');
      clearTimeout(timeout);
      app.quit();
    } catch (err) {
      console.error(err);
      app.exit(1);
    }
  });
});
app.on('quit', () => {
  try {
    fs.rmSync(dir, { force: true, recursive: true });
  } catch {}
});
require('../src/main.cjs');
