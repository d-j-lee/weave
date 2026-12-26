// How long a letter takes in the box of a session, by how much of its conversation
// is drawn above it. Both checkouts get the same made-up records and the same keys.
//
//   node tools/words-performance.cjs <checkout> [another checkout]
//
// The app is started for real, on records and a profile of its own. No Claude Code is
// started and no model is called. WEAVE_WORDS_CSS adds a style sheet to try out.
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const sizes = (process.env.WEAVE_WORDS_TURNS || '4,40,100').split(',').map(Number);
const letters = 'abcdefghijklmno';

if (!process.versions.electron) {
  const { spawnSync } = require('node:child_process');
  const checkouts = process.argv.slice(2).map((dir) => path.resolve(dir));
  if (!checkouts.length) throw Error('node tools/words-performance.cjs <checkout> [another checkout]');
  const flags = process.platform === 'linux' ? ['--ozone-platform=headless', '--disable-gpu'] : [];
  const rows = [];
  const clock = String(Date.now() - 6e6);
  for (const turns of sizes)
    for (const checkout of checkouts) {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-words-'));
      try {
        const env = { ...process.env, WEAVE_WORDS_ROOT: root, WEAVE_WORDS_CHECKOUT: checkout, WEAVE_WORDS_CLOCK: clock };
        spawnSync(require('electron'), [...flags, __filename], {
          env: { ...env, WEAVE_WORDS_TURNS: String(turns) },
          stdio: ['ignore', 'ignore', process.env.WEAVE_WORDS_DEBUG ? 'inherit' : 'ignore'],
          timeout: 90000,
        });
        const said = path.join(root, 'result.json');
        if (!fs.existsSync(said)) throw Error('No result for ' + checkout + ' at ' + turns + ' turns');
        rows.push({ checkout: path.basename(checkout), ...JSON.parse(fs.readFileSync(said, 'utf8')) });
      } finally {
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
      }
    }
  console.table(rows);
  return;
}

const { app, dialog, session: stores } = require('electron');
const root = fs.realpathSync(process.env.WEAVE_WORDS_ROOT);
const checkout = process.env.WEAVE_WORDS_CHECKOUT;
const from = (file) => require(path.join(checkout, 'src', file));
const fail = (error) => {
  console.error(error);
  app.exit(1);
};
process.on('uncaughtException', fail);
process.on('unhandledRejection', fail);
dialog.showErrorBox = (title, message) => fail(title + ' / ' + message);
setTimeout(() => fail(Error('Timed out')), 80000).unref();

const config = path.join(root, 'claude');
process.env.CLAUDE_CONFIG_DIR = config;
app.setPath('userData', path.join(root, 'profile'));
app.requestSingleInstanceLock = () => true;
const sid = randomUUID();
const cwd = path.join(root, 'work');
const kept = path.join(root, 'profile', 'desk', 'sessions');
for (const dir of [cwd, kept, path.join(config, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'))])
  fs.mkdirSync(dir, { recursive: true });

// One turn: what the person asked, four pieces of work with words, and the report.
const said =
  Array(30).fill('색인을 바꾸기 전과 뒤의 응답 시간을 같은 질의로 재고 차이를 적습니다. ').join('') +
  '\n\n```js\n' +
  Array(20).fill("const row = rows.find((one) => one.id === id && one.state !== 'closed');").join('\n') +
  '\n```\n';
let clock = Number(process.env.WEAVE_WORDS_CLOCK);
const lines = [{ type: 'custom-title', customTitle: '긴 대화', sessionId: sid }];
const put = (row) =>
  lines.push({ sessionId: sid, cwd, uuid: randomUUID(), timestamp: new Date((clock += 4000)).toISOString(), ...row });
for (let n = 0; n < sizes[0]; n++) {
  put({ type: 'user', promptSource: 'typed', origin: { kind: 'human' }, message: { role: 'user', content: '다음 질의도 재 줘. ' + n } });
  for (let step = 0; step < 4; step++) {
    const id = 'tool-' + n + '-' + step;
    put({
      type: 'assistant',
      message: {
        id: 'm' + n + step,
        role: 'assistant',
        stop_reason: 'tool_use',
        content: [{ type: 'text', text: said + said }, { type: 'tool_use', id, name: 'Bash', input: { command: 'npm test' } }],
      },
    });
    put({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });
  }
  put({ type: 'assistant', message: { id: 'r' + n, role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: '## 결과\n\n' + said }] } });
}
fs.writeFileSync(
  path.join(config, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'), sid + '.jsonl'),
  lines.map((line) => JSON.stringify(line)).join('\n') + '\n'
);
fs.writeFileSync(
  path.join(kept, 'desk.json'),
  JSON.stringify({ tabs: [{ key: randomUUID(), sid, cwd, label: '', held: false }], front: 0, hidden: [] })
);
const { Reach } = from('desk/reach.cjs');
for (const name of ['look', 'keys', 'step'])
  Reach.prototype[name] = () => Promise.reject(Object.assign(new Error('bench'), { code: 'fault' }));
from('desk/host.cjs').Host.prototype.account = async () => null;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let page;
let desk;
app.once('browser-window-created', (_event, win) => {
  page = win.webContents;
  win.webContents.once('did-finish-load', () => win.setContentSize(1395, 860));
});
app.on('web-contents-created', (_event, wc) => {
  if (wc.session === stores.defaultSession) return;
  desk = wc;
  desk.once('did-finish-load', () => run().catch(fail));
});
async function run() {
  const js = (code, wc = desk) => wc.executeJavaScript(code, true);
  const until = async (code, wc) => {
    for (const end = Date.now() + 40000; Date.now() < end; await wait(50))
      if (await js(code, wc).catch(() => false)) return;
    throw Error('Not reached: ' + code);
  };
  if (process.env.WEAVE_WORDS_CSS) await desk.insertCSS(process.env.WEAVE_WORDS_CSS);
  await until(`!document.getElementById('openSeat').hidden`, page);
  await js(`document.getElementById('openSeat').click()`, page);
  await until(`document.querySelectorAll('.lane.front .b').length > 4`);
  const drawn = `document.querySelector('.lane.front').textContent.length`;
  for (let was = -1, now = 0; was !== now; was = now) {
    await wait(700);
    now = await js(drawn);
  }
  await js(`(() => {
    const box = document.getElementById('words');
    box.focus();
    window.took = [];
    let from = 0;
    box.addEventListener('keydown', (e) => (from = e.timeStamp), true);
    box.addEventListener('input', () => {
      const mine = from;
      requestAnimationFrame(() => {
        const { port1, port2 } = new MessageChannel();
        port1.onmessage = () => took.push(performance.now() - mine);
        port2.postMessage(0);
      });
    });
  })()`);
  desk.debugger.attach();
  await desk.debugger.sendCommand('Performance.enable');
  const metrics = async () =>
    Object.fromEntries(
      (await desk.debugger.sendCommand('Performance.getMetrics')).metrics.map((m) => [m.name, m.value])
    );
  const tidy = (n) => Math.round(n * 10) / 10;
  // The same letters in an empty box and at the end of six lines, where the box is
  // taller and its height is taken anew with every one.
  const type = async (text) => {
    await js(`words.value = ${JSON.stringify(text)}; words.dispatchEvent(new Event('input')); 0`);
    await wait(300);
    await js('took.length = 0');
    const before = await metrics();
    for (const [n, letter] of [...letters].entries()) {
      desk.sendInputEvent({ type: 'keyDown', keyCode: letter });
      desk.sendInputEvent({ type: 'char', keyCode: letter });
      desk.sendInputEvent({ type: 'keyUp', keyCode: letter });
      await until(`took.length > ${n}`);
    }
    const after = await metrics();
    if ((await js('words.value')) !== text + letters) throw Error('Letters were lost');
    const took = (await js('took')).sort((a, b) => a - b);
    const each = (name) => (after[name] - before[name]) / letters.length;
    return {
      'letter ms': tidy(took[took.length >> 1]),
      'slowest ms': tidy(took.at(-1)),
      'layout ms': tidy(each('LayoutDuration') * 1000),
    };
  };
  const one = await type('');
  const six = await type('한 줄\n'.repeat(5));
  fs.writeFileSync(
    path.join(root, 'result.json'),
    JSON.stringify({
      drawn: await js(drawn),
      ...one,
      'six lines ms': six['letter ms'],
      'six slowest ms': six['slowest ms'],
      'six layout ms': six['layout ms'],
    })
  );
  app.exit(0);
}
from('app.cjs');
