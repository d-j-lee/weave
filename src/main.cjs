'use strict';
const {
  safeStorage,
  app,
  BrowserWindow,
  BaseWindow,
  WebContentsView,
  dialog,
  ipcMain,
  powerMonitor,
  protocol,
  screen,
  session,
} = require('electron');
const fs = require('node:fs'),
  path = require('node:path');
const { Workspace } = require('./core/workspace.cjs');
const tablet = require('./core/tablet.cjs');
const { TowerView, invitation } = require('./core/tower-view.cjs');
const { channel } = require('./core/output.cjs');
const { Reader } = require('./core/browser.cjs');
const { Recents } = require('./core/recents.cjs');
const reopen = require('./core/reopen.cjs');
const { binaries, capabilities, text, check, uuid } = require('./core/policy.cjs');
const git = require('./core/git.cjs');
const parallel = require('./core/parallel.cjs');
const recall = require('./core/recall.cjs');
const { catalog } = require('./core/batch.cjs');
const { selfTest } = require('./core/selftest.cjs');
const { replaceSync } = require('./core/replace.cjs');
const { stood } = require('./desk/place.cjs');
const { asked, onThisPc, places } = require('./sessions/paths.cjs');
let recents,
  diagnosing = false,
  opening = false,
  // An account save writes route records that other folders are checked
  // against. It holds new projects and other saves, not the rest of the app.
  saving = false;
const { Routing } = require('./core/routing.cjs');
const profileMeters = new (require('./core/profile-meters.cjs').ProfileMeters)();
const codexMeter = new (require('./core/meter.cjs').Meter)('codex');
const origin = 'weave://desk/';
const assets = {
  '/assistant.css': ['ui/assistant.css', 'text/css'],
  '/assistant-ui.js': ['ui/assistant-ui.js', 'text/javascript'],
  '/assistant-dialog.js': ['core/assistant-dialog.js', 'text/javascript'],
  '/assistant-facts.js': ['core/assistant-facts.js', 'text/javascript'],
  '/share.js': ['core/share.js', 'text/javascript'],
  '/handbook.js': ['core/handbook.js', 'text/javascript'],
  '/handbook-ui.js': ['ui/handbook-ui.js', 'text/javascript'],
  '/handbook.css': ['ui/handbook.css', 'text/css'],
  '/desk.js': ['core/desk.js', 'text/javascript'],
  '/desk-ui.js': ['ui/desk-ui.js', 'text/javascript'],
  '/studio.css': ['ui/studio.css', 'text/css'],
  '/team.js': ['ui/team.js', 'text/javascript'],
  '/team.css': ['ui/team.css', 'text/css'],
  '/clearance.js': ['core/clearance.cjs', 'text/javascript'],
  '/decision-trace.js': ['core/decision-trace.js', 'text/javascript'],
  '/decision-path.js': ['core/decision-path.js', 'text/javascript'],
  '/routing.js': ['ui/routing.js', 'text/javascript'],
  '/subscriptions.js': ['ui/subscriptions.js', 'text/javascript'],
  '/subscriptions.css': ['ui/subscriptions.css', 'text/css'],
  '/routing.css': ['ui/routing.css', 'text/css'],
  '/adapt.js': ['core/adapt.js', 'text/javascript'],
  '/learning.js': ['ui/learning.js', 'text/javascript'],
  '/learning.css': ['ui/learning.css', 'text/css'],
  '/runway.js': ['core/runway.js', 'text/javascript'],
  '/continuity.js': ['ui/continuity.js', 'text/javascript'],
  '/director.js': ['core/director.js', 'text/javascript'],
  '/mission.js': ['core/mission.js', 'text/javascript'],
  '/intervention.js': ['core/intervention.js', 'text/javascript'],
  '/director-engine.js': ['core/director-engine.js', 'text/javascript'],
  '/meter.js': ['core/meter.cjs', 'text/javascript'],
  '/preview-meter.js': ['ui/preview-meter.js', 'text/javascript'],
  '/preview-turns.js': ['ui/preview-turns.js', 'text/javascript'],
  '/director-demo.js': ['ui/director-demo.js', 'text/javascript'],
  '/mission-ui.js': ['ui/mission-ui.js', 'text/javascript'],
  '/intervention-ui.js': ['ui/intervention-ui.js', 'text/javascript'],
  '/director-ui.js': ['ui/director-ui.js', 'text/javascript'],
  '/director.css': ['ui/director.css', 'text/css'],
  '/evidence.js': ['core/evidence.js', 'text/javascript'],
  '/trace-ui.js': ['ui/trace-ui.js', 'text/javascript'],
  '/evidence-ui.js': ['ui/evidence-ui.js', 'text/javascript'],
  '/evidence.css': ['ui/evidence.css', 'text/css'],
  '/autopilot.js': ['ui/autopilot.js', 'text/javascript'],
  '/autopilot.css': ['ui/autopilot.css', 'text/css'],
  '/focus.js': ['core/focus.js', 'text/javascript'],
  '/workspace.js': ['ui/workspace.js', 'text/javascript'],
  '/workspace.css': ['ui/workspace.css', 'text/css'],
  '/oversight.js': ['core/oversight.js', 'text/javascript'],
  '/verify.js': ['ui/verify.js', 'text/javascript'],
  '/verify.css': ['ui/verify.css', 'text/css'],
  '/criteria.js': ['core/criteria.js', 'text/javascript'],
  '/criteria-ui.js': ['ui/criteria-ui.js', 'text/javascript'],
  '/handoff.js': ['core/handoff.js', 'text/javascript'],
  '/story.js': ['core/story.js', 'text/javascript'],
  '/desk.css': ['ui/desk.css', 'text/css'],
  '/work.css': ['ui/work.css', 'text/css'],
  '/sessions.css': ['ui/sessions.css', 'text/css'],
  '/sessions.js': ['ui/sessions.js', 'text/javascript'],
  '/seat.js': ['ui/seat.js', 'text/javascript'],
  '/tablet.js': ['ui/tablet.js', 'text/javascript'],
  '/tablet.css': ['ui/tablet.css', 'text/css'],
  '/terminal-look.js': ['ui/terminal-look.js', 'text/javascript'],
  '/rail.js': ['ui/rail.js', 'text/javascript'],
  '/press.js': ['ui/press.js', 'text/javascript'],
  '/work.js': ['ui/work.js', 'text/javascript'],
  '/worklist.js': ['core/worklist.js', 'text/javascript'],
  '/return-window.js': ['core/return-window.js', 'text/javascript'],
  '/': ['ui/index.html', 'text/html'],
  '/lens.js': ['core/lens.js', 'text/javascript'],
  '/monitor.js': ['ui/monitor.js', 'text/javascript'],
  '/monitor.css': ['ui/monitor.css', 'text/css'],
  '/flow.js': ['core/flow.js', 'text/javascript'],
  '/board.js': ['ui/board.js', 'text/javascript'],
  '/board.css': ['ui/board.css', 'text/css'],
  '/scenario.js': ['ui/scenario.js', 'text/javascript'],
  '/app.js': ['ui/app.js', 'text/javascript'],
  '/demo.js': ['ui/demo.js', 'text/javascript'],
  '/app.css': ['ui/app.css', 'text/css'],
  '/terminal.js': ['../node_modules/@xterm/xterm/lib/xterm.js', 'text/javascript'],
  '/fit.js': ['../node_modules/@xterm/addon-fit/lib/addon-fit.js', 'text/javascript'],
  '/terminal.css': ['../node_modules/@xterm/xterm/css/xterm.css', 'text/css'],
};
protocol.registerSchemesAsPrivileged([
  { scheme: 'weave', privileges: { standard: true, secure: true } },
]);
app.enableSandbox();
// A second launch only hands focus to the first instance. app.quit() is
// asynchronous, so the ready chain below must not run: both instances would
// share the profile, the recent list and project records.
const primary = app.requestSingleInstanceLock();
if (!primary) app.quit();
let win,
  info,
  part, // what src/app.cjs gives a place in the main window
  guest, // the same, running
  tower, // a separate, temporary browser session for this window only
  panel = null, // 'sessions' or 'tower' under the header, null in the workspace
  under = 61, // where the header of the page behind it ends
  offer, // the folder of a session, on its way to be opened as a project
  worn = { dark: false, font: 14, tablet: false },
  later, // the sessions were asked for while a project was being opened
  used, // the window that got the focus last
  steps = 0, // counts every way from one screen to another
  coming = null, // the step that waits for the page of the sessions
  broken = 0, // when the last key came for a project that broke down while it was typed in
  early, // how a second start was called before the sessions were there
  front,
  companion,
  root,
  rosterTimer,
  quitting = false,
  closeAsked = false,
  closeApproved = new Set();
const bin = binaries();
const { randomUUID } = require('node:crypto');
const work = require('./core/worklist.js');
const Rail = require('./ui/rail.js');
const { Standing } = require('./core/standing.cjs');
const { locate, inherit, suspend } = require('./core/projects.cjs');
const slots = new Map();
const attentionCue = require('./core/attention-cue.cjs').createAttentionCue();
const assistant = require('./core/assistant-host.cjs').assistantHost({
  notify(ws, pending) {
    const slot = projects().find((s) => s.ws === ws);
    if (slot) send(slot, 'assistantNotice', pending);
  },
});
let cueEnabled = false;
const visits = require('./core/presence.cjs').presence((slot, data) => {
  if (quitting) return;
  send(slot, 'arrival', data);
  schedule();
});
const prefs = () => ({
  preload: path.join(__dirname, 'preload.cjs'),
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  webviewTag: false,
  webSecurity: true,
  devTools: !app.isPackaged,
  navigateOnDragDrop: false,
});
const projects = () => [...slots.values()].filter((s) => s.ws && !s.closed);
function send(slot, name, data) {
  if (!slot.closed) slot.channel.send(name, data);
}
function entries() {
  return projects().map((s) => s.ws.entry(s.id, s.away));
}
// Visibility is about attached views only. It never grants input or changes
// the foreground checks for permissions. Both windows can be visible at once.
function presented(slot) {
  return slot === front || slot === companion;
}
function roster(slot, items = entries()) {
  // A lineage is only a navigation hint, never proof of repository identity.
  // Compare and create both re-read Git. No path or stable repo identifier leaves main.
  const related = slot.lineage
    ? projects()
        .filter((s) => s !== slot && s.lineage === slot.lineage)
        .map((s) => s.id)
    : [];
  return {
    self: slot.id,
    items,
    related,
    root: root.id,
    detached: companion?.id || null,
    cueEnabled,
    presented: presented(slot),
    order: ++slot.rosterOrder,
  };
}
function broadcast() {
  clearTimeout(rosterTimer);
  rosterTimer = null;
  if (quitting) return;
  const items = entries();
  attentionCue.update({
    enabled: cueEnabled,
    windows: [win, companion?.window],
    requests: cueEnabled
      ? projects()
          .filter((s) => !s.recovering)
          .map((s) => ({ ws: s.ws, window: owner(s) }))
      : [],
  });
  told();
  const key = JSON.stringify([items, root.id, companion?.id, cueEnabled]);
  for (const s of projects()) {
    // Detached from both windows: notify once on departure, then catch up
    // on attachment. Explicit worklist() queries still read live host state.
    const next = presented(s) ? key : false;
    // Recovery drops all pushes until viewReady. Don't cache a lost delivery.
    if (s.recovering || s.lastRoster === next) continue;
    s.lastRoster = next;
    send(s, 'roster', roster(s, items));
  }
}
function schedule() {
  if (!rosterTimer && !quitting) rosterTimer = setTimeout(broadcast, 100);
}
function local(e) {
  const s = slots.get(e.sender);
  return win &&
    !win.isDestroyed() &&
    s &&
    !s.closed &&
    e.senderFrame === s.wc.mainFrame &&
    e.senderFrame?.url === origin
    ? s
    : null;
}
// The primary slot stays inside BrowserWindow. Other slots can move, with the
// same webContents, terminal and preload, into one independently focused OS window.
function owner(s) {
  return s?.window || win;
}
// Placement without focus. An open native question takes focus from its owner.
// A project behind either page is away, as if another one were in front.
function placed(s) {
  return (
    !!s && !s.closed && !s.recovering && !quitting && (s === companion || (s === front && !panel))
  );
}
function foreground(s) {
  return placed(s) && visible(owner(s)) && (!companion || owner(s).isFocused());
}
// A trip away and back can be shorter than a native dialog's next check.
// Its answer is for the original visit to this project, even if the same
// renderer and session are still there when it arrives.
function sameVisit(slot) {
  const { epoch, visit } = slot;
  const parent = owner(slot);
  return whileShown(parent, () => slot.epoch === epoch && slot.visit === visit && owner(slot) === parent);
}
function fitFront() {
  const [width, height] = win.getContentSize();
  front?.view?.setBounds({ x: 0, y: 0, width, height });
  if (panel === 'sessions')
    guest.view.setBounds({ x: 0, y: under, width, height: Math.max(0, height - under) });
  if (panel === 'tower') tower.resize(under);
}
// A direct switch between the two pages never gives the project a turn in
// between. In particular there is no arrival, approval or browser reveal.
function switchPanel(next) {
  const previous = panel;
  if (previous === next) return;
  if (next) {
    if (!previous) front.visit++;
    visits.leave(front);
    front.reader.hide();
  }
  panel = next;
  if (previous === 'sessions') win.contentView.removeChildView(guest.view);
  if (previous === 'tower') tower.hide();
  if (next === 'sessions') {
    wear();
    win.contentView.addChildView(guest.view);
    fitFront();
  }
  if (next === 'tower') tower.show(under);
  if (previous === 'sessions' || next === 'sessions') guest.turned();
}
// The sessions of this PC sit under the header that every project draws. They
// have a page, storage and a bridge of their own. While they are on screen no
// project gets input or can ask for anything, and coming back is a return.
function sit(on) {
  if ((!guest && on) || quitting) return;
  steps++;
  later = null;
  if (!on) {
    if (panel) activate(front);
    return;
  }
  if (panel !== 'sessions') {
    // The page in front still waits for the project it asked for.
    if (opening) {
      later = stays();
      return send(front, 'fault', '프로젝트를 여는 중입니다. 끝나면 세션으로 갑니다.');
    }
    // Their page is on its way to another session.
    const road = guest.road?.();
    if (road) return void come(road, inUse() === companion?.window ? companion : front, stays());
    switchPanel('sessions');
    broadcast();
  }
  if (win.isMinimized()) win.restore();
  if (!win.isFocused()) win.focus();
  guest.view.webContents.focus();
}
// The way to the sessions can take a moment. Their page goes to the session in
// front before it comes on screen, so that no word is for the one that was there
// before. Who goes on to something else meanwhile, or begins to type, stays there:
// a sentence never ends on another screen than it began.
async function come(ready, slot, here) {
  const step = (coming = ++steps);
  const wanted = () => step === steps && here();
  const slow = setTimeout(() => {
    if (wanted()) send(slot, 'fault', '세션을 여는 중입니다. 다른 일을 시작하면 넘어가지 않습니다.');
  }, 500);
  try {
    await ready;
  } finally {
    clearTimeout(slow);
    if (coming === step) coming = null;
  }
  if (!wanted()) return false;
  sit(true);
  return true;
}
// Every page of the app hands its keys and presses here first. Words that go on
// after their project broke down for good are not for what comes in its place.
// That takes the keys after a second without any, or once the person presses in
// it or goes somewhere by a key.
function typed(e, k) {
  if (broken && k.type !== 'keyUp') {
    const goes = Date.now() - broken < 1000;
    broken = goes ? Date.now() : 0;
    if (goes) return e.preventDefault();
  }
  busy(e, k);
}
function pressed(e, k) {
  if (k.type === 'mouseDown') broken = 0;
  busy(e, k);
}
// Is the person in this window later on? For a moment two windows can both say
// that they have the focus. The one that got it last is the one in use, whatever
// a press that is still on its way says.
const inUse = () => (used?.isDestroyed() ? win : used || win);
const blocked = new Set();
const departures = new WeakMap();
const visible = (window) =>
  !blocked.size && !window.isDestroyed() && window.isVisible() && !window.isMinimized();
const using = (window) => visible(window) && window.isFocused() && inUse() === window;
// A native question can blur its parent without ending a visit. A hidden
// window, however, must never inherit a pending answer when it comes back.
// Keep each window independent, including during an account recheck.
function watchWindow(window, current) {
  window.on('focus', () => (used = window));
  // The header can give the keys back to its guest between pointerdown
  // and click. Only the OS window losing focus cancels that header press.
  for (const event of ['blur', 'hide', 'minimize'])
    window.on(event, () => {
      if (event !== 'blur') {
        departures.set(window, Symbol());
        if (window === win) guest?.interrupt();
      }
      for (const slot of slots.values())
        if (owner(slot) === window) send(slot, 'seat', { cancelPress: true });
    });
  visits.watch(window, current, refreshChecks);
}
function monitorPower() {
  for (const [start, end] of [['lock-screen', 'unlock-screen'], ['suspend', 'resume']]) {
    powerMonitor.on(start, () => {
      blocked.add(start);
      guest?.interrupt();
      // Chromium can keep a pointer pressed even while Windows locks.
      for (const slot of slots.values()) send(slot, 'seat', { cancelPress: true });
      departures.set(win, Symbol());
      if (companion) departures.set(companion.window, Symbol());
      // A locked desktop can leave the window visible to Chromium. Detach
      // Tower without activating a project or discarding the draft. Only
      // an explicit visit after unlock can enable presence and writes again.
      if (!quitting && panel === 'tower') {
        steps++;
        later = null;
        switchPanel(null);
        broadcast();
      }
    });
    powerMonitor.on(end, () => blocked.delete(start));
  }
  visits.monitor(powerMonitor);
}
function stays(window = inUse()) {
  const none = !BaseWindow.getFocusedWindow();
  return () => inUse() === window && none === !BaseWindow.getFocusedWindow();
}
// A project has been opened, or not. Now the sessions can come.
function opened() {
  opening = false;
  const pending = later;
  if (pending)
    setImmediate(() => {
      if (later !== pending) return;
      later = null;
      if (pending()) sit(true);
    });
}
// A page that loads again, or whose empty places are clicked, takes the keys.
// They go back to where the person types: to the sessions while these are on
// screen, to the window in use when the page broke down, or to the project over it.
function hold(slot) {
  if (quitting || slot === companion) return;
  const aside = slot?.aside;
  if (aside && aside === companion && !companion.closed) return present(companion);
  if (!using(win)) return;
  if (panel === 'sessions') guest.view.webContents.focus();
  else if (panel === 'tower') tower.focus();
  else if (slot && slot !== front && !front.wc.isDestroyed()) front.wc.focus();
}
// The sessions wear the theme and the letters of the project behind them.
function wear() {
  // A page that has not said yet changes nothing.
  const { dark = worn.dark, font = worn.font } = front || {};
  const enabled = tablet.active(win);
  if (dark === worn.dark && font === worn.font && enabled === worn.tablet) return;
  worn = { dark, font, tablet: enabled };
  guest?.wear(worn);
}
// Something to say to the person in the main window, on whichever page is on screen.
function say(message) {
  if (panel === 'sessions') guest.say(message);
  else send(front, 'fault', message);
}
// The same, in the window the person uses.
function sayHere(message) {
  if (companion && inUse() === companion.window) send(companion, 'fault', message);
  else say(message);
}
// Both screens have the same rail: the projects, the sessions that run beside
// them, and what is left of the subscription. Each draws its own in full, and
// of the other what it takes to see it and go there.
function told(slot) {
  const news = { here: !!guest };
  const items = entries();
  const rows = awaited(items);
  for (const s of slot ? [slot] : slots.values()) {
    const all = {
      ...news,
      front: s === front,
      waits: waiting(s, rows),
      shown: s === front && panel === 'sessions',
      tablet: tablet.active(owner(s)),
      tower: s === front ? tower.info() : null,
      sessions: guest?.rail(s.ws?.cwd) || [],
      limits: limits(s.ws),
      talk: !!talk(s.ws),
    };
    const next = JSON.stringify(all);
    // Recovery drops what is sent. viewReady asks for its own.
    if (!slot && s.lastSeat === next) continue;
    s.lastSeat = next;
    send(s, 'seat', all);
  }
  if (slot || !guest) return;
  const names = work.names(items);
  guest.share({
    limits: limits(null),
    projects: items.map((p) => ({ id: p.id, name: names.get(p.id), state: p.label, tone: tone(p) })),
    waits: rows.filter((row) => row.project),
  });
}
// What waits for the person, from the projects and the sessions, in one order.
// What a page shows itself is left out of its list: the person is already there.
// Of a session only its name and its state come here, never what it says.
const standing = new Standing();
const awaited = (items = entries()) =>
  standing.keep(
    [...work.waits(items, true), ...(guest?.waits() || [])],
    items.map((p) => p.id)
  );
function waiting(slot, rows = awaited()) {
  const here = panel && slot === front ? null : slot?.id;
  return Rail.order(rows.filter((row) => !row.project || row.project !== here));
}
// Ctrl+0 goes from one to the next, on any page. One that was passed comes again
// after the others, or when it waits for something new.
const next = (slot) => standing.next(waiting(slot));
function nextKey(e, k, slot) {
  if (k.type !== 'keyDown' || k.code !== 'Digit0' || !k.control || k.alt || k.shift || k.meta) return;
  e.preventDefault();
  if (k.isAutoRepeat || !slot) return;
  broken = 0;
  const row = next(slot);
  if (!row) return send(slot, 'fault', '나를 기다리는 것이 없습니다.');
  void meet(row, slot).catch((error) => send(slot, 'fault', error.message));
}
// To what a row stands for. It is only a way: nothing is answered or approved.
async function meet(row, slot) {
  if (row.session) {
    if (!(await come(guest.read(row.session), slot, stays(owner(slot))))) standing.missed(row);
    return;
  }
  if (opening) standing.missed(row);
  try {
    visit({ id: row.project, ...(row.signal ? { signal: row.signal } : {}) });
  } catch (error) {
    // What it waited for can be over by now. The project is still there.
    if (!row.signal || !projects().some((s) => s.id === row.project)) throw error;
    visit({ id: row.project });
  }
}
const tone = (p) =>
  p.rank === 0 ? 'wait' : p.rank === 1 ? 'halt' : p.rank === 4 ? 'work' : p.active ? 'rest' : 'off';
// The sessions screen reads the records of one Claude profile.
const home = (dir) => path.resolve(dir).toLowerCase();
const read = (ws) => ws.provider === 'claude' && home(ws.routing.configDir) === home(places().config);
// The conversation a project runs with Claude Code now, if that screen can read it.
const talk = (ws) =>
  ws?.pty && read(ws) ? (ws.seen ? ws.journal.data.session : ws.pending) || '' : '';
// What is left of the subscription, for the eye only. What the autopilot may
// spend is decided by the readings of its own project and never by this. A
// project whose account is known shows the readings of that account. The status
// line of a session names no account, so it stands beside those that name none
// either: the sessions screen and projects without a scope, under one profile.
function limits(ws) {
  const reading = (p) => {
    const rows = p.flight.view().rows.filter((r) => Number.isFinite(r.left) && r.status !== 'elapsed');
    return rows.length
      ? {
          at: Math.max(...rows.map((r) => r.at)),
          rows: rows.map((r) => ({ label: r.label, left: r.left, reset: r.reset })),
        }
      : null;
  };
  const nameless = (p) => read(p) && p.routing.settings.scope === 'unset';
  if (ws && !nameless(ws)) return reading(ws);
  const found = projects().map((s) => s.ws).filter(nameless).map(reading);
  return [guest?.usage(), ...found].filter(Boolean).sort((a, b) => b.at - a.at)[0] || null;
}
// The project that runs a session. It takes words and answers there, where its
// limits, its autopilot and its confirmations are.
function holder(row) {
  return projects().find((s) => {
    const { ws } = s;
    if (ws.provider !== 'claude' || !ws.pty) return false;
    const mine =
      row.pid === ws.pty.pid || row.sid === (ws.seen ? ws.journal.data.session : ws.pending);
    // Under a shell its process is known only by the conversation, and /clear
    // starts another one. Once known, it stays known.
    if (mine && row.pid) s.runs = { pty: ws.pty, pid: row.pid };
    return mine || (!!row.pid && s.runs?.pty === ws.pty && s.runs.pid === row.pid);
  });
}
// A folder that comes with a session is opened like any other: by the page in
// front, with the same question to the person. The ticket is good for one try.
function toWork({ row, cwd }) {
  const held = row && holder(row);
  if (held) return activate(held, 'term');
  // Asking whether a folder of another machine exists already signs in there.
  check(typeof cwd === 'string' && onThisPc(cwd), '이 PC의 폴더가 아닙니다.');
  check(!front.recovering, '작업실 화면을 다시 여는 중입니다. 잠시 뒤 다시 누르세요.');
  check(fs.existsSync(cwd), '그 폴더가 지금은 없습니다.');
  offer = { id: randomUUID(), cwd };
  activate(front);
  send(front, 'seat', { folder: offer.id });
}
// To a project, or to what waits in it.
function visit(arg) {
  check(!opening, '프로젝트를 여는 중입니다.');
  const dest = projects().find((s) => s.id === arg?.id);
  check(dest, '프로젝트가 닫혔습니다.');
  let target;
  if (Object.hasOwn(arg, 'signal')) {
    // Resolve only an existing signal against the owning workspace now. A
    // renderer can request navigation, never a destination or an approval.
    check(Object.keys(arg).length === 2 && typeof arg.signal === 'string');
    const row = work.queue([dest.ws.entry(dest.id, dest.away)]).find((r) => r.id === arg.signal);
    check(row, '확인할 일이 바뀌었습니다. 최신 목록에서 다시 선택하세요.');
    target = row.target;
  } else if (arg.attention === true) target = dest.ws.entry(dest.id, dest.away).target;
  activate(dest, target, arg.signal);
  return true;
}
// The page that draws the header says where it ends and which theme it wears.
async function seating(slot, arg = {}) {
  check(arg && typeof arg === 'object' && !Array.isArray(arg), '화면 위치를 확인하지 못했습니다.');
  const { show, top, theme, font } = arg;
  // A window of its own can be lower, and its header with it.
  if (slot === front && Number.isInteger(top) && top >= 48 && top <= 240) under = top;
  if (['dark', 'light'].includes(theme)) slot.dark = theme === 'dark';
  if (Number.isInteger(font) && font >= 12 && font <= 20) slot.font = font;
  wear();
  // One session: of those beside the projects, or the one this project runs.
  const sid = arg.talk === true ? talk(slot.ws) : arg.session;
  if (sid || typeof show === 'boolean')
    check(
      presented(slot) && using(owner(slot)) && !slot.recovering && !quitting && (!sid || placed(slot)),
      '화면이 바뀌었습니다. 다시 선택하세요.'
    );
  if (sid && guest) await come(guest.read(sid), slot, stays(owner(slot)));
  else if (show === true) sit(true);
  else if (show === false && slot === front && panel !== 'tower') sit(false);
  else if (panel) fitFront();
  told(slot);
}
// Losing the page is different from tapping "back". Do not move focus from
// a detached project, or give the next project the rest of a sentence.
function towerChanged() {
  if (quitting || win.isDestroyed()) return;
  if (panel === 'tower' && !tower.info().visible) {
    panel = null;
    steps++;
    if (inUse() === win) {
      broken = Date.now();
      if (using(win) && placed(front)) front.wc.focus();
      visits.sync(front);
    }
    send(front, 'fault', '관제탑에 연결하지 못했습니다. 관제탑에서 새 링크를 받아 다시 연결하세요.');
    broadcast();
  } else told();
}
const towerDraft = '이 창의 관제탑에서 보내지 않은 초안이 사라집니다. 관제탑과 에이전트는 계속 실행됩니다.';
async function useTower(slot, arg) {
  const op = arg?.op;
  const join = op === 'connect';
  check(
    (join || ['show', 'hide', 'close'].includes(op)) && Object.keys(arg).length === (join ? 2 : 1),
    '관제탑에서 할 일을 다시 선택하세요.'
  );
  const same = sameVisit(slot);
  const here = () =>
    slot === front && same() && !slot.recovering && !slot.closed &&
    !quitting && !closeAsked && !opening && tablet.active(win);
  const active = () => here() && using(win);
  check(active(), '작업을 마친 뒤 기본 창의 태블릿 모드에서 다시 시도하세요.');
  const connected = tower.info().connected;
  check(
    join ? !connected : connected,
    join ? '현재 관제탑 연결을 먼저 끊으세요.' : '관제탑을 먼저 연결하세요.'
  );
  if (op === 'hide') {
    if (panel !== 'tower') return false;
    activate(slot);
    return true;
  }
  if (join || op === 'close') {
    if (join) check(!panel, '작업실로 돌아와서 연결하세요.');
    const url = join && invitation(arg.value);
    const step = ++steps;
    later = null;
    const live = () => here() && steps === step && tower.info().connected === connected;
    const yes = await confirm(
      join ? '이 PC의 Centaur Tower를 연결할까요?' : '관제탑 연결을 끊을까요?',
      join
        ? new URL(url).origin + '\n내가 실행한 관제탑의 주소인지 확인하세요. 이 창에서 관제탑의 세션을 보고 지시와 승인도 할 수 있습니다.'
        : towerDraft,
      join ? '연결' : '연결 끊기',
      win,
      live
    );
    if (!yes || !live() || !active()) return false;
    if (!join) {
      if (panel === 'tower') activate(slot);
      tower.close();
      return true;
    }
    tower.connect(url);
  }
  steps++;
  later = null;
  switchPanel('tower');
  broadcast();
  return true;
}
// Alt+9 goes to the sessions and back, Alt+5 to the project, from any page. While
// the sessions are on their way Alt+5 gives them up.
function seatKey(e, k, slot) {
  if (k.type !== 'keyDown' || !k.alt || k.control || k.shift || k.meta || k.isComposing) return;
  const aside = !!slot && slot === companion;
  const waits = (coming !== null && coming === steps) || !!later;
  if (!(guest && k.code === 'Digit9') && !(k.code === 'Digit5' && (panel || waits) && !aside)) return;
  e.preventDefault();
  // Who chooses a place by a key means what comes next for it.
  broken = 0;
  if (!k.isAutoRepeat) sit(k.code === 'Digit9' && (aside || panel !== 'sessions'));
}
// Who types or presses something while the sessions are on their way is where
// they want to be. Keys that only change what the next ones mean say nothing yet.
const quiet =
  /^(?:Shift|Control|Alt|AltGraph|Meta|CapsLock|NumLock|HangulMode|HanjaMode|Lang[12])(?:Left|Right)?$/;
function busy(e, k) {
  if ((coming !== steps && !later) || e.defaultPrevented) return;
  // Enter and Space press the row, and may still be held.
  if (k.isAutoRepeat && ['Enter', ' '].includes(k.key)) return;
  if (
    k.type === 'mouseDown' ||
    (k.type === 'keyDown' && !quiet.test(k.key) && !quiet.test(k.code))
  ) {
    steps++;
    later = null;
  }
}
function refreshChecks(s) {
  const ws = s?.ws;
  if (ws && !s.closed && !quitting && !ws.batch.locked) {
    void ws.checkCriteria();
    void ws.validation.refresh();
  }
}
function present(s) {
  const target = owner(s);
  if (target.isMinimized()) target.restore();
  if (!target.isFocused()) target.focus();
  s.wc.focus();
}
function dock(s, focus = true) {
  if (s !== companion) return;
  const side = s.window;
  s.reader.hide();
  side.contentView.removeChildView(s.view);
  companion = null;
  s.window = null;
  s.reader.win = win;
  if (focus && !s.closed && !quitting) activate(s);
  broadcast();
}
function separate(s) {
  check(
    !companion && s && s.view && !s.closed && !s.wc.isDestroyed() && projects().length > 1,
    '기본 창에 남길 세션과 분리할 추가 세션이 필요합니다.'
  );
  const left = projects().find((o) => o !== s);
  const side = new BaseWindow({
    title: 'Weave · ' + path.basename(s.ws.cwd),
    backgroundColor: '#101317',
    show: false,
    width: 1200,
    height: 840,
    minWidth: 1030,
    minHeight: 700,
    autoHideMenuBar: true,
  });
  side.removeMenu?.();
  const fit = () => {
    if (s !== companion || side.isDestroyed()) return;
    const [width, height] = side.getContentSize();
    s.view.setBounds({ x: 0, y: 0, width, height });
  };
  try {
    if (front === s) activate(left);
    s.reader.hide();
    s.window = side;
    s.reader.win = side;
    companion = s;
    side.contentView.addChildView(s.view);
    side.on('resize', fit);
    side.on('close', (e) => {
      if (s !== companion) return;
      if (opening && !quitting) {
        e.preventDefault();
        send(s, 'fault', '세션 준비가 끝나면 다시 합치세요.');
        return;
      }
      dock(s, !quitting);
    });
    watchWindow(side, () => (companion?.window === side ? companion : null));
    fit();
    side.show();
    activate(s);
  } catch (error) {
    if (companion === s) dock(s);
    if (!side.isDestroyed()) side.destroy();
    throw error;
  }
}
// Reusing the main WebContents while its welcome page is loading can
// cancel the project's own navigation (ERR_ABORTED). Let that load finish
// first, even if the welcome page failed and the new project must reload it.
function welcome(slot) {
  const done = () => { slot.starting = null; };
  slot.starting = slot.wc.loadURL(origin).then(done, done);
}
// A launcher left closed after repeated crashes gets a new slot when it is
// needed again: one load, no stale incident, no closed channel, no loop.
function revive(s) {
  if (s !== root || !s.dormant || quitting) return s;
  incidents.delete(s.wc);
  s.closed = true;
  s.channel.close();
  slots.delete(s.wc);
  s.reader.close();
  root = register(win.webContents);
  if (front === s) front = root;
  welcome(root);
  return root;
}
// Which project the main window holds. Nothing takes the focus here.
function bring(s) {
  const prev = front;
  if (prev === s || s === companion) return;
  if (prev) {
    prev.visit++;
    visits.leave(prev);
    prev.reader.hide();
    if (prev.view) win.contentView.removeChildView(prev.view);
  }
  front = s;
  // Recovery can change the project while either page still owns the keys.
  if (s.view) win.contentView.addChildView(s.view, 0);
  wear();
  fitFront();
}
// One project took the place of another by itself. A person who is typing to a
// session or in a detached window stays there: the rest of the words must not
// land in a project. It waits in the main window until they come back.
function follow(s) {
  const elsewhere = panel || !!companion?.window.isFocused();
  if (!elsewhere || s === companion) return activate(s);
  bring(revive(s));
  broadcast();
}
function activate(s, target, signal) {
  steps++;
  s = revive(s);
  check(s && !s.closed && !s.wc.isDestroyed(), '프로젝트가 닫혔습니다.');
  bring(s);
  if (s !== companion) switchPanel(null);
  present(s);
  const arrival = visits.select(owner(s), s, target);
  broadcast();
  if (arrival) send(s, 'arrival', signal ? { ...arrival, signal } : arrival);
}
function detach(s, crashed = false) {
  // Words for this one lose their place. Those for what is over it do not.
  const seen = s === companion || (s === front && !panel);
  if (crashed && seen && inUse() === owner(s)) broken = Date.now();
  // Only a window that goes now hands its person over: its project comes to the front.
  const goes = !!companion && (companion === s || (front === s && projects().length === 2));
  const typing = !!companion?.window.isFocused();
  const go = goes && typing ? activate : follow;
  // The start page that loads again below takes the focus, more than once.
  const aside = !goes && typing ? companion : null;
  if (goes) {
    const side = companion.window;
    dock(companion, false);
    if (!side.isDestroyed()) side.destroy();
  }
  const other = projects().find((o) => o !== s && o !== companion);
  if (front === s && other) go(other);
  s.closed = true;
  s.channel.close();
  slots.delete(s.wc);
  s.reader.close();
  if (s.ws) assistant.release(s.ws);
  s.ws?.dispose();
  if (s.view) {
    if (front === s) follow(root);
    if (!s.wc.isDestroyed()) s.wc.close();
  } else {
    root = register(win.webContents);
    root.aside = aside;
    if (front === s) front = root;
    welcome(root);
  }
  broadcast();
  hold({ aside });
  if (crashed) say('한 프로젝트의 화면이 중단되어 해당 세션을 닫았습니다.');
}
// A terminal and a Chromium view have different lifetimes. Keep the existing
// project host for one renderer recovery. Never replay input or grant authority.
const incidents = new WeakMap();
function rendererLost(slot) {
  if (!slot || slot.closed || quitting) return;
  const { wc, ws } = slot;
  const epoch = ++slot.epoch;
  const valid = () => !quitting && !slot.closed && slots.get(wc) === slot && slot.epoch === epoch;
  let failed = false;
  const fallback = () => {
    if (!valid() || failed || !slot.recovering) return;
    if (ws?.batch.locked) return setTimeout(fallback, 200);
    failed = true;
    if (!ws && incidents.has(wc)) {
      // Repeated launcher crashes must not make a tight reload loop.
      question(
        win,
        {
          type: 'warning',
          buttons: ['닫기', '다시 열기'],
          defaultId: 0,
          cancelId: 0,
          message: '작업실 화면을 다시 불러오지 못했습니다.',
          detail: '다른 프로젝트의 세션은 유지됩니다. 잠시 후 작업실을 다시 여세요.',
        },
        valid
      )
        .then((response) => {
          if (!valid()) return;
          if (response === 1) {
            incidents.delete(wc);
            detach(slot);
            return;
          }
          // Leave the launcher closed. It loads again only when it is needed.
          slot.dormant = true;
          slot.aside = null;
          const other = projects().find((o) => o !== companion);
          if (front === slot && other) follow(other);
        })
        .catch(() => {});
      return;
    }
    detach(slot, true);
  };
  const previous = incidents.get(wc);
  incidents.set(wc, performance.now());
  slot.recovering = true;
  slot.aside = companion !== slot && companion?.window.isFocused() ? companion : null;
  visits.leave(slot);
  slot.lastRoster = null;
  slot.channel.close();
  try {
    slot.reader.close();
    slot.reader = new Reader(owner(slot), slot.emit, { typed, pressed });
    if (ws) {
      assistant.release(ws);
      suspend([slot]);
      if (ws.batch.engine.running && !ws.batch.locked) ws.batch.engine.stop();
    }
  } catch {
    return fallback();
  }
  if (previous !== undefined && performance.now() - previous < 60000) return fallback();
  slot.channel = channel((name, data) => {
    if (valid() && !slot.recovering && !wc.isDestroyed() && !wc.isCrashed()) wc.send(name, data);
  });
  slot.incident = randomUUID();
  const timer = setTimeout(() => {
    if (slot.recovering) fallback();
  }, 20000);
  timer.unref();
  // Let Chromium dispose of the old process before starting a new navigation.
  setImmediate(() => {
    if (!valid()) return;
    if (wc.isDestroyed()) return fallback();
    wc.loadURL(origin).catch(() => {
      if (slot.recovering) fallback();
    });
  });
}
function register(wc, view = null) {
  const slot = { wc, view, id: randomUUID(), epoch: 0, visit: 0, rosterOrder: 0 };
  slot.channel = channel((name, data) => {
    if (!slot.closed && !wc.isDestroyed() && !wc.isCrashed()) wc.send(name, data);
  });
  slots.set(wc, slot);
  slot.emit = (name, data) => {
    if (slot.closed) return;
    if (slot.ws && (name === 'state' || name === 'flow'))
      assistant.sync(slot.ws, name === 'state' ? data : undefined);
    send(slot, name, data);
    if (name === 'state' || name === 'flow') schedule();
  };
  slot.reader = new Reader(win, slot.emit, { typed, pressed });
  if (!view && root) return slot; // BrowserWindow listeners stay bound to the root WebContents.
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', (e) => {
    if (slots.get(wc)?.ws || e.url !== origin) e.preventDefault();
  });
  wc.on('before-input-event', (e, k) => {
    if (
      (k.control && ['r', '+', '=', '-', '0'].includes(k.key.toLowerCase())) ||
      ['F5', 'F11'].includes(k.key)
    )
      e.preventDefault();
    const slot = slots.get(wc);
    if (!slot || !presented(slot)) return e.preventDefault();
    seatKey(e, k, slot);
    if (slot !== companion && panel) return e.preventDefault();
    nextKey(e, k, slot);
    typed(e, k);
  });
  wc.on('before-mouse-event', pressed);
  wc.on('focus', () => setImmediate(() => hold(slots.get(wc))));
  // From here on it takes the keys only when the person goes there.
  wc.on('did-stop-loading', () => {
    const s = slots.get(wc);
    if (s) s.aside = null;
  });
  wc.on('render-process-gone', () => rendererLost(slots.get(wc)));
  return slot;
}

// Native questions are asynchronous so that other projects keep receiving hook
// replies, Codex responses and timers while one is open. As with the former
// synchronous dialogs, only one is shown at a time. live() must hold before a
// question opens and while it stays open; when it fails the question closes as
// cancelled. Callers recheck their own state after the answer.
let questions = Promise.resolve();
function enqueue(task) {
  const turn = questions.then(task);
  questions = turn.then(
    () => {},
    () => {}
  );
  return turn;
}
function whileShown(parent, live) {
  if (!visible(parent)) return () => false;
  const departure = departures.get(parent);
  return () => {
    try {
      return departure === departures.get(parent) && visible(parent) && !!live();
    } catch {
      return false;
    }
  };
}
// An answered dialog can resolve before its owner is active again. Wait
// briefly so focus checks after an answer do not race the window activation.
function settle(parent) {
  return new Promise((resolve) => {
    if (parent.isDestroyed() || parent.isFocused()) return resolve();
    const done = () => {
      clearTimeout(timer);
      if (!parent.isDestroyed()) parent.off('focus', done);
      resolve();
    };
    const timer = setTimeout(done, 1000);
    parent.once('focus', done);
  });
}
function question(parent, options, live = () => true) {
  const current = whileShown(parent, live);
  return enqueue(async () => {
    const cancel = options.cancelId;
    if (!current()) return cancel;
    const stop = new AbortController();
    const watch = setInterval(() => {
      if (!current()) stop.abort();
    }, 250);
    try {
      const { response } = await dialog.showMessageBox(parent, { ...options, signal: stop.signal });
      if (stop.signal.aborted || !current() || response === cancel) return cancel;
      await settle(parent);
      return current() ? response : cancel;
    } finally {
      clearInterval(watch);
    }
  });
}
async function confirm(message, detail, action, parent = win, live = () => true) {
  const options = {
    type: 'question',
    buttons: ['취소', action],
    defaultId: 0,
    cancelId: 0,
    message,
    detail,
    noLink: true,
    title: 'Weave',
  };
  return (await question(parent, options, live)) === 1;
}
function pickFolder(parent, title, live = () => true) {
  const current = whileShown(parent, live);
  return enqueue(async () => {
    if (!current()) return null;
    const { canceled, filePaths } = await dialog.showOpenDialog(parent, {
      title,
      properties: ['openDirectory'],
    });
    return canceled || !filePaths?.length || !current() ? null : filePaths[0];
  });
}
async function recentById(arg) {
  check(uuid(arg?.id) && Object.keys(arg).length === 1, '최근 프로젝트를 다시 선택하세요.');
  const entry = (await recents.list()).find((item) => item.id === arg.id);
  check(entry, '최근 목록에서 제거된 프로젝트입니다.');
  return entry;
}
async function open(slot, pilot, saved, fork, group, chosen) {
  const epoch = slot.epoch;
  const { ws } = slot;
  const live = () => epoch === slot.epoch && placed(slot);
  const trust = '이 폴더의 코드와 설정을 신뢰하나요?';
  const warning =
    '\n\nGit과 로컬 검증은 저장소의 설정과 코드를 사용할 수 있습니다. 모델 요청은 업무 분류와 계정 확인 뒤에만 가능합니다.';
  let cwd,
    remember = false;
  if (fork) {
    cwd = fork.cwd;
  } else if (saved) {
    if (group) reopen.verify(saved);
    else if (!(await confirm(trust, saved.cwd + warning, '다시 열기', owner(slot), live))) return null;
    try {
      cwd = fs.realpathSync(saved.cwd);
      if (path.relative(saved.cwd, cwd) || !fs.statSync(cwd).isDirectory()) throw Error();
    } catch {
      throw Error('폴더가 이동했거나 접근할 수 없습니다. 프로젝트 열기에서 위치를 다시 선택하세요.');
    }
    remember = !group;
  } else {
    const picked =
      chosen ||
      (await pickFolder(
        owner(slot),
        pilot ? '새 실습 폴더를 만들 로컬 위치 선택' : '신뢰하는 로컬 프로젝트 폴더 선택',
        live
      ));
    if (!picked) return null;
    check(!/^\\\\/.test(picked), '로컬 프로젝트 폴더를 선택하세요.');
    cwd = fs.realpathSync(picked);
  }
  check(!/^\\\\/.test(cwd), '로컬 프로젝트 폴더를 선택하세요.');
  const found = locate(cwd, projects());
  if (found) {
    activate(found);
    return null;
  }
  if (pilot) {
    check(!ws && !diagnosing, '첫 화면에서 다시 시작하세요.');
    if (
      !(await confirm(
        '독립된 Git 실습 폴더를 만들까요?',
        cwd +
          '\\Weave-Lab-…\n\n예제와 고정 테스트를 새 로컬 저장소에 커밋합니다. 기존 프로젝트에 넣지 마세요. 지금은 모델에 전송하지 않습니다.',
        '실습 만들기',
        win,
        live
      ))
    )
      return null;
    cwd = await require('./core/pilot.cjs').createPilot(cwd, bin.git);
  } else if (!saved && !fork) {
    const choice = await question(
      owner(slot),
      {
        type: 'question',
        title: 'Weave',
        message: trust,
        detail:
          cwd +
          warning +
          '\n\n최근 목록은 경로를 이 PC에 암호화해 보관하고 첫 화면에 폴더 이름을 표시합니다. 한 번만 열면 목록을 변경하지 않습니다. 작업 기록은 별도로 유지됩니다.',
        buttons: ['취소', '열고 최근에 저장', '한 번만 열기'],
        noLink: true,
        cancelId: 0,
        defaultId: 0,
      },
      live
    );
    if (choice !== 1 && choice !== 2) return null;
    remember = choice === 1;
  }
  check(epoch === slot.epoch && foreground(slot), '현재 세션에서 다시 열어 주세요.');
  if (pilot) locate(cwd, projects());
  let dest = slot;
  if (ws) {
    // A launcher that is recovering or was left closed keeps its own state.
    if (!root.ws && !root.recovering) dest = root;
    else {
      const view = new WebContentsView({ webPreferences: prefs() });
      dest = register(view.webContents, view);
    }
  }
  try {
    if (dest.starting) {
      await dest.starting;
      check(!quitting && !dest.closed && !dest.recovering && epoch === slot.epoch && foreground(slot),
        '프로젝트 창이 달라졌습니다.');
    }
    const routing = await new Routing({
      base: app.getPath('userData'),
      cwd,
      exe: bin.claude,
      cipher: safeStorage,
    }).load(fork ? ws.routing : null);
    check(
      !quitting && epoch === slot.epoch && !dest.closed && foreground(slot),
      '프로젝트 창이 달라졌습니다.'
    );
    if (group) reopen.verify(saved);
    dest.ws = new Workspace({
      cwd,
      base: app.getPath('userData'),
      cipher: safeStorage,
      routing,
      meter: profileMeters.get(routing),
      codexMeter,
      isCurrent: () => foreground(dest),
      captureVisit: () => sameVisit(dest),
      isForeground: () => foreground(dest) && owner(dest).isFocused(),
      codexConfirm: async (title, detail, action, live = () => true) => {
        const same = sameVisit(dest);
        const current = () => same() && placed(dest) && live();
        return (
          foreground(dest) &&
          owner(dest).isFocused() &&
          (await confirm(title, cwd + '\n\n' + detail, action, owner(dest), current)) &&
          current() &&
          foreground(dest) &&
          owner(dest).isFocused()
        );
      },
      bin,
      cap: info,
      coachStore: require('./core/coach.cjs').preferences(
        path.join(app.getPath('userData'), 'direction.wvr'),
        safeStorage
      ),
      send: dest.emit,
      ptyFactory: (...args) => require('node-pty').spawn(...args),
    });
    if (fork) {
      dest.ws.selectProvider(fork.provider);
      dest.lineage = slot.lineage ??= Symbol();
    }
    if (!routing.broken && routing.settings.scope !== 'unset') {
      const target = dest.ws;
      void profileMeters
        .refresh(target, { initial: true })
        .catch(() => {})
        .finally(() => {
          if (!target.disposed) target.update();
        });
    }
    const data = dest.ws.journal.data;
    if (data.read < data.seq) dest.unseen = data.read;
    if (pilot) dest.ws.pilot = require('./core/pilot.cjs').seed;
    if (dest !== slot) {
      await dest.wc.loadURL(origin);
      check(!quitting && !dest.closed);
      if (group) visits.leave(dest);
      else activate(dest);
    } else visits.sync(dest);
    if (dest.ws.journal.recovered) {
      dest.restoredJournal = true;
      if (!group)
        dest.emit(
          'fault',
          '기본 기록을 읽지 못해 같은 시점의 복구본을 열었습니다. 목표와 최근 검증을 확인하세요.'
        );
    }
    if (remember) {
      try {
        await recents.remember(cwd);
      } catch {
        dest.emit(
          'fault',
          '프로젝트를 열었지만 최근 목록에는 저장하지 못했습니다. 환경 설정에서 목록을 확인하세요.'
        );
      }
    }
    if (dest !== slot) return null;
    broadcast();
    return dest.ws.snapshot();
  } catch (err) {
    if (dest !== slot && !dest.closed && !quitting) detach(dest);
    throw err;
  }
}
const cost =
  'Claude Code가 프로젝트 파일을 읽고 모델에 전송할 수 있습니다. 조직 정책과 요금제가 적용됩니다. 요청별 CLI 예산 옵션은 USD 1, 실행 제한은 180초입니다. 시스템 전체 비용 한도는 아닙니다.';
const scopeName = (scope) => ({ personal: '개인', work: '회사' })[scope] || '미분류';
async function handle(slot, key, arg) {
  const { ws, reader } = slot;
  const same = sameVisit(slot);
  const isFront = () => same() && foreground(slot);
  const live = () => same() && placed(slot);
  const ask = async (message, detail, action) =>
    isFront() &&
    (await confirm(message, detail, action, owner(slot), live)) &&
    isFront();
  check(
    isFront() ||
      ['init', 'viewReady', 'worklist', 'git', 'diff', 'recheck', 'recall', 'hide'].includes(key),
    '현재 프로젝트에서 다시 요청하세요.'
  );
  if (key === 'worklist') {
    // A direct read can see a transient change between two broadcasts.
    // Do not suppress the next correction if the old value returns.
    if (presented(slot)) slot.lastRoster = null;
    return roster(slot);
  }
  if (key === 'tablet') {
    const window = owner(slot);
    check(using(window), '현재 창에서 다시 요청하세요.');
    check(
      arg?.op !== 'off' || window !== win || !tower.info().connected,
      '관제탑 연결을 먼저 끊으세요.'
    );
    const result = tablet.apply(window, screen, arg);
    if (arg.op !== 'list') {
      wear();
      told();
    }
    return result;
  }
  if (key === 'attentionCue') {
    check(
      ws &&
        !slot.recovering &&
        typeof arg?.enabled === 'boolean' &&
        arg.previous === cueEnabled &&
        Object.keys(arg).length === 2,
      '보기 설정이 바뀌었습니다. 다시 열어 확인하세요.'
    );
    cueEnabled = arg.enabled;
    broadcast();
    return cueEnabled;
  }
  if (key === 'viewReady') {
    check(slot.recovering && slot.incident && arg === slot.incident, '이미 열린 작업실입니다.');
    slot.recovering = false;
    slot.incident = null;
    ws?.batch.engine.emit();
    ws?.update();
    visits.sync(slot);
    broadcast();
    told(slot);
    return true;
  }
  // Leaving for another project does not touch a save in progress here.
  check(
    !ws?.routing.busy ||
      ['init', 'hide', 'git', 'diff', 'recheck', 'recall', 'switchWork'].includes(key),
    '계정 설정을 처리하는 중입니다.'
  );
  if (key === 'floatWork' || key === 'compareWork') {
    check(ws && uuid(arg?.id) && Object.keys(arg).length === 1 && !opening, '세션을 다시 선택하세요.');
    const dest = projects().find((s) => s.id === arg.id);
    check(dest && !dest.closed, '세션이 닫혔습니다.');
    if (key === 'floatWork') {
      if (dest === companion) dest.window.close();
      else separate(dest);
      return true;
    }
    check(slot !== dest && !slot.comparing, '다른 세션을 선택하거나 비교가 끝날 때까지 기다리세요.');
    slot.comparing = true;
    try {
      const result = await parallel.compare(bin.git, ws.cwd, dest.ws.cwd);
      check(
        isFront() && !dest.closed && dest.ws && slots.get(dest.wc) === dest,
        '대상 세션이 바뀌었습니다.'
      );
      return result;
    } finally {
      slot.comparing = false;
    }
  }
  if (key === 'forkWork') {
    check(!ws?.routing.broken, '원본의 계정 설정을 먼저 복구하세요.');
    check(!saving, '계정 설정 저장이 끝난 뒤 세션을 여세요.');
    check(
      ws && !opening && !ws.batch.locked && projects().length < work.limit,
      '기존 작업 준비를 마치고 열린 세션 수를 확인하세요.'
    );
    check(
      typeof arg?.label === 'string' &&
        ['claude', 'codex'].includes(arg?.provider) &&
        Object.keys(arg).length === 2,
      '세션 이름과 서비스를 확인하세요.'
    );
    opening = true;
    try {
      const setting = ws.routing.settings;
      check(await ws.routing.bound(setting), '원본 폴더와 계정 설정을 확인하세요.');
      const plan = await parallel.prepare(bin.git, ws.cwd, arg.label);
      check(
        isFront() && !ws.batch.locked && !locate(plan.dir, projects()),
        '현재 프로젝트에서 다시 확인하세요.'
      );
      const service = arg.provider === 'codex' ? 'Codex' : 'Claude Code';
      if (
        !(await ask(
          '같은 저장소에서 병렬 세션을 열까요?',
          [
            '원본 · ' + plan.root,
            '기준 · ' + plan.sourceBranch + '  ' + plan.head.slice(0, 12),
            '새 폴더 · ' + plan.dir,
            '새 브랜치 · ' + plan.branch,
            '서비스 · ' + service,
            plan.dirty
              ? '원본에 커밋하지 않은 변경이 있습니다. 새 폴더에는 포함되지 않습니다.'
              : '마지막 커밋의 파일로 시작합니다.',
            'Git 이력과 설정은 공유합니다. 폴더와 브랜치는 창을 닫아도 유지됩니다. 신뢰하는 저장소에서만 사용하세요. 모델은 직접 시작합니다.',
          ].join('\n\n'),
          '병렬 세션 만들기'
        ))
      )
        return false;
      check(await ws.routing.bound(setting), '원본 폴더와 계정 설정을 확인하세요.');
      check(isFront() && !ws.batch.locked, '현재 세션을 다시 확인하세요.');
      const made = await parallel.create(bin.git, plan);
      try {
        check(isFront() && !locate(made.cwd, projects()));
        await open(slot, false, null, { cwd: made.cwd, provider: arg.provider });
        return true;
      } catch {
        throw Error(
          '작업 폴더와 브랜치는 만들었습니다. 프로젝트 열기에서 이 폴더를 열어 주세요. ' + made.cwd
        );
      }
    } finally {
      opened();
    }
  }
  if (key === 'switchWork') return visit(arg);
  if (key === 'closeWork') {
    const closable = () => ws && !opening && !ws.batch.locked;
    check(closable(), '프로젝트 열기 또는 패치 적용이 끝날 때까지 기다리세요.');
    const active = ws.active;
    if (
      !(await ask(
        '현재 프로젝트를 닫을까요?',
        ws.cwd +
          '\n\n' +
          (active ? '현재 세션과 실행 중인 보조 작업이 중단됩니다. ' : '') +
          '저장하지 않은 변경안, 되돌리기와 터미널 화면은 사라집니다. 기록과 할 일은 남습니다.',
        '프로젝트 닫기'
      ))
    )
      return false;
    // Other work runs while the question is open. Close only what the user saw.
    check(closable(), '프로젝트 열기 또는 패치 적용이 끝날 때까지 기다리세요.');
    check(active || !ws.active, '그사이 작업이 시작되었습니다. 다시 확인하세요.');
    detach(slot);
    return true;
  }
  if (key === 'init')
    return {
      info,
      state: ws?.snapshot() || null,
      ...(slot.incident ? { incident: slot.incident } : {}),
    };
  if (key === 'probe') {
    check(!diagnosing, '진단이 진행 중입니다.');
    diagnosing = true;
    try {
      const { audit } = require('./core/installation.cjs');
      const image = await audit(app.isPackaged ? path.dirname(process.execPath) : null);
      const stamp = new Date().toISOString();
      const packageLine =
        image.state === 'verified'
          ? 'PASS · 배포본 · ' + image.count + '개 파일이 동봉 목록과 일치'
          : image.state === 'source'
            ? 'SKIP · 소스에서 실행 중 · Windows 배포본 검사를 생략했습니다.'
            : 'FAIL · 배포 파일 누락 또는 변경 · 원본 ZIP에서 다시 설치하세요.';
      const report =
        image.state === 'mismatch'
          ? '파일 대조에 실패해 실행 검사를 건너뛰었습니다.'
          : await selfTest(bin, info, safeStorage);
      return [stamp, packageLine, report].join('\n');
    } finally {
      diagnosing = false;
    }
  }
  if (key === 'recents') {
    const list = await recents.list();
    check(isFront());
    if (recents.recovered && !slot.recentsNotice) {
      slot.recentsNotice = true;
      slot.emit('fault', '최근 프로젝트 목록을 같은 시점의 암호화 복구본에서 열었습니다.');
    }
    return list.map(({ id, cwd, at }) => ({
      id,
      name: path.basename(cwd) || '로컬 드라이브',
      at,
      opened: projects().some((p) => path.relative(p.ws.cwd, cwd) === ''),
    }));
  }
  if (key === 'removeRecent' || key === 'clearRecents') {
    check(!opening, '프로젝트를 여는 중입니다.');
    const item = key === 'removeRecent' ? await recentById(arg) : null;
    check(isFront() && !opening);
    if (
      !(await ask(
        item ? '이 프로젝트를 최근 목록에서 지울까요?' : '최근 프로젝트 목록 전체를 지울까요?',
        (item ? item.cwd + '\n\n' : '') + '폴더와 작업 기록, 열린 세션에는 영향이 없습니다.',
        '목록에서 지우기'
      ))
    )
      return false;
    if (item) await recents.remove(item.id);
    else await recents.clear();
    return true;
  }
  if (key === 'openSet') {
    const ready = () => isFront() && slot === root && !slot.ws && !projects().length;
    check(!saving, '계정 설정 저장이 끝난 뒤 프로젝트를 여세요.');
    check(!opening && ready(), '첫 화면에서 프로젝트를 선택하세요.');
    opening = true;
    try {
      const approved = await reopen.authorize(arg, () => recents.list(), ask, ready);
      if (!approved) return null;
      const opened = [],
        failed = [];
      for (const row of approved) {
        if (!isFront()) break;
        try {
          await open(slot, false, row, null, true);
          opened.push(row.id);
        } catch (err) {
          if (!slot.ws) throw err;
          failed.push(row.id);
        }
      }
      check(isFront() && slot.ws, '첫 화면에서 다시 선택하세요.');
      broadcast();
      return {
        state: slot.ws.snapshot(),
        opened,
        failed,
        recovered: projects().filter((s) => s.restoredJournal).length,
      };
    } finally {
      opened();
    }
  }
  if (['open', 'pilot', 'openRecent', 'openFolder'].includes(key)) {
    check(!opening, '프로젝트를 여는 중입니다.');
    check(!saving, '계정 설정 저장이 끝난 뒤 프로젝트를 여세요.');
    opening = true;
    try {
      const item = key === 'openRecent' ? await recentById(arg) : null;
      check(isFront());
      if (key === 'openFolder') {
        const { id, cwd } = offer || {};
        offer = null;
        check(id && arg?.id === id, '세션에서 다시 여세요.');
        return await open(slot, false, null, null, null, cwd);
      }
      return await open(slot, key === 'pilot', item);
    } finally {
      opened();
    }
  }
  check(ws, '먼저 프로젝트를 여세요.');
  if (
    ws.provider === 'codex' &&
    ['review', 'delegate', 'arm', 'briefCoach', 'reserveCoach'].includes(key)
  )
    throw Error('이 보조 기능은 Claude Code 전용입니다. 다른 구독에 요청하지 않았습니다.');
  if (
    ws.batch.run?.team &&
    ws.batch.engine.running &&
    arg !== false &&
    ['review', 'briefCoach', 'reserveCoach', 'arm', 'autopilot', 'start'].includes(key)
  )
    throw Error('진행 중인 협업을 마친 후 다시 시도하세요.');
  if (
    ws.director.active &&
    arg &&
    ['autopilot', 'arm', 'reserveCoach', 'delegate', 'continueTeam'].includes(key)
  )
    throw Error('프로젝트 오토파일럿을 먼저 중지하세요.');
  switch (key) {
    case 'assistant':
      check(!opening && isFront(), '현재 프로젝트에서 다시 확인하세요.');
      if (arg?.op === 'delegate') {
        if (Array.isArray(arg.actions) && arg.actions.some((key) => key !== 'verify'))
          check(
            ws.provider === 'claude' &&
              process.platform === 'win32' &&
              process.arch === 'x64' &&
              info.hooks &&
              info.batch,
            'AI 브리핑과 한 번 시작에는 Windows용 Claude Code와 Hooks, 제한 모드가 필요합니다.'
          );
        ws.drain();
      }
      return assistant.handle(ws, arg, ask, () => !opening && isFront());
    case 'routeProbe': {
      check(arg === undefined);
      try {
        await profileMeters.refresh(ws);
      } finally {
        ws.update();
      }
      return ws.routing.snapshot(ws.active || !!ws.coach.arm || !!ws.auto.armed);
    }
    case 'routeSave': {
      check(
        !opening && !saving && !ws.active && !ws.auto.armed && !ws.coach.arm,
        '세션과 예약을 종료하고 업무 범위를 변경하세요.'
      );
      check(
        arg &&
          Object.keys(arg).length === 3 &&
          ['personal', 'work', 'unset'].includes(arg.scope) &&
          ['default', 'keep', 'choose'].includes(arg.profile),
        '업무 범위와 로그인 설정을 확인하세요.'
      );
      const route = ws.routing;
      const domain = require('./core/identity.cjs').normalizeDomain(arg.domain);
      const was = route.meterKey();
      let profile = arg.profile === 'keep' ? route.settings.profile : '';
      check(!route.broken || arg.profile !== 'keep', '사용할 Claude 설정 폴더를 다시 선택하세요.');
      if (arg.profile === 'choose') {
        const picked = await pickFolder(
          owner(slot),
          '이미 로그인한 Claude 설정 폴더 선택',
          live
        );
        if (!picked) return null;
        check(!/^[\\/]{2}/.test(picked), '로컬 설정 폴더를 선택하세요.');
        try {
          profile = fs.realpathSync.native(picked);
        } catch {
          throw Error('Claude 설정 폴더를 열 수 없습니다.');
        }
      }
      const personal = arg.scope === 'personal';
      const scope = { personal: '개인 프로젝트', work: '회사 프로젝트', unset: '미분류' }[arg.scope];
      const detail = [
        ws.cwd,
        scope,
        'Claude · ' + (profile || '기본 설정 폴더'),
        '회사 도메인 · ' + (domain || '미지정'),
        personal
          ? '개인 Codex에서 프로젝트 전체를 열고 직접 대화할 수 있습니다. 회사 자료가 포함된 폴더는 개인으로 지정하지 마세요.'
          : arg.scope === 'work'
            ? '회사 내부 업무는 회사 Claude에서만 진행합니다. 개인 Gmail Claude와 개인 Codex는 따로 검토한 공유 작업만 받습니다.'
            : '로컬에서 탐색하고 검증할 수 있습니다. Claude와 Codex 세션, 보조 검토와 위임은 중지됩니다.',
        'Claude 설정 폴더, 업무 구분 또는 회사 도메인이 바뀌면 이전 Claude 대화의 이어가기를 해제합니다. 업무 구분, 설정 폴더와 도메인을 이 PC에 암호화해 저장합니다.',
        '학습 기록은 확인한 계정별로 따로 보관합니다.',
      ].join('\n\n');
      if (!(await ask('이 프로젝트의 계정 설정을 저장할까요?', detail, '설정 저장'))) return null;
      check(
        isFront() &&
          !opening &&
          !saving &&
          !ws.active &&
          !ws.auto.armed &&
          !ws.coach.arm &&
          !route.busy,
        '세션과 예약을 종료하고 업무 범위를 변경하세요.'
      );
      route.busy = saving = true;
      try {
        const previous = route.settings;
        await route.save({ scope: arg.scope, domain, profile });
        await profileMeters.refresh(ws, {
          reset: was !== route.meterKey() || previous.scope !== arg.scope || previous.domain !== domain,
        });
      } finally {
        saving = route.busy = false;
        ws.update();
      }
      return route.snapshot(ws.active || !!ws.coach.arm || !!ws.auto.armed);
    }
    case 'unitPreview': {
      check(ws.provider === 'claude' && !ws.batch.active && arg && Object.keys(arg).length === 2);
      const result = await ws.routing.preview(arg, (names) => ws.batch.snapshot(names));
      check(isFront() && !ws.disposed, '현재 세션에서 다시 확인하세요.');
      return result;
    }
    case 'provider':
      return ws.selectProvider(arg);
    case 'refreshAccount':
      check(process.platform === 'win32' && process.arch === 'x64', 'Windows x64 환경이 필요합니다.');
      return ws.refreshAccount();
    case 'reviewPermission':
      check(
        ws.provider === 'codex' &&
          uuid(arg?.id) &&
          Object.keys(arg).length === 1 &&
          ws.pty?.reviewPending?.(arg.id),
        '이 권한 요청은 종료되었거나 대상이 바뀌었습니다.'
      );
      return true;
    case 'codexSend':
      check(
        ws.provider === 'codex' && ws.pty && ws.journal.data.session === arg?.session,
        'Codex 연결을 확인하세요.'
      );
      return ws.pty.submit(arg.message);
    case 'learn': {
      check(arg?.era === ws.journal.data.learning.era, '학습 계정이 바뀌었습니다. 다시 확인하세요.');
      if (
        arg?.op === 'reset' &&
        !(await ask(
          '프로젝트 학습 기록을 지울까요?',
          ws.cwd +
            '\n\n현재 서비스에서 확인한 계정의 학습 표본만 지우고 자동 진행과 위임을 해제합니다. 기존 판단과 개입 결과는 이력에 남지만 학습에서 제외됩니다. 검증 결과와 프로젝트 한도는 유지합니다.',
          '학습 기록 삭제'
        ))
      )
        return false;
      return ws.experience.command(arg);
    }
    case 'director': {
      check(isFront() && !opening, '현재 프로젝트에서 다시 요청하세요.');
      if (['arm', 'brief', 'start', 'connect'].includes(arg?.op)) {
        check(
          process.platform === 'win32' && process.arch === 'x64' && info.hooks && info.batch,
          'Windows용 Claude Code와 Hooks, 제한 모드가 필요합니다.'
        );
        ws.drain();
      }
      if (arg?.op === 'stop') ws.left = false;
      return ws.director.command(arg, ask, isFront);
    }
    case 'autopilot': {
      if (arg === false) {
        if (ws.flight.grant?.directed) ws.director.cancel('세션 자동 진행 해제');
        // First: giving it up tells the page.
        ws.left = false;
        ws.flight.cancel('사용자가 자동 진행을 해제했습니다.');
        return true;
      }
      check(
        process.platform === 'win32' &&
          process.arch === 'x64' &&
          (ws.provider === 'codex' || info.hooks),
        'Windows용 Claude Code와 Hooks가 필요합니다.'
      );
      if (ws.provider === 'claude') {
        const proc = ws.pty;
        const authority = ws.privateGrant();
        await ws.verifyClaude(authority);
        check(isFront() && proc && ws.pty === proc, '현재 Claude 대화에서 다시 요청하세요.');
        ws.routing.assert(authority);
      }
      ws.drain();
      const request = ws.flight.prepareArm(arg);
      const { plan, view, goal } = request;
      if (
        !(await ask(
          '이 세션에서 자동 진행을 허용할까요?',
          [
            ws.cwd,
            goal,
            '작업 방향 · ' + plan.direction,
            '실패 대처 · ' + (plan.fallback || '즉시 보류'),
            '다음 요청부터 최대 ' +
              plan.max +
              '단계 · ' +
              plan.days +
              '일 이내 · 여유 ' +
              plan.reserve +
              '% · ' +
              view.why,
            (ws.provider === 'codex' ? 'Codex' : 'Claude Code') +
              '가 위 범위의 지시를 받고 현재 권한으로 코드를 변경할 수 있습니다. 사용량은 추정치로 실제 한도를 넘을 수 있습니다. 진행 지점과 지시는 이 PC에 암호화해 저장합니다.',
            plan.wake
              ? '자동 복귀 최대 ' +
                plan.cycles +
                '회 · 여유가 부족하면 정상 종료된 턴에서 8초간 기다립니다. 한도와 대기 조건을 다시 확인한 뒤 조건이 유지될 때만 이 터미널 프로세스를 종료합니다. 앱과 프로젝트를 열어 두면 초기화 예정 시각에 같은 대화를 다시 열고 복귀마다 위 단계와 별도로 확인 요청 1건을 보냅니다.'
              : '대기 시 진행 지점을 저장하고 직접 재개합니다.',
            'Weave는 권한 요청에 대신 답하지 않습니다.' +
              (ws.provider === 'claude'
                ? ' 묻지 않고 실행하는 범위는 Claude Code의 권한 모드가 정합니다' +
                  (ws.mode ? '(지금 ' + ws.mode + ')' : '') +
                  '. 권한 요청이 오거나 자동 모드가 동작을 거부하면 자동 진행을 멈춥니다.'
                : ''),
          ].join('\n\n'),
          '허용'
        ))
      )
        return false;
      return ws.flight.commitArm(request);
    }
    case 'configureCoach':
      if (
        ['global', 'reset'].includes(arg.scope) &&
        !(await ask(
          '전역 개입 설정을 변경할까요?',
          arg.scope === 'reset'
            ? '이 업무 범위(' +
                scopeName(ws.coach.scope) +
                ')에 저장한 전역 방향과 현재 세션 설정을 지웁니다. 전역 방향을 따르는 AI 예약도 해제됩니다.'
            : '이 PC에서 업무 범위가 같은(' +
                scopeName(ws.coach.scope) +
                ') 프로젝트에 사용할 방향을 암호화해 저장합니다. 다른 범위의 프로젝트에는 적용하지 않습니다. 이 설정을 따르는 프로젝트의 AI 예약과 결과가 초기화됩니다. AI 호출은 별도로 승인합니다.',
          '확인'
        ))
      )
        return false;
      ws.coach.configure(arg);
      ws.director.changed('개입 정책 변경');
      ws.update();
      if (['global', 'reset'].includes(arg.scope)) inherit(projects(), ws);
      return true;
    case 'reserveCoach': {
      if (arg === 0) return ws.coach.reserve(0);
      check(
        process.platform === 'win32' && process.arch === 'x64' && info.batch,
        'Windows용 제한 모드가 필요합니다.'
      );
      ws.drain();
      const reservation = ws.coach.prepareReserve(arg.n, arg.investigation);
      const { view: settings, n } = reservation;
      if (
        !(await ask(
          '30분 동안 조건을 만족하는 턴에 AI 브리핑을 요청할까요?',
          '브리핑 최대 ' +
            n +
            '회 · 이 세션 Hooks의 종류·도구명과 턴별 집계, 완료 기준과 할 일의 개수, 마지막 검증의 상태, 세션 단계, 아래 목표와 설정을 전송합니다. 대화와 터미널 원문은 제외합니다.\n\n' +
            (settings.investigation
              ? '추가 독립 조사 최대 1회도 허용합니다. 이 호출은 프로젝트의 파일을 읽고 모델에 전송할 수 있습니다.\n\n'
              : '') +
            '호출당 CLI 예산 옵션 USD 1 · 합계 USD ' +
            (n + Number(settings.investigation)) +
            '. 실제 청구 한도는 다를 수 있습니다.\n\n' +
            JSON.stringify(settings),
          '예약'
        ))
      )
        return false;
      return ws.coach.commitReserve(reservation, Date.now());
    }
    case 'briefCoach':
      check(
        process.platform === 'win32' && process.arch === 'x64' && info.batch,
        'Windows용 제한 모드와 구조화 출력이 필요합니다.'
      );
      ws.drain();
      return ws.coach.run(arg, (input) =>
        ask(
          'AI 브리핑을 한 번 요청할까요?',
          '아래 정보를 Claude Code에 전송합니다. 도구 없이 1회 호출하며 CLI 예산 옵션은 USD 1입니다. 실제 청구 한도는 다를 수 있습니다.\n\n' +
            JSON.stringify(input),
          '전송'
        )
      );
    case 'cancelCoach':
      ws.coach.clear('AI 브리핑과 예약을 중단했습니다.');
      ws.update();
      return true;
    case 'limits':
      // Refuse an invalid request before any question opens.
      ws.checkLimits(arg);
      if (
        !(await ask(
          '이 프로젝트의 자동화 설정을 변경할까요?',
          '최근 24시간 자동 호출 한도 ' +
            arg.limit +
            '회\n비교 검증 통과 필수 ' +
            (arg.strict ? '사용' : '해제') +
            '\n기존 예약을 해제합니다. 사용한 호출은 유지합니다. 자동 호출 수는 청구액 상한이 아닙니다.',
          '변경'
        ))
      )
        return false;
      return ws.setLimits(arg);
    case 'reference':
      return require('./core/pilot.cjs').reference(
        ws,
        () =>
          isFront() &&
          ask(
            '참조 변경안을 준비할까요?',
            '실습용 고정 응답을 사용합니다. 모델 호출과 프로젝트 파일 변경은 없습니다. 기존 위임 검토는 교체됩니다.',
            '준비'
          )
      );
    case 'validate':
      return ws.validation.execute(
        arg,
        (scope) =>
          ask(
            scope.runId
              ? '원본과 변경안의 코드를 각각 실행할까요?'
              : '현재 코드를 복사해 테스트할까요?',
            'Node.js 24 · node --test --test-isolation=none -- ' +
              scope.entry +
              '\n' +
              scope.names.join('\n') +
              '\n\n' +
              scope.bytes +
              ' bytes · ' +
              scope.revision.slice(0, 12) +
              (scope.runId ? ' → ' + scope.target.slice(0, 12) : '') +
              '\n선택한 추적 파일의 별도 임시 사본에서 각 20초, 출력 1 MiB까지 실행합니다. 결과 집계와 상대 경로, 해시는 이 PC에 저장합니다.\n\n코드를 직접 실행합니다. 운영체제나 네트워크 격리를 제공하지 않습니다. 변경안을 포함해 직접 검토한 신뢰 가능한 코드에만 허용하세요.',
            '실행'
          ),
        isFront
      );
    case 'ackValidation':
      return ws.validation.acknowledge(arg);
    case 'stopValidation':
      ws.validation.cancel();
      return true;
    case 'listScope':
      return [...(await catalog(bin.git, ws.cwd)).keys()];
    case 'delegate': {
      check(
        process.platform === 'win32' && process.arch === 'x64' && info.batch,
        'Windows x64와 구조화 출력 및 제한 모드를 지원하는 Claude Code가 필요합니다.'
      );
      return ws.batch.launch(
        arg,
        (snap, limit, plan) =>
          isFront() &&
          (plan.team
            ? ask(
                'Claude Code 지휘로 Codex 협업을 시작할까요?',
                [
                  plan.unit === 'shared'
                    ? '회사 업무 · 독립 작업만 공유합니다.'
                    : '개인 프로젝트 · 일반 협업',
                  'Claude 계정 · ' + (plan.actor === 'company' ? '회사' : '개인 Gmail'),
                  ...(plan.unit === 'shared' && plan.actor === 'personal'
                    ? ['개인 Claude와 Codex에 내부 목표·제약을 보내지 않습니다.']
                    : ['Claude 목표 · ' + plan.goal, '제약 · ' + (plan.rules || '없음')]),
                  ...(plan.feedback ? ['추가 지시 · ' + plan.feedback] : []),
                  ...(plan.unit === 'shared' ? ['공개 지시 · ' + plan.brief] : []),
                  snap.files.map((f) => f.name).join('\n'),
                  snap.bytes +
                    (plan.unit === 'shared'
                      ? ' bytes · 두 서비스에 공개 지시와 선택 파일을 전송합니다. 검토자는 전체 변경 파일과 편집을 보고 Claude는 검토 결과까지 받습니다. 승인되지 않은 회사 정보가 있으면 취소하세요.'
                      : ' bytes · 선택한 파일 전체와 목표, 제약, 수정 지시를 두 서비스에 전송합니다. 각 서비스에 다른 서비스의 결과와 변경안도 전달됩니다. 조직의 반출 정책과 기밀을 확인하세요.'),
                  'Codex 구현 최대 ' + plan.builders + '세션 · 코드 검토 1세션 · 테스트 검토 1세션',
                  'Claude Code 최대 ' +
                    plan.claude +
                    '회 · CLI 예산 옵션 합계 USD ' +
                    limit +
                    ' · Codex 최대 ' +
                    plan.codex +
                    '개 임시 세션 · 구독 및 추가 크레딧 사용 가능 · 프로젝트 자동 호출 상한 공유',
                  plan.checkpoint
                    ? 'Claude 배정 후 직접 확인하기 전에는 Codex에 코드를 보내지 않습니다.'
                    : 'Claude 배정 후 자동으로 Codex에 작업을 전송합니다.',
                  '기존 변경안과 되돌리기 연결은 교체됩니다. 작업 트리에 적용할 때 별도로 승인합니다.',
                ].join('\n\n'),
                '협업 시작'
              )
            : ask(
                '선택한 코드와 목표를 Claude Code에 전송할까요?',
                'Claude 단독 · ' +
                  { company: '회사 계정', personal: '개인 Gmail', unknown: '계정 미확인' }[
                    ws.routing.actor.kind
                  ] +
                  ' · Codex 전송 없음\n승인받은 계정에만 업무 자료를 보내세요.\n\n' +
                  snap.files.map((f) => f.name).join('\n') +
                  '\n\n' +
                  snap.bytes +
                  ' bytes · 총 ' +
                  (arg.repair === true ? '최대 9' : '5') +
                  '회 호출 · CLI 예산 옵션 합계 USD ' +
                  limit +
                  '. 실제 청구 한도는 아닙니다.\n선택한 파일의 전체 내용이 전송됩니다. 기밀 정보와 조직 정책을 확인하세요. 기존 변경안이 교체되며 이전 작업의 되돌리기는 종료됩니다.',
                '위임 시작'
              ))
      );
    }
    case 'continueTeam': {
      const run = ws.batch.match(arg);
      check(run.team && run.awaiting && isFront(), '현재 프로젝트의 배정안을 확인하세요.');
      const bound = ws.batch.teams.get(run.controller.signal);
      check(bound, '현재 협업 계정을 다시 확인하세요.');
      await ws.routing.verify(bound.authority).catch((err) => {
        bound.fail(err.message);
        ws.update();
        throw err;
      });
      check(isFront() && ws.batch.run === run && run.awaiting, '배정 승인이 끝났습니다.');
      const list = run.nodes.plan.data.assignments.map(
        (a) => '구현 ' + a.slot + ' · ' + a.files.join(', ') + '\n' + a.task
      );
      if (
        !(await ask(
          '확인한 배정으로 Codex 세션을 시작할까요?',
          (run.unit === 'shared'
            ? '아래 Claude 배정문은 지휘자에게만 남습니다. 개인 Codex 공개 지시 · ' + run.brief + '\n\n'
            : '') +
            list.join('\n\n') +
            '\n\n독립 검토 세션은 전체 변경안을 봅니다. 파일과 구독 한도를 다시 확인하고 전송합니다.',
          '배정 승인'
        ))
      )
        return false;
      check(isFront() && ws.batch.run === run && run.awaiting, '배정 승인이 끝났습니다.');
      return ws.batch.engine.release(arg);
    }
    case 'halt':
      ws.batch.match(arg);
      ws.batch.engine.stop();
      return;
    case 'recheck':
      return ws.batch.refresh(arg);
    case 'recover':
      return ws.recovery.restore(
        (names) =>
          ask(
            '암호화된 적용 전 원본으로 복원할까요?',
            names.join('\n') + '\n\n현재 변경안을 되돌리고 해시 일치 확인 후 복구본을 삭제합니다.',
            '복원'
          ),
        isFront
      );
    case 'dropRecovery':
      check(!ws.batch.locked);
      if (
        !(await ask(
          '적용 전 복구본만 삭제할까요?',
          '현재 프로젝트 파일은 유지됩니다. 이 복구본으로는 더 이상 복원할 수 없습니다.',
          '삭제'
        ))
      )
        return false;
      check(!ws.batch.locked, '패치 적용 중입니다.');
      ws.recovery.remove();
      ws.update();
      return true;
    case 'merge':
      return ws.batch.integrate(
        arg.id,
        arg.reverse === true,
        (run) =>
          isFront() &&
          ask(
            arg.reverse ? '적용을 되돌릴까요?' : '검토한 변경안을 파일에 적용할까요?',
            run.diffs.map((f) => f.name).join('\n') +
              '\n\n작업 트리만 바꿉니다. 커밋과 스테이징은 수행하지 않습니다.' +
              (arg.protect === true && !arg.reverse
                ? '\n선택한 원본 전체를 이 PC에 암호화하여 보관합니다. 기존 복구본을 교체합니다.'
                : ''),
            arg.reverse ? '되돌리기' : '패치 적용'
          ),
        arg.protect === true
      );
    case 'saveRun': {
      const r = ws.batch.match(arg);
      if (
        !(await ask(
          '검토 기록을 이 PC에 암호화해 보관할까요?',
          '코드 조각과 이전 검토 의견이 포함됩니다. 이 프로젝트의 이전 보관본은 교체됩니다.',
          '저장'
        ))
      )
        return false;
      recall.save(ws.archive, safeStorage, r);
      return true;
    }
    case 'recall':
      return recall.load(ws.archive, safeStorage);
    case 'draft': {
      ws.drain();
      const proc = ws.pty;
      const before = ws.journal.data.seq;
      // Manual tablet instructions and existing review notes share the
      // same input checks. The person sees the exact line before insertion.
      const instruction = typeof arg?.instruction === 'string';
      if (instruction) check(tablet.active(owner(slot)) && Object.keys(arg).length === 1);
      const draft = text(instruction ? arg.instruction : arg, instruction ? 790 : 800)
        .replace(/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/g, ' ').trim();
      const line = (instruction ? '작업 지시 · ' : '검토 메모 · ') + draft;
      check(ws.pty && ws.phase === 'ready' && draft, '핵심 세션에서 입력 대기 상태를 확인하세요.');
      if (
        !(await ask(
          '핵심 터미널에 초안을 입력할까요?',
          line + '\n\n대화 입력란이 비어 있는지 확인하세요. Enter는 보내지 않습니다.',
          '입력'
        ))
      )
        return false;
      if (ws.provider === 'claude') {
        const authority = ws.privateGrant();
        await ws.verifyClaude(authority);
        ws.routing.assert(authority);
      }
      ws.drain();
      check(
        isFront() &&
          proc === ws.pty &&
          ws.phase === 'ready' &&
          ws.journal.data.seq === before &&
          !ws.closing,
        '세션 상태가 변했습니다. 다시 확인하세요.'
      );
      if (ws.provider === 'codex') return line;
      ws.input(line);
      return true;
    }
    case 'git': {
      const [status] = await Promise.all([
        git.status(bin.git, ws.cwd),
        ws.checkCriteria(),
        ws.validation.refresh(),
      ]);
      return status;
    }
    case 'criterionSource':
      return ws.criterionSource(arg);
    case 'criterion':
      return ws.criterion(arg, isFront);
    case 'diff':
      return git.diff(bin.git, ws.cwd, text(arg, 2048));
    case 'start':
      check(process.platform === 'win32' && process.arch === 'x64', 'Windows x64 환경이 필요합니다.');
      return ws.startChecked(arg, isFront);
    case 'stop': {
      // Stop only the session the user was asked about.
      const proc = ws.pty;
      if (
        proc &&
        (await ask(
          '핵심 세션을 종료할까요?',
          '진행 중인 작업이 중단됩니다. 파일 변경은 자동 복구되지 않습니다.',
          '종료'
        )) &&
        ws.pty === proc
      ) {
        ws.left = false;
        ws.kill();
      }
      break;
    }
    case 'arm': {
      if (arg === false) {
        ws.arm(false);
        break;
      }
      check([1, 3, 5].includes(arg));
      ws.armable();
      if (
        await ask(
          '30분 동안 최대 ' + arg + '번 편집 결과를 검토할까요?',
          cost +
            '\n편집 도구 성공과 Stop이 함께 관찰된 턴마다 한 번 호출합니다. 최대 예산 옵션 합계는 USD ' +
            arg +
            '입니다.',
          '예약'
        )
      )
        ws.arm(true, arg);
      break;
    }
    case 'review':
      check(process.platform === 'win32' && process.arch === 'x64', 'Windows x64 환경이 필요합니다.');
      ws.reviewable(text(arg?.role, 12));
      if (await ask('독립적인 읽기 전용 검토를 시작할까요?', cost, '실행'))
        return ws.review(text(arg.role, 12), text(arg.request, 1000));
      break;
    case 'cancel':
      ws.helpers.get(text(arg, 64))?.cancel();
      break;
    case 'pauseAll': {
      if (
        !(await ask(
          '모든 프로젝트의 예약을 해제할까요?',
          '오토파일럿과 자동 복귀, 편집 후 검토 예약과 AI 브리핑 예약을 모두 해제하고 진행 중인 AI 브리핑도 중단합니다. 이미 실행한 독립 조사, 위임 작업과 터미널은 계속됩니다. 발생한 비용은 취소되지 않습니다.',
          '전체 해제'
        ))
      )
        return false;
      for (const s of projects()) s.ws.left = false;
      suspend(projects());
      return true;
    }
    case 'task': {
      const { tasks, message } = work.modify(ws.journal.data, arg, randomUUID);
      const patch = message
        ? require('./core/journal.cjs').next(ws.journal.data, { kind: 'Note', message })
        : {};
      ws.journal.set({ ...patch, tasks });
      ws.director.changed('등록한 업무 변경', { recordIdle: false });
      ws.update();
      return true;
    }
    case 'reveal':
      return reader.reveal(arg);
    case 'note':
      return ws.saveNote(arg);
    case 'goal':
      ws.setGoal(text(arg, 300));
      break;
    case 'read': {
      const { seq, read } = ws.journal.data;
      const through = arg === undefined ? seq : arg?.through;
      check(
        Number.isSafeInteger(through) && through >= 0 && through <= seq,
        '확인 범위를 다시 선택하세요.'
      );
      ws.journal.set({ read: Math.max(read || 0, through) });
      visits.read(slot);
      ws.update();
      break;
    }
    case 'forget':
      check(!ws.active, '실행 중인 작업을 종료한 후 기록을 지울 수 있습니다.');
      if (
        await ask(
          '이 프로젝트의 Weave 기록을 삭제할까요?',
          '계정 연결 설정, 오토파일럿 방향과 선택 이력, 목표, 완료 기준과 근거, 검증 및 학습 기록, 진행 지점, 한도, 복구본, 할 일, 암호화한 변경안, 메모, 최근 세션 연결과 최근 목록의 경로가 사라집니다. Claude Code와 Codex 자체 기록과 코드는 유지됩니다.',
          '삭제'
        )
      ) {
        check(!ws.active, '실행 중인 작업을 종료한 후 기록을 지울 수 있습니다.');
        ws.routing.busy = true;
        try {
          await ws.routing.forget();
        } finally {
          ws.routing.busy = false;
        }
        ws.meters.claude = profileMeters.get(ws.routing);
        ws.forgetProfiles();
        slot.away = slot.unseen = undefined;
        ws.recovery.remove();
        ws.validation.reset();
        ws.coach.end();
        ws.coach.since = 1;
        recall.remove(ws.archive);
        ws.batch.engine.current = null;
        slot.emit('flow', null);
        ws.helpers.clear();
        ws.problem = '';
        ws.begun();
        ws.seen = false;
        ws.update();
        visits.sync(slot);
        await recents
          .forget(ws.cwd)
          .catch(() =>
            slot.emit('fault', '최근 목록에서 경로를 지우지 못했습니다. 최근 목록 관리를 확인하세요.')
          );
        return true;
      }
      break;
    case 'browse':
      return reader.browse(arg);
    case 'hide':
      reader.hide();
      break;
    case 'previous':
      reader.view?.webContents.navigationHistory.goBack();
      break;
    case 'refresh':
      reader.view?.webContents.reload();
      break;
    default:
      throw Error('허용되지 않은 요청입니다.');
  }
}
app.on('second-instance', (_event, argv) => {
  if (quitting) return;
  // Who works in a window of the app is not moved by another program. The session
  // it names is put in the list and told.
  const sid = asked(argv);
  if (BaseWindow.getFocusedWindow()) {
    if (guest && sid)
      void guest.put(sid).then(
        (name) => sayHere('다른 프로그램이 「' + name + '」 세션을 열라고 했습니다. 「세션」의 목록에 두었습니다.'),
        (error) => sayHere(error.message)
      );
    else if (sid) early = argv;
    return;
  }
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
  // What it asked for waits until the sessions are there.
  if (guest) guest.asked(argv);
  else if (sid) early = argv;
});
app
  .whenReady()
  .then(async () => {
    if (!primary) return;
    // Before any session starts. A locked folder stays until the next start.
    require('./core/hook-inbox.cjs')
      .sweep(app.getPath('userData'))
      .catch(() => {});
    recents = new Recents(app.getPath('userData'), safeStorage);
    // The allowlist is finite and contains only bundled, immutable assets.
    // Share in-flight reads across windows. Never cache project files or HTTPS pages.
    const resources = new Map();
    protocol.handle('weave', async (req) => {
      const u = new URL(req.url);
      if (u.host !== 'desk' || !Object.hasOwn(assets, u.pathname))
        return new Response('Missing', { status: 404 });
      const [file, type] = assets[u.pathname];
      if (!resources.has(file)) {
        resources.set(
          file,
          fs.promises.readFile(path.join(__dirname, file)).catch((err) => {
            resources.delete(file);
            throw err;
          })
        );
      }
      return new Response(await resources.get(file), {
        headers: { 'Content-Type': type + '; charset=utf-8', 'X-Content-Type-Options': 'nosniff' },
      });
    });
    // Copy buttons and Ctrl+Shift+C need sanitized clipboard writes from the bundled
    // desk page only. Remote pages use their own partitions, which deny everything.
    session.defaultSession.setPermissionRequestHandler((wc, permission, cb, details) =>
      cb(
        permission === 'clipboard-sanitized-write' &&
          details?.requestingUrl === origin &&
          details.isMainFrame !== false &&
          !!slots.get(wc) &&
          !slots.get(wc).closed
      )
    );
    session.defaultSession.setPermissionCheckHandler(() => false);
    info = {
      platform: process.platform,
      arch: process.arch,
      ...Object.fromEntries(Object.keys(bin).map((k) => [k, !!bin[k]])),
      ...(await capabilities(bin)),
    };
    const kept = path.join(app.getPath('userData'), 'window.json');
    const last = await place(kept);
    win = new BrowserWindow({
      title: 'Weave',
      backgroundColor: '#101317',
      width: last.width >= 1030 ? last.width : 1480,
      height: last.height >= 700 ? last.height : 944,
      ...stood(
        last,
        screen.getAllDisplays().map((d) => d.workArea)
      ),
      minWidth: 1030,
      minHeight: 700,
      autoHideMenuBar: true,
      webPreferences: prefs(),
    });
    win.removeMenu();
    if (last.max === true) win.maximize();
    tower = new TowerView(win, {
      changed: towerChanged,
      typed(e, k) {
        if (panel !== 'tower' || !using(win)) return e.preventDefault();
        seatKey(e, k);
        typed(e, k);
      },
      pressed,
    });
    root = front = register(win.webContents);
    win.on('resize', fitFront);
    watchWindow(win, () => (panel ? null : front));
    monitorPower();
    ipcMain.handle('weave', async (e, key, arg) => {
      try {
        const slot = local(e);
        check(slot);
        // The main window's own header stays live over either page.
        if (key === 'seat') return { ok: true, value: await seating(slot, arg) };
        if (key === 'tower') return { ok: true, value: await useTower(slot, arg) };
        return { ok: true, value: await handle(slot, key, arg) };
      } catch (err) {
        return {
          ok: false,
          error:
            key === 'diff'
              ? '변경 내용을 읽을 수 없습니다. 1MB 제한과 저장소 상태를 확인하세요.'
              : String(err.message).slice(0, 350),
        };
      }
    });
    ipcMain.on('direct', (e, key, arg) => {
      const slot = local(e);
      if (!slot || slot.recovering || (slot !== front && slot !== companion)) return;
      if (key === 'input' &&
          (!foreground(slot) || !visible(owner(slot)) || (broken && Date.now() - broken < 1000))) return;
      const { ws, reader } = slot;
      try {
        if (key === 'input') ws?.input(arg);
        if (key === 'size') ws?.resize(arg);
        if (key === 'bounds') reader.resize(arg);
      } catch {
        slot.emit('fault', '터미널 또는 브라우저 연결을 확인하세요.');
      }
    });
    win.on('close', (e) => {
      if (quitting) return;
      // An approval answers only the close attempt that follows it.
      const approved = closeApproved;
      closeApproved = new Set();
      if (opening && projects().length) {
        e.preventDefault();
        say('세션 준비가 끝난 뒤 닫으세요.');
        return;
      }
      if (saving) {
        e.preventDefault();
        say('계정 설정 저장이 끝난 뒤 닫으세요.');
        return;
      }
      if (projects().some((s) => s.ws.batch.locked)) {
        e.preventDefault();
        say('패치 적용 중입니다.');
        return;
      }
      // The answer arrives after this handler returns. Close again only for the
      // projects the user saw; one that became busy meanwhile needs a new answer.
      const busy = projects().filter((s) => s.ws.active);
      const connected = tower.info().connected;
      if (busy.some((s) => !approved.has(s)) || (connected && !approved.has(tower))) {
        e.preventDefault();
        if (closeAsked) return;
        closeAsked = true;
        void confirm(
          busy.length ? '실행 중인 작업을 모두 종료할까요?' : '관제탑 연결을 끊고 Weave를 종료할까요?',
          [
            busy.length && busy.map((s) => s.ws.cwd).join('\n') + '\n\n핵심 세션과 보조 작업이 중단됩니다.',
            connected && towerDraft,
          ].filter(Boolean).join('\n\n'),
          '종료'
        ).then(
          (yes) => {
            closeAsked = false;
            if (!yes || win.isDestroyed()) return;
            closeApproved = new Set(busy);
            if (connected) closeApproved.add(tower);
            win.close();
          },
          () => {
            closeAsked = false;
          }
        );
        return;
      }
      quitting = true;
      keep(kept, tablet.position(win));
      tower.close();
      guest?.end();
      attentionCue.dispose();
      clearTimeout(rosterTimer);
      if (companion) {
        const side = companion.window;
        dock(companion, false);
        if (!side.isDestroyed()) side.destroy();
      }
      for (const s of slots.values()) {
        s.closed = true;
        s.channel.close();
        if (s.ws) assistant.release(s.ws);
        s.ws?.dispose();
        s.reader.close();
        if (s.view && !s.wc.isDestroyed()) s.wc.close();
      }
      slots.clear();
    });
    await win.loadURL(origin);
    // After the first page, so that the app opens as fast as without it. If the
    // sessions cannot start, the projects still work and the reason is said.
    if (part && !quitting)
      try {
        guest = part.begin({
          win,
          dir: path.join(app.getPath('userData'), 'desk'),
          argv: early || process.argv,
          shown: () => panel === 'sessions' && !blocked.size,
          // Another program calls. The window may not have the focus yet.
          bring: (ready) =>
            come(ready, front, () => true).catch((error) => say(error.message)),
          tell: () => told(),
          ours: (row) => !!holder(row),
          work: toWork,
          project(id) {
            const s = projects().find((p) => p.id === id);
            check(s, '닫힌 프로젝트입니다.');
            activate(s);
          },
          // From the sessions. A project is met here, a session by its own page.
          async meet(row) {
            if (row?.project) await meet(row, front);
          },
          async next() {
            const row = next(front);
            if (row?.project) await meet(row, front);
            return row || null;
          },
        });
        guest.view.webContents.on('before-input-event', (e, k) => {
          if (panel !== 'sessions') return e.preventDefault();
          seatKey(e, k);
          typed(e, k);
        });
        guest.view.webContents.on('before-mouse-event', pressed);
        wear();
        guest.wear(worn);
        told();
      } catch (error) {
        send(front, 'fault', '이 PC의 세션을 읽지 못합니다. ' + error.message);
      }
  })
  .catch((error) => {
    // A confirmed close cancels the initial navigation. A modal error here would block exit.
    if (quitting) return;
    dialog.showErrorBox('Weave', error.message);
    app.quit();
  });
app.on('window-all-closed', () => app.quit());

// The window opens where it was left, as far as a screen still shows it there.
async function place(file) {
  try {
    return JSON.parse(await fs.promises.readFile(file, 'utf8')) || {};
  } catch {
    return {};
  }
}
function keep(file, value) {
  try {
    fs.writeFileSync(file + '.tmp', JSON.stringify(value));
    replaceSync(file + '.tmp', file);
  } catch {
    // A place that could not be kept must not stop the window from closing.
  }
}
module.exports = {
  seat(what) {
    part = what;
  },
};
