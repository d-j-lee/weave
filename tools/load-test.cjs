'use strict';
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path'),
  assert = require('node:assert/strict');
// Keep cleanup outside the renderer processes. This test opens five local
// workspaces and injects deterministic output. No shell or model is invoked.
if (!process.versions.electron) {
  const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'Weave 부하 ')));
  const flags = process.platform === 'linux' ? ['--ozone-platform=headless', '--disable-gpu'] : [];
  try {
    const child = require('node:child_process').spawnSync(require('electron'), [...flags, __filename], {
      stdio: 'inherit',
      timeout: 180000,
      env: { ...process.env, WEAVE_LOAD_ROOT: tmp },
    });
    if (child.error) throw child.error;
    assert.equal(child.status, 0, 'Electron failed');
    assert(fs.existsSync(path.join(tmp, 'passed')), 'App quit before all workspaces were checked');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
  }
  return;
}
const { app, dialog } = require('electron');
const { setTimeout: sleep } = require('node:timers/promises');
const { monitorEventLoopDelay } = require('node:perf_hooks');
const base = fs.realpathSync(process.env.WEAVE_LOAD_ROOT);
fs.mkdirSync(path.join(base, 'profile'));
app.setPath('userData', path.join(base, 'profile'));
if (process.platform === 'linux') app.requestSingleInstanceLock = () => true;
const { Journal } = require('../src/core/journal.cjs');
const prod = require('../src/core/workspace.cjs');
const policy = require('../src/core/policy.cjs');
policy.binaries = () => ({});
const hosts = [],
  frames = [],
  ids = [];
prod.Workspace = class extends prod.Workspace {
  constructor(o) {
    super({
      ...o,
      bin: { claude: 'unused-stub' },
      ptyFactory: () => ({
        onData(fn) {
          this.feed = fn;
        },
        onExit() {},
        write() {},
        kill() {},
        resize() {},
      }),
      childFactory: () => assert.fail('unexpected subprocess'),
    });
    hosts.push(this);
  }
};
const until = async (fn) => {
  for (let i = 0; i < 1000; i++) {
    if (await fn()) return;
    await sleep(20);
  }
  throw Error('timeout: ' + fn.toString());
};
function fail(e) {
  console.error('Load failed', e);
  app.exit(1);
}
dialog.showErrorBox = (title, t) => fail(t);
dialog.showMessageBoxSync = (_, opts) => {
  assert(opts.message.includes('신뢰'));
  return 2;
};
const N = 5,
  B = 120,
  L = 200,
  rounds = 2;
const runJs = (i, s) => frames[i].executeJavaScript(s, true);
const untilTime = setTimeout(() => fail('time limit'), 150000);
const mem = () =>
  Math.round(app.getAppMetrics().reduce((n, p) => n + p.memory.workingSetSize, 0) / 1024);
const stats = (a) => {
  a = a.slice().sort((a, b) => a - b);
  return {
    n: a.length,
    p50: +a[Math.floor(0.5 * a.length)].toFixed(2),
    p95: +a[Math.floor(0.95 * a.length)].toFixed(2),
    max: +a.at(-1).toFixed(2),
  };
};
async function run(win) {
  frames.push(win.webContents);
  await until(() => runJs(0, "!document.querySelector('#welcome').hidden"));
  for (let i = 0; i < N; i++) {
    const dir = path.join(base, '프로젝트' + i);
    fs.mkdirSync(dir);
    dialog.showOpenDialogSync = () => [dir];
    if (!i) await runJs(0, "document.getElementById('choose').click()");
    else {
      await runJs(i - 1, 'desk.open()');
      frames.push(win.contentView.children[0].webContents);
    }
    await until(() => runJs(i, '!!term?.buffer?.active'));
    const id = await runJs(i, 'desk.worklist().then(x=>x.self)');
    ids.push(id);
    assert.equal(hosts[i].cwd, dir);
    const h = hosts[i];
    h.start({ observer: false, cols: 100, rows: 24 }, undefined, h.routing.pinClaude());
    await until(() => runJs(i, 'state.active'));
    await runJs(
      i,
      `(()=>{
        const write=term.write.bind(term);
        window.traffic={seen:0,bad:0,raw:0};
        let text='';
        term.write=(x,cb)=>{
          text+=x;
          for(let pos;(pos=text.indexOf('\\r\\n'))>=0;){
            const line=text.slice(0,pos);
            text=text.slice(pos+2);
            if(line.includes('RAW_')){
              traffic.raw++;
              if(!line.includes('RAW_${i}#'+String(traffic.seen).padStart(6,'0')+' 한글'))traffic.bad++;
              traffic.seen++;
            }
          }
          write(x,cb);
        }
    })()`
    );
  }
  assert.equal(new Set(ids).size, N);
  let front = N - 1;
  await sleep(350);
  const initial = mem();
  let peak = initial;
  const timer = setInterval(() => (peak = Math.max(peak, mem())), 250);
  const tick = monitorEventLoopDelay({ resolution: 10 });
  tick.enable();
  const pings = [],
    switches = [],
    journalSaves = [];
  const start = performance.now();
  for (let pass = 0; pass < rounds; pass++) {
    const begin = performance.now();
    for (let b = 0; b < B; b++) {
      for (let j = 0; j < L; j++) {
        const num = String((pass * B + b) * L + j).padStart(6, '0');
        for (let i = 0; i < N; i++)
          hosts[i].pty.feed('\x1b[36mRAW_' + i + '#' + num + ' 한글\x1b[0m\r\n');
      }
      for (let i = 0; i < N; i++) {
        const h = hosts[i];
        for (let k = 0; k < 3; k++) {
          const t = performance.now();
          h.record('Note', { message: 'NOTE_' + i + '#' + ((pass * B + b) * 3 + k) }, true);
          journalSaves.push(performance.now() - t);
        }
        if ((b + 1) % 4 === 0 || b === B - 1) h.update();
      }
      if (b % 6 === 5) {
        const dest = (front + 1) % N;
        const t = performance.now();
        await runJs(front, 'desk.switchWork({id:' + JSON.stringify(ids[dest]) + '})');
        front = dest;
        assert.equal(await runJs(front, 'state.name'), '프로젝트' + front);
        switches.push(performance.now() - t);
      }
      if (b % 2 === 1) {
        const t = performance.now();
        assert.equal(await runJs(front, 'desk.worklist().then(l=>l.items.length)'), N);
        pings.push(performance.now() - t);
      }
      await sleep(0);
    }
    const processed = performance.now();
    const total = (pass + 1) * B * L;
    const observed = [];
    for (let i = 0; i < N; i++) {
      await until(() => runJs(i, `traffic.seen===${total} && state.seq>=${1 + (pass + 1) * B * 3}`));
      await runJs(i, 'new Promise(resolve=>term.write("",()=>resolve(true)))');
      const sample = await runJs(
        i,
        `(()=>{
        const buf=term.buffer.active;
        const lines=WeaveLens.screen(buf);
        let bad=0,kept=0,last=-1;
        for(let r=0;r<buf.length;r++){
          let text=buf.getLine(r)?.translateToString(true)||'';
          if(!text)continue;
          const parts=/^RAW_(\\d)#(\\d+) 한글$/.exec(text);
          if(!parts||+parts[1]!==${i}||(last!==-1&&+parts[2]!==last+1))bad++;
          if(parts)last=+parts[2];kept++;
        }
        const mixed=state.events.filter(e=>e.kind!=='Note'||!e.message.startsWith('NOTE_${i}#')).length;
        return {bad,kept,last,mixed,lens:lines.lines.length,trimmed:lines.truncated,rows:term.rows,buf:buf.length,seen:traffic.seen,streamBad:traffic.bad,events:state.events.length,seq:state.seq}
      })()`
      );
      observed.push(sample);
      assert.equal(sample.bad + sample.mixed + sample.streamBad, 0, JSON.stringify(sample));
      assert.equal(sample.last, total - 1);
      assert.equal(sample.events, 300);
      assert.ok(
        sample.kept >= 6400 && sample.buf <= 6500 + sample.rows && sample.lens <= 6500 && sample.trimmed
      );
      const host = hosts[i];
      const reopened = new Journal(path.dirname(host.journal.file), host.cwd);
      assert.equal(reopened.data.events.length, 300);
      assert.equal(reopened.data.events.at(-1).message, 'NOTE_' + i + '#' + ((pass + 1) * B * 3 - 1));
      assert.equal(reopened.data.events[0].message, 'NOTE_' + i + '#' + ((pass + 1) * B * 3 - 300));
      assert.deepEqual(reopened.data, host.journal.data);
      for (const ext of ['', '.mirror']) {
        const content = fs.readFileSync(host.journal.file + ext, 'utf8');
        assert.ok(!content.includes('RAW_'));
        for (let other = 0; other < N; other++)
          if (other !== i) assert.ok(!content.includes('NOTE_' + other));
      }
      assert.equal(host.journal.data.policy.charges.length, 0);
    }
    const finish = performance.now();
    await sleep(600);
    console.log(
      'ROUND',
      JSON.stringify({
        pass,
        observed,
        elapsedMs: Math.round(finish - begin),
        drainAndCheckMs: Math.round(finish - processed),
        workingSetSumMiB: mem(),
        peak,
      })
    );
  }
  clearInterval(timer);
  tick.disable();
  console.log(
    'RESULT',
    JSON.stringify({
      lines: N * L * B * rounds,
      notes: N * 3 * B * rounds,
      durationMs: Math.round(performance.now() - start),
      workingSetSumMiB: { initial, peak, last: mem() },
      foregroundWorklistMs: stats(pings),
      focusSwitchMs: stats(switches),
      journalSaveMs: stats(journalSaves),
      mainLoopSampleMs: { p95: tick.percentile(95) / 1e6, max: tick.max / 1e6 },
      electron: process.versions.electron,
    })
  );
  fs.writeFileSync(path.join(base, 'passed'), 'ok');
  clearTimeout(untilTime);
  app.exit(0);
}
app.once('browser-window-created', (_, win) =>
  win.webContents.once('did-finish-load', () => run(win).catch(fail))
);
require('../src/main.cjs');
