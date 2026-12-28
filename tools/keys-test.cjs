// Types on a real keyboard and presses a real mouse button, and counts at the far end where
// every letter came to rest: the terminal of a project, that of a session, or a text box.
// The app is the one people start. The keys enter at the X server, so the focus that decides
// where they go is that of the system and not one a check has set. No Claude Code is started
// and no model is called.
//
//   node tools/keys-test.cjs [walk ...]
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const letters = 'abcdefghijklmnopqrstuvwxyz';
const walks = {
  behind: 'a project that breaks down behind the sessions',
  apart2: 'a project in its own window, and the only other one breaks down',
  apart3: 'the same with a third project that takes the place',
  apart3first: 'the same three, and the one that breaks down was opened first',
  apart2seated: 'two projects again, with the sessions on screen',
  apart3seated: 'three projects, with the sessions on screen',
  apart3firstseated: 'the same three, the first one breaks down and the sessions are on screen',
  header: 'presses on the header over the sessions',
  swap: 'Alt+9 and Alt+5 between two boxes and two terminals',
  opening: 'Alt+9 while a project is being opened',
  openstays: 'the same, and words begun before it is there',
  ordinary: 'a second project opened, changed to and closed',
  button: 'to the sessions by their button and back with Alt+5',
  railsession: 'from the rail of a project to another session',
  railproject: 'from the rail of the sessions to a project',
  next: 'Ctrl+0 to a session that waits, on to a project that waits, and back',
  railaway: 'a session asked for in the rail, and given up for another project',
  railaside: 'the same, given up for a project in its own window',
  raillate: 'a session asked for in the rail while the page is busy for long',
  railhaste: 'the ways to the sessions, pressed while one of them is on its way',
  railback: 'Alt+5 while a session is on its way',
  railstays: 'words for the project while a session is on its way',
  raildies: 'the page of the sessions breaks down while one is on its way',
  web: 'words for the built-in browser while a session is on its way',
  called: 'another program names a session while words are written',
  hidden: 'a project out of sight breaks down for good behind the words',
  closes: 'the project the words are for breaks down for good',
  closespause: 'the same, and words begun anew after a pause',
  closesapart: 'the same in a window of its own, over a project and over the sessions',
};

// Every walk gets an app, a profile and an X server of its own. A key can never reach the
// screen of the person who runs this.
if (!process.versions.electron) return void supervise();
async function supervise() {
  const { spawn } = require('node:child_process');
  if (process.platform !== 'linux') {
    console.error('The keys are pressed at an X server of their own. Run this check on Linux.');
    process.exit(1);
  }
  const asked = process.argv.slice(2);
  for (const name of asked)
    assert(
      Object.hasOwn(walks, name),
      'No such walk: ' + name + '. There are ' + Object.keys(walks).join(', ')
    );
  const left = asked.length ? asked : Object.keys(walks);
  const failed = [];
  const one = async (walk, screen) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-keys-'));
    // Electron keeps its sandbox only for a user who is not root.
    const user = process.getuid() === 0 ? { uid: 65534, gid: 65534 } : {};
    if (user.uid) fs.chownSync(dir, user.uid, user.gid);
    const began = Date.now();
    const child = spawn(
      'xvfb-run',
      [
        '-a',
        '-n',
        String(screen),
        '-s',
        '-screen 0 1600x1200x24 -nolisten tcp',
        require('electron'),
        '--ozone-platform=x11',
        '--disable-gpu',
        __filename,
      ],
      {
        ...user,
        env: { ...process.env, HOME: dir, WEAVE_KEYS_ROOT: dir, WEAVE_KEYS_WALK: walk },
      }
    );
    let said = '';
    for (const from of [child.stdout, child.stderr])
      from.setEncoding('utf8').on('data', (text) => (said += text));
    const code = await new Promise((resolve) =>
      child.on('close', resolve).on('error', (error) => resolve((said += error.message)))
    );
    const good = code === 0 && fs.existsSync(path.join(dir, 'passed'));
    // What Chromium misses on a machine without a desktop says nothing about a walk that passed.
    console.log(
      (good ? said.replace(/^(?!PASS|     ).*\n/gm, '') : said).trimEnd() +
        '\n     ' +
        ((Date.now() - began) / 1000).toFixed(1) +
        ' s'
    );
    if (!good) failed.push(walk);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  };
  // A few at a time. Two servers that look for a free number from the same one on can
  // both take it.
  const lane = async (at) => {
    while (left.length) await one(left.shift(), 1000 + (process.pid % 1000) * 30 + at * 10);
  };
  await Promise.all([0, 1, 2].map(lane));
  if (failed.length) console.error('FAILED ' + failed.join(', '));
  process.exit(failed.length ? 1 : 0);
}

const { app, dialog, BaseWindow } = require('electron');
const quiet = console.error;
function fail(error) {
  // Also while the expected crashes keep the console quiet.
  process.stderr.write('FAIL ' + walk + ': ' + (error?.stack || error) + '\n');
  app.exit(1);
}
process.on('uncaughtException', fail);
process.on('unhandledRejection', fail);
dialog.showErrorBox = (title, message) => fail(title + ' / ' + message);

const root = fs.realpathSync(process.env.WEAVE_KEYS_ROOT);
const walk = process.env.WEAVE_KEYS_WALK;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
setTimeout(() => fail(Error('Timed out')), 60000).unref();

// --- the keyboard and the mouse ------------------------------------------------
const keyboard = (() => {
  const koffi = require('koffi');
  const x11 = koffi.load('libX11.so.6');
  const xtst = koffi.load('libXtst.so.6');
  const connect = x11.func('void *XOpenDisplay(const char *name)');
  const code = x11.func('uint8_t XKeysymToKeycode(void *display, unsigned long sym)');
  const sync = x11.func('int XSync(void *display, int discard)');
  const key = xtst.func(
    'int XTestFakeKeyEvent(void *display, unsigned int code, int down, unsigned long delay)'
  );
  const button = xtst.func(
    'int XTestFakeButtonEvent(void *display, unsigned int button, int down, unsigned long delay)'
  );
  const motion = xtst.func(
    'int XTestFakeMotionEvent(void *display, int screen, int x, int y, unsigned long delay)'
  );
  const base = x11.func('unsigned long XDefaultRootWindow(void *display)');
  const inside = x11.func(
    'int XTranslateCoordinates(void *display, unsigned long from, unsigned long to, int x, int y, _Out_ int *left, _Out_ int *top, _Out_ unsigned long *child)'
  );
  const display = connect(null);
  assert(display, 'No X server');
  const alt = 0xffe9;
  const control = 0xffe3;
  const press = (sym, down) => key(display, code(display, sym), down ? 1 : 0, 0);
  const tap = (char, held) => {
    const sym = { Up: 0xff52, Enter: 0xff0d }[char] || char.charCodeAt(0);
    if (held) press(held, true);
    press(sym, true);
    press(sym, false);
    if (held) press(held, false);
    sync(display, 0);
  };
  return {
    tap,
    alt: (char) => tap(char, alt),
    control: (char) => tap(char, control),
    // Down for a while, as a hand that rests on it. The server repeats the key then.
    async rest(char, ms) {
      press(control, true);
      press(char.charCodeAt(0), true);
      sync(display, 0);
      await wait(ms);
      press(char.charCodeAt(0), false);
      press(control, false);
      sync(display, 0);
    },
    // The windows at a place as the server has them now, from the outermost one in.
    under(x, y) {
      const found = [];
      const child = [base(display)];
      for (;;) {
        inside(display, base(display), child[0], Math.round(x), Math.round(y), [0], [0], child);
        if (!Number(child[0])) return found;
        found.push(Number(child[0]));
      }
    },
    click(x, y) {
      motion(display, 0, Math.round(x), Math.round(y), 0);
      button(display, 1, 1, 0);
      button(display, 1, 0, 0);
      sync(display, 0);
    },
  };
})();
// About as fast as a hand that rolls over the keys. The pace only decides how many letters
// fall into the moment a page is gone, never whether a check passes.
const pace = 20;
let turn = 0;
async function type(text) {
  for (const char of text) {
    keyboard.tap(char);
    await wait(pace);
  }
  return text;
}
// Goes on typing for as long as something happens.
async function typing(act) {
  let said = '';
  let over = false;
  const end = act().finally(() => (over = true));
  while (!over) said += await type(letters[turn++ % 26]);
  await end;
  return said;
}

// --- the app, with nothing behind it that costs or runs ---------------------------
const folders = ['one', 'two', 'three'].map((name) => {
  const cwd = path.join(root, name);
  fs.mkdirSync(cwd);
  return cwd;
});
const config = path.join(root, 'claude');
process.env.CLAUDE_CONFIG_DIR = config;
app.setPath('userData', path.join(root, 'profile'));
app.requestSingleInstanceLock = () => true;
require('../src/core/policy.cjs').binaries = () => ({ claude: null, codex: null, git: null });

// No terminal is started here, so its native part need not be built either.
const pty = require.resolve('node-pty');
require.cache[pty] = Object.assign(new module.constructor(pty, module), {
  loaded: true,
  exports: { spawn: () => assert.fail('Unexpected terminal') },
});
// One that keeps what is typed into it.
const terminal = () => {
  const typed = [];
  return {
    typed,
    pid: 1,
    write: (data) => typed.push(data),
    onData() {},
    onExit() {},
    resize() {},
    kill() {},
  };
};
const hosts = [];
const workspace = require('../src/core/workspace.cjs');
workspace.Workspace = class extends workspace.Workspace {
  constructor(opts) {
    super(opts);
    this.pty = this.end = terminal();
    this.phase = 'ready';
    hosts.push(this);
  }
  // The sign-in of a session that was never started.
  get inputBlocked() {
    return false;
  }
  start() {
    assert.fail('Unexpected agent launch');
  }
  review() {
    assert.fail('Unexpected model request');
  }
};
const { Host } = require('../src/desk/host.cjs');
let session = null;
Host.prototype.attach = () => {
  running(false);
  return (session = terminal());
};
Host.prototype.think = () => assert.fail('Unexpected model request');
// One session of this PC, attached here the last time. The record is made up, the
// process it names is this one.
const sid = randomUUID();
const record = { sessionId: sid, cwd: root };
const history = path.join(config, 'projects', root.replace(/[^A-Za-z0-9]/g, '-'), sid + '.jsonl');
for (const dir of [
  path.dirname(history),
  path.join(config, 'sessions'),
  path.join(root, 'profile/desk/sessions'),
])
  fs.mkdirSync(dir, { recursive: true });
const past = (id, content) =>
  fs.writeFileSync(
    path.join(path.dirname(history), id + '.jsonl'),
    JSON.stringify({
      ...record,
      sessionId: id,
      type: 'user',
      uuid: randomUUID(),
      timestamp: new Date().toISOString(),
      message: { role: 'user', content },
    }) + '\n'
  );
past(sid, 'made up');
const first = { key: randomUUID(), sid, cwd: root, held: true };
// Another one that runs beside it, and what months leave behind.
const other = { key: randomUUID(), sid: randomUUID(), cwd: root };
past(other.sid, 'the other');
for (let i = 0; i < 300; i++) past(randomUUID(), 'long ago');
function running(unwatched, pid = process.pid, sessionId = sid, jobId = 'aaaaaaaa', more = {}) {
  fs.writeFileSync(
    path.join(config, 'sessions', pid + '.json'),
    JSON.stringify({
      ...record,
      sessionId,
      pid,
      kind: 'bg',
      jobId,
      status: 'idle',
      startedAt: Date.now(),
      statusUpdatedAt: Date.now(),
      unwatched,
      ...more,
    })
  );
}
running(true);
running(false, process.ppid, other.sid, 'bbbbbbbb');
fs.writeFileSync(
  path.join(root, 'profile/desk/sessions/desk.json'),
  JSON.stringify({ tabs: [first, other], front: 0 })
);

// The answers of a person to the native questions. A walk can hold one open.
let answer = 2;
let held = null;
let asking = 0;
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folders[hosts.length]] });
dialog.showMessageBox = async (_window, { signal }) => {
  asking++;
  await held;
  return { response: signal?.aborted ? 0 : answer, checkboxChecked: false };
};

// --- looking ------------------------------------------------------------------------
const pages = [];
let desk = null;
let web = null;
let win = null;
app.on('web-contents-created', (_event, wc) => {
  wc.routed = '';
  wc.on('before-input-event', (_event, key) => {
    if (key.type === 'keyDown' && /^[a-z]$/.test(key.key) && !key.alt && !key.control)
      wc.routed += key.key;
  });
  if (wc.session === require('electron').session.defaultSession) return pages.push(wc);
  // The built-in browser comes later than the sessions. Every address is this one page.
  if (desk) {
    web = wc;
    const page = '<!doctype html><input id="q" style="width: 90%; margin: 40px">';
    const headers = { 'Content-Type': 'text/html' };
    return wc.session.protocol.handle('https', () => new Response(page, { headers }));
  }
  desk = wc;
  // The session that the app has told its page to go to.
  const send = wc.send.bind(wc);
  wc.send = (channel, message) => {
    if (message?.type === 'tabs') wc.sentTo = message.front;
    return send(channel, message);
  };
});
const js = (wc, code) => wc.executeJavaScript(code, true);
// A page that never came up does not answer at all.
const tried = (wc, code) => Promise.race([js(wc, code).catch(() => null), wait(1000)]);
// Gives what the check found, so that nobody has to ask a slow page for it again.
async function reached(check, what) {
  for (const end = Date.now() + 12000; Date.now() < end; await wait(20)) {
    const found = await check();
    if (found) return found;
  }
  throw Error('Not reached: ' + what + '\n' + JSON.stringify(await ends(), null, 1));
}
const until = (wc, code, what = code) => reached(() => tried(wc, code), what);
const alive = () => pages.filter((wc) => !wc.isDestroyed() && !wc.isCrashed());
const boxes = `[...document.querySelectorAll('textarea:not(.xterm-helper-textarea), input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=number])')].filter((n) => n.value !== n.defaultValue).map((n) => n.value)`;
const only = (list) => list.join('').replace(/\x1b\[[IO]/g, '');
// Where every letter is now.
async function ends() {
  const out = {
    screen: seated() ? 'sessions' : 'project',
    box: '',
    session: only(session?.typed || []),
    projects: {},
    boxes: [],
    routed: {},
  };
  if (desk && !desk.isDestroyed()) out.box = (await tried(desk, `(${boxes}).join()`)) || '';
  for (const host of hosts) out.projects[path.basename(host.cwd)] = only(host.end.typed);
  for (const wc of alive()) out.boxes.push(...((await tried(wc, boxes)) || []));
  for (const wc of pages) if (wc.routed) out.routed['project page ' + wc.id] = wc.routed;
  if (desk?.routed) out.routed.desk = desk.routed;
  return out;
}
const seated = () => !!win?.contentView.children.some((view) => view.webContents === desk);
const place = {
  box: () => js(desk, `document.getElementById('words').value`),
  session: async () => only(session.typed),
  project: (host) => async () => only(host.end.typed),
};
// What came to rest is what was typed, with letters left out at the most.
function lost(sent, got) {
  let at = 0;
  for (const char of got) {
    at = sent.indexOf(char, at) + 1;
    assert(at, 'Not what was typed\nsent ' + sent + '\ngot  ' + got);
  }
  return sent.length - got.length;
}
const nowhere = async (but) => {
  await wait(80);
  const { projects, boxes } = await ends();
  if (but) delete projects[but];
  assert.deepEqual(
    [Object.values(projects).join(''), boxes.join('')],
    ['', ''],
    'Letters in another project\n' + JSON.stringify(await ends(), null, 1)
  );
};

// --- what a person does -----------------------------------------------------------
const over = (wc) =>
  BaseWindow.getAllWindows().find(
    (w) => w.webContents === wc || w.contentView.children.some((v) => v.webContents === wc)
  );
// The middle of something on a page, once it has stopped moving and nothing covers it.
// covered: the empty place of the header has no height of its own, and a dialog makes it deaf.
async function press(wc, what, covered = false, before = () => {}) {
  const spot = `(() => {
    const it = ${what};
    const r = it.getBoundingClientRect();
    const at = [r.x + r.width / 2, r.y + r.height / 2];
    return ${covered} || it.contains(document.elementFromPoint(...at)) ? at : null;
  })()`;
  let at = null;
  await reached(async () => {
    const was = at;
    at = await tried(wc, spot);
    return at && String(at) === String(was);
  }, 'a place to press ' + what);
  const window = over(wc);
  const inner = window.getContentBounds();
  const view = window.contentView.children.find((v) => v.webContents === wc)?.getBounds() || {
    x: 0,
    y: 0,
  };
  const point = [inner.x + view.x + at[0], inner.y + view.y + at[1]];
  // The app asks for a window to come up on a connection of its own. A press that overtakes it
  // lands on the window that was there before.
  const id = window.getNativeWindowHandle().readUInt32LE(0);
  await reached(() => keyboard.under(...point).includes(id), 'its window on top');
  before();
  keyboard.click(...point);
}
const pageOf = async (host) => {
  for (const wc of alive())
    if ((await tried(wc, `typeof state === 'undefined' ? '' : state?.cwd`)) === host.cwd) return wc;
  return null;
};
async function project() {
  const had = hosts.length;
  const near = hosts.findLast((host) => !host.disposed);
  const wc = near ? await reached(() => pageOf(near), 'the page before') : win.webContents;
  await js(wc, had ? `$('openMore').click()` : `$('choose').click()`);
  await reached(() => hosts.length > had, 'a project');
  const host = hosts[had];
  const page = await reached(async () => host.isForeground() && pageOf(host), 'the project in front');
  await until(page, `!!document.querySelector('.xterm') && state.active && !$('openSeat').hidden`);
  const it = { host, page, name: path.basename(host.cwd) };
  await enter(it);
  return it;
}
async function enter({ host, page }) {
  await press(page, `$('console')`);
  await until(
    page,
    `document.hasFocus() && document.activeElement === term.textarea`,
    'the terminal of the project'
  );
  host.end.typed.length = 0;
}
async function sessions() {
  keyboard.alt('9');
  await reached(seated, 'the sessions on screen');
  await until(
    desk,
    `document.hasFocus() && !document.getElementById('room').hidden`,
    'the keys at the sessions'
  );
}
const crash = async (page) => {
  const back = new Promise((resolve) => page.once('did-finish-load', resolve));
  page.forcefullyCrashRenderer();
  await back;
  await until(page, `typeof $ === 'function' && $('dialog').open`, 'the page back after it broke down');
};
const close = async (page, host) => {
  // The window's own page starts over as the first page of the app.
  const back =
    page === win.webContents && new Promise((resolve) => page.once('did-finish-load', resolve));
  page.forcefullyCrashRenderer();
  await reached(() => host.disposed, 'the project closed after a second crash');
  await back;
  await wait(200);
};
const comes = (read, text) =>
  reached(async () => (await read()).endsWith(text), text + ' where it belongs');

// Types through both crashes of a project and checks that every word stays where it began.
async function through({ page, host }, read, but) {
  console.error = () => {};
  const had = await read();
  const mark = turn;
  let sent = await type('begin');
  await comes(read, sent);
  const report = [];
  for (const [what, act] of [
    ['first', crash],
    ['second', close],
  ]) {
    const before = (await read()).length;
    const during = await typing(() => act(page, host));
    const tail = await type('stay');
    sent += during + tail;
    await comes(read, tail);
    // A page that loads takes the keys for a moment. Longer than that, a sentence breaks.
    const gone = lost(during + tail, (await read()).slice(before));
    assert(
      gone * 3 <= during.length,
      gone + ' of ' + during.length + ' letters lost in the ' + what + ' crash'
    );
    report.push(what + ' crash: ' + gone + ' of ' + during.length + ' letters lost');
  }
  console.error = quiet;
  assert(turn > mark + 5, 'Nothing was typed while it broke down');
  lost(sent, (await read()).slice(had.length));
  await nowhere(but);
  return report.join(', ');
}

// Keeps the page of the sessions from doing anything else. It can break down over it.
function occupy(ms) {
  js(desk, `for (const end = performance.now() + ${ms}; performance.now() < end; );`).catch(() => {});
}
// What the sessions have: the box of the other one, and the box and the terminal of the first.
async function written() {
  const drafts = JSON.parse(await js(desk, `localStorage.drafts || '{}'`));
  return {
    [other.sid]: [drafts[other.key] || ''],
    [sid]: [drafts[first.key] || '', await place.session()],
  };
}
// Presses the row of a session in the rail of a project, while the page of the sessions is
// busy, and comes back when the app has asked that page to go there. Gives what the sessions
// had before: a busy page cannot be asked.
async function ask({ page, host }, id, busy) {
  const row = `document.querySelector('#besideList [data-row="${id}"]')`;
  await until(page, `!!${row}`, 'the session in the rail');
  await enter({ page, host });
  const had = await written();
  await press(page, row, false, () => {
    occupy(busy);
  });
  await reached(() => desk.sentTo === (id === sid ? first : other).key, 'the session on its way');
  return had;
}
// Types from the moment the sessions are on screen. All of it belongs to the one asked for, in
// its box or in its terminal, and nothing to the one before.
async function arrive(id, had, say = () => type(letters)) {
  while (!seated()) await wait(1);
  const text = await say();
  await wait(300);
  const now = await written();
  const gained = (one) => now[one].map((t, at) => t.slice(had[one][at].length)).filter(Boolean);
  assert.deepEqual(
    { chosen: gained(id), before: gained(id === sid ? other.sid : sid) },
    { chosen: [text], before: [] }
  );
  await nowhere();
}
// Types in the terminal of a project while it breaks down for good.
async function cutOff({ page, host }) {
  console.error = () => {};
  await crash(page);
  await press(page, `$('close')`);
  await enter({ page, host });
  await type('begin');
  await comes(place.project(host), 'begin');
  await typing(() => close(page, host));
  await type('stay');
  await wait(200);
}
const walked = {
  async behind() {
    const one = await project();
    const two = await project();
    await sessions();
    await press(desk, `document.getElementById('words')`);
    const box = await through(two, place.box);
    assert(seated());
    // The last project, and now in the terminal of the session.
    keyboard.control('`');
    await until(desk, `!!document.activeElement.closest('.screen')`, 'the terminal of the session');
    const last = await through(one, place.session);
    assert(seated());
    return 'text box · ' + box + '; terminal · ' + last;
  },
  apart2: () => apart(2, 0, false),
  apart3: () => apart(3, 1, false),
  apart3first: () => apart(3, 0, false),
  apart2seated: () => apart(2, 0, true),
  apart3seated: () => apart(3, 1, true),
  apart3firstseated: () => apart(3, 0, true),

  async header() {
    const { page, host } = await project();
    const bare = `document.querySelector('body > header .space')`;
    // An empty place of it takes nobody away from what they write.
    await sessions();
    await press(desk, `document.getElementById('words')`);
    await type('box');
    await press(page, bare, true);
    let sent = await type('emptyplace');
    await comes(place.box, 'place');
    let missed = lost(sent, (await place.box()).slice(3));
    keyboard.control('`');
    await until(desk, `!!document.activeElement.closest('.screen')`, 'the terminal of the session');
    await press(page, bare, true);
    sent = await type('emptyplace');
    await comes(place.session, 'place');
    missed += lost(sent, await place.session());
    assert(seated());
    await nowhere();
    const wrote = [await place.box(), await place.session()];

    // A button of the project leads to the project.
    const dark = await js(page, `document.documentElement.dataset.theme`);
    await press(page, `$('theme')`);
    await reached(() => !seated(), 'the project of the button');
    await until(
      page,
      `document.hasFocus() && document.documentElement.dataset.theme !== ${JSON.stringify(dark)}`,
      'what the button does'
    );
    await type('gone');
    // The one of the sessions leads there and back.
    await press(page, `$('openSeat')`);
    await reached(seated, 'the sessions by their button');
    await type('back');
    await comes(place.session, 'back');
    await press(page, `$('openSeat')`);
    await reached(() => !seated(), 'the project by the same button');
    wrote[1] += 'back';

    // A dialog left open over the project keeps what was written in it.
    await press(page, `$('workMenu')`);
    const field = () => js(page, `document.querySelector('.jumpSearch')?.value || ''`);
    await until(
      page,
      `document.activeElement === document.querySelector('.jumpSearch')`,
      'the search of the project'
    );
    await type('find');
    await comes(field, 'find');
    keyboard.alt('9');
    await type('over');
    await comes(place.session, 'over');
    wrote[1] += 'over';
    assert.equal(await field(), 'find');
    await press(page, bare, true);
    await reached(() => !seated(), 'the dialog again');
    await until(page, `document.hasFocus() && $('dialog').open`, 'the dialog in use');
    await type('more');
    await comes(field, 'more');
    assert.equal(await field(), 'findmore');
    assert.deepEqual([await place.box(), await place.session()], wrote);
    assert.equal(only(host.end.typed), '');
    return missed + ' of 20 letters lost right after a press on an empty place';
  },

  async swap() {
    const { page, host } = await project();
    await enter({ page, host });
    const said = { project: '', box: '', session: '', note: '' };
    const memo = () => js(page, `document.querySelector('#body textarea')?.value || ''`);
    const read = { ...place, project: place.project(host), note: memo };
    const say = async (where) => {
      const text = letters.slice(turn % 23, (turn % 23) + 3);
      turn += 3;
      said[where] += await type(text);
      // What is on its way when a project goes behind is dropped, so see it arrive first.
      await comes(read[where], text);
    };
    await say('project');
    // The box and the terminal are there once the sessions have been on screen.
    await sessions();
    await press(desk, `document.getElementById('words')`);
    await until(desk, `document.activeElement === document.getElementById('words')`);
    // Whoever knows the way types on at once after it. Alt+9 goes there and back,
    // Alt+5 only back.
    const walk = async (keys, here, there) => {
      let on = true;
      await say(there);
      for (const key of keys) {
        keyboard.alt(key);
        on = key === '9' && !on;
        await say(on ? there : here);
      }
      assert.equal(seated(), on);
    };
    await walk('59995959', 'project', 'box');
    if (!seated()) await sessions();
    keyboard.control('`');
    await until(desk, `!!document.activeElement.closest('.screen')`, 'the terminal of the session');
    await walk('59995959', 'project', 'session');
    // A box of the project, over its terminal.
    keyboard.alt('5');
    await reached(() => !seated(), 'the project');
    await js(page, `$('note').click()`);
    await until(
      page,
      `document.activeElement === document.querySelector('#body textarea')`,
      'the note'
    );
    keyboard.alt('9');
    await walk('599959595', 'note', 'session');
    await wait(80);
    for (const [where, text] of Object.entries(said)) assert.equal(await read[where](), text, where);
    return Object.values(said).join('').length + ' letters in four places, none lost';
  },

  // Whoever types meanwhile does not go to the sessions when the project is there.
  async openstays() {
    const one = await project();
    let go;
    held = new Promise((resolve) => (go = resolve));
    const asked = asking;
    await press(one.page, `$('openMore')`);
    await reached(() => asking > asked, 'the question about the folder');
    keyboard.alt('9');
    await wait(100);
    held = null;
    go();
    await type(letters.repeat(3));
    await reached(() => hosts.length === 2 && hosts[1].isForeground(), 'the second project');
    await wait(600);
    assert.deepEqual([seated(), await place.box(), await place.session()], [false, '', '']);
  },
  async opening() {
    const one = await project();
    // The question about the folder stands open, and the person goes to the sessions.
    let go;
    held = new Promise((resolve) => (go = resolve));
    const asked = asking;
    await press(one.page, `$('openMore')`);
    await reached(() => asking > asked, 'the question about the folder');
    keyboard.alt('9');
    await wait(200);
    assert.equal(seated(), false, 'The window stays with the project that is being opened');
    held = null;
    go();
    await reached(() => hosts.length === 2, 'the second project');
    await reached(seated, 'the sessions after it');
    await until(desk, `document.hasFocus()`, 'the keys at the sessions');
    await press(desk, `document.getElementById('words')`);
    await type('after');
    await comes(place.box, 'after');
    await nowhere();
    keyboard.alt('5');
    await reached(() => hosts[1].isForeground(), 'the second project in front');
  },

  async ordinary() {
    const one = await project();
    await type('one');
    await comes(place.project(one.host), 'one');
    const two = await project();
    await type('two');
    await comes(place.project(two.host), 'two');
    // By the list, and then with the key for the terminal.
    const terminalOf = async ({ page }) => {
      await until(page, 'document.hasFocus()');
      keyboard.alt('1');
      await until(page, 'document.activeElement === term.textarea', 'the terminal by its key');
    };
    const go = async (from, to, at) => {
      await press(from.page, `document.querySelectorAll('#workList button')[${at}]`);
      await reached(() => to.host.isForeground(), 'the other project in front');
      await terminalOf(to);
    };
    await go(two, one, 0);
    await type('first');
    await comes(place.project(one.host), 'first');
    await go(one, two, 1);
    await type('second');
    await comes(place.project(two.host), 'second');
    const shut = async () => {
      const asked = asking;
      await press(two.page, `$('workMenu')`);
      await until(
        two.page,
        `document.activeElement === document.querySelector('.jumpSearch')`,
        'the commands of the project'
      );
      // The last of them, from the first one up.
      keyboard.tap('Up');
      await until(
        two.page,
        `document.querySelector('.jumpList [aria-selected=true]')?.textContent.includes('현재 프로젝트 닫기')`,
        'the way to close it'
      );
      keyboard.tap('Enter');
      await reached(() => asking > asked, 'the question before it closes');
    };
    // Whoever leaves for the sessions meanwhile has not said yes.
    let go2;
    held = new Promise((resolve) => (go2 = resolve));
    answer = 1;
    await shut();
    keyboard.alt('9');
    await reached(seated, 'the sessions');
    held = null;
    go2();
    await press(desk, `document.getElementById('words')`);
    await type('aside');
    await comes(place.box, 'aside');
    assert.equal(
      two.host.disposed,
      false,
      'A project behind the sessions is not closed by a question it asked before'
    );
    keyboard.alt('5');
    await reached(() => two.host.isForeground(), 'the second project again');
    await shut();
    await reached(
      () => two.host.disposed && one.host.isForeground(),
      'the first project after the second'
    );
    await terminalOf(one);
    await type('last');
    await comes(place.project(one.host), 'last');
    await wait(80);
    assert.deepEqual(
      [only(one.host.end.typed), only(two.host.end.typed), await place.box()],
      ['onefirstlast', 'twosecond', 'aside']
    );
  },

  async button() {
    const { page, host } = await project();
    await press(page, `$('openSeat')`);
    await reached(seated, 'the sessions by their button');
    keyboard.alt('5');
    await reached(() => !seated(), 'the project');
    await until(page, 'document.hasFocus()');
    // The button was the last thing in use there, and a blank presses a button.
    await type('ab cd');
    await wait(200);
    assert.deepEqual([seated(), await place.box(), await place.session()], [false, '', '']);
    return only(host.end.typed).length + ' of 5 characters in the terminal';
  },

  // From here on it takes the rail that both screens share.
  async railsession() {
    const one = await project();
    // The session in front has its terminal in use. That one runs.
    await sessions();
    keyboard.control('`');
    await until(desk, `!!document.activeElement.closest('.screen')`, 'the terminal of the session');
    keyboard.alt('5');
    await reached(() => !seated(), 'the project');
    // To and fro. The page is busy, as with a long conversation: a key overtakes the news then.
    for (const [id, text] of [
      [other.sid, 'first'],
      [sid, 'second'],
      [other.sid, 'third'],
      [sid, 'last'],
    ]) {
      const had = await ask(one, id, 250);
      // At once: a page that turns only after it is shown gets the first of them too early.
      await arrive(id, had, () => {
        for (const char of text) keyboard.tap(char);
        return text;
      });
      keyboard.alt('5');
      await reached(() => !seated(), 'the project again');
    }
  },

  async next() {
    const one = await project();
    const two = await project();
    await enter(two);
    // A session waits for an answer. In the project behind, the session broke off.
    running(false, process.ppid, other.sid, 'bbbbbbbb', { status: 'waiting', waitingFor: 'input needed' });
    one.host.phase = 'failed';
    one.host.update();
    await until(two.page, `document.querySelectorAll('#waits .railRow').length === 2`, 'both in the list');
    const had = await written();
    keyboard.control('0');
    await arrive(other.sid, had);
    // On to the project. The words go to its terminal, and none to the session.
    const left = await written();
    keyboard.control('0');
    await reached(() => !seated() && one.host.isForeground(), 'the project that waits');
    await until(one.page, 'document.hasFocus()');
    await until(one.page, `document.activeElement?.closest('.xterm')`, 'its terminal');
    await type('there');
    await wait(300);
    assert.deepEqual([only(one.host.end.typed), only(two.host.end.typed)], ['there', '']);
    one.host.end.typed.length = 0;
    assert.deepEqual(await written(), left);
    // It has gone round. The one that still waits comes again.
    const again = await written();
    keyboard.control('0');
    await arrive(other.sid, again, () => type('again'));
    // A key held down is one press, on the page it began on and on the next one.
    keyboard.alt('5');
    await reached(() => !seated(), 'the project again');
    await enter(one.host.isForeground() ? one : two);
    const steps = [seated()];
    const see = setInterval(() => seated() !== steps.at(-1) && steps.push(seated()), 5);
    await keyboard.rest('0', 1200);
    clearInterval(see);
    assert.deepEqual(steps, [false, true]);
    keyboard.alt('5');
    await reached(() => !seated(), 'the project once more');
    // Also between two projects that both wait.
    running(false, process.ppid, other.sid, 'bbbbbbbb');
    two.host.phase = 'failed';
    two.host.update();
    const [here, there] = one.host.isForeground() ? [one, two] : [two, one];
    await until(here.page, `document.querySelectorAll('#waits .railRow').length === 1`, 'the other project');
    await enter(here);
    let went = 0;
    let at = here;
    const look = setInterval(() => {
      const now = one.host.isForeground() ? one : two;
      if (now !== at) went++;
      at = now;
    }, 5);
    await keyboard.rest('0', 1200);
    clearInterval(look);
    assert.deepEqual([went, at === there], [1, true]);
  },

  async railproject() {
    const one = await project();
    const two = await project();
    const ids = [];
    for (const { page } of [one, two]) ids.push((await js(page, 'desk.worklist()')).self);
    const go = async (to, id, text) => {
      await press(desk, `document.querySelector('#works [data-row="${id}"]')`);
      await reached(() => !seated() && to.host.isForeground(), 'the project of the row');
      await until(to.page, 'document.hasFocus()');
      await type(text);
      await wait(200);
      assert.deepEqual(
        [seated(), only(to.host.end.typed), await place.box(), await place.session()],
        [false, text, '', '']
      );
    };
    // One was left with its terminal in use, the other by a row of its own rail.
    const row = `document.querySelector('#besideList [data-row="${other.sid}"]')`;
    await until(two.page, `!!${row}`, 'the other session in the rail');
    await press(two.page, row);
    await reached(seated, 'the sessions');
    await until(desk, `document.querySelectorAll('#works [data-row]').length === 2`, 'both projects');
    await go(one, ids[0], 'ab cd');
    await sessions();
    await go(two, ids[1], 'ef gh');
  },

  // Opening one takes a moment when its records are long. Whoever went on meanwhile
  // is not fetched back in the middle of a word.
  async railaway() {
    const one = await project();
    const two = await project();
    await givenUp(two, one, () => press(two.page, `document.querySelectorAll('#workList button')[0]`));
  },
  async railaside() {
    const one = await project();
    const two = await project();
    await press(two.page, `document.querySelectorAll('#workList button')[0]`);
    await reached(() => one.host.isForeground(), 'the first project in front');
    await js(one.page, `desk.worklist().then(({ items }) => desk.floatWork({ id: items[1].id }))`);
    await reached(() => over(two.page) !== win && over(two.page).isFocused(), 'a window of its own');
    await enter(two);
    over(one.page).focus();
    await until(one.page, 'document.hasFocus()');
    await givenUp(one, two, () => over(two.page).focus());
  },

  // Before the page has turned it is still at the session before, however long that takes.
  async raillate() {
    const one = await project();
    await arrive(other.sid, await ask(one, other.sid, 2500));
  },

  // Whoever does not wait presses another way there, more than once. It is the same arrival.
  async railhaste() {
    const one = await project();
    const nine = () => keyboard.alt('9');
    const button = () => press(one.page, `$('openSeat')`);
    for (const [id, busy, ways] of [
      [other.sid, 600, [nine]],
      [sid, 300, [nine]],
      [other.sid, 600, [nine, nine, nine]],
      [sid, 600, [button]],
    ]) {
      const had = await ask(one, id, busy);
      for (const way of ways) {
        assert(!seated(), 'On screen before the page has turned');
        await way();
        await wait(50);
      }
      await arrive(id, had);
      keyboard.alt('5');
      await reached(() => !seated(), 'the project again');
    }
  },

  // The person is at the project already, and what is on its way is given up.
  async railback() {
    const one = await project();
    for (const ways of ['5', '95']) {
      const had = await ask(one, ways === '5' ? other.sid : sid, 600);
      for (const way of ways) {
        keyboard.alt(way);
        await wait(50);
      }
      // Nothing is typed until the page is free again. Words would give it up as well.
      await js(desk, '1');
      await wait(200);
      assert.equal(seated(), false, ways);
      const sent = await type(letters);
      await wait(200);
      assert.deepEqual([seated(), only(one.host.end.typed)], [false, sent], ways);
      assert.deepEqual(await written(), had);
    }
  },

  // Whoever goes on writing where they are has not gone. A sentence is never cut in two.
  async railstays() {
    const one = await project();
    const had = await ask(one, other.sid, 1100);
    const sent = await type(letters.repeat(3));
    await wait(200);
    assert.deepEqual([seated(), only(one.host.end.typed)], [false, sent], 'In the terminal');
    assert.deepEqual(await written(), had);

    await ask(one, sid, 1100);
    await press(one.page, `$('workMenu')`);
    const search = `document.querySelector('.jumpSearch')`;
    await until(one.page, `!!${search} && document.activeElement === ${search}`, 'the search');
    const asked = await type(letters.repeat(3));
    await wait(200);
    assert.deepEqual(
      [seated(), await js(one.page, `${search}.value`)],
      [false, asked],
      'In the search'
    );
    assert.deepEqual(await written(), had);
  },

  // It loads again and is asked again. Whoever waits gets there, whoever writes stays.
  async raildies() {
    console.error = () => {};
    const one = await project();
    const had = await ask(one, other.sid, 600);
    desk.forcefullyCrashRenderer();
    await arrive(other.sid, had);
    keyboard.alt('5');
    await reached(() => !seated(), 'the project again');
    const before = await ask(one, sid, 600);
    desk.forcefullyCrashRenderer();
    const sent = await type(letters.repeat(4));
    await wait(1200);
    assert.deepEqual([seated(), only(one.host.end.typed)], [false, sent]);
    assert.deepEqual(await written(), before);
  },

  // The browser is a page of its own over the project. What is written there counts too.
  async web() {
    const { page, host } = await project();
    await js(page, `$('url').value = 'https://example.com/'; switchTab('web'); void 0`);
    await until(page, `$('go').offsetWidth > 0`, 'the browser of the project');
    await js(page, `$('go').click()`);
    const field = `document.getElementById('q')`;
    await reached(() => web && tried(web, `!!${field}`), 'its page');
    const had = await written();
    const row = `document.querySelector('#besideList [data-row="${other.sid}"]')`;
    await until(page, `!!${row}`, 'the other session in the rail');
    await press(page, row, false, () => occupy(1100));
    await press(web, field);
    await until(web, `document.activeElement === ${field}`, 'the field');
    const sent = await type(letters.repeat(3));
    await wait(200);
    assert.deepEqual([seated(), await js(web, `${field}.value`)], [false, sent]);
    assert.equal(only(host.end.typed), '');
    assert.deepEqual(await written(), had);
  },

  // Nobody pressed anything here. Whoever is in the middle of a sentence stays with it, at a
  // session, and in a window of their own.
  async called() {
    const call = () => app.emit('second-instance', {}, ['Weave.exe', '--open=' + other.sid]);
    const one = await project();
    const two = await project();
    await sessions();
    await press(desk, `document.getElementById('words')`);
    await type('begin');
    call();
    await type(letters.repeat(2));
    await wait(300);
    const all = await written();
    assert.deepEqual(
      { before: all[sid].join(''), named: all[other.sid].join('') },
      { before: 'begin' + letters.repeat(2), named: '' },
      'At a session'
    );
    keyboard.alt('5');
    await reached(() => two.host.isForeground(), 'the project again');
    await press(two.page, `document.querySelectorAll('#workList button')[0]`);
    await reached(() => one.host.isForeground(), 'the first project in front');
    await js(one.page, `desk.worklist().then(({ items }) => desk.floatWork({ id: items[1].id }))`);
    await reached(() => over(two.page) !== win && over(two.page).isFocused(), 'a window of its own');
    await enter(two);
    one.host.end.typed.length = 0;
    await type('begin');
    call();
    await type(letters.repeat(2));
    await wait(300);
    assert.deepEqual(
      [only(two.host.end.typed), only(one.host.end.typed)],
      ['begin' + letters.repeat(2), ''],
      'In a window of their own'
    );
    assert.deepEqual(await written(), all);
  },

  // It takes the focus for a moment while it loads again, and no more than that.
  async hidden() {
    console.error = () => {};
    const one = await project();
    const two = await project();
    const three = await project();
    for (const [gone, on] of [
      [two, false],
      [one, true],
    ]) {
      if (on) {
        await sessions();
        await press(desk, `document.getElementById('words')`);
      }
      for (let n = 0; n < 2; n++) {
        const read = on ? place.box : place.project(three.host);
        const had = (await read()).length;
        const back = new Promise((resolve) => gone.page.once('did-finish-load', resolve));
        const words = type(letters.repeat(3));
        await wait(150);
        gone.page.forcefullyCrashRenderer();
        const sent = await words;
        await wait(300);
        const missed = lost(sent, (await read()).slice(had));
        assert(missed <= 3, missed + ' letters lost ' + (on ? 'in a session' : 'in a project'));
        if (!n) await back.then(() => wait(1200));
      }
    }
  },

  // Another project takes its place. It did not ask for the rest of the sentence.
  async closes() {
    const one = await project();
    const two = await project();
    await cutOff(two);
    assert.equal(only(one.host.end.typed), '', 'In the next project');
    await nowhere(two.name);
    // Whoever goes to the sessions by the key means what comes next for them.
    await type('stray');
    keyboard.alt('9');
    await reached(seated, 'the sessions');
    await wait(100);
    const had = await written();
    const sent = await type(letters);
    await wait(300);
    const now = await written();
    assert.equal(now[sid].map((t, at) => t.slice(had[sid][at].length)).join(''), sent);
    assert.equal(only(one.host.end.typed), '', 'In the next project');
  },

  async closespause() {
    const one = await project();
    const two = await project();
    await cutOff(two);
    await wait(1300);
    one.host.end.typed.length = 0;
    const sent = await type(letters);
    await comes(place.project(one.host), 'z');
    assert.equal(only(one.host.end.typed), sent);
  },

  // The window goes with its project, and the main window gets the keys.
  async closesapart() {
    const one = await project();
    for (const on of [false, true]) {
      const two = await project();
      await press(two.page, `document.querySelectorAll('#workList button')[0]`);
      await reached(() => one.host.isForeground(), 'the first project in front');
      await js(one.page, `desk.worklist().then(({ items }) => desk.floatWork({ id: items[1].id }))`);
      await reached(() => over(two.page) !== win && over(two.page).isFocused(), 'its own window');
      if (on) {
        await sessions();
        over(two.page).focus();
      }
      one.host.end.typed.length = 0;
      const had = await written();
      await cutOff(two);
      const where = on ? 'With the sessions on screen' : 'With a project in the main window';
      assert.equal(only(one.host.end.typed), '', where);
      assert.deepEqual(await written(), had, where);
    }
  },
};
// Asks for the other session, goes on to a project and types there for longer than the
// session takes to open.
async function givenUp(from, to, leave) {
  const row = `document.querySelector('#besideList [data-row="${other.sid}"]')`;
  await until(from.page, `!!${row}`, 'the other session in the rail');
  occupy(1100);
  await press(from.page, row);
  await leave();
  await reached(() => to.host.isForeground(), 'the project gone to');
  await until(to.page, 'document.hasFocus()');
  to.host.end.typed.length = 0;
  const sent = await type(letters.repeat(4));
  await wait(400);
  assert.deepEqual(
    [seated(), only(to.host.end.typed), await place.box(), await place.session()],
    [false, sent, '', '']
  );
}
// The last of the projects goes to a window of its own, and the person types there.
// The one at a place in the list is in front in the main window and breaks down.
async function apart(count, at, on) {
  const all = [];
  while (all.length < count) all.push(await project());
  const mine = all.pop();
  const front = all[at];
  await press(mine.page, `document.querySelectorAll('#workList button')[${at}]`);
  await reached(() => front.host.isForeground(), 'the project to break down in front');
  await js(
    front.page,
    `desk.worklist().then(({ items }) => desk.floatWork({ id: items[${count - 1}].id }))`
  );
  await reached(() => over(mine.page) !== win && over(mine.page).isFocused(), 'a window of its own');
  if (on) {
    await sessions();
    over(mine.page).focus();
  }
  await enter(mine);
  const said = await through(front, place.project(mine.host), mine.name);
  assert.equal(mine.host.isForeground(), true);
  assert.equal(seated(), on && count > 2);
  return said;
}

app.once('browser-window-created', (_event, window) => {
  win = window;
  win.webContents.once('did-finish-load', async () => {
    try {
      await until(win.webContents, `!$('openSeat').hidden && $('welcome').offsetWidth > 0`, 'the app');
      await reached(() => session, 'the session attached');
      const said = await walked[walk]();
      console.log('PASS ' + walk + ': ' + walks[walk] + (said ? '\n     ' + said : ''));
      fs.writeFileSync(path.join(root, 'passed'), '');
      app.exit(0);
    } catch (error) {
      fail(error);
    }
  });
});
require('../src/app.cjs');
