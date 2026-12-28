// Use the actual preload and packaged renderer. No Claude or network calls.
'use strict';
const { app, clipboard, dialog, Menu } = require('electron');
const assert = require('node:assert/strict'),
  path = require('node:path'),
  fs = require('node:fs'),
  os = require('node:os'),
  { execFile } = require('node:child_process');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-ui-'));
// The text another application would paste. Weave copies only through the renderer's async
// clipboard, so on Windows read Unicode text with the OS shell instead of judging the copy with
// Electron's main-process reader, which the product never uses.
function pasted() {
  if (process.platform !== 'win32') return clipboard.readText();
  const script =
    '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); [Console]::Out.Write((Get-Clipboard -Raw))';
  return new Promise((resolve, reject) =>
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { encoding: 'utf8', windowsHide: true, timeout: 30000 },
      (error, out) => (error ? reject(error) : resolve(out))
    )
  );
}
app.setPath('userData', dir);
// Test-only observation of workspace lifetimes. No factory override in shipped code.
const opened = new Map();
const production = require('../src/core/workspace.cjs');
production.Workspace = class ObservedWorkspace extends production.Workspace {
  constructor(options) {
    super(options);
    opened.set(options.cwd, this);
  }
};
// Substitute the phone transport so this test never binds a port.
// Use real host handling and Node tests on the pilot project copy.
const assistant = require('../src/core/assistant-host.cjs');
const makeHost = assistant.assistantHost;
let sayFromPhone;
assistant.assistantHost = (options) =>
  makeHost({
    ...options,
    server({ dispatch }) {
      const device = { id: 'E0A443', client: 'android', until: Date.now() + 3600000 };
      const send = (op, body) => dispatch(op, body, device.client, device);
      sayFromPhone = (text) => send('say', { text, revision: send('view', {}).revision });
      return {
        start() {},
        pair: () => ({ code: '1234567890', until: Date.now() + 180000 }),
        devices: () => [device],
        close() {},
      };
    },
  });
const wait = (n) => new Promise((r) => setTimeout(r, n));
// A Linux headless worker does not have a desktop single-instance transport.
if (process.platform === 'linux') app.requestSingleInstanceLock = () => true;
const timeout = setTimeout(() => {
  console.error('Renderer timed out');
  app.exit(1);
}, 125000);
app.once('browser-window-created', (_, win) => {
  const js = (expr) => win.webContents.executeJavaScript(expr, true);
  const click = (id) => js('document.querySelector(' + JSON.stringify(id) + ').click()');
  // Closing a project destroys its own frame (or reloads the primary one).
  // Observe that transition from Electron, even when the renderer disappears
  // before executeJavaScript can return its acknowledgement.
  async function closeAndObserve(wc, primary = false) {
    const event = primary ? 'did-finish-load' : 'destroyed';
    const closed = new Promise((resolve) => wc.once(event, resolve));
    try {
      await wc.executeJavaScript('void desk.closeWork()', true);
    } catch (e) {
      if (e.message !== 'Render frame was disposed before the request completed') throw e;
    }
    await closed;
    assert.equal(wc.isDestroyed(), !primary);
    if (primary) assert.equal((await js('desk.init()')).state, null);
  }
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
      // Copy buttons and Ctrl+Shift+C use the async clipboard. Exercise the real
      // permission handler instead of a page-level substitute.
      // Restore the tester's plain-text clipboard afterwards through the same path.
      const savedClipboard = await pasted();
      const copy = (text) =>
        js(
          'navigator.clipboard.writeText(' +
            JSON.stringify(text) +
            ").then(()=>'copied',e=>e.name+': '+e.message)"
        );
      win.focus();
      win.webContents.focus();
      // The async clipboard requires a focused document.
      await until('document.hasFocus()');
      assert.equal(await copy('Weave 복사 확인 ✓'), 'copied');
      const copied = await pasted();
      assert.equal(
        copied,
        'Weave 복사 확인 ✓',
        'Pasted text differs. Electron main-process reader: ' +
          JSON.stringify(await clipboard.readText())
      );
      assert.equal(await copy(savedClipboard), 'copied');
      // Only sanitized writes are granted. Reads and every other permission stay denied.
      assert.equal(
        await js("navigator.clipboard.readText().then(()=>'read',e=>e.name)"),
        'NotAllowedError'
      );
      assert.equal(await js('Notification.requestPermission()'), 'denied');
      assert(
        await js(
          "!!document.querySelector('#monitor.no-project #term #welcome').offsetWidth && !!document.querySelector('#environment').offsetWidth"
        )
      );
      await click('#openHandbook');
      assert(
        await js(
          "!document.querySelector('#handbook').hidden && !state && document.querySelectorAll('#hbIndex button').length===8"
        )
      );
      await click('[data-topic=autopilot]');
      assert.equal(await js("document.querySelector('#handbook .hb-result').dataset.kind"), 'short');
      await click('#hbReturn');
      assert(
        await js(
          "!document.querySelector('#monitor').hidden && !state && !document.querySelector('#welcome').hidden"
        )
      );
      await click('#openHandbook');
      await click('[data-topic=first]');
      await click('#hbActions .hb-go');
      await until("!!document.querySelector('.xterm')");
      await until("!!document.querySelector('#lensStream .has-fail:not(.expanded)')");
      console.log('PASS guide before project selection, local quota lab and safe demo launch');
      // xterm can deliver the trailing Stop in a second render after the failure.
      await until(
        "document.querySelector('#lensStream').textContent.includes('요청이 동시에 도착하면')"
      );
      assert.equal(await js("document.querySelectorAll('.output-block').length"), 6);
      assert(
        await js(
          "['lensStream','console','git','worker','log'].every(id=>document.getElementById(id).offsetHeight>0)"
        )
      );
      await click('#handoff');
      assert(await js("document.querySelector('#dialog textarea').value.includes('이어 할 일')"));
      await click('#close');
      await click('#assistant');
      await until("!!document.querySelector('.asChoices button')");
      assert(await js("!document.querySelector('.asVoice')"));
      await click('#close');
      console.log('PASS single continuous work page, startup launcher, active terminal and handoff');
      await click('#inbox');
      assert.equal(await js("document.querySelectorAll('.issue').length"), 3);
      await click('[data-issue=terminal]');
      await until("!!document.querySelector('.has-fail .pinEvidence')");
      await click('.has-fail .pinEvidence');
      await click('#pinList');
      await click('#actions .primary');
      assert(await js("document.querySelector('#pinnedDraft').value.includes('Received  4')"));
      await click('#close');
      await until("!document.querySelector('#pinnedDraft')");
      await click('#handoff');
      assert(await js("!document.querySelector('#dialog textarea').value.includes('Received  4')"));
      await click('#close');
      await click('.has-fail .pinEvidence');
      assert.equal(await js("document.querySelector('#pinList b').textContent"), '0');
      console.log(
        'PASS prioritized inbox, source navigation, explicit excerpts and private default handoff'
      );
      await click('#freezeTail');
      await click('#fixTrace');
      await until("document.querySelector('#lensBrief').textContent.includes('성공 표시')");
      assert.equal(await js("document.querySelectorAll('.output-block').length"), 6);
      await click('#freezeTail');
      await until(
        "document.querySelectorAll('.turn').length===2 && document.querySelectorAll('.output-block').length===4"
      );
      await click('.compressed .turnSummary');
      await until("document.querySelectorAll('.output-block').length===10");
      await click('#lensActions .primary');
      await click('#actions .primary');
      await until("document.querySelector('#lensBrief').innerText.includes('고정 응답')");
      console.log(
        'PASS terminal grouping, live guidance, pinned view, second turn and simulated briefing'
      );
      await click('#openBoard');
      await until("!!document.querySelector('.flow-node.block')");
      await click('#openProof');
      await until("document.querySelector('.proof')?.innerText.includes('미실행')");
      await click('#close');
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
      await click('#openMonitor');
      await click('#openTerm');
      console.log('PASS DAG, contention lab, review veto, evidence, repair and approved demo apply');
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
      await click('[data-tab=log]');
      await click('#mark');
      await until("document.querySelector('#brief').innerText.includes('최신 기록')");
      console.log('PASS example, Git, one-shot, result isolation and read cursor');
      await click('#openBoard');
      await click('#newRun');
      await until("!!document.querySelector('#teamMode')");
      await click('#teamMode');
      assert(await js("document.querySelector('.costPlan').innerText.includes('최대 11회')"));
      await click('#actions .primary');
      await until("!!document.querySelector('#releaseTeam')");
      assert.equal(await js("document.querySelectorAll('.teamNode').length"), 6);
      assert(await js("document.querySelector('#mapFoot').innerText.includes('0회')"));
      await click('#releaseTeam');
      await until(
        "document.querySelectorAll('.teamNode[data-step=build][data-state=running]').length===2"
      );
      await until("document.querySelector('#judgment').innerText.includes('예시 변경안 적용')");
      assert(await js("document.querySelector('#mapFoot').innerText.includes('8회')"));
      await click('#compareRounds');
      assert.equal(await js("document.querySelectorAll('.shift').length"), 3);
      assert(await js("document.querySelector('.revisionCode .after').innerText.includes('runOnce')"));
      await click('#close');
      await click('#openMonitor');
      console.log(
        'PASS offline Claude allocation gate, concurrent Codex workers, independent reviews and one revision'
      );
      // Keep the desktop's rehearsal in lockstep with the standalone HTML.
      // A real preload exists here, but a rehearsal must never open a real project.
      await click('#tryDirector');
      await until("!!document.getElementById('directorPanel') && api.trial");
      assert(await js('!state.session && !state.director.armed && !state.policy.charges.length'));
      await click('#directorArm');
      await until("document.getElementById('directorConsent')?.open");
      assert(await js('!state.session && !state.policy.charges.length'));
      await click('#directorConfirm');
      await until('state.preview.running && state.director.left === 3');
      await js(`(() => {
        for (let i = 0; i < 12 && state.preview.running; i++)
          document.getElementById('directorStep').click();
      })()`);
      await until('!state.preview.running && !state.director.armed');
      assert(await js("state.policy.charges.map(c=>c.kind).join() === 'coach,turn,turn,turn'"));
      assert(
        await js("state.events.filter(e=>e.kind==='Stop').length===3 && state.director.needsReview")
      );
      assert(
        await js("document.getElementById('directorLast').textContent.includes('외부 링크 1개 미검증')")
      );
      assert.equal((await js('desk.init()')).state, null);
      await click('#directorFollow');
      await until("document.querySelector('#lensStream').textContent.includes('외부 링크 1개 미검증')");
      console.log('PASS sandboxed autopilot rehearsal, consent, three turns and no desktop project');
      await click('#demoLabel');
      const ready = new Promise((r) => win.webContents.once('did-finish-load', r));
      await click('#actions .primary');
      await ready;
      await until("!document.querySelector('#welcome').hidden");
      await click('#openCheck');
      await until("document.querySelector('#title').innerText==='환경 및 기록'");
      await click('#close');
      await click('#teamExample');
      await until("document.querySelector('#teamMode')?.getAttribute('aria-pressed')==='true'");
      await click('#close');
      await click('#demoLabel');
      const startup = new Promise((resolve) => win.webContents.once('did-finish-load', resolve));
      await click('#actions .primary');
      await startup;
      await until("!document.querySelector('#welcome').hidden");
      console.log('PASS environment check, direct team example and return to native launcher');
      // Also work from a source archive with no .git metadata and no project selected.
      const cwd = path.join(dir, 'UI 검증');
      fs.mkdirSync(cwd);
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [cwd] });
      dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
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
      assert(
        await js(
          "!document.querySelector('#monitor').hidden && !!document.querySelector('#launch').offsetWidth && document.querySelector('#board').hidden"
        )
      );
      await click('#openMonitor');
      const pilotPath = path.join(cwd, fs.readdirSync(cwd)[0]);
      const pilotOriginal = fs.readFileSync(path.join(pilotPath, 'once.cjs'));
      const pilotWorkspace = opened.get(fs.realpathSync(pilotPath));
      const routing = pilotWorkspace.routing;
      assert.equal((await js('desk.init()')).state.routing.scope, 'unset');
      assert.throws(() => routing.assertDirect());
      assert.throws(() => routing.pinClaude());
      assert(await js("document.querySelector('#setupRouting').offsetWidth > 0"));
      assert(await js("document.querySelector('#start').hidden && document.querySelector('#newHelper').disabled"));
      assert.match(await js("document.querySelector('#runText').textContent"), /개인 또는 회사/);
      await click('#jumpTests');
      await click('.runCurrent');
      await until("document.querySelector('#testEntry')?.value==='once.test.cjs'");
      await click('#actions .primary');
      await until("document.querySelector('#validation').innerText.includes('실패 · 3/5')");
      const localCheck = pilotWorkspace.journal.data.checks[0];
      assert.equal(localCheck.status, 'failed');
      await click('#jumpTerminal');
      await until("document.activeElement.id === 'setupRouting'");
      assert.equal(pilotWorkspace.journal.data.policy.charges.length, 0);
      assert(!pilotWorkspace.pty);
      console.log('PASS local test copy and account setup before classification');
      const actor = Object.freeze({ kind: 'personal', reason: 'gmail' });
      routing.probe = async () => actor;
      routing.same = (a, b) => a === b && a === actor;
      assert((await js('desk.init()')).state.learningReason);
      if (process.platform === 'linux') {
        pilotWorkspace.seal = {
          isEncryptionAvailable: () => true,
          encryptString: (s) => Buffer.from(Buffer.from(s).toString('base64')),
          decryptString: (b) => Buffer.from(b.toString(), 'base64').toString(),
        };
        routing.cipher = {
          isAsyncEncryptionAvailable: async () => true,
          encryptStringAsync: async (s) => Buffer.from(Buffer.from(s).toString('base64')),
          decryptStringAsync: async (b) => ({ result: Buffer.from(b.toString(), 'base64').toString() }),
        };
      }
      await click('#setupRouting');
      await until("!!document.querySelector('#routeScope')");
      assert.match(await js("document.querySelector('#routeHelp').textContent"), /로컬/);
      await js(
        "const scopeField=document.querySelector('#routeScope');scopeField.value='work'; scopeField.dispatchEvent(new Event('input',{bubbles:true}));"
      );
      await click('#routeSave');
      await until("state.routing.scope==='work'&&state.routing.kind==='personal'");
      await until(
        "!state.routing.privateClaude && document.querySelector('#start').disabled && document.querySelector('#newHelper').disabled"
      );
      assert.throws(() => routing.assertDirect());
      assert(
        await js(
          "desk.routeSave({scope:'personal',domain:'',profile:'keep',path:'wrong'}).then(()=>false,()=>true)"
        )
      );
      assert(await js("desk.assistant({op:'view'}).then(()=>false,()=>true)"));
      const unit = await js("desk.unitPreview({names:['once.cjs'],brief:'간단한 중복 요청 방지'})");
      assert.deepEqual(
        unit.files.map((f) => f.name),
        ['once.cjs']
      );
      assert(!JSON.stringify(unit).includes('private@example'));
      assert(
        await js(
          "desk.unitPreview({names:['once.cjs'],brief:'user@internal.example'}).then(()=>false,()=>true)"
        )
      );
      assert.equal(
        (await js("desk.routeSave({scope:'personal',domain:'',profile:'keep'})")).scope,
        'personal'
      );
      await until("state.routing.scope==='personal'");
      await until("state.routing.privateClaude && !document.querySelector('#newHelper').disabled");
      assert(await js("document.querySelector('#setupRouting').hidden && !document.querySelector('#start').hidden"));
      if (await js("document.querySelector('#dialog').open")) await click('#close');
      await click('#assistant');
      await until("document.querySelectorAll('#assistantPanel .asChoices button').length > 1");
      assert.equal((await js("desk.assistant({op:'view'})")).enabled, false);
      await click('.asChoices button');
      await until("document.querySelector('.asDecision .primary')?.textContent==='선택 확정'");
      await click('.asDecision .primary');
      await until("document.querySelector('#assistant').classList.contains('pending')");
      assert((await js("desk.assistant({op:'view'})")).view.draft.confirmed);
      await click('.asDecision .plain');
      await until("!document.querySelector('.asDecision .primary')");
      await click('#close');
      console.log('PASS personal-only assistant IPC, review and discard with networking off');
      console.log(
        'PASS encrypted project classification, private-by-default access, scoped unit preview and local rejection'
      );
      await click('#subscriptions');
      await click('#choose-codex');
      await until("state.provider==='codex'&&!!document.querySelector('#choose-claude')");
      const { bin, childFactory } = pilotWorkspace;
      try {
        assert.equal(
          await js(
            "desk.review({role:'review',request:'no'}).then(()=>false,e=>e.message.includes('Claude Code'))"
          ),
          true
        );
        assert.equal(await js("desk.provider('invalid').then(()=>false,()=>true)"), true);
        const { PassThrough } = require('node:stream');
        const { EventEmitter } = require('node:events');
        const id = require('node:crypto').randomUUID();
        const prompts = [];
        const server = { replies: [], turns: [] };
        const t = Math.floor(Date.now() / 1000);
        pilotWorkspace.bin = { ...bin, codex: 'test-only.exe' };
        pilotWorkspace.childFactory = () => {
          const child = Object.assign(new EventEmitter(), {
            stdin: new PassThrough(),
            stdout: new PassThrough(),
            kill() {},
          });
          const write = (m) => child.stdout.write(JSON.stringify(m) + '\n');
          server.write = write;
          child.stdin.on('data', (data) => {
            const q = JSON.parse(data);
            if (!q.id) return;
            if (!q.method) return server.replies.push(q);
            const cwd = pilotWorkspace.cwd;
            const turn = { id: 'turn-' + (server.turns.length + 1) };
            const result = {
              initialize: {},
              'account/read': {
                account: { type: 'chatgpt', planType: 'pro', email: 'private@example.test' },
              },
              'account/rateLimits/read': {
                ordinaryUsageAllowed: true,
                rateLimits: {
                  limitId: 'codex',
                  primary: { usedPercent: 24, resetsAt: t + 600, windowDurationMins: 15 },
                  secondary: null,
                },
              },
              'thread/start': {
                modelProvider: 'openai',
                cwd,
                thread: { cwd, id, status: { type: 'idle' }, modelProvider: 'openai' },
                model: 'test',
                sandbox: { type: 'workspaceWrite', networkAccess: false, writableRoots: [] },
                approvalPolicy: 'on-request',
                approvalsReviewer: 'user',
              },
              'turn/start': { turn },
            }[q.method];
            if (q.method === 'account/read' && server.onRead) {
              const notify = server.onRead;
              server.onRead = null;
              return notify(() => write({ id: q.id, result }));
            }
            setImmediate(() => {
              write({ id: q.id, result });
              if (q.method === 'turn/start') {
                prompts.push(q.params.input[0].text);
                server.turns.push({ ...q.params, turnId: turn.id });
                if (server.hold) return;
                write({
                  method: 'item/completed',
                  params: {
                    threadId: id,
                    turnId: turn.id,
                    item: { id: 'summary', type: 'agentMessage', text: '검증 결과' },
                  },
                });
                write({
                  method: 'turn/completed',
                  params: { threadId: id, turn: { ...turn, status: 'completed' } },
                });
              }
            });
          });
          return child;
        };
        await click('#close');
        // Exercise the host session with an injected transport. The shipping OS check stays intact.
        await pilotWorkspace.start({});
        await until(
          "state.active&&state.seen&&state.account.plan==='pro'&&!document.querySelector('#prompt').hidden"
        );
        assert(!JSON.stringify((await js('desk.init()')).state).includes('private@example.test'));
        assert(await js("desk.provider('claude').then(()=>false,()=>true)"));
        assert(await js("desk.codexSend({session:'wrong',message:'bad'}).then(()=>false,()=>true)"));
        await js(
          "document.querySelector('#demoInput').value='한글 작업 요청';document.querySelector('#demoSubmit').click()"
        );
        await until(
          "document.querySelector('#demoInput').value===''&&state.phase==='ready'&&state.events.at(-1).kind==='Stop'"
        );
        assert.deepEqual(prompts, ['한글 작업 요청']);
        assert(await js("document.querySelector('#autopilot').textContent.includes('15분')"));
        assert(await js('term.options.disableStdin'));
        await require('./tablet-actions.cjs')({
          win, dir, js, click, until, closeAndObserve, workspace: pilotWorkspace, server, id,
        });
        await click('#subscriptions');
        assert(await js("document.querySelector('#choose-claude').disabled"));
        pilotWorkspace.kill();
        await until("!document.querySelector('#choose-claude').disabled");
        await click('#choose-claude');
        await until("state.provider==='claude'&&!state.session&&state.otherSession");
        await click('#close');
        console.log(
          'PASS Codex fixture through native preload, provider switching, quota, Korean prompt, isolation and manual-only approval boundary'
        );
      } finally {
        pilotWorkspace.kill();
        pilotWorkspace.bin = bin;
        pilotWorkspace.childFactory = childFactory;
      }
      await click('#jumpTests');
      await click('.projectLimit');
      await click('#enforcePass');
      await js("document.querySelector('#autoCap').value='3'");
      await click('#actions .primary');
      await until(
        "!document.querySelector('#dialog').open && document.querySelector('.projectLimit').innerText.includes('통과 필수')"
      );
      assert.equal((await js('desk.init()')).state.policy.limit, 3);
      await click('.runCurrent');
      await until("document.querySelector('#testEntry')?.value==='once.test.cjs'");
      await click('#actions .primary');
      // Both runs report 3/5. Wait for the classified run's own result.
      await until(
        `state.checks[0]?.id !== ${JSON.stringify(localCheck.id)} && state.checks[0]?.status === 'failed'`
      );
      assert.match(await js("document.querySelector('#validation').innerText"), /실패 · 3\/5/);
      assert.equal((await js('desk.init()')).state.checks[0].result.code, 1);
      const learning = (await js('desk.init()')).state.learning;
      assert.equal((await js('desk.init()')).state.learningReason, '');
      assert.equal(learning.rows.check.length, 1);
      assert.equal(learning.rows.check[0].a, 1);
      assert(!JSON.stringify(learning).includes('once.test.cjs'));
      assert(await js("desk.learn({op:'simulate',key:'cost',high:true,era:state.learning.era}).then(()=>false,()=>true)"));
      await click('#learning');
      await click('#learnPanel [data-key=check]');
      await until("document.querySelector('.learnItem[aria-pressed=true]').dataset.key==='check'");
      await click('#learnToggle');
      await until("state.learning.muted.includes('check')");
      await click('#learnToggle');
      await until("!state.learning.muted.includes('check')");
      await click('#close');
      assert.equal((await js('desk.init()')).state.checks[0].result.code, 1);
      console.log(
        'PASS actual test evidence, project learning through sandboxed IPC and synthetic data rejection'
      );
      await click('#assistant');
      await until("!!document.querySelector('.asChoices button')");
      await click('.asVoice summary');
      await click('.asVoice .asLine button');
      assert(await js("document.querySelector('.asDevices').open"));
      await click('.asDevices button');
      await until("document.querySelector('.asFields select').options.length === 2");
      assert(await js("document.querySelector('.asVoice .primary').disabled"));
      await js(`(() => {
        const device = document.querySelector('.asFields select');
        device.value = 'E0A443';
        device.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await click('.asScopes input[value=verify]');
      await js("document.querySelector('.asFields label:last-child select').value='3'");
      const prompts = [];
      const confirm = dialog.showMessageBox;
      dialog.showMessageBox = (owner, details) => {
        prompts.push(details);
        return confirm(owner, details);
      };
      const countChecks = () => pilotWorkspace.journal.data.checks.length;
      const beforeVoice = countChecks();
      await click('.asVoice .primary');
      await until("document.querySelector('.asVoiceLive').innerText.includes('3회 남음')");
      assert.equal(countChecks(), beforeVoice);
      sayFromPhone('테스트 재실행');
      await until("document.querySelector('.asWaiting').innerText.includes('실행 확정')");
      assert.equal(countChecks(), beforeVoice);
      sayFromPhone('실행 확정');
      await until("document.querySelector('.asResult').innerText.includes('5건 중 3건 통과')");
      dialog.showMessageBox = confirm;
      assert.equal(countChecks(), beforeVoice + 1);
      assert.equal(prompts.length, 1);
      assert(prompts[0].detail.includes('E0A443') && prompts[0].detail.includes('once.test.cjs'));
      assert.equal(pilotWorkspace.journal.data.checks[0].result.code, 1);
      assert.deepEqual(fs.readFileSync(path.join(pilotPath, 'once.cjs')), pilotOriginal);
      assert(await js("document.querySelector('.asVoiceLive').innerText.includes('2회 남음')"));
      await click('.asVoiceLive button');
      await until("document.querySelector('.asVoiceLive').hidden");
      assert.equal((await js("desk.assistant({op:'view'})")).delegate, null);
      await click('.asDevices button:nth-of-type(2)');
      await until("document.querySelector('.asDevices button:nth-of-type(2)').hidden");
      await click('#close');
      console.log(
        'PASS one desktop grant, simulated phone consent, real Node rerun, receipt and revocation'
      );
      await click('.fullResult');
      await click('.ackValidation');
      await until("!document.querySelector('#dialog').open");
      assert.equal((await js('desk.init()')).state.checks[0].reviewed, true);
      await click('#validation .pilotReference');
      await until("!!document.querySelector('#judgment .enforceRun')");
      assert(await js("document.querySelector('#judgment').textContent.includes('고정 응답')"));
      await click('#judgment .enforceRun');
      await until(
        "!!document.querySelector('#dialog[open] #testEntry') && document.querySelector('#title').innerText.includes('변경안 비교 검증')"
      );
      await click('#actions .primary');
      await until("document.querySelector('#validation').innerText.includes('통과 · 3/5 → 5/5')");
      assert.deepEqual(fs.readFileSync(path.join(pilotPath, 'once.cjs')), pilotOriginal);
      assert.equal((await js('desk.init()')).state.testMatch, 'original');
      await click('#openBoard');
      await until(
        "document.querySelector('.judge-actions .primary')?.textContent.includes('변경안 적용')"
      );
      await click('.judge-actions .primary');
      await click('#actions .primary');
      await until("document.querySelector('#judgment').textContent.includes('적용 되돌리기')");
      assert.notDeepEqual(fs.readFileSync(path.join(pilotPath, 'once.cjs')), pilotOriginal);
      assert.equal((await js('desk.init()')).state.testMatch, 'target');
      await click('.judge-actions .wide');
      await click('#actions .primary');
      await until(
        "document.querySelector('.judge-actions .primary')?.textContent.includes('변경안 적용')"
      );
      assert.deepEqual(fs.readFileSync(path.join(pilotPath, 'once.cjs')), pilotOriginal);
      await js("desk.provider('codex')");
      assert.equal(await js('desk.recheck(latestRun.id)'), true);
      assert(await js("desk.review({}).then(()=>false,e=>e.message.includes('Claude Code'))"));
      await js("desk.provider('claude')");
      console.log('PASS local recheck under Codex without enabling Claude calls');
      await click('#openMonitor');
      console.log(
        'PASS real Node copies through Electron, project limits, reference comparison, explicit apply and reverse'
      );
      // Only exercise local intent, never the model or the protected launch path.
      // Headless Linux has no OS keyring. Keep the fixture scoped to this store.
      const directorStore = pilotWorkspace.director.store;
      const previousCipher = directorStore.cipher;
      try {
        if (process.platform === 'linux') {
          directorStore.cipher = {
            isEncryptionAvailable: () => true,
            encryptString: (s) => Buffer.from(Buffer.from(s).toString('base64')),
            decryptString: (b) => Buffer.from(b.toString(), 'base64').toString(),
          };
          pilotWorkspace.update();
        }
        await until("state.director?.persistent && !document.querySelector('#director').hidden");
        const before = (await js('desk.init()')).state;
        const goal = '동시 요청을 한 번만 처리하기';
        const direction = '비공개 기준을 우선해 줘.\n<b id="privateRule">운영 배포 금지</b>';
        assert(await js("document.getElementById('tryDirector').hidden"));
        await click('#director');
        assert(await js("document.getElementById('directorPreview').hidden"));
        assert.equal(await js('typeof desk.director'), 'function');
        for (const [field, value] of Object.entries({ Goal: goal, Direction: direction, Level: '0' }))
          await js(
            '(() => {const el=document.getElementById("director' +
              field +
              '");el.value=' +
              JSON.stringify(value) +
              ';el.dispatchEvent(new Event("input"))})()'
          );
        assert(await js("!document.querySelector('#directorSave').disabled"));
        await click('#directorSave');
        await until("state.director.level===0 && document.querySelector('#directorEntries details')");
        const saved = (await js('desk.init()')).state;
        assert.equal(saved.goal, goal);
        assert.equal(saved.director.direction, direction);
        assert.equal(saved.director.history[0].actor, 'user');
        assert.equal(saved.director.history[0].goal, goal);
        assert.equal(directorStore.load().direction, direction);
        assert(!saved.active && !saved.director.armed && !saved.director.busy);
        assert.deepEqual(saved.policy.charges, before.policy.charges);
        assert(!JSON.stringify(saved.events).includes('privateRule'));
        assert(
          await js(
            "document.querySelector('#directorEntries').textContent.includes('privateRule') && !document.querySelector('#privateRule') && document.querySelector('#directorBrief').disabled"
          )
        );
        const restore = {
          op: 'save',
          goal: before.goal,
          direction: before.director.direction,
          level: before.director.level,
          revision: before.director.revision,
        };
        assert(await js('desk.director(' + JSON.stringify(restore) + ').then(()=>false,()=>true)'));
        assert.equal((await js('desk.init()')).state.director.revision, saved.director.revision);
        await click('#directorReflection > summary');
        await js(
          "(() => {const el=document.getElementById('reflectReason');el.value='다중 인스턴스 재검증 기록';el.dispatchEvent(new Event('input'))})()"
        );
        await until("!document.getElementById('reflectSave').disabled");
        await click('#reflectSave');
        await until(
          "state.director.history[0]?.reason === '다중 인스턴스 재검증 기록' && document.querySelector('#directorHistory[open]') && !document.querySelector('#reflectReason').value"
        );
        const acknowledged = (await js('desk.init()')).state;
        assert.equal(directorStore.load().history[0].reason, '다중 인스턴스 재검증 기록');
        assert(!JSON.stringify(acknowledged.events).includes('다중 인스턴스 재검증 기록'));
        assert.deepEqual(acknowledged.policy.charges, before.policy.charges);
        assert(!acknowledged.director.armed && !acknowledged.active);
        console.log('PASS private decision saved without sending or billing a turn');
        await click('#close');
        restore.revision = acknowledged.director.revision;
        await js('desk.director(' + JSON.stringify(restore) + ')');
        assert.equal((await js('desk.init()')).state.goal, before.goal);
        console.log('PASS native autopilot local save, Korean multiline history and stale revision');
      } finally {
        directorStore.cipher = previousCipher;
        pilotWorkspace.update();
      }
      await click('#goalChecks');
      await click('#actions .primary');
      await js("document.querySelector('.criteriaForm textarea').value='비공개 승인 조건'");
      await click('#actions .primary');
      await until("!!document.querySelector('.criterionName')");
      await click('.criterionName');
      await js("document.querySelector('.criteriaForm textarea').value='개인 확인 근거'");
      await click('.chooseSource');
      await until("document.querySelector('.criterionSource select')?.length>1");
      await js(
        "const pickFile=document.querySelector('.criterionSource select');pickFile.value='once.cjs';pickFile.dispatchEvent(new Event('change'))"
      );
      await until("document.querySelector('.sourceDigest')?.textContent.includes('저장 전 재대조')");
      await click('[data-judgment=verified]');
      await until("document.querySelector('.criteriaList')?.textContent.includes('1/1 확인')");
      await click('#close');
      const initial = (await js('desk.init()')).state.criteria[0];
      assert.equal(initial.source.name, 'once.cjs');
      assert.match(initial.source.revision, /^[0-9a-f]{64}$/);
      assert.deepEqual(Object.keys(initial.source).sort(), ['name', 'revision']);
      const target = path.join(pilotPath, 'once.cjs');
      const original = fs.readFileSync(target);
      try {
        fs.appendFileSync(target, '\n// external edit\n');
        await click('#gitRefresh');
        await until("document.querySelector('#goalChecks').textContent.includes('재확인')");
      } finally {
        fs.writeFileSync(target, original);
      }
      await js('desk.git()');
      const after = (await js('desk.init()')).state.criteria[0];
      assert.equal(after.reason, 'file');
      assert.equal(after.status, 'stale');
      assert.equal(after.note, '개인 확인 근거');
      // The app also rechecks on returning from another editor. Deliver Electron's focus event
      // explicitly because the headless test has no window manager.
      await js(`(async () => {
        const {state}=await desk.init();
        const c=state.criteria[0];
        return desk.criterion({op:'verified',id:c.id,seq:state.seq,goal:state.goal,
          note:'개인 확인 근거',source:await desk.criterionSource(c.source.name)});
      })()`);
      await until("document.querySelector('#goalChecks').textContent.includes('1/1')");
      try {
        fs.appendFileSync(target, '\n// changed while away\n');
        win.emit('focus');
        await until("document.querySelector('#goalChecks').textContent.includes('재확인')");
      } finally {
        fs.writeFileSync(target, original);
      }
      await click('#handoff');
      const report = await js("document.querySelector('#dialog textarea').value");
      assert(report.includes('[재확인] 비공개 승인 조건') && !report.includes('개인 확인 근거'));
      await click('#close');
      console.log(
        'PASS user evidence binding, real Git refresh, external drift, no silent revalidation and limited handoff'
      );
      await click('#lensPolicy');
      await js("document.querySelector('#dialog textarea').value='검토 먼저'");
      await click('#actions .primary');
      await until("document.querySelector('#lensBrief').textContent.includes('검토 먼저')");
      await click('#openBoard');
      console.log('PASS session preference via sandboxed preload');
      console.log('PASS fresh pilot repository, user guide and scoped delegation defaults');
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [pilotPath] });
      await click('#project');
      await until("document.querySelector('.jumpSearch')");
      await js(
        "document.querySelector('.jumpSearch').value='프로젝트 추가';document.querySelector('.jumpSearch').dispatchEvent(new Event('input'))"
      );
      await click('.jumpChoice');
      await until(
        "!document.querySelector('#dialog').open && !document.querySelector('#guide').hidden && !document.querySelector('#board').hidden"
      );
      assert.equal((await js('desk.worklist()')).items.length, 1);
      await js("desk.task({op:'add',title:'비공개 작업',reason:'내 상황',waiting:false})");
      await js("desk.note('첫 폴더의 메모')");
      const firstId = (await js('desk.worklist()')).self;
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [cwd] });
      assert(await js('desk.open().then(()=>false,e=>e.message.includes("상위"))'));
      const second = path.join(cwd, '프로젝트 B');
      fs.mkdirSync(second);
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [second] });
      await js('desk.open()');
      assert.equal(win.contentView.children.length, 1);
      const child = win.contentView.children[0].webContents;
      const childJS = (expr) => child.executeJavaScript(expr, true);
      assert.equal(await childJS('typeof window.require'), 'undefined');
      assert.equal((await childJS('desk.init()')).state.cwd, fs.realpathSync(second));
      const projects = await childJS('desk.worklist()');
      assert.equal(projects.items.length, 2);
      assert(!JSON.stringify(projects).includes('비공개 작업'));
      assert(!JSON.stringify(projects).includes('privateRule'));
      assert(
        await js(
          "desk.director({op:'defer',revision:state.director.revision}).then(()=>false,e=>e.message.includes('현재 프로젝트'))"
        )
      );
      assert(!/비공개 승인 조건|개인 확인 근거|once\.cjs/.test(JSON.stringify(projects)));
      assert(
        await js(
          "desk.criterion({op:'add',title:'뒤에서 기록'}).then(()=>false,e=>e.message.includes('현재 프로젝트'))"
        )
      );
      assert(!JSON.stringify(projects).includes('내 상황'));
      assert(!JSON.stringify(projects).includes('첫 폴더'));
      assert(!JSON.stringify(projects).includes(cwd));
      assert(await js("desk.note('백그라운드 기록').then(()=>false,()=>true)"));
      assert(await js("desk.validate({}).then(()=>false,e=>e.message.includes('현재 프로젝트'))"));
      assert(
        await js(
          "desk.limits({limit:0,strict:false}).then(()=>false,e=>e.message.includes('현재 프로젝트'))"
        )
      );
      assert(await js('desk.switchWork({id:"bad"}).then(()=>false,()=>true)'));
      const hostA = opened.get(fs.realpathSync(pilotPath));
      const hostB = opened.get(fs.realpathSync(second));
      assert.notEqual(hostA.flight.meter, hostB.flight.meter);
      hostB.routing.cipher = routing.cipher;
      hostB.routing.probe = routing.probe;
      hostB.routing.same = routing.same;
      assert.equal(
        (await childJS("desk.routeSave({scope:'personal',domain:'',profile:'keep'})")).kind,
        'personal'
      );
      {
        // An account save holds its own project, new projects and other saves. The
        // rest of the app keeps working: another project can come forward meanwhile.
        const save = hostB.routing.save;
        const gate = Promise.withResolvers();
        hostB.routing.save = async function (...args) {
          await gate.promise;
          return save.apply(this, args);
        };
        const pendingSave = childJS(
          "desk.routeSave({scope:'personal',domain:'',profile:'keep'}).then(r=>r.scope,e=>'error:'+e.message)"
        );
        for (let n = 0; n < 100 && !hostB.routing.busy; n++) await wait(20);
        assert(hostB.routing.busy);
        assert.match(
          await childJS("desk.closeWork().then(()=>'closed',e=>e.message)"),
          /계정 설정을 처리하는 중/
        );
        assert.equal(
          await childJS("desk.switchWork({id:'" + firstId + "'}).then(()=>true,e=>e.message)"),
          true
        );
        assert.match(
          await js("desk.open().then(()=>'opened',e=>e.message)"),
          /계정 설정 저장이 끝난 뒤/
        );
        gate.resolve();
        assert.equal(await pendingSave, 'personal');
        assert(!hostB.routing.busy);
        hostB.routing.save = save;
        await js("desk.switchWork({id:'" + projects.self + "'})");
        console.log('PASS an account save holds its project and new projects, not switching');
      }
      const fake = (host) => {
        const writes = [];
        // These PTYs stand in for already authenticated personal sessions.
        // Grant the same route the host would bind on actual session start.
        host.coreAuthority = host.routing.pinClaude();
        host.pty = {
          write: (q) => writes.push(q),
          resize() {},
          kill() {
            host.pty = null;
          },
        };
        host.phase = 'ready';
        host.seen = true;
        host.update();
        return writes;
      };
      const bufferA = fake(hostA);
      const bufferB = fake(hostB);
      hostA.send('data', 'private-A\r\n');
      hostB.send('data', 'private-B\r\n');
      await js("desk.input('wrong')");
      await childJS("desk.input('only B')");
      hostA.phase = 'approval';
      hostA.record('PermissionRequest');
      const pending = (await childJS('desk.worklist()')).items.find((x) => x.id === firstId);
      assert.equal(pending.label, '권한 확인');
      assert.equal(pending.delta, 1);
      await until("term.buffer.active.getLine(0).translateToString(true)==='private-A'");
      assert.equal(await childJS('term.buffer.active.getLine(0).translateToString(true)'), 'private-B');
      await childJS("document.querySelector('[data-tab=log]').click()");
      assert(
        await childJS(
          "document.querySelector('#term').offsetHeight>0 && document.querySelectorAll('.xterm').length===1"
        )
      );
      await childJS("document.querySelector('#handoff').click()");
      assert(await childJS("!document.querySelector('#dialog textarea').value.includes('private-')"));
      await childJS("document.querySelector('#dialog textarea').value='private-team-fixture'");
      await childJS("document.querySelector('#shareTeam').click()");
      const teamMarkdown = await childJS("document.querySelector('#teamReport').value");
      assert(teamMarkdown.startsWith('## 팀 공유용 요약'));
      assert(
        !teamMarkdown.includes('private-') &&
          !teamMarkdown.includes(second) &&
          !teamMarkdown.includes('프로젝트 B')
      );
      assert(await childJS("document.querySelector('#teamReport').readOnly"));
      await childJS("document.querySelector('#sharePrivate').click()");
      assert.equal(
        await childJS("document.querySelector('#dialog textarea').value"),
        'private-team-fixture'
      );
      console.log('PASS private handoff stays out of team Markdown and original draft survives');
      await childJS("document.querySelector('#close').click()");
      assert.deepEqual(bufferA, []);
      assert.deepEqual(bufferB, ['only B']);
      assert(pending.signals.includes('approval'));
      assert(!JSON.stringify(pending).includes('private-'));
      const navigate = (params) =>
        childJS(
          'desk.switchWork(' + JSON.stringify({ id: firstId, ...params }) + ').then(()=>true,()=>false)'
        );
      assert.equal(await navigate({ signal: 'apply' }), false);
      assert.equal(await navigate({ signal: 'approval', target: 'board' }), false);
      hostA.phase = 'ready';
      hostA.update();
      assert.equal(await navigate({ signal: 'approval' }), false);
      assert.equal(win.contentView.children[0].webContents, child);
      hostA.phase = 'approval';
      hostA.update();
      await childJS('workUI.fetchList()');
      await childJS('deskUI.inbox(true)');
      const issues = await childJS("document.querySelector('#inboxRows').innerText");
      assert(issues.includes('권한 확인') && !/private-|비공개 작업|첫 폴더의 메모/.test(issues));
      await childJS("document.querySelector('[data-issue=approval]').click()");
      await until("tab==='term' && document.querySelector('#board').hidden");
      assert.equal(win.contentView.children.length, 0);
      assert.deepEqual(bufferA, []);
      assert.equal(hostA.phase, 'approval');
      await click('#openBoard');
      await js("desk.switchWork({id:'" + projects.self + "'})");
      assert.equal(win.contentView.children[0].webContents, child);
      console.log(
        'PASS cross-project queue rechecks stale and forged targets without writing to the terminal'
      );
      // Exercise the production meter and sandboxed renderer with no model or system clock changes.
      assert.equal(hostB.flight.meter, hostA.flight.meter);
      hostB.flight.enabled = true;
      const now = Date.now();
      const signal = (used) =>
        hostB.flight.meter.sample({
          five_hour: { used_percentage: used, resets_at: Math.floor(now / 1000) + 7200 },
          seven_day: { used_percentage: 30, resets_at: Math.floor(now / 1000) + 86400 },
        });
      signal(20);
      const flight = hostB.flight;
      const session = require('node:crypto').randomUUID();
      require('../src/core/claude-owner.cjs').remember(hostB, session);
      hostB.journal.set({ session, goal: 'private-forecast' });
      if (process.platform === 'linux')
        flight.cipher = {
          isEncryptionAvailable: () => true,
          encryptString: (s) => Buffer.from(Buffer.from(s).toString('base64')),
          decryptString: (b) => Buffer.from(b.toString(), 'base64').toString(),
        };
      const arm = () =>
        flight.arm(
          {
            max: 3,
            reserve: 15,
            wake: false,
            direction: 'private-direction',
            fallback: '',
          },
          () => true
        );
      assert.equal(hostB.snapshot().resumeBlocked, '');
      assert(arm());
      flight.observe({ kind: 'PermissionRequest', session });
      hostB.update();
      await childJS("document.querySelector('#autopilot').click()");
      const attr = (key) => childJS("document.querySelector('#flightHorizon').dataset." + key);
      assert.equal(await attr('normal'), '3');
      assert.equal(await attr('stop'), 'approval');
      assert.equal(await childJS("document.querySelectorAll('#flightHistory button').length"), 2);
      assert.match(await childJS("document.querySelector('#flightEvidence').textContent"), /권한 확인/);
      await childJS("document.querySelector('#flightHistory button[data-kind=arm]').click()");
      assert.equal(
        await childJS("document.querySelector('#flightHistory [aria-pressed=true]').dataset.kind"),
        'arm'
      );
      assert(!/private-|history|intent/.test(JSON.stringify(await childJS('desk.worklist()'))));
      assert(!/private-/.test(await childJS("document.querySelector('#flightHistory').textContent")));
      assert.deepEqual(bufferB, ['only B']);
      console.log(
        'PASS checkpoint decisions and projected turns through IPC without terminal input or peer disclosure'
      );
      assert.equal(await childJS("document.querySelector('.flightAdvice').dataset.level"), 'normal');
      await childJS("document.querySelector('#flightDirection').value='비공개 방향'");
      await childJS("document.querySelector('#flightWake').click()");
      const forecastText = () => childJS("document.querySelector('#flightHorizon').textContent");
      // An independent team holds the final Claude assessment. The open
      // forecast must honor both its amount and its higher safety floor.
      const { Meter, holdDelegation } = require('../src/core/meter.cjs');
      const peerCodex = new Meter('codex');
      const sampleAt = Date.now();
      peerCodex.sample(
        {
          five_hour: {
            used_percentage: 10,
            resets_at: Math.floor(sampleAt / 1000) + 7200,
            minutes: 300,
          },
          seven_day: {
            used_percentage: 10,
            resets_at: Math.floor(sampleAt / 1000) + 86400,
            minutes: 10080,
          },
        },
        sampleAt
      );
      const peerHold = holdDelegation(
        { claude: hostA.flight.meter, codex: peerCodex },
        { claude: 1, codex: 3 },
        25,
        sampleAt
      );
      const meterText = () => childJS("document.querySelector('.flightMeters').textContent");
      const waitMeter = async (text) => {
        for (let i = 0; i < 150; i++) {
          if ((await meterText()).includes(text)) return;
          await wait(20);
        }
        throw Error('Timed out waiting for meter value ' + text);
      };
      let heldView;
      try {
        await waitMeter('협업 보호분');
        const display = await meterText();
        assert.match(display, /협업 보호분 4%p/);
        assert.match(display, /현재 안전 여유 25%/);
        assert.match(display, /76%/);
        signal(93);
        await waitMeter('사용 93%');
        const heldForecast = await forecastText();
        assert.match(heldForecast, /협업 보호분/);
        assert.doesNotMatch(heldForecast, /복귀 후보/);
        heldView = flight.view();
      } finally {
        peerHold.release();
      }
      await waitMeter('5시간 잔여7%');
      assert.doesNotMatch(await meterText(), /협업 보호분/);
      // Releasing a peer hold cannot restore the cancelled grant.
      assert.doesNotMatch(await forecastText(), /복귀 후보|협업 보호분/);
      assert(!flight.armed);
      assert.equal(await attr('normal'), '0');
      assert.equal(await attr('stop'), 'wait');
      assert.equal(
        await childJS("document.querySelector('#flightHistory [aria-pressed=true]').dataset.kind"),
        'arm'
      );
      assert.equal(await childJS("document.querySelector('.flightAdvice').dataset.level"), 'wait');
      assert.equal(await childJS("document.querySelector('#flightDirection').value"), '비공개 방향');
      assert(await childJS("document.querySelector('#flightSubmit').disabled"));
      assert(!JSON.stringify(await childJS('desk.worklist()')).includes('비공개 방향'));
      assert.equal(hostA.flight.view().level, 'wait');
      assert.throws(() => hostA.flight.guard('review'));
      await childJS("document.querySelector('#close').click()");
      // Replay the held reading inside a grace-period snapshot. The actual
      // 8-second transition and terminal lifetime are tested in flight.test.
      const snapshot = flight.snapshot;
      try {
        const clearView = flight.view();
        const note = '8초 후 대화 세션을 대기 상태로 전환합니다.';
        let view = heldView;
        let wakeAt = clearView.wake;
        flight.snapshot = () => {
          const saved = snapshot.call(flight);
          return {
            ...saved,
            armed: true,
            status: 'cooldown',
            wakeAt,
            view,
            note,
            point: { ...saved.point, status: 'cooldown', note },
            history: [...saved.history, { ...saved.history.at(-1), kind: 'cooldown', wakeAt }],
          };
        };
        const read = (selector) => childJS(`document.querySelector('${selector}').textContent`);
        const expectText = async (selector, pattern) => {
          for (let i = 0; i < 100 && !pattern.test(await read(selector)); i++) await wait(20);
          assert.match(await read(selector), pattern);
        };
        hostB.update();
        const header = '#autopilot .flightHead';
        await expectText(header, /복귀 보류/);
        assert.doesNotMatch(await read(header), /대기 전환|\d+:\d+/);
        assert.match(await childJS("document.querySelector('#autopilot').title"), /협업 보호분/);
        await childJS("document.querySelector('#autopilot').click()");
        const checkHold = async (reason) => {
          for (const selector of ['.flightAdvice', '#flightHorizon', '.flightStatus']) {
            const hint = await read(selector);
            assert.match(hint, reason);
            assert.doesNotMatch(hint, /8초 후|복귀 예정|복귀 후보/);
          }
          assert.doesNotMatch(await read('.flightPoint'), /8초 후/);
          assert.match(await read('#flightEvidence'), /당시 복귀 후보/);
          assert.doesNotMatch(await read('#autopilot .flightNext'), /복귀 예정|복귀 후보/);
        };
        await checkHold(/협업 보호분/);
        view = clearView;
        hostB.update();
        await expectText(header, /대기 전환 중/);
        assert.match(await read('#flightHorizon'), /복귀 후보/);
        wakeAt -= 60000;
        hostB.update();
        await expectText(header, /복귀 보류/);
        await checkHold(/최신 사용률/);
        await childJS("document.querySelector('#close').click()");
        await childJS("document.querySelector('#inbox').click()");
        await childJS("document.querySelector('#scopeHere').click()");
        await expectText('#inboxRows', /복귀 보류 · 조건 변경/);
        view = heldView;
        hostB.update();
        await expectText('#inboxRows', /복귀 보류 · 협업 보호분/);
        assert.doesNotMatch(await read('#inboxRows'), /8초 후|자동 복귀 확인|조건 변경/);
        await childJS("document.querySelector('#close').click()");
      } finally {
        flight.snapshot = snapshot;
      }
      hostB.flight.enabled = false;
      hostB.update();
      console.log(
        'PASS live subscription updates, shared quota hold, direction preservation and worklist privacy'
      );
      hostB.auto.set(true, 3);
      hostA.auto.set(true, 1);
      hostA.update();
      hostB.update();
      dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false });
      assert.equal(await childJS('desk.pauseAll()'), false);
      assert(hostA.auto.armed && hostB.auto.armed);
      dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
      assert.equal(await childJS('desk.pauseAll()'), true);
      assert(!hostA.auto.armed && !hostB.auto.armed);
      console.log(
        'PASS two simulated PTYs through real renderer IPC, background output, foreground-only input, aggregate reservation control'
      );
      // A native question does not hold the event loop. Only one is shown at a
      // time, and one whose project leaves the foreground closes as cancelled.
      hostB.auto.set(true, 3);
      hostA.auto.set(true, 1);
      const shown = [];
      dialog.showMessageBox = (owner, options) =>
        new Promise((resolve) => {
          const answer = (response) => resolve({ response, checkboxChecked: false });
          options.signal.addEventListener('abort', () => answer(options.cancelId));
          shown.push({ options, answer });
        });
      const asked = async (n) => {
        for (let i = 0; i < 200 && shown.length < n; i++) await wait(10);
        assert.equal(shown.length, n);
      };
      const firstPause = childJS('desk.pauseAll()');
      await asked(1);
      assert.equal(await childJS('desk.init().then(()=>true)'), true);
      const secondPause = childJS('desk.pauseAll()');
      await wait(400);
      assert.equal(shown.length, 1);
      shown[0].answer(0);
      assert.equal(await firstPause, false);
      await asked(2);
      assert(hostA.auto.armed && hostB.auto.armed);
      await childJS("desk.switchWork({id:'" + firstId + "'})");
      assert.equal(await Promise.race([secondPause, wait(3000).then(() => 'still open')]), false);
      assert(shown[1].options.signal.aborted);
      assert(hostA.auto.armed && hostB.auto.armed);
      await js("desk.switchWork({id:'" + projects.self + "'})");
      assert.equal(win.contentView.children[0].webContents, child);
      dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
      assert.equal(await childJS('desk.pauseAll()'), true);
      assert(!hostA.auto.armed && !hostB.auto.armed);
      console.log(
        'PASS native questions keep IPC running, open one at a time and close when the project leaves'
      );
      // An invalid request is refused before any question opens.
      let questioned = 0;
      dialog.showMessageBox = async () => {
        questioned++;
        return { response: 1, checkboxChecked: false };
      };
      assert(
        await childJS(
          "desk.limits({limit:7,strict:false}).then(()=>false,e=>e.message.includes('한도'))"
        )
      );
      const capabilities = hostB.cap;
      hostB.cap = { ...capabilities, review: false };
      assert(await childJS("desk.arm(3).then(()=>false,e=>e.message.includes('Claude Code'))"));
      hostB.cap = capabilities;
      assert.equal(questioned, 0);
      assert(!hostB.auto.armed);
      dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
      console.log('PASS an invalid limit or review reservation is refused before any question');

      await childJS("desk.note('두 번째 폴더')");
      await childJS("desk.task({op:'add',title:'검토 요청',reason:'',waiting:true})");
      await childJS("desk.switchWork({id:'" + firstId + "'})");
      assert.equal(win.contentView.children.length, 0);
      assert.equal((await js('desk.init()')).state.tasks[0].title, '비공개 작업');
      assert(!(await js('JSON.stringify(state)')).includes('두 번째 폴더'));
      assert.equal(await js("document.querySelector('#board').hidden"), false);
      await until("!document.querySelector('#returnInfo').hidden");
      await click('#returnInfo');
      assert(await js("!!document.querySelector('.recap')"));
      await click('#close');
      const cursor = (await js('desk.init()')).state.seq;
      await assert.rejects(js('desk.read({through:' + (cursor + 1) + '})'));
      await js("desk.note('새로 도착한 기록')");
      await js('desk.read({through:' + cursor + '})');
      await js('desk.read({through:0})');
      await until('state.read===' + cursor + '&&state.seq>state.read');
      assert(await js("document.querySelector('#returnInfo').textContent.includes('새 기록 1건')"));
      await js('desk.read({through:state.seq})');
      await until(
        "document.querySelector('#returnInfo').hidden && document.querySelector('#returnStrip').hidden"
      );
      console.log('PASS bounded read cursor, concurrent arrival and explicit acknowledgement');
      assert.equal((await js('desk.worklist()')).cueEnabled, false);
      await click('#display');
      await until("document.getElementById('taskbarCue')?.value==='off'");
      await js("document.getElementById('taskbarCue').value='on'");
      await click('#actions .primary');
      await until("!document.getElementById('dialog').open");
      assert.equal((await childJS('desk.worklist()')).cueEnabled, true);
      await assert.rejects(js('desk.attentionCue({previous:false,enabled:false})'));
      await assert.rejects(js('desk.attentionCue({previous:true,enabled:1})'));
      await assert.rejects(childJS('desk.attentionCue({previous:true,enabled:false})'));
      await click('#display');
      await until("document.getElementById('taskbarCue')?.value==='on'");
      await click('#actions button');
      await click('#actions .primary');
      await until("!document.getElementById('dialog').open");
      assert.equal((await childJS('desk.worklist()')).cueEnabled, false);
      console.log('PASS opt-in taskbar cue, shared settings, stale and hidden updates rejected');
      await js("desk.input('only A')");
      await childJS("desk.input('wrong B')");
      await js('desk.init()');
      await childJS('desk.init()');
      assert.deepEqual(bufferA, ['only A']);
      assert.deepEqual(bufferB, ['only B']);
      hostA.pty = null;
      hostA.phase = 'idle';
      hostA.update();
      hostB.pty = null;
      hostB.phase = 'idle';
      hostB.update();
      await js("desk.switchWork({id:'" + projects.self + "'})");
      assert.equal(win.contentView.children[0].webContents, child);
      assert.equal((await childJS('desk.init()')).state.tasks[0].title, '검토 요청');
      dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false });
      assert.equal(await childJS('desk.closeWork()'), false);
      // A patch that starts while the question is open stops the close.
      dialog.showMessageBox = async () => {
        hostB.batch.locked = true;
        return { response: 1, checkboxChecked: false };
      };
      assert(await childJS("desk.closeWork().then(()=>false,e=>e.message.includes('패치'))"));
      hostB.batch.locked = false;
      assert(!hostB.disposed);
      dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
      await closeAndObserve(child);
      await until("document.querySelectorAll('#workList button').length===1");
      assert.equal(win.contentView.children.length, 0);
      await js('desk.open()');
      const fresh = win.contentView.children[0].webContents;
      assert.equal((await fresh.executeJavaScript('desk.init()')).state.tasks[0].title, '검토 요청');
      await closeAndObserve(fresh);
      await until("document.querySelectorAll('#workList button').length===1");
      console.log(
        'PASS simultaneous projects, foreground gating, private summaries, same root reuse, overlap rejection, close and restore'
      );

      await click('#newRun');
      await until(
        "document.querySelector('#dialog').open && !!document.querySelector('.scope-picker label')"
      );
      await click('#close');
      await click('#openMonitor');
      await click('#openTerm');
      await click('[data-tab=log]');
      await click('#note');
      const noteSeq = hostA.journal.data.seq;
      const noteValue = "document.querySelector('#dialog textarea').value";
      const alertText = "document.querySelector('#dialog #body [role=alert]')?.innerText";
      await js(noteValue + "='token=fixture'");
      await click('#actions button');
      await until(alertText + ".includes('인증 정보')");
      assert.equal(await js(noteValue), 'token=fixture');
      assert.equal(hostA.journal.data.seq, noteSeq);
      const obstruction = hostA.journal.file + '.tmp';
      fs.mkdirSync(obstruction);
      try {
        await js(noteValue + "='한글 판단 기록 <img src=x>'");
        await js("document.querySelector('#dialog textarea').setSelectionRange(3, 5)");
        await click('#actions button');
        await until(alertText + ".includes('저장하지 못했습니다')");
        assert.equal(hostA.journal.data.seq, noteSeq);
        assert.equal(await js(noteValue), '한글 판단 기록 <img src=x>');
        assert(
          await js(
            "document.querySelector('#dialog').open && document.activeElement.selectionStart===3 && document.activeElement.selectionEnd===5"
          )
        );
      } finally {
        fs.rmdirSync(obstruction);
      }
      await click('#actions button');
      await until("document.querySelector('#timeline').innerText.includes('한글 판단 기록')");
      await until("!document.querySelector('#dialog').open");
      assert.equal(hostA.journal.data.seq, noteSeq + 1);
      console.log('PASS rejected and failed note saves preserve the draft and selection until one successful retry');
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
      // The desk may write to the clipboard. A remote page keeps every permission denied.
      wc.focus();
      assert.match(
        await wc.executeJavaScript(
          "navigator.clipboard.writeText('remote').then(()=>'copied',e=>e.name+': '+e.message)",
          true
        ),
        /^NotAllowedError: .*permission denied/i
      );
      // A remote page cannot raise native dialogs over the desk, whose own native
      // confirmations carry authority, and cannot hold the reader on its page.
      assert.equal(
        await Promise.race([
          // Electron never implements prompt(); alert and confirm would open native dialogs.
          wc.executeJavaScript("alert('x'); confirm('y') === false", true),
          wait(3000).then(() => 'a dialog blocked the page'),
        ]),
        true
      );
      await wc.executeJavaScript(
        "addEventListener('beforeunload', (e) => { e.preventDefault(); e.returnValue = ''; }); true",
        true
      );
      const next = 'https://docs.weave.invalid/next';
      await js('document.querySelector("#url").value=' + JSON.stringify(next));
      await click('#go');
      for (let n = 0; n < 75 && wc.getURL() !== next; n++) await wait(40);
      assert.equal(wc.getURL(), next);
      assert.notEqual(win.webContents.session, wc.session);
      await click('#openHandbook');
      for (let n = 0; n < 50 && win.contentView.children.length; n++) await wait(30);
      assert.equal(win.contentView.children.length, 0);
      await click('#hbReturn');
      for (let n = 0; n < 50 && !win.contentView.children.length; n++) await wait(30);
      assert.equal(win.contentView.children[0]?.webContents, wc);
      assert.equal(await wc.executeJavaScript('typeof window.desk'), 'undefined');
      console.log('PASS help detaches the HTTPS view and returns to the same isolated page');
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
      await click('#openMonitor');
      await click('#openTerm');
      await click('[data-tab=term]');
      for (let n = 0; n < 75 && win.contentView.children.length !== 0; n++) await wait(40);
      assert.equal(win.contentView.children.length, 0);
      console.log('PASS isolated HTTPS fixture, no desktop bridge and detach');
      await click('#health');
      await until("document.querySelector('#liveReadiness .check')");
      const readiness = await js("document.querySelector('#liveReadiness').textContent");
      assert.match(readiness, /업무 범위와 계정/);
      assert(!/private-|한글 판단 기록/.test(readiness));
      await click('#close');
      console.log('PASS environment shows account and session readiness without private text');
      await click('#health');
      await click('#actions button:last-child');
      await until("!document.querySelector('#timeline').innerText.includes('한글 판단 기록')");
      assert.equal((await js('desk.init()')).state.criteria.length, 0);
      assert.equal((await js('desk.init()')).state.learning.rows.check.length, 0);
      assert.equal((await js('desk.init()')).state.director.history.length, 0);
      assert(!fs.existsSync(directorStore.file));
      console.log('PASS local IPC, project open, literal text, journal, URL rejection and purge');
      await click('#health');
      await click('#actions button:first-child');
      await click('#actions .primary');
      await until("document.querySelector('.diagnose')?.textContent.includes('PASS · 변경안')");
      assert(
        await js("document.querySelector('.diagnose').textContent.includes('PASS · 비교와 복구')")
      );
      console.log(
        'PASS integrated offline patch, comparison and recovery diagnostics through Electron'
      );
      await click('#close');
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [second] });
      await js('desk.open()');
      const remaining = win.contentView.children[0].webContents;
      await remaining.executeJavaScript("desk.switchWork({id:'" + firstId + "'})");
      await closeAndObserve(win.webContents, true);
      assert.equal(win.contentView.children[0].webContents, remaining);
      assert.equal((await remaining.executeJavaScript('desk.worklist()')).items.length, 1);
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [pilotPath] });
      await remaining.executeJavaScript('desk.open()');
      await until("document.querySelectorAll('#workList button').length===2");
      assert.equal((await js('desk.init()')).state.name, path.basename(pilotPath));
      assert.equal(win.contentView.children.length, 0);
      console.log(
        'PASS close first project with another running, reuse primary view and preserve peer'
      );
      const frames = [win.webContents, remaining];
      let liveFrame = win.webContents;
      for (let i = 2; i < 5; i++) {
        const folder = path.join(cwd, '작업 ' + i);
        fs.mkdirSync(folder);
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
        await liveFrame.executeJavaScript('desk.open()');
        liveFrame = win.contentView.children[0].webContents;
        frames.push(liveFrame);
      }
      const ids = [],
        hosts = [];
      for (const frame of frames) {
        const root = await frame.executeJavaScript('desk.init().then(d=>d.state.cwd)');
        const view = await frame.executeJavaScript('desk.worklist()');
        assert.equal(view.items.length, 5);
        ids.push(view.self);
        hosts.push(opened.get(fs.realpathSync(root)));
        for (let n = 0; n < 100; n++) {
          if (await frame.executeJavaScript('!!term?.buffer?.active')) break;
          await wait(25);
        }
      }
      assert.equal(new Set(ids).size, 5);
      for (const [i, host] of hosts.entries()) host.send('data', '\r\nBEGIN-' + i + '\r\n');
      for (let k = 0; k < 4096; k++)
        for (const host of hosts) host.send('data', k % 64 === 63 ? '끝\r\n' : '가');
      for (const [i, host] of hosts.entries()) {
        host.send('data', 'DONE-' + i + '\r\n');
        host.update();
      }
      for (const [i, frame] of frames.entries()) {
        await liveFrame.executeJavaScript('desk.switchWork({id:' + JSON.stringify(ids[i]) + '})');
        liveFrame = frame;
        let tail = '';
        for (let n = 0; n < 100; n++) {
          tail = await liveFrame.executeJavaScript(
            "WeaveLens.screen(term.buffer.active).lines.join('\\n')"
          );
          if (tail.includes('DONE-' + i)) break;
          await wait(25);
        }
        assert(tail.includes('BEGIN-' + i));
        assert(tail.includes('DONE-' + i));
        assert.equal((tail.match(/DONE-\d/g) || []).length, 1);
        assert.equal((tail.match(/끝/g) || []).length, 64);
        assert.equal((tail.match(/가/g) || []).length, 63 * 64);
      }
      console.log('PASS five project views, interleaved Korean output and isolated terminal buffers');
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
