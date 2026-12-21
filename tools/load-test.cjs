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
  let child;
  try {
    child = require('node:child_process').spawnSync(require('electron'), [...flags, __filename], {
      stdio: 'inherit',
      timeout: 180000,
      env: { ...process.env, WEAVE_LOAD_ROOT: tmp },
    });
    if (child.error) throw child.error;
    assert.equal(child.status, 0, 'Electron failed');
    assert(fs.existsSync(path.join(tmp, 'passed')), 'App quit before all workspaces were checked');
  } catch (error) {
    let cause = 'spawn';
    if (error.code === 'ETIMEDOUT') cause = 'timeout';
    else if (child && !child.error) cause = child.status === 0 ? 'missing result' : 'exit';
    console.error(
      'LOAD',
      JSON.stringify({ event: 'child-failure', cause, status: child?.status, signal: child?.signal })
    );
    process.exitCode = 1;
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
        writes: 0,
        write() {
          this.writes++;
        },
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
  throw Error('condition timeout');
};
const pings = [],
  switches = [],
  journalSaves = [];
const { step, completed, fail, succeed } = require('./load-evidence.cjs').observeLoad(app, {
  frames,
  hosts,
  samples: { journalSave: journalSaves, focusSwitch: switches, worklist: pings },
});
dialog.showErrorBox = () => fail('error box');
dialog.showMessageBox = async (_, opts) => {
  assert(opts.message.includes('신뢰'));
  return { response: 2, checkboxChecked: false };
};
const N = 5,
  B = 120,
  L = 200,
  rounds = 2;
const runJs = (i, s) => frames[i].executeJavaScript(s, true);
// All five renderers stay alive. Being able to query one does not mean its
// WebContentsView is attached to the window. The first project is the root.
function assertFront(win, index) {
  const children = win.contentView.children;
  assert.equal(children.length, index === 0 ? 0 : 1);
  const visible = index === 0 ? win.webContents : children[0].webContents;
  assert.equal(visible.id, frames[index].id, 'the requested project must be in front');
}
const untilTime = setTimeout(() => fail('time limit'), 150000);
const mem = () =>
  Math.round(app.getAppMetrics().reduce((n, p) => n + p.memory.workingSetSize, 0) / 1024);
const stats = (a) => {
  a = a.slice().sort((a, b) => a - b);
  const rank = (p) => +a[Math.ceil(p * a.length) - 1].toFixed(2);
  return {
    n: a.length,
    p50: rank(0.5),
    p95: rank(0.95),
    max: +a.at(-1).toFixed(2),
  };
};
async function run(win) {
  frames.push(win.webContents);
  step('welcome');
  await until(() => runJs(0, "!document.querySelector('#welcome').hidden"));
  for (let i = 0; i < N; i++) {
    step('open', { project: i });
    const dir = path.join(base, '프로젝트' + i);
    fs.mkdirSync(dir);
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
    if (!i) await runJs(0, "document.getElementById('choose').click()");
    else {
      await runJs(i - 1, 'desk.open()');
      frames.push(win.contentView.children[0].webContents);
    }
    step('terminal', { project: i });
    await until(() => runJs(i, '!!term?.buffer?.active'));
    const id = await runJs(i, 'desk.worklist().then(x=>x.self)');
    ids.push(id);
    assert.equal(hosts[i].cwd, dir);
    step('start', { project: i });
    const h = hosts[i];
    // Use a classified fixture for the simulated terminal. No CLI or profile is read.
    const actor = Object.freeze({ kind: 'personal', reason: 'gmail' });
    h.routing.probe = async () => actor;
    h.routing.same = (a, b) => a === actor && b === actor;
    h.routing.reset({ scope: 'personal', domain: '', profile: '' });
    await h.routing.refresh();
    await h.startChecked({ observer: false, cols: 100, rows: 24 }, () => true);
    await until(() => runJs(i, 'state.active'));
    await runJs(
      i,
      `(()=>{
        const write=term.write.bind(term);
        window.traffic={seen:0,bad:0,pending:0};
        let text='';
        term.write=(x,cb)=>{
          text+=x;
          for(let pos;(pos=text.indexOf('\\r\\n'))>=0;){
            const line=text.slice(0,pos);
            text=text.slice(pos+2);
            const expected='\\x1b[36mRAW_${i}#'+String(traffic.seen).padStart(6,'0')+' 한글\\x1b[0m';
            if(line!==expected)traffic.bad++;
            traffic.seen++;
          }
          traffic.pending=text.length;
          write(x,cb);
        }
    })()`
    );
  }
  assert.equal(new Set(ids).size, N);
  let front = N - 1;
  step('settle');
  await sleep(350);
  const initial = mem();
  let peak = initial;
  const timer = setInterval(() => (peak = Math.max(peak, mem())), 250);
  const tick = monitorEventLoopDelay({ resolution: 10 });
  tick.enable();
  const afterSwitch = [],
    betweenSwitches = [],
    switchAndLookup = [];
  const start = performance.now();
  for (let pass = 0; pass < rounds; pass++) {
    const begin = performance.now();
    for (let b = 0; b < B; b++) {
      const location = { pass, block: b, front };
      step('feed', location);
      for (let j = 0; j < L; j++) {
        const num = String((pass * B + b) * L + j).padStart(6, '0');
        for (let i = 0; i < N; i++)
          hosts[i].pty.feed('\x1b[36mRAW_' + i + '#' + num + ' 한글\x1b[0m\r\n');
      }
      for (let i = 0; i < N; i++) {
        const h = hosts[i];
        step('journal', { ...location, project: i });
        for (let k = 0; k < 3; k++) {
          const t = performance.now();
          h.record('Note', { message: 'NOTE_' + i + '#' + ((pass * B + b) * 3 + k) }, true);
          journalSaves.push(performance.now() - t);
        }
        if ((b + 1) % 4 === 0 || b === B - 1) h.update();
      }
      let switchedAt;
      if (b % 6 === 5) {
        const dest = (front + 1) % N;
        location.switchIndex = switches.length;
        const request = { ...location, dest };
        step('switch', request);
        switchedAt = performance.now();
        await runJs(front, 'desk.switchWork({id:' + JSON.stringify(ids[dest]) + '})');
        step('check-switch', request);
        front = dest;
        assertFront(win, front);
        assert.equal(await runJs(front, 'state.name'), '프로젝트' + front);
        switches.push(performance.now() - switchedAt);
      }
      if (b % 2 === 1) {
        step('worklist', { ...location, front, lookupIndex: pings.length });
        const t = performance.now();
        const roster = await runJs(
          front,
          'desk.worklist().then(l=>[l.self,l.items.map(p=>[p.id,p.name,p.pulse.lastAt])])'
        );
        const end = performance.now();
        pings.push(end - t);
        if (switchedAt !== undefined) {
          afterSwitch.push(end - t);
          // Pair the same two actions. Summing separate p95s would mix samples.
          switchAndLookup.push(end - switchedAt);
        } else betweenSwitches.push(end - t);
        assertFront(win, front);
        assert.equal(roster[0], ids[front]);
        assert.equal(roster[1].length, N);
        const projects = new Map(roster[1].map(([id, name, at]) => [id, { name, at }]));
        for (const [i, id] of ids.entries())
          assert.deepEqual(projects.get(id), {
            name: '프로젝트' + i,
            at: hosts[i].journal.data.events.at(-1).time,
          });
      }
      step('yield', { ...location, front });
      await sleep(0);
    }
    const processed = performance.now();
    const total = (pass + 1) * B * L;
    const notes = (pass + 1) * B * 3;
    const observed = [];
    for (let i = 0; i < N; i++) {
      step('drain', { pass, project: i, front });
      await until(() => runJs(i, `traffic.seen>=${total} && state.seq>=${1 + notes}`));
      await runJs(i, 'new Promise(resolve=>term.write("",()=>resolve(true)))');
      step('check-output', { pass, project: i, front });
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
        const mixed=state.events.filter((e,j)=>{
          const note=${notes - 300}+j;
          return e.kind!=='Note'||e.seq!==note+2||e.message!=='NOTE_${i}#'+note;
        }).length;
        return {bad,kept,last,mixed,lens:lines.lines.length,trimmed:lines.truncated,rows:term.rows,
          buf:buf.length,seen:traffic.seen,streamBad:traffic.bad,pending:traffic.pending,
          events:state.events.length,seq:state.seq}
      })()`
      );
      observed.push(sample);
      assert.equal(sample.bad + sample.mixed + sample.streamBad, 0, JSON.stringify(sample));
      assert.equal(sample.pending, 0);
      assert.equal(sample.seen, total);
      assert.equal(sample.seq, 1 + notes);
      assert.equal(sample.last, total - 1);
      assert.equal(sample.events, 300);
      assert.ok(
        sample.kept >= 6400 && sample.buf <= 6500 + sample.rows && sample.lens <= 6500 && sample.trimmed
      );
      const host = hosts[i];
      assert.equal(host.pty.writes, 0, 'Switching views must not send terminal input');
      step('check-journal', { pass, project: i, front });
      const primary = fs.readFileSync(host.journal.file);
      assert.ok(primary.equals(fs.readFileSync(host.journal.file + '.mirror')), 'Journal mirror differs');
      const reopened = new Journal(path.dirname(host.journal.file), host.cwd, host);
      assert.equal(reopened.recovered, false);
      assert.equal(reopened.data.events.length, 300);
      for (const [j, event] of reopened.data.events.entries()) {
        const note = notes - 300 + j;
        assert.equal(event.kind, 'Note');
        assert.equal(event.seq, note + 2); // First journal entry is Started.
        assert.equal(event.message, 'NOTE_' + i + '#' + note);
      }
      assert.deepEqual(reopened.data, host.journal.data);
      const content = primary.toString('utf8');
      assert.ok(!content.includes('RAW_'));
      for (let other = 0; other < N; other++)
        if (other !== i) assert.ok(!content.includes('NOTE_' + other));
      assert.equal(host.journal.data.policy.charges.length, 0);
    }
    const finish = performance.now();
    step('settle', { pass, front });
    await sleep(600);
    step('round-result', { pass, front });
    console.log(
      'ROUND',
      JSON.stringify({
        pass,
        observed,
        completed: completed(),
        elapsedMs: Math.round(finish - begin),
        drainAndCheckMs: Math.round(finish - processed),
        workingSetSumMiB: mem(),
        peak,
      })
    );
  }
  clearInterval(timer);
  tick.disable();
  step('result');
  assert.equal(afterSwitch.length, switches.length);
  assert.equal(afterSwitch.length + betweenSwitches.length, pings.length);
  console.log(
    'RESULT',
    JSON.stringify({
      lines: N * L * B * rounds,
      notes: N * 3 * B * rounds,
      durationMs: Math.round(performance.now() - start),
      completed: completed(),
      workingSetSumMiB: { initial, peak, last: mem() },
      foregroundWorklistMs: stats(pings),
      focusSwitchMs: stats(switches),
      afterSwitchWorklistMs: stats(afterSwitch),
      betweenSwitchesWorklistMs: stats(betweenSwitches),
      switchAndLookupMs: stats(switchAndLookup),
      journalSaveMs: stats(journalSaves),
      mainLoopSampleMs: { p95: tick.percentile(95) / 1e6, max: tick.max / 1e6 },
      electron: process.versions.electron,
    })
  );
  fs.writeFileSync(path.join(base, 'passed'), 'ok');
  clearTimeout(untilTime);
  succeed();
}
app.once('browser-window-created', (_, win) =>
  win.webContents.once('did-finish-load', () => run(win).catch(fail))
);
require('../src/main.cjs');
