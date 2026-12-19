// Use the actual preload and packaged renderer. No Claude or network calls.
'use strict';
const { app, dialog } = require('electron');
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
}, 32000);
app.once('browser-window-created', (_, win) => {
  const js = (expr) => win.webContents.executeJavaScript(expr, true);
  const click = (id) => js('document.querySelector(' + JSON.stringify(id) + ').click()');
  async function until(expr) {
    for (let i = 0; i < 100; i++) {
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
      dialog.showOpenDialogSync = () => [path.resolve(__dirname, '..')];
      dialog.showMessageBoxSync = () => 1;
      await click('#choose');
      await until("!document.querySelector('main').hidden");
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
      await click('[data-tab=term]');
      for (let n = 0; n < 75 && win.contentView.children.length !== 0; n++) await wait(40);
      assert.equal(win.contentView.children.length, 0);
      console.log('PASS isolated HTTPS fixture, no desktop bridge and detach');
      await click('#health');
      await click('#actions button');
      await until("!document.querySelector('#timeline').innerText.includes('한글 판단 기록')");
      console.log('PASS local IPC, project open, literal text, journal, URL rejection and purge');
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
