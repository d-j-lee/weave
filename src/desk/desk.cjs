'use strict';
// The sessions a person keeps at hand: which tabs, who is running, whose move
// it is and where words can go. No Electron here, so all of it can be tested.
const { randomUUID, createHash } = require('node:crypto');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { check } = require('../core/policy.cjs');
const { isSid } = require('../sessions/paths.cjs');
const { submit, follow, clean, REPORT } = require('./typing.cjs');
const { answer, decide } = require('./answer.cjs');
const { turn } = require('./pages.cjs');
const { waiting } = require('./waiting.cjs');
const { outside } = require('./outside.cjs');
const { draft, current, holds, free, ready, read, tells, exact } = require('./ui/prompt.js');

const inside = (dir, root) => (path.win32.normalize(String(dir)) + '\\').toLowerCase().startsWith(path.win32.normalize(root).toLowerCase().replace(/\\?$/, '\\'));
const keep = 256 * 1024;
// The whole text, but not how it was broken into lines.
const same = (text) => String(text || '').replace(/\s+/g, '');
// Names some words without keeping them. The reader keeps this much of a text.
const mark = (text) => createHash('sha256').update(same(clean(String(text || '')).trim().slice(0, 20000))).digest('base64url');
const gist = (text) => String(text || '').replace(/\s+/g, ' ').trim().slice(0, 200);
// The person's move: worth pointing out when they are looking elsewhere.
const theirs = new Set(['wait', 'done', 'halt', 'stopped']);

class Desk {
  // service(call, arg) -> promise · store { read(), write(value) }
  // emit(message) to the screen · nudge(tab) when a session needs the person
  constructor({ service, host, store, emit, nudge = () => {}, focused = () => true, shown = () => true, patience = 20000, grace = 5000, confirm = 15000, screen = async () => null, hint = () => '', reach = null, count = () => {}, ours = () => false }) {
    Object.assign(this, { count, ours, reach, service, host, store, emit, nudge, focused, shown, patience, grace, confirm, screen, hint });
    this.asks = {}; // sid -> prompts open now, oldest first
    this.spent = new Set(); // prompts that got their Enter
    this.facing = new Map(); // birth of a process -> the prompt its window shows
    this.used = new Map(); // birth of a process -> the card that got a key
    this.stuck = new Map(); // birth of a process -> when to look at it again
    this.live = null;
    this.sessions = new Map(); // sid -> last state from the reader
    this.known = new Map(); // sid -> catalog entry
    const saved = store.read();
    // Running sessions the person closed the tab of, by the birth of their process.
    this.hidden = new Set((Array.isArray(saved?.hidden) ? saved.hidden : []).filter((b) => typeof b === 'string'));
    this.tabs = (Array.isArray(saved?.tabs) ? saved.tabs : [])
      .filter((t) => isSid(t?.sid) && typeof t.cwd === 'string')
      .map((t) => this.#tab(t.sid, t.cwd, { label: String(t.label || ''), held: t.held === true, auto: t.auto === true, late: (Array.isArray(t.late) ? t.late : []).filter((l) => typeof l?.mark === 'string' && Number.isFinite(l.since)), ...(isSid(t.key) ? { key: t.key } : {}), line: t.line === true ? null : '' }));
    this.front = this.tabs[saved?.front]?.key || this.tabs[0]?.key || '';
    this.key = '';
  }
  #tab(sid, cwd, more = {}) {
    return { key: randomUUID(), sid, cwd, label: '', held: false, auto: false, born: '', far: '', link: '', job: '', raw: '', total: 0, line: '', late: [], unseen: false, dims: { cols: 120, rows: 40 }, ...more };
  }
  tab(key) {
    const tab = this.tabs.find((t) => t.key === key);
    check(tab, '닫힌 탭입니다.');
    return tab;
  }
  #save() {
    this.store.write({
      // The key ties a tab to the words waiting in its box.
      tabs: this.tabs.filter((t) => t.sid).map(({ key, sid, cwd, label, held, auto, line, late }) => ({ key, sid, cwd, label, held, ...(auto ? { auto } : {}), ...(line === '' ? {} : { line: true }), ...(late.length ? { late: late.map(({ mark, since, sid, open }) => ({ mark, since, sid, open })) } : {}) })),
      front: this.tabs.findIndex((t) => t.key === this.front),
      hidden: [...this.hidden],
    });
  }
  #watch() {
    const sids = [...new Set(this.tabs.map((t) => t.sid).filter(Boolean))];
    const front = this.tabs.find((t) => t.key === this.front)?.sid || '';
    return this.service('watch', { sids, front });
  }

  // Where words for this session can go.
  //   on        attached here
  //   left      attached, but the window went to Claude Code's session list
  //   attach    in the background, one step away
  //   reach     open in a terminal of its own, which can be typed into from here
  //   elsewhere the same, but out of reach
  //   work      runs in a project of the workspace, which keeps its own rules for input
  //   closed    can be carried on from here
  //   unknown   the running list could not be read
  hands(tab) {
    if (tab.link === 'on') return this.row(tab)?.watched === false && Date.now() - tab.since > 2500 ? 'left' : 'on';
    if (tab.link) return tab.link; // starting | trust
    if (this.live === null) return 'unknown';
    const row = this.row(tab);
    // The workspace may be opening it right now, before it says that it runs.
    if (!row) return !tab.sid ? 'unknown' : this.ours({ sid: tab.sid }) ? 'work' : 'closed';
    if (this.ours(row)) return 'work';
    if (row.kind === 'background') return 'attach';
    return this.reach && row.born && tab.far !== row.born ? 'reach' : 'elsewhere';
  }
  row(tab) {
    if (!this.live) return null;
    const same = this.live.filter((r) => r.sid === tab.sid);
    // One conversation can be open in two terminals. The tab stays with its own.
    return (tab.job && this.live.find((r) => r.job === tab.job)) || same.find((r) => r.born && r.born === tab.born) || same[0] || null;
  }
  view(tab) {
    const s = this.sessions.get(tab.sid) || {};
    const row = this.row(tab);
    const about = this.known.get(tab.sid);
    const meta = s.meta || {};
    const name = tab.label || meta.name || about?.name || (row?.named && row.name) || meta.title || about?.title || about?.first || path.win32.basename(tab.cwd) || '새 세션';
    return {
      key: tab.key, sid: tab.sid, name, cwd: tab.cwd, hands: this.hands(tab), waking: tab.link === 'on' && !row?.status, shared: !tab.link && row?.kind === 'background' && row.watched, taken: !!tab.taken, unseen: tab.unseen,
      now: s.now || null, model: meta.model || '', effort: meta.effort || '', mode: meta.mode || '', context: meta.context || 0,
      said: meta.lastSaid ? { at: meta.lastSaid.at, text: gist(meta.lastSaid.text) } : null, told: meta.told || null, doing: s.now?.state === 'work' && meta.doing?.at >= (s.now.since || 0) ? meta.doing : null, hint: this.hint(tab.sid, s.now?.since || 0),
      away: meta.away || null, asked: meta.lastAsk || 0, queue: s.now?.state === 'closed' ? [] : (meta.queue || []).filter((q) => !q.hidden), cost: meta.cost || 0, moved: meta.cwd && meta.cwd !== tab.cwd ? meta.cwd : '',
      unread: s.unread || 0, unknown: s.unknown || {}, error: tab.error || '',
    };
  }
  #nameOf(row) {
    return this.known.get(row.sid)?.name || (row.named && row.name) || this.known.get(row.sid)?.title || row.name || path.win32.basename(row.cwd || '');
  }
  // What runs on this PC beside the projects: the tabs in their order, then the
  // sessions without one. Those the person put away come back only to ask.
  running() {
    if (!this.live) return [];
    const has = new Set(this.tabs.map((t) => t.sid));
    const kept = (r) => r.status === 'waiting' || (!this.hidden.has(r.born) && !inside(r.cwd || '', tmpdir()));
    return [
      ...this.tabs.map((t) => this.view(t)).filter((v) => v.sid && !['work', 'closed'].includes(v.hands)),
      // One conversation in two processes is one session.
      ...this.live
        .filter((r) => r.sid && !this.ours(r) && kept(r) && !has.has(r.sid) && has.add(r.sid))
        .map((r) => ({ sid: r.sid, name: this.#nameOf(r), cwd: r.cwd || '', unseen: false, now: { state: { waiting: 'wait', busy: 'work' }[r.status] || 'done' } })),
    ];
  }
  show() {
    const tabs = this.tabs.map((t) => this.view(t));
    // Away from this screen, the session in front waits like any other.
    // A project of the workspace says itself what it waits for.
    const queue = waiting({ tabs: tabs.filter((t) => t.hands !== 'work'), front: this.shown() ? this.front : '', rows: this.live?.filter((r) => !this.ours(r)), asks: this.#known(), nameOf: (row) => this.#nameOf(row), hint: this.hint, reach: !!this.reach });
    const message = { type: 'tabs', front: this.front, tabs, queue, live: this.live !== null };
    const key = JSON.stringify(message);
    if (key === this.key) return;
    this.key = key;
    this.emit(message);
  }

  hear(message) {
    if (message.type === 'live') {
      this.live = message.rows;
      // /clear and /resume change the conversation under a running session.
      for (const tab of this.tabs) {
        const row = tab.job && this.live?.find((r) => r.job === tab.job);
        if (row && row.sid !== tab.sid) {
          tab.sid = row.sid;
          tab.unseen = false;
          this.#save();
          this.#watch();
        }
      }
      this.#gather();
      return this.show();
    }
    if (message.type === 'state' || message.type === 'unreadable') {
      const before = this.sessions.get(message.sid)?.now?.state;
      this.sessions.set(message.sid, message.type === 'state' ? message : { now: { state: 'unknown', trail: [], open: [], side: [], tools: 0 }, meta: {}, unread: 0 });
      const at = message.now?.state;
      for (const tab of this.tabs.filter((t) => t.sid === message.sid)) {
        const looking = tab.key === this.front && this.focused();
        // The first state after opening is not news.
        if (before && before !== at && theirs.has(at) && (before === 'work' || before === 'side' || at === 'wait') && !looking) {
          tab.unseen = true;
          this.nudge(this.view(tab));
        } else if (at === 'work') tab.unseen = false;
        // Whoever still waits after a day has long looked for themselves.
        tab.late = tab.late.filter((l) => Date.now() - l.since < 86400000);
        for (const late of tab.sending ? [] : tab.late) {
          if (late.sid && late.sid !== tab.sid) continue;
          if (!this.#arrived(tab, late.mark, late.since)) continue;
          this.emit({ type: 'arrived', key: tab.key, text: late.text || '' });
          this.#took(tab, late);
          this.count('say');
        }
      }
      return this.show();
    }
    if (message.type === 'asks') {
      this.asks = message.all;
      const open = new Set(Object.values(this.asks).flatMap((l) => l.map((a) => a.id)));
      for (const id of this.spent) if (!open.has(id)) this.spent.delete(id);
      return this.#prompts();
    }
    this.emit(message);
  }

  // Sessions running in the person's own terminals are here without being asked
  // for. One that ends unopened leaves again, one whose tab was closed stays out.
  #gather() {
    if (!this.live) return;
    const rows = this.live.filter((r) => r.kind === 'terminal' && r.born);
    let changed = false;
    for (const tab of this.tabs) {
      if (tab.job) continue;
      const now = rows.find((r) => r.born === tab.born) || rows.find((r) => r.sid === tab.sid);
      // The same window went on to another conversation.
      if (now && now.sid !== tab.sid) {
        if (this.tabs.some((t) => t.sid === now.sid)) {
          // That one has a tab already. This one has no terminal any more.
          tab.born = '';
          continue;
        }
        tab.sid = now.sid;
        tab.unseen = false;
        changed = true;
      }
      if (now) tab.born = now.born;
    }
    // A file being replaced can hide a session for a moment.
    const left = this.tabs.filter((t) => {
      // A project of the workspace stands for its own session in the rail.
      if (t.auto && this.ours(this.row(t) || { sid: t.sid })) return false;
      if (!t.auto || t.key === this.front || t.link || this.row(t)) return ((t.gone = 0), true);
      if (!t.gone) setTimeout(() => (this.#gather(), this.show()), this.grace + 50).unref?.();
      t.gone ||= Date.now();
      return Date.now() - t.gone < this.grace;
    });
    if (left.length !== this.tabs.length) {
      this.tabs = left;
      changed = true;
    }
    if (this.reach)
      for (const r of rows.sort((a, b) => a.startedAt - b.startedAt)) {
        if (this.ours(r) || this.hidden.has(r.born) || this.tabs.some((t) => t.sid === r.sid || t.pty?.pid === r.pid) || inside(r.cwd, tmpdir())) continue;
        this.tabs.push(this.#tab(r.sid, r.cwd, { auto: true, born: r.born }));
        changed = true;
      }
    if (!changed) return;
    if (!this.tabs.some((t) => t.key === this.front)) {
      // Where the person last spoke is where they are.
      const last = [...this.tabs].sort((a, b) => (this.row(b)?.promptedAt || 0) - (this.row(a)?.promptedAt || 0))[0];
      this.#face(last);
    }
    this.#save();
    this.#watch();
  }
  // The tab on screen. Words may be written in its box from now on, so it no
  // longer leaves by itself.
  #face(tab) {
    this.front = tab?.key || '';
    if (tab) tab.auto = false;
  }

  // A card that was used is gone, even while its copy still stands.
  #prompts() {
    const all = {};
    for (const [sid, list] of Object.entries(this.asks)) {
      const left = list.filter((a) => !this.spent.has(a.id));
      if (left.length) all[sid] = left;
    }
    this.asks = all;
    this.show();
    this.emit({ type: 'asks', all: this.#known() });
  }
  // A copy left by the session itself knows all of it, a window only a part.
  #known() {
    const all = {};
    for (const [born, ask] of this.facing) {
      const row = this.live?.find((r) => r.born === born);
      // One conversation can ask in two windows. The tab has its own.
      const tab = row && this.tabs.find((t) => t.sid === row.sid);
      const own = !tab || this.row(tab)?.born === born;
      // That of another window is told of. Its card would answer nothing here.
      if (row && (!all[row.sid] || (tab && own))) all[row.sid] = [own ? ask : { ...ask, page: undefined }];
    }
    return { ...all, ...this.asks };
  }
  // What stands open in the person's own terminals. Only the window knows: a
  // question is not in the record before it is answered. This only reads.
  async peek() {
    // One helper serves every window. While words go in it is left alone.
    if (!this.reach || !this.live || this.peeking || this.tabs.some((t) => t.sending)) return;
    this.peeking = true;
    const shown = () => JSON.stringify([...this.facing].map(([born, { missed, ...ask }]) => [born, ask]));
    const before = shown();
    try {
      const open = this.live.filter((r) => r.kind === 'terminal' && r.born && r.status === 'waiting' && !this.ours(r));
      for (const born of [...this.facing.keys()]) if (!open.some((r) => r.born === born && r.statusAt === this.facing.get(born).at)) this.facing.delete(born);
      for (const row of open) {
        // A window that does not answer would hold up all the others.
        const bad = this.stuck.get(row.born);
        if (bad && Date.now() < bad.until) continue;
        const v = await this.reach.look(row).catch(() => null);
        if (v) this.stuck.delete(row.born);
        else this.stuck.set(row.born, { n: (bad?.n || 0) + 1, until: Date.now() + Math.min(600000, 3000 * 4 ** (bad?.n || 0)) });
        const now = this.live?.find((r) => r.born === row.born);
        if (now?.status !== 'waiting' || now.statusAt !== row.statusAt) continue;
        const ask = v && tells(read(v.lines));
        const had = this.facing.get(row.born);
        // Half drawn for a moment. A shape not known here stays, and then the
        // question from before is not the one that is asked.
        if (!ask && had && (had.missed = (had.missed || 0) + 1) > 3) this.facing.delete(row.born);
        if (!ask) continue;
        const id = row.born + ' ' + row.statusAt + ' ' + mark(ask.page || ask.questions?.[0].question || ask.tool);
        // A card that got a key is over, whatever came of it. While the same
        // question stands there nobody knows, however its marks look now.
        if (ask.sheet && this.used.get(row.born) === row.statusAt + mark(ask.sheet)) delete ask.page;
        else this.used.delete(row.born);
        this.facing.set(row.born, { id, born: row.born, sid: row.sid, at: row.statusAt, seen: true, ...ask });
      }
    } finally {
      this.peeking = false;
    }
    if (shown() !== before) this.#prompts();
  }

  async boot() {
    // A rebuilt screen looks at nothing yet.
    for (const tab of this.tabs) tab.watching = null;
    await this.#watch();
    this.key = '';
    this.show();
    // Sessions that were held here last time come back as they were.
    // One that another window shows now stays there.
    for (const tab of this.tabs) if (tab.held && this.hands(tab) === 'attach' && !this.row(tab).watched) this.#attach(tab, this.row(tab).job || tab.sid.slice(0, 8));
    this.show();
  }
  async list() {
    const list = await this.service('list');
    check(list, '세션 기록 폴더를 읽지 못했습니다.');
    this.known = new Map(list.map((e) => [e.sid, e]));
    const open = new Set(this.tabs.map((t) => t.sid));
    return list.map((e) => {
      const row = this.live?.find((r) => r.sid === e.sid);
      return { ...e, temporary: inside(e.start, tmpdir()), open: open.has(e.sid), running: row ? row.kind : '', status: row?.status || '' };
    });
  }
  // behind: put it among the tabs and leave the one in front where it is.
  async open(sid, behind = false) {
    check(isSid(sid), '세션 번호가 올바르지 않습니다.');
    const tabbed = () => this.tabs.find((t) => t.sid === sid);
    // One that runs says itself where. The records are looked through only for
    // the others, and only the last ones are.
    const row = this.live?.find((r) => r.sid === sid && r.cwd);
    if (!tabbed() && !this.known.has(sid) && !row) await this.list();
    if (tabbed()) return behind ? tabbed() : this.select(tabbed().key);
    for (const r of this.live || []) if (r.sid === sid) this.hidden.delete(r.born);
    const about = this.known.get(sid) || row;
    check(about, '세션 기록을 찾지 못했습니다. 첫 말을 하기 전에는 아직 기록이 없습니다.');
    // `--resume` looks a conversation up by the folder it was started in.
    const tab = this.#tab(sid, about.start || about.cwd);
    this.tabs.push(tab);
    if (!behind) return this.select(tab.key);
    this.#save();
    await this.#watch();
    this.show();
    return tab;
  }
  async select(key) {
    this.#face(this.tab(key));
    this.seen();
    this.#save();
    await this.#watch();
    this.show();
  }
  // The person did something with it. It stays after its session ends.
  keep(key) {
    this.tab(key).auto = false;
    this.#save();
  }
  seen() {
    const tab = this.tabs.find((t) => t.key === this.front);
    if (tab && this.focused()) tab.unseen = false;
    this.show();
  }
  // Closing a tab puts the session out of sight. It keeps running.
  async close(key) {
    const tab = this.tab(key);
    const at = this.tabs.indexOf(tab);
    this.tabs.splice(at, 1);
    // Births are never used again, so an old one only takes room.
    const born = this.live ? this.row(tab)?.kind === 'terminal' && this.row(tab).born : tab.born;
    if (born) this.hidden = new Set([...this.hidden, born].slice(-200));
    tab.watching = null;
    tab.held = false;
    tab.pty?.kill();
    if (this.front === key) this.#face(this.tabs[Math.min(at, this.tabs.length - 1)]);
    this.#save();
    await this.#watch();
    this.show();
  }
  move(key, to) {
    const tab = this.tab(key);
    check(Number.isInteger(to) && to >= 0 && to < this.tabs.length);
    this.tabs.splice(this.tabs.indexOf(tab), 1);
    this.tabs.splice(to, 0, tab);
    this.#save();
    this.show();
  }
  rename(key, label) {
    check(typeof label === 'string' && label.length <= 80);
    this.keep(key);
    this.tab(key).label = label.trim();
    this.#save();
    this.show();
  }

  async #fresh() {
    const rows = await this.service('live');
    check(rows, '떠 있는 세션 목록을 읽지 못했습니다. 잠시 뒤 다시 시도하세요.');
    this.live = rows;
  }
  // Gives this tab hands: attach, or carry the conversation on first.
  async connect(key) {
    const tab = this.tab(key);
    if (this.hands(tab) === 'left') return this.#attach(tab, tab.job);
    if (tab.link) return;
    await this.#fresh();
    if (tab.link) return;
    tab.taken = false;
    tab.error = '';
    const hands = this.hands(tab);
    if (hands === 'attach') return this.#attach(tab, this.row(tab).job || tab.sid.slice(0, 8));
    // Two processes on one conversation would overwrite each other.
    check(hands === 'closed', '이 세션은 다른 터미널에 열려 있습니다. 그 창에서 /exit 한 뒤 이어받으세요.');
    await this.#begin(tab, { cwd: tab.cwd, resume: tab.sid });
  }
  async create(cwd, name) {
    const tab = this.#tab('', cwd, { label: '' });
    this.tabs.push(tab);
    this.front = tab.key;
    this.show();
    await this.#begin(tab, { cwd, name });
    return tab.key;
  }
  async #begin(tab, options) {
    tab.link = 'starting';
    this.show();
    try {
      const got = await this.host.start(options);
      // The tab was closed meanwhile. A session nobody asked for must not stay.
      if (!this.tabs.includes(tab)) {
        if (got.id && !options.resume) await this.host.stop(got.id).catch(() => {});
        return;
      }
      if (got.trust) return this.#trust(tab, options);
      this.#attach(tab, got.id);
      await this.#identify(tab);
    } catch (error) {
      tab.link = '';
      tab.error = error.message;
      this.show();
      throw error;
    }
  }
  async #identify(tab) {
    for (let i = 0; i < 80 && !tab.sid; i++) {
      await this.#fresh().catch(() => {});
      const row = this.live?.find((r) => r.job === tab.job || r.sid.startsWith(tab.job));
      if (row) tab.sid = row.sid;
      else await new Promise((r) => setTimeout(r, 150));
    }
    this.#save();
    await this.#watch();
    this.show();
  }
  // Only the person can trust a folder. Show Claude Code's own question, then
  // move on as soon as it lets a session start.
  #trust(tab, options) {
    tab.link = 'trust';
    const pty = this.host.trust(options.cwd, tab.dims);
    this.#wire(tab, pty);
    this.emit({ type: 'terminal', key: tab.key });
    this.show();
    const wait = setInterval(async () => {
      if (tab.pty !== pty) return clearInterval(wait);
      await this.#fresh().catch(() => {});
      if (tab.pty !== pty || !this.live?.some((r) => r.pid === pty.pid)) return;
      clearInterval(wait);
      tab.pty = null;
      pty.kill();
      this.#begin(tab, options).catch(() => {});
    }, 500);
  }
  #attach(tab, job) {
    tab.job = job;
    tab.held = true;
    tab.taken = false;
    tab.link = 'on';
    tab.since = Date.now();
    this.#wire(tab, this.host.attach(job, tab.dims));
    this.#save();
    this.show();
  }
  #wire(tab, pty) {
    const old = tab.pty;
    tab.pty = pty;
    old?.kill();
    tab.raw = '';
    this.emit({ type: 'term', key: tab.key, reset: true, data: '' });
    pty.onData((data) => {
      if (tab.pty !== pty) return;
      tab.total += data.length;
      tab.raw = (tab.raw + data).slice(-keep);
      this.emit({ type: 'term', key: tab.key, data });
    });
    pty.onExit(() => {
      if (tab.pty !== pty) return;
      tab.pty = null;
      tab.taken = tab.link === 'on' && /opened in another window/i.test(tab.raw.slice(-2000));
      // Another window has it now. Starting again must not take it back.
      if (tab.taken) {
        tab.held = false;
        this.#save();
      }
      if (tab.link === 'trust') tab.error = '폴더를 신뢰해야 세션을 시작할 수 있습니다.';
      tab.link = '';
      this.show();
    });
  }
  detach(key) {
    const tab = this.tab(key);
    tab.held = false;
    tab.pty?.kill();
    this.#save();
  }
  async stop(key) {
    const tab = this.tab(key);
    check(tab.job, '이 세션은 여기서 끝낼 수 없습니다.');
    await this.host.stop(tab.job);
    tab.job = '';
    tab.held = false;
    this.#save();
  }

  // A session that was asleep takes a few seconds to wake. Words wait for it.
  async #ready(tab, pty) {
    for (const end = Date.now() + this.patience; ; ) {
      await this.#fresh();
      const row = this.row(tab);
      if ((row?.status && row.watched !== false) || tab.pty !== pty || Date.now() > end) return;
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  // Keys go to the terminal as they are. Remember an unsent line, so the desk
  // never adds its words to it.
  type(key, data) {
    const tab = this.tabs.find((t) => t.key === key);
    // What does not go in is said: a key that vanishes looks like one that worked.
    const lost = (why) => this.emit({ type: 'fault', why: '그 키는 들어가지 않았습니다. ' + why });
    if (tab && !tab.pty && this.hands(tab) === 'reach') {
      if (typeof data !== 'string' || !data) return;
      // Only while the person sees that terminal as it is now.
      const row = this.row(tab);
      // One key was lost. What the person goes on typing is the middle of a
      // line, so it stays out until they have stopped and looked.
      const now = Date.now();
      const on = tab.deaf && now - tab.deaf < 900;
      tab.deaf = on ? now : 0;
      if (on) return lost('앞의 키를 넣지 못해 이어 친 것도 넣지 않았습니다. 잠깐 멈추고 화면을 본 뒤 다시 치세요.');
      if (tab.sending) return lost('앞의 글을 보내는 중입니다.');
      // One conversation can be open in two windows. The keys are for the one
      // on screen.
      if (Date.now() - (tab.seen || 0) > 700 || tab.shown !== row.born) return lost('터미널 화면을 다시 읽는 중입니다.');
      if (data.length > 65536) return lost('한 번에 붙일 수 있는 크기를 넘었습니다.');
      tab.auto = false;
      this.reach.keys(row, data).catch((error) => {
        tab.deaf = Date.now();
        if (['fault', 'part'].includes(error.code)) this.emit({ type: 'fault', why: '그 키가 들어갔는지 모릅니다. 화면을 보고 이어서 치세요. ' + error.message });
        else lost(error.message);
      });
      return;
    }
    if (tab && !tab.pty && tab.watching && data) return lost('떠 있는 세션 목록을 다시 읽는 중입니다.');
    if (!tab?.pty || typeof data !== 'string' || data.length > 1048576) return;
    // For this moment the card holds the prompt.
    if (tab.answering) return;
    // The desk is typing words. A key between them would be sent along with them.
    if (tab.midway && !REPORT.test(data)) return lost('앞의 글을 치는 중입니다.');
    const twice = data === '\x1b' && tab.escaped > Date.now() - 1000;
    tab.escaped = data === '\x1b' ? Date.now() : 0;
    this.#line(tab, follow(tab.line, twice ? '\x1b\x1b' : data, this.row(tab)?.status === 'waiting'));
    tab.pty.write(data);
  }
  #line(tab, line) {
    const had = tab.line === '';
    tab.line = line;
    if (had !== (line === '')) this.#save();
  }
  size(key, cols, rows) {
    const tab = this.tabs.find((t) => t.key === key);
    if (!tab || !(cols >= 20 && cols <= 500 && rows >= 5 && rows <= 300)) return;
    if (tab.dims.cols === cols && tab.dims.rows === rows) return;
    tab.dims = { cols, rows };
    tab.pty?.resize(cols, rows);
  }
  // Counted, never kept: how much of a day goes through this desk.
  // sid: the conversation the person had before them.
  async say(key, text, sid) {
    const tab = this.tab(key);
    if (sid && tab.sid !== sid) return { sent: false, reason: '그 사이 이 탭이 다른 대화로 바뀌었습니다. 확인하고 다시 보내세요.' };
    const from = tab.sid;
    const result = await this.#say(key, text);
    if (result.entered) {
      tab.late = [...tab.late, { mark: mark(text), text, since: result.entered, sid: from, open: !!result.open }].slice(-20);
      this.#save();
    }
    if (result.sent && !result.left) this.count('say');
    return result;
  }
  async #say(key, text) {
    const tab = this.tab(key);
    const there = this.hands(tab) === 'reach';
    if (tab.auto) this.keep(key);
    // Inside an attached window this only leaves for the session list.
    if (!there && /^\/(?:exit|quit)\s*$/.test(text.trim())) {
      this.detach(key);
      return { sent: true, left: true };
    }
    check(there || (this.hands(tab) === 'on' && tab.pty), '먼저 세션을 연결하세요.');
    check(!tab.sending, '앞의 글을 보내는 중입니다.');
    // On a slow PC words can arrive after we stopped waiting. Sending them again
    // would give the same instruction twice.
    const late = tab.late.findLast((l) => l.mark === mark(text) && (!l.sid || l.sid === tab.sid));
    if (late && this.#arrived(tab, late.mark, late.since)) return this.#took(tab, late);
    // Words that still stand on the line are not typed again, only entered.
    if (late && !late.open && Date.now() - late.since < 60000) return { sent: false, reason: '같은 말을 방금 보냈고 아직 확인하는 중입니다. 급하면 터미널에서 확인하세요.' };
    // Whether they went in was never seen. The person can look, the desk cannot.
    if (late && !late.open && !late.asked) {
      late.asked = true;
      return { sent: false, reason: '앞서 보낸 같은 말이 들어갔는지 끝내 확인하지 못했습니다. 대화에 없으면 한 번 더 보내세요.' };
    }
    tab.late = tab.late.filter((l) => l !== late);
    const pty = tab.pty;
    tab.sending = true;
    try {
      if (there) {
        return await this.#sayThere(tab, text);
      }
      await this.#ready(tab, pty);
      // Keys typed into a prompt look like a line left behind. The screen knows.
      if (tab.line !== '' && draft(await this.screen(key)) === '') this.#line(tab, '');
      tab.midway = true;
      const result = await submit(text, {
        write: (data) => {
          check(tab.pty === pty, '보내는 중에 연결이 끊겼습니다.');
          // From the first piece on, the line holds something until it is sent.
          if (data !== '\r') this.#line(tab, null);
          else tab.midway = false;
          pty.write(data);
        },
        mark: () => tab.total,
        since: (mark) => tab.raw.slice(-Math.max(1, tab.total - mark)),
        row: () => this.row(tab),
        look: async () => {
          await this.#fresh().catch(() => (this.live = null));
          return this.row(tab);
        },
        draft: () => tab.line !== '',
        holds: async (words) => holds(await this.screen(key), words),
        free: async () => free(await this.screen(key)),
        ready: async () => ready(await this.screen(key)),
        blank: async () => draft(await this.screen(key)) === '',
        arrived: (words, since) => this.#arrived(tab, mark(words), since),
      });
      if (result.sent) this.#line(tab, '');
      return result;
    } finally {
      tab.sending = tab.midway = false;
    }
  }
  // The process and the conversation are settled now. Whatever moves meanwhile,
  // these words go to that one or nowhere.
  async #sayThere(tab, text) {
    const { sid, born } = this.row(tab);
    const row = () => this.live?.find((r) => r.born === born) || null;
    const port = {
      sid,
      row,
      look: async () => {
        await this.#fresh().catch(() => (this.live = null));
        return row();
      },
      arrived: (words, since) => this.#arrived(tab, mark(words), since),
    };
    const hands = outside(this.reach, row);
    const place = async (...args) => {
      const got = await hands.place(...args);
      if (got.code === 'denied') {
        tab.far = born;
        this.show();
      }
      return got;
    };
    await port.look();
    return submit(text, { ...port, place, press: (...args) => hands.press(...args), again: (...args) => hands.again(...args), rest: () => hands.rest() }, { confirm: this.confirm });
  }
  // Shows that terminal here for as long as the person looks at it.
  async mirror(key, on) {
    const tab = this.tab(key);
    const turn = (tab.watching = on ? {} : null);
    let last = '';
    tab.seen = 0;
    tab.shown = '';
    while (turn && tab.watching === turn && this.tabs.includes(tab)) {
      const hands = this.hands(tab);
      if (hands !== 'reach') {
        // The screen turns away by itself once it hears that.
        this.show();
        if (hands !== 'unknown') return;
      }
      const row = this.row(tab);
      const v = hands === 'reach' ? await this.reach.look(row, true).catch((error) => error) : {};
      if (tab.watching !== turn) return;
      if (v.code === 'denied') {
        tab.far = this.row(tab)?.born || '';
        return this.show();
      }
      if (v.painted) {
        const data = '\x1b[?25l\x1b[H' + v.painted.map((l) => l + '\x1b[0m\x1b[K').join('\r\n') + '\x1b[' + (v.y + 1) + ';' + (v.x + 1) + 'H\x1b[?25h';
        const frame = v.cols + 'x' + v.rows + data;
        if (frame !== last) this.emit({ type: 'mirror', key: tab.key, cols: v.cols, rows: v.rows, data });
        last = frame;
        tab.seen = Date.now();
        tab.shown = row.born;
      } else if (last) {
        // An old picture must not look alive: keys would answer what is gone.
        last = '';
        tab.seen = 0;
        this.emit({ type: 'mirror', key: tab.key, stale: true });
      }
      await new Promise((r) => setTimeout(r, v.painted ? 80 : 500));
    }
  }
  // Both clocks are the one of this PC. An earlier record of the same words is
  // about the earlier time they were sent.
  #arrived(tab, words, since) {
    const meta = this.sessions.get(tab.sid)?.meta || {};
    if (meta.queue?.some((q) => q.at >= since - 20 && mark(q.text) === words)) return 'queued';
    return meta.lastSaid?.at >= since - 20 && mark(meta.lastSaid.text) === words ? 'said' : '';
  }
  #took(tab, late) {
    tab.late = tab.late.filter((l) => l !== late);
    this.#save();
    // Something else may have been typed there since. The screen will tell.
    this.#line(tab, null);
    return { sent: true };
  }
  // The person's answer to a prompt that is open in this session.
  async reply(key, id, reply) {
    const tab = this.tab(key);
    if (this.hands(tab) === 'reach') return this.#replyThere(tab, id, reply);
    const ask = this.asks[tab.sid]?.find((a) => a.id === id);
    check(ask, '이미 닫힌 질문입니다.');
    check(this.hands(tab) === 'on' && tab.pty, '먼저 세션을 연결하세요.');
    check(!tab.sending, '앞의 글을 보내는 중입니다.');
    const since = this.row(tab)?.statusAt || 0;
    check(current(ask, since), '이 카드 뒤에 다른 창이 열렸습니다. 터미널에서 확인하세요.');
    const pty = tab.pty;
    tab.sending = tab.answering = true;
    try {
      const port = {
        write: (data) => {
          check(tab.pty === pty, '답하는 중에 연결이 끊겼습니다.');
          pty.write(data);
        },
        lines: () => this.screen(key),
        look: async () => {
          await this.#fresh().catch(() => (this.live = null));
          return this.row(tab);
        },
      };
      const result = ask.kind === 'question' ? await answer(ask.questions, reply?.choices, port, { since }) : await decide(ask, { allow: reply?.allow === true, reason: reply?.reason || '' }, port, { since });
      if (result.spent) {
        this.spent.add(id);
        this.#prompts();
      }
      if (result.done) this.count('reply');
      return result;
    } finally {
      tab.sending = tab.answering = false;
    }
  }
  // The same in a terminal of the person's own. Every key goes in through one
  // look at that window, and only while the prompt is the very one just read.
  async #replyThere(tab, id, reply) {
    const ask = [...this.facing.values()].find((a) => a.id === id);
    const { born } = this.row(tab);
    check(ask && ask.born === born, '이미 닫힌 질문입니다.');
    check(this.used.get(born) !== ask.at + mark(ask.sheet || ''), '이 카드의 답은 이미 보냈습니다. 터미널에서 확인하세요.');
    check(ask.kind === 'question', '이 창은 터미널에서만 답할 수 있습니다.');
    check(!tab.sending, '앞의 글을 보내는 중입니다.');
    const row = () => this.live?.find((r) => r.born === born) || null;
    tab.auto = false;
    tab.sending = tab.answering = true;
    try {
      const port = {
        view: async () => this.reach.look(row()).catch(() => ({ lines: null })),
        // A key that waits there unread is the person's. What it does is not on
        // screen yet, so nothing follows it blindly.
        press: async (data, box) => {
          const got = await this.reach.step(row(), { prompt: exact(box) }, data);
          return got.done || (got.held ? 'held' : false);
        },
        look: async () => {
          // The list of running sessions can be unreadable for an instant.
          // An old list is no answer to that.
          for (const end = Date.now() + 1500; ; await new Promise((r) => setTimeout(r, 50))) {
            const read = await this.#fresh().then(() => true, () => false);
            // A file being replaced hides a session for a moment.
            if ((read && row()) || Date.now() > end) return read ? row() : null;
          }
        },
      };
      const result = await turn(ask, reply?.choices?.[0], port, { since: ask.at });
      if (result.spent) {
        this.used.set(born, ask.at + mark(ask.sheet));
        this.facing.delete(born);
      }
      if (result.done) this.count('reply');
      return result;
    } finally {
      tab.sending = tab.answering = false;
      this.#prompts();
      // The next page of the same question is another card.
      await this.peek();
    }
  }
  // The reader started over and knows nothing yet.
  async rewatch() {
    this.sessions.clear();
    await this.#watch();
    this.show();
  }
  // A rebuilt screen gets the terminals it had.
  replay() {
    for (const tab of this.tabs) if (tab.raw && tab.pty) this.emit({ type: 'term', key: tab.key, reset: true, data: tab.raw });
    this.key = '';
    this.show();
    return this.service('resend');
  }
  dispose() {
    for (const tab of this.tabs) {
      tab.watching = null;
      tab.pty?.kill();
    }
    this.reach?.dispose();
  }
}

module.exports = { Desk, mark };
