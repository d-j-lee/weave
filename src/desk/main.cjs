'use strict';
// The sessions that run on this PC, as one part of the app. The app gives it a
// place in its window. The page, its storage and its bridge are its own.
const { app, WebContentsView, clipboard, dialog, ipcMain, session, shell } = require('electron');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { binaries, check } = require('../core/policy.cjs');
const { replaceSync } = require('../core/replace.cjs');
const { channel } = require('../core/output.cjs');
const { gitBash } = require('../core/statusline.cjs');
const { Host } = require('./host.cjs');
const { Desk } = require('./desk.cjs');
const { Eye } = require('./eye.cjs');
const { Reach } = require('./reach.cjs');
const { asked, onThisPc } = require('../sessions/paths.cjs');
const W = require('./ui/words.js');

const origin = 'weave://desk/';
const ui = (name) => path.join(__dirname, 'ui', name);
// Found the way any module is, so a checkout without its own copy also runs.
const vendor = (name) => {
  const [pack, ...rest] = name.split('/');
  return path.join(path.dirname(require.resolve('@xterm/' + pack + '/package.json')), ...rest);
};
// Bundled files only. Nothing of a project or a conversation is served.
const assets = {
  '/': [ui('index.html'), 'text/html'],
  '/desk.css': [ui('desk.css'), 'text/css'],
  '/md.js': [ui('md.js'), 'text/javascript'],
  '/words.js': [ui('words.js'), 'text/javascript'],
  '/group.js': [ui('group.js'), 'text/javascript'],
  '/since.js': [ui('since.js'), 'text/javascript'],
  '/lane.js': [ui('lane.js'), 'text/javascript'],
  '/deep.js': [ui('deep.js'), 'text/javascript'],
  '/over.js': [ui('over.js'), 'text/javascript'],
  '/later.js': [ui('later.js'), 'text/javascript'],
  '/board.js': [ui('board.js'), 'text/javascript'],
  '/prompt.js': [ui('prompt.js'), 'text/javascript'],
  '/card.js': [ui('card.js'), 'text/javascript'],
  '/terminal-look.js': [path.join(__dirname, '..', 'ui', 'terminal-look.js'), 'text/javascript'],
  '/rail.js': [path.join(__dirname, '..', 'ui', 'rail.js'), 'text/javascript'],
  '/press.js': [path.join(__dirname, '..', 'ui', 'press.js'), 'text/javascript'],
  '/term.js': [ui('term.js'), 'text/javascript'],
  '/desk.js': [ui('desk.js'), 'text/javascript'],
  '/xterm.js': [vendor('xterm/lib/xterm.js'), 'text/javascript'],
  '/xterm.css': [vendor('xterm/css/xterm.css'), 'text/css'],
  '/fit.js': [vendor('addon-fit/lib/addon-fit.js'), 'text/javascript'],
};
// Reading runs beside the window. If it stops, say so, forget what it knew and
// start it again: an old state must not pass for the current one.
function reader(hear, workerData, again) {
  const waiting = new Map();
  let id = 0;
  let worker; // none for the second between its end and the next one
  let closed = false;
  const stopped = () => new Error('기록을 읽는 작업이 멈췄습니다. 잠시 뒤 다시 시도하세요.');
  function begin() {
    worker = new Worker(path.join(__dirname, '..', 'sessions', 'worker.cjs'), { workerData });
    worker.on('message', (m) => {
      // What it had already sent when the app closed.
      if (closed) return;
      if (!m.id) return hear(m);
      const w = waiting.get(m.id);
      waiting.delete(m.id);
      if (m.error) w?.reject(new Error(m.error));
      else w?.resolve(m.value);
    });
    let why = '';
    worker.on('error', (error) => (why = error.message));
    worker.on('exit', () => {
      worker = null;
      for (const w of waiting.values()) w.reject(stopped());
      waiting.clear();
      if (closed) return;
      hear({ type: 'live', rows: null });
      hear({ type: 'fault', why: '기록을 읽는 작업이 멈춰 다시 시작합니다. ' + why });
      setTimeout(() => {
        if (closed) return;
        begin();
        again();
      }, 1000);
    });
  }
  begin();
  const call = (name, arg) =>
    new Promise((resolve, reject) => {
      if (!worker) return reject(stopped());
      waiting.set(++id, { resolve, reject });
      worker.postMessage({ id, call: name, arg });
    });
  return {
    call,
    stop: () => {
      closed = true;
      return worker?.terminate();
    },
  };
}

const within = (dir, root) => {
  const end = (p) => path.win32.normalize(String(p)).toLowerCase().replace(/\\?$/, '\\');
  return end(dir).startsWith(end(root));
};
function store(file) {
  return {
    read() {
      try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch {
        return null;
      }
    },
    write(value) {
      fs.writeFileSync(file + '.tmp', JSON.stringify(value));
      replaceSync(file + '.tmp', file);
    },
  };
}

// win: the window it has a place in. dir: where it keeps its things. argv: how the app was started.
// shown() -> is it on screen now. bring(ready): put it there once ready ends, or say why it fails.
// tell(): what its rail says has changed.
// ours(row) -> does a project of the workspace run this session. work({ row, cwd }): go to it there, or open its folder.
// project(id): go to that project. meet(row): to what waits in one. next(): to
// the next that waits, or the session it is in for the page to go to.
function begin({ win, dir: base, argv, shown, bring, tell, ours, work: toWork, project, meet, next }) {
  let first = asked(argv);
  let desk;
  let look = null; // the theme and the size of the letters
  let queue = []; // the sessions that wait for the person, as the page has them
  let railed = '';
  let usage = null;
  let beside = null; // the projects and what is left, as the workspace last said
  const dir = path.join(base, 'sessions');
  fs.mkdirSync(dir, { recursive: true });
  // Drafts, words kept for later and what was read live in the page's own
  // storage. It is the one of the builds in which this was the whole app.
  const own = session.fromPath(base);
  own.protocol.handle('weave', async (req) => {
    const u = new URL(req.url);
    if (u.host !== 'desk' || !Object.hasOwn(assets, u.pathname)) return new Response('Missing', { status: 404 });
    const [file, type] = assets[u.pathname];
    return new Response(await fs.promises.readFile(file), {
      headers: { 'Content-Type': type + '; charset=utf-8', 'X-Content-Type-Options': 'nosniff' },
    });
  });
  own.setPermissionRequestHandler((_wc, _permission, cb) => cb(false));
  own.setPermissionCheckHandler(() => false);
  const view = new WebContentsView({
    webPreferences: {
      session: own,
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      devTools: !app.isPackaged,
      navigateOnDragDrop: false,
      spellcheck: false,
    },
  });
  const wc = view.webContents;
  const wire = channel((name, value) => post(name === 'data' ? { type: 'terms', data: JSON.parse('[' + value.slice(0, -1) + ']') } : value));
  let visit = 0;
  let front = '';
  const post = (message) => {
    if (message.type === 'tabs') {
      // Leaving this tab also ends the visit, even if it comes back in front.
      if (message.front !== front) {
        front = message.front;
        visit++;
      }
      queue = message.queue;
      railing();
    }
    if (!wc.isDestroyed()) wc.send('desk', message);
  };
  const inView = () => !win.isDestroyed() && shown() && win.isVisible() && !win.isMinimized();
  const looking = () => inView() && win.isFocused();
  // A burst from a terminal is many small writes. Send one turn of it at once.
  const emit = (message) => (message.type === 'term' ? wire.send('data', JSON.stringify(message) + ',') : post(message));

  // What a terminal shows right now, read from the terminal itself.
  const looks = new Map();
  let turn = 0;
  const screen = (key) =>
    new Promise((resolve) => {
      const id = ++turn;
      looks.set(id, resolve);
      setTimeout(() => looks.delete(id) && resolve(null), 1500);
      // Behind the terminal output that is already on its way.
      wire.send('look', { type: 'look', id, key });
    });
  // Has the page taken in all that it was told so far. One that is busy with a
  // long conversation takes its time, one that loads again has to be asked again.
  function arrived() {
    const id = ++turn;
    const ask = () => wire.send('look', { type: 'look', id, key: desk.front });
    const again = setInterval(ask, 1000);
    const stop = () => (clearInterval(again), looks.delete(id));
    return { stop, yes: new Promise((resolve) => (looks.set(id, resolve), ask())) };
  }
  const bin = binaries();
  const pty = require('node-pty');
  // The sessions as the rail of the workspace names them, in the same order.
  // One that a project runs stands there as that project.
  const rail = (folder) =>
    (desk?.running() || [])
      .map((v) => {
        const s = W.state(v.now, v.unseen);
        return { sid: v.sid, name: v.name, tone: s.tone, mark: s.mark, state: s.short, folder: path.win32.basename(v.cwd), near: !!folder && within(v.cwd, folder) };
      });
  // Those that wait, for the rail of the workspace.
  const waits = () => queue.map(W.outside);
  function railing() {
    const next = JSON.stringify([waits(), rail()]);
    if (next === railed) return;
    railed = next;
    tell();
  }
  const hear = (message) => {
    // What the status line said of the limits is shown together with what the
    // projects know, so it goes that way round.
    if (message.type === 'usage') {
      const row = (label, w) => w && w.resets > Date.now() && { label, left: Math.max(0, 100 - w.used), reset: w.resets };
      usage = { at: message.at, rows: [row('5시간', message.five), row('7일', message.week)].filter(Boolean) };
      tell();
    } else {
      desk.hear(message);
      // One without a tab changes nothing on this page.
      if (message.type === 'live') railing();
    }
    eye.hear(message);
  };
  const work = reader(hear, { usage: path.join(dir, 'usage.json'), asks: path.join(dir, 'asks') }, () => desk.rewatch().catch(() => {}));
  const host = new Host({ claude: bin.claude, dir, ptyFactory: (...args) => pty.spawn(...args), bash: gitBash(bin.git) });
  const tabOf = (sid) => desk.tabs.find((t) => t.sid === sid);
  const eye = new Eye({
    ask: (args, input, signal) => host.think(args, input, signal),
    material: (sid, about) => work.call('dossier', { sid, about }),
    store: store(path.join(dir, 'eyes.json')),
    emit: (message) => {
      post(message);
      desk.show();
    },
    open: (sid) => !!tabOf(sid),
    name: (sid) => (tabOf(sid) ? desk.view(tabOf(sid)).name : ''),
  });
  const beat = setInterval(() => {
    eye.tick();
    void desk.peek();
  }, 1000);
  // How many instructions a day left from here. Numbers only, no words.
  const days = store(path.join(dir, 'days.json'));
  const count = (what) => {
    try {
      const all = days.read() || {};
      const today = new Date().toLocaleDateString('sv');
      (all[today] ??= {})[what] = (all[today][what] || 0) + 1;
      days.write(Object.fromEntries(Object.entries(all).sort().slice(-400)));
    } catch {
      // A number that could not be written must not look like words that were not sent.
    }
  };
  desk = new Desk({
    count,
    service: work.call,
    hint: (sid, since) => eye.hint(sid, since),
    host,
    reach: process.platform === 'win32' ? new Reach() : null,
    store: store(path.join(dir, 'desk.json')),
    emit,
    ours,
    shown,
    focused: looking,
    nudge: () => win.isFocused() || win.flashFrame(true),
    screen,
  });

  // The sign-in can change in any terminal. Ask again when the person returns.
  let askedAt = 0;
  async function account() {
    if (!bin.claude || Date.now() - askedAt < 300000) return;
    askedAt = Date.now();
    const who = await host.account().catch(() => null);
    if (who) post({ type: 'account', ...who });
  }
  const calls = {
    boot: async () => {
      await desk.boot();
      await desk.replay();
      for (const tab of desk.tabs) eye.show(tab.sid);
      if (look) post({ type: 'wear', ...look });
      if (beside) post({ type: 'beside', ...beside });
      const sid = first;
      first = '';
      if (sid) await point(sid);
      void account();
      // The product's own number. Started from a script, the app would give Electron's.
      return { version: require('../../package.json').version, claude: !!bin.claude };
    },
    list: () => desk.list(),
    open: (sid) => desk.open(sid),
    select: (key) => desk.select(key),
    close: (key) => desk.close(key),
    move: (key, to) => desk.move(key, to),
    rename: (key, label) => desk.rename(key, label),
    connect: (key) => (desk.hands(desk.tab(key)) === 'work' ? calls.work(key) : desk.connect(key)),
    project: (id) => project(id),
    meet: (row) => meet(row),
    next: () => next(),
    // The same folder as a project, where a task is planned, checked and handed over.
    work: (key) => {
      const tab = desk.tab(key);
      return toWork({ row: desk.row(tab) || { sid: tab.sid }, cwd: tab.cwd });
    },
    detach: (key) => desk.detach(key),
    stop: async (key) => {
      const here = visit;
      const tab = desk.tab(key);
      const { sid, job } = tab;
      const current = () => visit === here && inView() && desk.front === key && tab.sid === sid && tab.job === job;
      if (!current()) return false;
      const { name } = desk.view(tab);
      const { response } = await dialog.showMessageBox(win, {
        type: 'question',
        message: '「' + name + '」 세션을 끝낼까요?',
        detail: '하던 일이 멈춥니다. 대화는 남아 있어 나중에 이어서 할 수 있습니다.\n탭만 닫으려면 × 를 누르세요. 세션은 계속 돕니다.',
        buttons: ['그대로 두기', '세션 끝내기'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (response !== 1 || !current()) return false;
      // A native dialog can resolve before the window gets focus back.
      // Wait for the owner without pulling the user away from another window.
      if (!win.isFocused()) {
        try {
          await once(win, 'focus', { signal: AbortSignal.timeout(1000) });
        } catch (error) {
          if (error.name !== 'AbortError') throw error;
        }
      }
      if (!current()) return false;
      check(win.isFocused(), '세션을 끝내지 않았습니다. 창으로 돌아와 다시 시도하세요.');
      await desk.stop(key);
      return true;
    },
    pick: async () => {
      const { filePaths } = await dialog.showOpenDialog(win, { properties: ['openDirectory'], title: '새 세션을 시작할 폴더' });
      return filePaths[0] || '';
    },
    create: (cwd, name) => desk.create(cwd, name),
    say: (key, text, sid) => desk.say(key, text, sid),
    keep: (key) => desk.keep(key),
    mirror: (key, on) => void desk.mirror(key, on === true).catch(() => {}),
    reply: (key, id, reply) => desk.reply(key, id, reply),
    // The reader beside a session, by the tab the person sees it in.
    eye: (key, what, value) => {
      const { sid } = desk.tab(key);
      check(sid, '아직 읽을 대화가 없습니다.');
      desk.keep(key);
      if (what === 'on') eye.turn(sid, value === true);
      else if (what === 'set') eye.set(sid, value && typeof value === 'object' ? value : {});
      else if (what === 'now') eye.now(sid);
      return eye.view(sid);
    },
    changes: (sid, file) => work.call('changes', { sid, file }),
    // Text of a document the session wrote, never of any other file.
    read: (sid, file, have) => work.call('read', { sid, file, have }),
    agent: (sid, id, size) => work.call('agent', { sid, id, size }),
    // Shows where it is. Nothing of a session is ever run or opened from here.
    reveal: (file) => {
      check(onThisPc(file) && file.length < 1024 && fs.existsSync(file), '그 파일이 지금은 없습니다.');
      shell.showItemInFolder(path.win32.normalize(file));
    },
    older: (sid, end) => work.call('older', { sid, end }),
    from: (sid, start) => work.call('from', { sid, start }),
    // Conversation text can hold any link. Only a web address the person clicked opens.
    link: async (url) => {
      const u = new URL(url);
      check(['http:', 'https:'].includes(u.protocol), '웹 주소만 엽니다.');
      await shell.openExternal(u.href);
    },
    copy: (text) => clipboard.writeText(String(text).slice(0, 2000000)),
  };
  // The rail of the workspace, another program or the way the app was started
  // names a session to show. It can come on screen once the page has gone to it:
  // what is typed on arrival is never for the session that was in front before.
  // A way always ends, whatever it waits for. Every other one waits behind it.
  let roads = 0;
  let road = Promise.resolve();
  function go(sid) {
    roads++;
    let page;
    let late;
    const there = async () => {
      await desk.open(sid);
      post({ type: 'opened' });
      if (late) await (page = arrived()).yes;
    };
    const way = Promise.race([
      new Promise((_, reject) => {
        late = setTimeout(() => reject(new Error('세션 화면이 답하지 않습니다. 잠시 뒤 다시 여세요.')), 20000);
      }),
      there(),
    ]).finally(() => {
      clearTimeout(late);
      late = null;
      page?.stop();
      roads--;
    });
    road = Promise.allSettled([road, way]).then(() => {});
    return way;
  }
  const point = (sid) => bring(go(sid));
  const local = (e) => e.senderFrame === wc.mainFrame && e.senderFrame?.url === origin;
  // The page stays alive behind a project or Tower. Reading, drawing the
  // terminal and keeping the draft on blur can continue there. A late Enter,
  // answer or navigation cannot act on behalf of the page now in front.
  const background = new Set([
    'boot', 'list', 'changes', 'read', 'agent', 'older', 'from', 'mirror', 'keep', 'rename',
  ]);
  ipcMain.handle('desk', async (e, name, args) => {
    try {
      check(local(e) && Object.hasOwn(calls, name) && Array.isArray(args), '알 수 없는 요청입니다.');
      check(background.has(name) || looking(), '세션 화면으로 돌아와 다시 시도하세요.');
      return { value: await calls[name](...args) };
    } catch (error) {
      return { error: error.message };
    }
  });
  // An attached PTY can ask xterm for its position, focus or capabilities
  // while out of sight. Accept only a whole report, never mouse input or a
  // report followed by text. A mirrored external console gets none of it.
  const report = /^\x1b\[(?:[IO]|0n|\??\d+;\d+R|[?>][\d;]+c|\??\d+;\d+\$y|8;\d+;\d+t)$/;
  ipcMain.on('desk:type', (e, key, data) => {
    if (!local(e) || typeof data !== 'string') return;
    if (looking() && key === desk.front) desk.type(key, data);
    else if (data.length <= 64 && report.test(data) && desk.tabs.some((t) => t.key === key && t.pty))
      desk.type(key, data);
  });
  ipcMain.on('desk:screen', (e, id, lines) => {
    const done = local(e) && looks.get(id);
    if (!done) return;
    looks.delete(id);
    done(Array.isArray(lines) ? lines.slice(-300).map((l) => String(l).slice(0, 1000)) : null);
  });
  ipcMain.on('desk:size', (e, key, cols, rows) => local(e) && desk.size(key, cols, rows));

  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', (e) => e.preventDefault());
  wc.on('render-process-gone', () => wc.loadURL(origin));
  win.on('focus', () => {
    win.flashFrame(false);
    if (!shown()) return;
    desk.seen();
    void account();
  });
  wc.loadURL(origin);
  return {
    view,
    waits,
    rail,
    usage: () => (usage?.rows.length ? usage : null),
    // Both end when the page is there. read fails to the page that asked for it.
    read: go,
    road: () => (roads ? road : null),
    share(next) {
      if (JSON.stringify(next) === JSON.stringify(beside)) return;
      beside = next;
      post({ type: 'beside', ...beside });
    },
    // It came on screen or left it. The session in front is seen, or waits like the others.
    turned() {
      visit++;
      desk.seen();
      if (shown()) void account();
    },
    // The page can stay attached through a lock, suspend or minimization.
    interrupt() {
      visit++;
      post({ type: 'interrupt' });
    },
    // Among the tabs, and nobody goes there. Gives its name.
    put: async (sid) => desk.view(await desk.open(sid, true)).name,
    asked(argv) {
      const sid = asked(argv);
      if (sid) void point(sid);
    },
    say: (why) => post({ type: 'fault', why }),
    wear(next) {
      look = next;
      post({ type: 'wear', ...look });
    },
    // Sessions live on without the app. Only the views end here.
    end() {
      clearInterval(beat);
      eye.dispose();
      desk.dispose();
      work.stop();
      host.dispose();
      if (!wc.isDestroyed()) wc.close();
    },
  };
}

module.exports = { origin, begin };
