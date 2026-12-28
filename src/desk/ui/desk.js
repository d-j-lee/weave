'use strict';
(function () {
  const W = Words;
  const api = window.desk;
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== '') n.textContent = text;
    return n;
  };
  const saved = (key, fallback) => {
    try {
      return JSON.parse(localStorage.getItem(key)) ?? fallback;
    } catch {
      return fallback;
    }
  };
  const save = (key, value) => localStorage.setItem(key, JSON.stringify(value));

  const home = document.title;
  let tabs = [];
  let front = '';
  let shownSid = null;
  let face = 'flow'; // flow | screen
  const faces = new Map(); // tab key -> face
  const asked = new Map(); // tab key -> the prompt its terminal was brought up for
  const outline = new Map(); // sid -> items
  const drafts = saved('drafts', {});
  const draftSids = saved('draftSids', {});
  let kinds = new Set(saved('kinds', ['me', 'ask', 'report', 'compact']));
  const now = () => tabs.find((t) => t.key === front);
  // Words can go there: held here, or open in a terminal of its own.
  const able = (t) => t.hands === 'on' || t.hands === 'reach';
  const faced = (t) => able(t) || t.hands === 'left' || t.hands === 'trust';

  // --- a short word to the person -------------------------------------------
  let noticeTimer;
  function tell(text, bad) {
    const n = $('notice');
    n.textContent = text;
    n.className = bad ? 'bad' : '';
    n.hidden = !text;
    clearTimeout(noticeTimer);
    if (text) noticeTimer = setTimeout(() => (n.hidden = true), bad ? 12000 : 4000);
  }
  const safe = (fn) => async (...args) => {
    try {
      return await fn(...args);
    } catch (error) {
      tell(error.message, true);
    }
  };

  // --- views -----------------------------------------------------------------
  // One lane per open session, so moving between them keeps the place, the
  // opened details and the selection of each.
  const lanes = new Map();
  let lane = null;
  function laneOf(sid) {
    if (!lanes.has(sid)) {
      const view = new LaneView({
        onOlder: (end) => api.older(sid, end),
        onEnd: (end, fresh) => {
          if (view !== lane || past) return;
          $('toEnd').hidden = end;
          $('toEnd').textContent = fresh ? '새 글 ' + fresh + ' ↓' : '맨 아래로 ↓';
        },
      });
      view.form(short);
      lanes.set(sid, view);
      $('lanes').append(view.node);
    }
    return lanes.get(sid);
  }
  // Only what matters: a choice of the person, kept until they take it back.
  let short = saved('short', false) === true;
  function focusOn(on) {
    if (on) panel(false);
    short = on;
    save('short', on);
    $('focus').setAttribute('aria-pressed', String(on));
    const change = () => {
      document.body.classList.toggle('short', on);
      slim();
    };
    // The one on screen first: the page changes under it.
    const seen = past || lane;
    seen ? seen.form(on, change) : change();
    for (const view of [lane, ...lanes.values()]) if (view && view !== seen) view.form(on);
    if (!now()) return;
    drawNow();
    drawQueue();
    if (face === 'screen') terms.fit();
  }
  $('focus').onclick = () => focusOn(!short);
  // The rail folds to marks in the short form and in a narrow window.
  const slim = () => document.body.classList.toggle('slim', short || (innerWidth < 860 && !document.body.classList.contains('tablet')));
  addEventListener('resize', () => {
    slim();
    drawQueue();
  });
  document.body.classList.toggle('short', short);
  slim();
  $('focus').setAttribute('aria-pressed', String(short));
  // In a narrow window what is kept beside the work opens over it, and closes with Esc.
  const panel = (on) => {
    if (document.body.classList.contains('panel') === on) return;
    cancelPress();
    document.body.classList.toggle('panel', on);
    $('more').setAttribute('aria-pressed', String(on));
    exposeCard();
  };
  matchMedia('(max-width: 1080px)').addEventListener('change', () => panel(false));
  $('more').onclick = () => panel(!document.body.classList.contains('panel'));
  // The cover hides its opener. Leave a way back without a physical Esc key.
  const closeSide = button('닫기', '곁에 둘 것 닫기', () => {
    panel(false);
    $('more').focus();
  });
  closeSide.id = 'closeSide';
  $('side').prepend(closeSide);
  addEventListener('keydown', (e) => e.key === 'Escape' && !e.isComposing && e.keyCode !== 229 && panel(false));
  $('toEnd').onclick = () => (past ? present() : lane.toEnd());
  // An earlier moment opens over the live conversation, which keeps its place.
  let past = null;
  async function visit(i) {
    if (!past && lane.goto(i.off, i.at)) return;
    if (past?.goto(i.off, i.at)) return mark(i);
    const sid = shownSid;
    const view = past || new LaneView({ onOlder: (end) => api.older(sid, end), onNewer: (start) => api.from(sid, start), onEnd: () => {} });
    view.form(short);
    if (!past) {
      past = view;
      $('lanes').append(view.node);
      lane.show(false);
      view.show(true);
    }
    mark(i);
    if (!(await view.open(i.off, i.at)) && past === view) tell('그 자리를 찾지 못했습니다.', true);
  }
  function mark(i) {
    $('pastBar').hidden = false;
    $('pastBar').replaceChildren(el('span', '', '지난 대화를 보는 중 · ' + W.day(i.at) + ' ' + W.clock(i.at)), button('지금으로 돌아가기', 'Esc', present));
    $('toEnd').hidden = true;
  }
  function present() {
    if (!past) return;
    past.node.remove();
    past = null;
    $('pastBar').hidden = true;
    lane?.show(true);
  }
  const terms = new Terms($('screens'), {
    type: api.type,
    size: api.size,
    copy: safe(async (text) => {
      if (!text) return;
      await api.copy(text);
      tell('복사했습니다.');
    }),
  });
  function turn(to, focus = true) {
    const tab = now();
    if (to === 'screen' && !(tab && faced(tab) && (tab.hands === 'reach' || terms.has(tab.key)))) to = 'flow';
    if (face !== to) cancelPress();
    const reveal = to === 'screen' && face !== to;
    face = to;
    if (tab) faces.set(tab.key, face);
    $('views').dataset.face = face;
    $('screens').setAttribute('aria-hidden', String(face !== 'screen'));
    $('flow').inert = face === 'screen';
    $('screens').inert = face !== 'screen';
    // A hidden mirror could not be measured while the window changed size.
    if (reveal && tab.hands === 'reach') terms.fit();
    exposeCard();
    mirror();
    if (focus) face === 'screen' ? terms.focus() : (terms.blur(), $('words').focus());
    hand();
  }

  // A terminal elsewhere is only read while it is looked at.
  let mirrored = '';
  function mirror() {
    const t = now();
    const want = t && face === 'screen' && t.hands === 'reach' && !document.hidden && !overall ? t.key : '';
    if (want === mirrored) return;
    if (mirrored && tabs.some((x) => x.key === mirrored)) void api.mirror(mirrored, false).catch(() => {});
    mirrored = want;
    if (want) void safe(api.mirror)(want, true);
  }
  document.addEventListener('visibilitychange', mirror);

  // --- questions and permissions ---------------------------------------------
  let asks = {};
  const card = new Card($('card'), {
    act: async (ask, reply) => {
      const t = now();
      try {
        const r = await api.reply(t.key, ask.id, reply);
        // Words that did not get through must not be lost with the card.
        const lost = r.spent && !r.done && (reply.reason || reply.choices?.map((c) => c.own).filter(Boolean).join(' '));
        if (lost && front === t.key && now()?.sid === t.sid && !words.value.trim()) {
          words.value = lost;
          words.dispatchEvent(new Event('input'));
        } else if (lost && t.sid) {
          // The box holds other words. These are kept beside it.
          later = Later.put(later, t.sid, lost, Date.now());
          save('later', later);
          drawKept();
        }
        if (r.stopped && front === t.key) turn('screen', false);
        // The card can be gone a moment later, and its last word with it.
        if (ask.seen && !r.done) tell(r.reason, true);
        return r;
      } catch (error) {
        if (ask.seen) tell(error.message, true);
        return { reason: error.message };
      }
    },
    terminal: () => turn('screen'),
  });
  function exposeCard() {
    card.expose(!document.hidden && !overall && face === 'flow' && !digging && !$('picker').open && !document.body.classList.contains('panel'));
  }
  // When a touch keyboard opens, the answer can stay focused behind the
  // footer. Move only the scroll positions, never the input or its selection.
  const answerSize = new ResizeObserver(() => {
    const input = document.activeElement;
    if (!card.visible || !input?.matches('#card .own')) return;
    $('card').scrollIntoView({ block: 'nearest' });
    // The keyboard and a status line together can leave less than one
    // card. Bring the actions along, giving the focused field priority.
    $('card').querySelector('.cardFoot')?.scrollIntoView({ block: 'nearest' });
    input.scrollIntoView({ block: 'nearest' });
  });
  answerSize.observe($('stage'));
  answerSize.observe($('flow'));
  answerSize.observe($('card'));
  document.addEventListener('visibilitychange', exposeCard);
  $('picker').addEventListener('close', exposeCard);
  const open = (t) => (t.hands === 'on' && t.now?.state === 'wait' ? asks[t.sid] || [] : []);
  // In a terminal of its own the desk has read the window already. Only a
  // question it saw all of gets a card.
  const facing = (t) => (t.hands === 'reach' && t.now?.state === 'wait' && (asks[t.sid] || []).find((a) => a.seen && a.page)) || null;
  // Several prompts can stand in line, and a copy can outlive its prompt. The
  // card is the one the terminal has open right now, or none.
  let seeking = false;
  let misses = 0;
  async function drawCard() {
    const t = now();
    // An answer on its way ends with a word about it, whatever changes meanwhile.
    if (seeking || card.busy) return;
    if (t?.hands === 'reach') {
      const had = card.id;
      const was = card.sheet;
      const next = facing(t);
      card.show(next);
      card.sheet = next?.sheet || '';
      if (card.id !== had) {
        // What was ticked on the card is gone with it.
        if (had && was && was === card.sheet) tell('그 터미널에서 고른 것이 바뀌어 카드를 다시 맞췄습니다.');
        if (had) asked.delete(t.key);
        prompt(t);
        hand();
      }
      return;
    }
    if (!t || !open(t).length) return card.show(null);
    seeking = true;
    try {
      const lines = await terms.read(t.key);
      if (now()?.key !== t.key || card.busy) return;
      const had = card.id;
      const ask = Prompt.pick(open(now()), lines, now().now.since);
      // One look can catch the screen half drawn. The person may be writing.
      misses = ask || !card.id ? 0 : misses + 1;
      if (ask || misses > 2) card.show(ask, ask ? Prompt.notes(Prompt.read(lines)) : '');
      if (had && !card.id) asked.delete(now().key);
      if (card.id !== had) {
        prompt(now());
        hand();
      }
    } finally {
      seeking = false;
    }
  }
  setInterval(() => now() && (card.id || open(now()).length) && drawCard(), 200);

  // Without a card only the terminal can show what is asked. Bring it up, but
  // leave the keyboard where it is: a key meant for a sentence must not pick an
  // answer.
  function prompt(t) {
    const open = able(t) && t.now?.state === 'wait' ? t.now.waiting + t.now.since : '';
    const had = asked.get(t.key);
    // A card needs a moment to arrive.
    if (open && card.id) {
      asked.set(t.key, open);
      // Someone who already works in the terminal stays there.
      if (asked.delete(t.key + ' back') && face === 'screen' && !document.activeElement?.closest?.('.screen')) turn('flow', false);
      return;
    }
    if (open && had !== open && Date.now() - t.now.since < 1200) {
      setTimeout(() => now()?.key === t.key && prompt(now()), 1250);
      return;
    }
    if (open && had !== open) {
      asked.set(t.key, open);
      if (!words.value.trim() && face === 'flow') {
        turn('screen', false);
        asked.set(t.key + ' back', true);
      }
    } else if (!open && had) {
      asked.delete(t.key);
      if (asked.delete(t.key + ' back') && face === 'screen') turn('flow', !!document.activeElement?.closest?.('.screen'));
    }
  }

  // --- tabs ------------------------------------------------------------------
  let sighted = '';
  function drawTabs() {
    const nodes = tabs.map((t, i) => {
      const s = W.state(t.now, t.unseen);
      const n = el('div', 'tab tone-' + s.tone + (t.key === front ? ' front' : ''));
      n.setAttribute('role', 'tab');
      n.setAttribute('aria-selected', String(t.key === front));
      n.draggable = true;
      n.title = [t.name, s.long, t.doing?.text, t.cwd].filter(Boolean).join('\n');
      const top = el('span', 'top');
      if (i < 9) top.append(el('span', 'num', String(i + 1)));
      top.append(el('span', 'glyph', s.mark), el('span', 'name', t.name));
      const x = el('button', 'x', '×');
      x.type = 'button';
      x.title = '탭 닫기. 세션은 계속 돕니다';
      x.onclick = safe((e) => {
        e.stopPropagation();
        return api.close(t.key);
      });
      top.append(x);
      const low = el('span', 'low');
      if (s.tone !== 'rest' && s.tone !== 'off') low.append(el('span', 'st', s.short));
      low.append(gauge(t));
      n.append(top, low);
      n.onclick = safe(() => {
        if (overall) look(false);
        return api.select(t.key);
      });
      n.onauxclick = safe((e) => e.button === 1 && api.close(t.key));
      n.ondragstart = (e) => e.dataTransfer.setData('text/weave-tab', t.key);
      n.ondragover = (e) => e.dataTransfer.types.includes('text/weave-tab') && e.preventDefault();
      n.ondrop = safe((e) => api.move(e.dataTransfer.getData('text/weave-tab'), i));
      return n;
    });
    $('tabs').replaceChildren(...nodes);
    // Another session in front is in sight, also in a low window.
    if (front !== sighted) nodes.find((n) => n.classList.contains('front'))?.scrollIntoView({ block: 'nearest' });
    sighted = front;
  }
  // --- the projects of the workspace ---------------------------------------------
  // The rail is the same on both screens. A project is drawn in full there.
  function drawWorks({ projects }) {
    $('works').hidden = $('tabsName').hidden = !projects.length;
    Rail.draw(
      $('workRows'),
      projects.map((p) => ({ ...p, note: p.state, title: p.name + '\n' + p.state + '\n작업실에서 엽니다' })),
      safe((id) => api.project(id))
    );
  }
  // How full the conversation is. 100만 is the largest window in use today.
  // --- what waits for me elsewhere ---------------------------------------------
  // The same list as in the workspace, in the same order. Only here a session
  // says what it asks.
  let queue = [];
  let others = []; // what waits in the projects
  const goto = safe((row) => {
    if (row.project) return api.meet(row);
    if (overall) look(false);
    return row.key ? api.select(row.key) : api.open(row.session);
  });
  function drawQueue() {
    const own = queue.map((q) => ({ id: 's:' + q.sid, session: q.sid, key: q.key, kind: W.kind(q), name: q.name, since: q.since, elsewhere: q.elsewhere, ...W.waits(q) }));
    const title = (row) => (row.project ? '작업실에서 엽니다' : row.elsewhere ? '다른 터미널에 열려 있어, 답은 그 창에서 합니다' : '');
    Rail.waits($('queue'), Rail.order([...others, ...own]), goto, { brief: document.body.classList.contains('slim'), title });
  }
  setInterval(() => !document.hidden && !$('queue').hidden && drawQueue(), 30000);

  function gauge(t) {
    const n = el('span', 'gauge');
    if (!t.context) return n;
    const bar = el('i');
    const most = 1000000;
    bar.style.setProperty('--w', Math.min(100, (t.context / most) * 100) + '%');
    n.append(bar, el('span', 'dim', W.tokens(t.context)));
    n.title = '지금 대화의 크기 ' + t.context.toLocaleString() + ' 토큰';
    return n;
  }

  // --- the board of this session -----------------------------------------------
  const eyes = new Map(); // sid -> what the desk last said about it
  const board = new Board($('board'), {
    act: safe((what, value, sid) => {
      const t = tabs.find((x) => x.sid === sid);
      return t && api.eye(t.key, what, value);
    }),
    // Into the box, never on its way. The person reads, changes and sends it.
    say: (text) => {
      const had = words.value.trimEnd();
      fill(had ? had + '\n' + text : text);
      words.focus();
      tell('입력 칸에 넣었습니다. 읽고 고쳐서 보내세요.');
    },
    visit: safe(async (ref) => {
      turn('flow', false);
      await visit(ref);
    }),
  });
  // The board and the steps each get the whole height, one at a time.
  const picked = new Map(); // sid -> the one the person chose
  function leaves(m) {
    const t = now();
    const boards = t.sid && (t.asked || m.on || m.board);
    const at = boards ? picked.get(t.sid) || (m.on ? 'board' : 'steps') : 'steps';
    const count = $('leaves').dataset.count || '';
    const leaf = (key, text, extra) => {
      const b = el('button', 'leafTab', text);
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(at === key));
      if (extra) b.append(' ', el('span', 'dim', extra));
      b.onclick = () => {
        picked.set(t.sid, key);
        drawSide();
        void safe(changes)();
      };
      return b;
    };
    // A board that is off speaks of its own time, not of now.
    const choose = m.board?.best.filter((x) => x.k === 'choose').length;
    const got = changed.get(t.sid);
    const tabs = [leaf('steps', '흐름', count), leaf('files', '고친 파일', got?.done ? String(got.total) : '')];
    if (boards) tabs.unshift(leaf('board', '현황판', m.on ? (choose ? '고를 것 ' + choose : '') : m.board ? W.when(m.at) + ' 판' : '꺼짐'));
    $('leaves').replaceChildren(...tabs);
    $('board').hidden = at !== 'board';
    $('files').hidden = at !== 'files';
    if (at === 'files') files.show(t.sid, got);
    const shut = $('steps').hidden;
    $('steps').hidden = at !== 'steps';
    if (shut && at === 'steps' && stepsEnd) $('stepList').scrollTop = $('stepList').scrollHeight;
  }
  // --- a closer look ---------------------------------------------------------
  const changed = new Map(); // sid -> { done, files, total }
  const files = new Files($('files'), { open: safe((name, page) => dig({ file: name, page, read: page })) });
  const deep = new Deep($('deep'), {
    close: () => dig(null),
    visit: safe(async (ref) => {
      dig(null);
      await visit(ref);
    }),
    reveal: safe((name) => api.reveal(name)),
    copy: safe(async (text) => {
      await api.copy(text);
      tell('복사했습니다.');
    }),
  });
  let digging = null; // { sid, file } or { sid, agent, size }
  // When each document was last read here, by its path.
  let readAt = saved('readAt', {});
  async function dig(what) {
    cancelPress();
    digging = what && { sid: now()?.sid, size: -1, ...what };
    $('deep').hidden = !digging;
    exposeCard();
    hand();
    files.mark(digging?.file || '');
    deep.clear();
    if (!digging) return (past || lane)?.show(true);
    turn('flow', false);
    await peek();
  }
  // An agent at work is read again while someone watches it.
  async function peek() {
    const d = digging;
    if (!d || d.busy) return;
    d.busy = true;
    try {
      if (d.file && d.read) {
        // Read again while it is open: a session often goes on writing it.
        // Nothing new, or nothing to be had right now: what is on the page stays.
        const got = await api.read(d.sid, d.file, d.mark || '').catch(() => ({ busy: true }));
        const state = got ? got.mark || Object.keys(got).join() : 'none';
        if (digging !== d || got?.same || state === d.state || ((!got || got.busy || got.wait) && d.mark)) return;
        d.state = state;
        d.mark = got?.mark || '';
        deep.doc(d.file, got, () => dig({ file: d.file, page: true, read: false }));
        if (got?.text !== undefined) {
          readAt[d.file.toLowerCase()] = Date.now();
          save('readAt', (readAt = Object.fromEntries(Object.entries(readAt).sort((a, b) => b[1] - a[1]).slice(0, 300))));
          drawBrief();
        }
      } else if (d.file) {
        const got = await api.changes(d.sid, d.file);
        if (digging !== d || d.n === got.edits.length) return;
        d.n = got.edits.length;
        deep.file(d.file, got, d.page && (() => dig({ file: d.file, page: true, read: true })));
      } else {
        const got = await api.agent(d.sid, d.agent, d.size);
        if (digging !== d) return;
        if (!got) {
          tell('이 에이전트의 기록이 아직 없습니다.');
          return dig(null);
        }
        if (!got.items) return;
        d.size = got.size;
        const side = now()?.now?.side?.some((s) => s.id === d.agent || s.call === d.agent);
        deep.agent(got, side ? '일하는 중' : '');
      }
    } finally {
      d.busy = false;
    }
  }
  setInterval(() => !document.hidden && !overall && digging && safe(peek)(), 1500);
  $('flow').addEventListener('click', (e) => {
    const b = e.target.closest?.('[data-agent]');
    if (!b) return;
    e.preventDefault();
    safe(dig)({ agent: b.dataset.agent });
  });
  // The first look at a long record comes in slices.
  let asking = false;
  async function changes() {
    const t = now();
    // Also while the list is not open: a document just written is offered beside the work.
    if (asking || !t?.sid || document.hidden || overall) return;
    asking = true;
    try {
      let got;
      do {
        got = await api.changes(t.sid);
        changed.set(t.sid, got);
        if (now()?.sid === t.sid) {
          leaves(eyes.get(t.sid) || { on: false, board: null });
          drawBrief();
        }
      } while (!got.done && now()?.sid === t.sid);
    } finally {
      asking = false;
    }
  }
  setInterval(safe(changes), 2500);

  function drawBoard() {
    const t = now();
    const m = eyes.get(t.sid) || { on: false, model: 'opus', wish: '', board: null, at: 0, cost: { usd: 0, n: 0 } };
    // Before the first word there is nothing to write a board about.
    board.show(t.sid, t.sid && (t.asked || m.on || m.board) ? m : null);
    return m;
  }

  // --- the left side ---------------------------------------------------------
  // Where this session stands, from its record alone: my last words, what came
  // of them, what it asks. The same three as a row of the overview.
  function drawBrief() {
    const t = now();
    const box = $('brief');
    if (!t) return void (box.hidden = true);
    const ask = asks[t.sid]?.at(-1);
    const out = [];
    if (t.said) {
      const mine = el('div', 'mineLine');
      mine.append(el('time', '', W.when(t.said.at)), t.said.text);
      out.push(mine);
    }
    const text = window.over.came(t, ask && (ask.kind === 'question' ? ask.questions?.[0]?.question : [ask.tool, ask.target].filter(Boolean).join(' ')));
    if (t.now?.state === 'wait') {
      const next = el('div', 'next', text || W.state(t.now, t.unseen).long);
      const choices = window.over.picks(ask);
      if (choices) next.append(el('span', 'dim', choices));
      out.push(next);
    } else if (text) out.push(el('div', 'came', text));
    if (t.hint) out.push(el('div', 'next', t.hint));
    // Its documents since those words are one step away, and read here. First
    // the ones it put before me, then the ones it only wrote: each kind in the
    // order it came, so that one written on again does not jump. A scratch file
    // counts only when it was put before me.
    const since = t.said?.at || 0;
    const docs = (changed.get(t.sid)?.files || []).filter((f) => f.page && (f.shown >= since || (f.at >= since && !Files.temp(f))));
    const put = docs.filter((f) => f.shown >= since).sort((a, b) => a.shown - b.shown).slice(-4);
    const rest = put.length < 4 ? docs.filter((f) => !(f.shown >= since)).sort((a, b) => a.first - b.first).slice(put.length - 4) : [];
    const label = W.names([...put, ...rest].map((f) => f.file));
    const group = (title, list, from) => {
      if (!list.length) return;
      const row = el('div', 'pages');
      row.append(el('span', 'dim', title));
      list.forEach((f, i) => {
        // Read here, and not written on since.
        const read = readAt[f.file.toLowerCase()] >= f.at;
        const b = el('button', 'btn tiny' + (read ? ' read' : ''), label[from + i]);
        b.type = 'button';
        b.title = f.file + '\n' + (f.shown ? W.when(f.shown) + ' 에 세션이 띄움 · ' : '') + W.when(f.at) + ' 에 고침' + (read ? ' · 여기서 읽음' : '') + '\n누르면 여기서 읽습니다';
        b.onclick = safe(() => dig({ file: f.file, page: true, read: true }));
        row.append(b);
      });
      out.push(row);
    };
    group('띄운 문서', put, 0);
    group('쓴 문서', rest, put.length);
    box.hidden = !out.length;
    // Drawn again only when it says something else: a button must not move under a hand.
    const says = [t.sid, ...out.map((n) => n.className + '\u0001' + n.textContent + [...n.querySelectorAll('button')].map((b) => b.title).join())].join('\u0002');
    if (says === box.dataset.says) return;
    box.dataset.says = says;
    box.replaceChildren(...out);
  }
  function drawSide() {
    const t = now();
    drawBrief();
    const s = W.state(t.now, t.unseen);
    const who = $('who');
    const name = el('h1', '', t.name);
    name.title = '두 번 눌러 이 화면에서 부를 이름을 바꿉니다';
    name.ondblclick = () => rename(t, name);
    const st = el('div', 'st tone-' + s.tone);
    st.append(el('span', 'glyph', s.mark), el('span', '', s.long));
    const place = el('div', 'dim place', t.moved || t.cwd);
    place.title = t.cwd;
    const facts = el('div', 'dim facts', [t.model && W.model(t.model), t.effort, W.MODES[t.mode] || t.mode, t.asked && '마지막 지시 ' + W.when(t.asked)].filter(Boolean).join(' · '));
    const acts = el('div', 'acts');
    if (t.hands === 'on') {
      acts.append(button('연결 놓기', '이 창의 연결만 놓습니다. 세션은 계속 돌고 다른 터미널에서도 붙을 수 있습니다', () => api.detach(t.key)));
      acts.append(button('세션 끝내기', '하던 일을 멈추고 세션을 닫습니다', () => api.stop(t.key)));
    }
    if (t.hands !== 'work' && t.cwd) {
      const way = button('작업실에서 열기', '이 폴더를 작업실의 프로젝트로 엽니다. 세션은 그대로 돕니다', () => api.work(t.key));
      Rail.way(way);
      acts.append(way);
    }
    who.replaceChildren(name, st, place, facts, acts);
    if (t.unread || Object.keys(t.unknown).length) {
      const odd = el('div', 'dim', '읽지 못한 기록 ' + (t.unread + Object.values(t.unknown).reduce((a, b) => a + b, 0)) + '줄');
      odd.title = Object.entries(t.unknown).map(([k, n]) => k + ' ' + n).join('\n') || '꼴을 알 수 없는 줄';
      who.append(odd);
    }
    const box = $('away');
    const m = drawBoard();
    // A summary older than the last request or the last answer describes the
    // past, and a newer board says it too, and more.
    box.hidden = !t.away || t.asked > t.away.at || t.told?.at > t.away.at || !!(m.board && m.at > t.away.at);
    if (!box.hidden) box.replaceChildren(el('h2', '', '어디까지 했나 ' + W.when(t.away.at)), el('p', '', t.away.text));
    steps();
    leaves(m);
  }
  function button(text, title, act) {
    const b = el('button', 'btn', text);
    b.type = 'button';
    b.title = title;
    b.onclick = safe(act);
    return b;
  }
  function rename(t, node) {
    const input = el('input');
    input.value = t.name;
    input.maxLength = 80;
    node.replaceWith(input);
    input.focus();
    input.select();
    let done = false;
    const end = (keep) => {
      if (done) return;
      done = true;
      if (keep) safe(() => api.rename(t.key, input.value === t.name ? '' : input.value))();
      drawSide();
    };
    input.onkeydown = (e) => {
      if (e.isComposing) return;
      if (e.key === 'Enter') end(true);
      if (e.key === 'Escape') end(false);
    };
    input.onblur = () => end(true);
  }

  const KINDS = { me: '내 말', ask: '정한 것', report: '보고', compact: '압축', away: '요약' };
  function drawKinds() {
    $('stepKinds').replaceChildren(
      ...Object.entries(KINDS).map(([k, text]) => {
        const label = el('label');
        const box = el('input');
        box.type = 'checkbox';
        box.checked = kinds.has(k);
        box.onchange = () => {
          box.checked ? kinds.add(k) : kinds.delete(k);
          save('kinds', [...kinds]);
          stepsKey = '';
          steps();
        };
        label.append(box, text);
        return label;
      })
    );
  }
  let stepsKey = '';
  let stepsEnd = true;
  function steps() {
    const t = now();
    const all = outline.get(t.sid) || { items: [], done: false };
    const list = all.items.filter((i) => kinds.has(i.kind) && (i.text || i.kind === 'compact') && i.via !== 'command');
    const key = t.sid + all.items.length + all.done + [...kinds];
    if (key === stepsKey) return;
    stepsKey = key;
    // A session without a word yet has nothing to read.
    $('leaves').dataset.count = all.done ? String(list.length) : t.asked || all.items.length ? '읽는 중…' : '';
    const node = $('stepList');
    // Out of sight it has no height to measure. It opens at the newest.
    const atEnd = !node.clientHeight || node.scrollHeight - node.scrollTop - node.clientHeight < 30;
    let day = 0;
    const out = [];
    for (const i of list.slice(-1500)) {
      if (!day || !W.sameDay(day, i.at)) out.push(el('li', 'day', W.day(i.at)));
      day = i.at;
      const li = el('li', i.kind);
      const b = el('button');
      b.type = 'button';
      b.title = (i.about ? i.about + '\n→ ' : '') + i.text;
      b.append(el('time', '', W.clock(i.at)), el('span', '', i.kind === 'compact' ? '압축' : i.text));
      b.onclick = safe(async () => {
        turn('flow', false);
        await visit(i);
      });
      li.append(b);
      out.push(li);
    }
    node.replaceChildren(...out);
    stepsEnd = atEnd || node.dataset.sid !== t.sid;
    if (atEnd || node.dataset.sid !== t.sid) node.scrollTop = node.scrollHeight;
    node.dataset.sid = t.sid;
  }

  // --- back after a while -----------------------------------------------------
  // When each session was last in front of the person. Glancing over it counts:
  // on a second screen it is read without a click.
  let seenAt = saved('seenAt', {});
  let touched = 0;
  let back = null; // { sid, seen, at } of the absence that just ended
  let near = false;
  const here = () => !document.hidden && !overall && (document.hasFocus() || Date.now() - touched < 5000);
  function arrive() {
    const t = now();
    if (!t?.sid) {
      back = null;
      return drawBack();
    }
    const seen = seenAt[t.sid];
    if (seen && Date.now() - seen > Since.gap) back = { sid: t.sid, seen, at: Date.now() };
    else if (back?.sid !== t.sid) back = null;
    drawBack();
  }
  function drawBack() {
    const bar = $('backBar');
    const t = now();
    const s = back && t && lane && back.sid === t.sid ? Since.since({ steps: outline.get(t.sid)?.items || [], items: [...lane.items.values()], from: lane.start, seen: back.seen, now: back.at }) : null;
    bar.hidden = !s;
    lane?.mark(s ? s.seen : 0);
    if (!s) return;
    const parts = [
      s.asks && '답을 기다리는 질문 ' + s.asks,
      s.reports.length && '보고 ' + s.reports.length,
      s.files.length && '고친 파일 ' + s.files.length + (s.part ? '개 이상' : ''),
      s.agents && '에이전트 ' + s.agents + ' 마침',
      s.failed && '실패한 도구 ' + s.failed,
    ].filter(Boolean);
    const what = el('span', 'what', (parts.join(' · ') || '새 글이 있습니다') + (s.reports.length ? ' · 「' + s.reports.at(-1) + '」' : ''));
    what.title = [...s.reports, s.files.length ? '고친 파일: ' + s.files.join(', ') : ''].filter(Boolean).join('\n');
    const close = button('×', '이 줄을 접습니다', () => ((back = null), drawBack()));
    close.classList.add('tiny');
    const go = button('처음부터 보기', '자리를 비우신 뒤 처음 온 것으로 갑니다', async () => {
      turn('flow', false);
      await visit(s.first);
    });
    go.classList.add('tiny');
    bar.replaceChildren(el('b', '', W.span(s.away) + ' 만입니다'), what, go, close);
  }
  setInterval(() => {
    const was = near;
    near = here();
    if (near && !was) arrive();
    const t = now();
    if (near && t?.sid) seenAt[t.sid] = Date.now();
  }, 1000);
  const keepSeen = () => {
    const rows = Object.entries(seenAt).sort((a, b) => b[1] - a[1]).slice(0, 300);
    save('seenAt', (seenAt = Object.fromEntries(rows)));
  };
  setInterval(keepSeen, 15000);
  addEventListener('blur', keepSeen);
  addEventListener('pagehide', keepSeen);
  for (const type of ['pointermove', 'wheel']) addEventListener(type, () => (touched = Date.now()), { passive: true });

  // --- what is happening now -------------------------------------------------
  function brief(i) {
    if (i.kind === 'tool') return toolLine({ ...i, result: '' });
    const n = el('div', 'tool');
    if (i.kind === 'agent') n.append(el('b', '', '에이전트'), ' ', el('span', 'what', i.title));
    else if (i.kind === 'advisor') n.append(el('b', '', '어드바이저'), ' ', el('span', 'what', '지금까지의 작업을 검토'));
    else if (i.kind === 'think') n.append(el('span', 'dim', '생각' + (i.ms ? ' ' + W.span(i.ms) : '')));
    else n.append(el('span', i.kind === 'me' ? 'what' : '', (i.kind === 'me' ? '나: ' : '') + (i.text || i.questions?.[0]?.question || '').replace(/[#*`]/g, '').replace(/\s+/g, ' ').slice(0, 160)));
    return n;
  }
  function drawNow() {
    const t = now();
    const box = $('nowBox');
    const n = t?.now;
    if (!n) return box.replaceChildren();
    const s = W.state(n, t.unseen);
    box.className = 'tone-' + s.tone;
    const head = el('div', 'nowHead');
    head.append(el('span', 'glyph', s.mark), el('b', '', s.long));
    const facts = [];
    if (n.state === 'work') {
      if (n.since) facts.push((n.partial ? '≥ ' : '') + W.span(Date.now() - n.since) + '째');
      if (n.tools) facts.push('도구 ' + n.tools);
      const idle = Date.now() - n.lastAt;
      if (n.lastAt) facts.push('마지막 움직임 ' + W.ago(n.lastAt));
      head.classList.toggle('slow', idle > 180000);
    } else if (['wait', 'done', 'stopped', 'halt', 'side'].includes(n.state) && (n.since || n.lastAt)) facts.push(W.ago(n.state === 'wait' ? n.since : n.lastAt));
    head.append(el('span', 'dim', facts.join(' · ')));
    const rows = [head];
    if (n.state === 'halt' && n.text) rows.push(el('div', 'tool', n.text));
    if (t.hint) rows.push(el('div', 'hint', t.hint));
    if (n.state === 'wait') {
      const open = n.open.at(-1);
      if (open) rows.push(brief({ kind: 'tool', name: open.name, target: open.target, state: 'ok' }));
    }
    if (n.state === 'side')
      for (const x of n.side.slice(-3)) {
        const row = brief({ kind: 'tool', name: { shell: '셸', agent: '에이전트', monitor: '지켜보기' }[x.kind], target: x.title, detail: W.span(Date.now() - x.at) + '째', state: 'ok' });
        if (x.kind === 'agent') {
          const b = el('button', 'btn tiny', '하는 일 보기');
          b.type = 'button';
          b.dataset.agent = x.id;
          row.append(' ', b);
        }
        rows.push(row);
      }
    if (n.state === 'work') {
      // The last words say where it is. Thinking counts only when it is all there is.
      const recent = n.trail.map((id) => lane.get(id)).filter(Boolean);
      const trail = recent.filter((i) => i.kind !== 'think').slice(-3);
      if (!trail.length) trail.push(...recent.slice(-1));
      const seen = new Set(trail.map((i) => i.target || i.title));
      for (const i of trail) rows.push(brief(i));
      // Started, but its own row has not been written yet.
      for (const o of n.open) if (!seen.has(o.target)) rows.push(brief({ kind: 'tool', name: o.name, target: o.target, state: 'run' }));
      while (rows.length < 4) rows.splice(1, 0, el('div', 'tool', '\u00a0'));
    }
    box.replaceChildren(...rows.slice(0, 5));
  }
  setInterval(() => !document.hidden && now()?.now && drawNow(), 1000);

  // --- words to the session --------------------------------------------------
  const words = $('words');
  let sending = '';
  let composing = false;
  let awaitingFocus = false;
  words.addEventListener('compositionstart', () => (composing = true));
  words.addEventListener('compositionend', () => (composing = false));
  words.addEventListener('focus', () => (awaitingFocus = false));
  // A terminal's tab keeps the draft through /clear and /resume. The
  // permission to send it belongs to the conversation it was written in.
  // Keep that id separately so older versions can still read the words.
  function remember(key, text) {
    const was = drafts[key];
    if (text) drafts[key] = text;
    else delete drafts[key];
    if (text && !was) {
      draftSids[key] = tabs.find((t) => t.key === key)?.sid || '';
      save('draftSids', draftSids);
    } else if (!text && was) {
      delete draftSids[key];
      save('draftSids', draftSids);
    }
    save('drafts', drafts);
  }
  function needsReview(t) {
    return !!drafts[t.key] && draftSids[t.key] !== (t.sid || '');
  }
  // Confirming only puts the draft in this conversation. Sending takes
  // a separate action, even when Enter just ended a Korean composition.
  function reviewDraft(box, t, field) {
    box.hidden = !needsReview(t);
    if (box.hidden) return false;
    const sid = t.sid || '';
    const before = draftSids[t.key] || '';
    if (box.dataset.key !== t.key || box.dataset.sid !== sid || box.dataset.from !== before) {
      box.dataset.key = t.key;
      box.dataset.sid = sid;
      box.dataset.from = before;
      const route = before ? '대화 변경 · ' + before.slice(-8) + ' → ' : '초안의 대상 확인 · 현재 ';
      const label = el('span', '', route + (sid.slice(-8) || '연결 중') + ' · 전송 보류');
      label.setAttribute('role', 'status');
      const use = button('이 대화에서 쓰기', '보내지 않고 초안의 대상만 현재 대화로 바꿉니다', () => {
        if (!use.isConnected || !use.checkVisibility() || !tabs.some((x) => x.key === t.key && x.sid === t.sid)) return;
        save('draftSids', { ...draftSids, [t.key]: sid });
        draftSids[t.key] = sid;
        draftPlaced(field.form);
        field.focus();
        hand();
        if (overall) over.show(tabs, asks);
      });
      box.replaceChildren(label, use);
    }
    return true;
  }
  function grow() {
    words.style.height = 'auto';
    words.style.height = Math.min(words.scrollHeight + 2, Math.round(innerHeight * 0.4)) + 'px';
  }
  function hand() {
    const t = now();
    if (!t) return;
    const h = W.HANDS[t.hands] || W.HANDS.unknown;
    const node = $('hand');
    node.replaceChildren();
    const waiting = t.now?.state === 'wait';
    const review = reviewDraft($('draftReview'), t, words);
    if (t.taken) node.append(el('span', '', '다른 창에서 이 세션을 열어 여기 연결이 넘어갔습니다.'));
    else if (t.error) node.append(el('span', 'bad', t.error));
    else if (t.shared) node.append(el('span', '', '다른 창에 붙어 있는 세션입니다. 연결하면 이쪽으로 옮겨 옵니다.'));
    else if (h.text) node.append(el('span', '', h.text));
    else if (t.waking) node.append(el('span', 'dim', '세션이 깨어나는 중입니다. 지금 보낸 말은 준비되는 대로 들어갑니다'));
    else if (waiting) node.append(el('span', 'warn', W.state(t.now).long + '. ' + (face === 'screen' ? '터미널을 누르거나 Ctrl+` 로 들어가 답하세요.' : !card.id ? '답하기 전에는 보내지 않습니다.' : digging ? '답할 카드는 이 화면 뒤의 대화에 있습니다.' : '위의 카드에서 답하세요.')));
    else if (review) node.append(el('span', 'dim', '대상과 초안을 확인하세요. 대화를 선택한 뒤에 직접 보낼 수 있습니다.'));
    else node.append(el('span', 'dim', (t.now?.state === 'work' ? '지금 보내면 작업 중에 끼워 넣습니다' : 'Enter 보내기 · Shift+Enter 줄 바꿈') + (t.hands === 'reach' ? ' · 떠 있는 그 터미널에 그대로 들어갑니다' : '')));
    // What is read here covers the card. It is one step away.
    if (waiting && card.id && digging && face !== 'screen') node.append(button('카드 보기', 'Esc', () => dig(null)));
    if (h.act) {
      const way = button(t.taken ? '다시 가져오기' : h.act, '', () => join());
      if (t.hands === 'work') Rail.way(way);
      node.append(way);
    }
    if (faced(t)) {
      const b = button(face === 'screen' ? '대화 보기' : '터미널 보기', 'Ctrl+`', () => turn(face === 'screen' ? 'flow' : 'screen'));
      b.classList.toggle('main', face !== 'screen' && (waiting || t.hands === 'trust'));
      node.append(b);
    }
    $('send').disabled = review || !able(t) || waiting || sending === t.key;
    $('send').textContent = sending === t.key ? '보내는 중…' : '보내기';
    words.placeholder = able(t) ? '이 세션에 할 말' : '적어 두면 연결한 뒤 보낼 수 있습니다';
  }
  async function join() {
    const t = now();
    await api.connect(t.key);
    if (t.hands !== 'work') words.focus();
  }
  function took(key, text) {
    const more = Later.rest(front === key ? words.value : drafts[key] || '', text);
    remember(key, more);
    if (front === key && words.value !== more) {
      words.value = more;
      grow();
    }
    over.fix(key);
    return !more;
  }
  let warned = '';
  async function send() {
    const t = now();
    const text = words.value.trim();
    if (!t || !text) return;
    // The next words stay in the box until the last ones are confirmed.
    if (sending) return tell('앞의 말이 들어갔는지 확인하는 중입니다. 잠시 뒤 다시 보내세요.');
    if (!able(t)) return tell('먼저 세션을 연결하세요.', true);
    if (t.now?.state === 'wait') return tell('답하기 전에는 보내지 않습니다.');
    // A prepared sentence leaves open what the person never decided.
    const blank = words.value.match(/〔[^〕\n]{0,80}〕/);
    if (blank && warned !== words.value) {
      warned = words.value;
      words.focus();
      words.setSelectionRange(blank.index, blank.index + blank[0].length);
      return tell('정하지 않은 빈칸이 있습니다. 채우고 보내세요. 그대로 보내려면 한 번 더 누르세요.', true);
    }
    warned = '';
    await deliver(t, text);
  }
  // True once the session has it.
  async function deliver(t, text) {
    if (needsReview(t)) {
      // Keep the name and folder visible above the inline warning.
      document.activeElement.closest('form')?.querySelector('.draftReview')?.scrollIntoView({ block: 'nearest' });
      return false;
    }
    tell('');
    sending = t.key;
    hand();
    try {
      const r = await api.say(t.key, text, t.sid);
      if (!r.sent) {
        // The words may be sitting in the terminal. Never keep two copies silently.
        tell(r.reason, true);
        if (r.typed && front === t.key && !overall) turn('screen', false);
        return false;
      }
      took(t.key, text);
      // Speaking is having read it.
      back = null;
      drawBack();
      if (r.left) tell('연결을 놓았습니다. 세션은 계속 돕니다.');
      // Never move the keyboard along: the next key would answer the prompt.
      if (r.prompt && front === t.key && !overall) turn('screen', false);
      else if (r.waiting) tell('작업 중에 끼워 넣었습니다.');
      if (front === t.key) {
        present();
        lane.toEnd();
      }
      return true;
    } catch (error) {
      tell(error.message, true);
      return false;
    } finally {
      sending = '';
      hand();
    }
  }
  // --- every session at once -------------------------------------------------
  let overall = false;
  const over = new Over($('over'), {
    reviewDraft,
    go: safe((key) => {
      look(false);
      return api.select(key);
    }),
    say: async (key, text) => {
      const t = tabs.find((x) => x.key === key);
      if (!t) return false;
      if (sending) return tell('앞의 말이 들어갔는지 확인하는 중입니다. 잠시 뒤 다시 보내세요.'), false;
      if (/〔[^〕\n]{0,80}〕/.test(text) && warned !== text) {
        warned = text;
        return tell('정하지 않은 빈칸이 있습니다. 채우고 보내세요. 그대로 보내려면 한 번 더 누르세요.', true), false;
      }
      warned = '';
      return deliver(t, text);
    },
    // The same words as in the session's own box.
    draft: (key, text) => {
      // The front key changes before the single-session box is repainted.
      if (text === undefined) return drafts[key] || '';
      // Words are being written for it. It must not leave with its session.
      if (text && !drafts[key]) void api.keep(key).catch(() => {});
      remember(key, text);
      if (key === front) {
        words.value = text;
        grow();
      }
    },
  });
  function look(on) {
    if (overall !== (on && !!tabs.length)) cancelPress();
    if (on) panel(false);
    overall = on && !!tabs.length;
    $('over').hidden = !overall;
    $('room').hidden = overall || !now();
    exposeCard();
    $('overall').setAttribute('aria-pressed', String(overall));
    if (overall) {
      mirror();
      over.show(tabs, asks);
      // A draft has two forms. Neither inherits a key from the other.
      draftPlaced(...$('over').querySelectorAll('form'));
      over.focus();
    } else if (now()) {
      if (face === 'screen') terms.fit();
      (past || lane)?.show(true);
      mirror();
      hand();
      draftPlaced(words.form);
      words.focus();
    }
  }
  $('overall').onclick = () => look(!overall);
  setInterval(() => overall && !document.hidden && over.show(tabs, asks), 1000);

  // --- words for later ---------------------------------------------------------
  let later = saved('later', {});
  function fill(text) {
    if (text) draftPlaced(words.form);
    words.value = text;
    words.dispatchEvent(new Event('input'));
  }
  function keep() {
    const t = now();
    if (!t?.sid) return tell('첫 말을 보낸 뒤부터 적어 둘 수 있습니다.');
    if (!words.value.trim()) return;
    later = Later.put(later, t.sid, words.value, Date.now());
    save('later', later);
    fill('');
    drawKept();
    words.focus();
  }
  $('keep').onclick = keep;
  function drawKept() {
    const t = now();
    const list = later[t?.sid] || [];
    const node = $('kept');
    node.hidden = !list.length;
    // The turn is over, so this is the moment they were kept for.
    node.classList.toggle('ready', ['done', 'stopped'].includes(t?.now?.state));
    node.replaceChildren(
      el('span', 'label', '적어 둔 말'),
      ...list.map((n, i) => {
        const b = el('button', 'btn tiny', n.t.replace(/\s+/g, ' ').slice(0, 60));
        b.type = 'button';
        b.title = W.when(n.at) + ' 에 적음. 누르면 입력 칸으로 옵니다\n\n' + n.t;
        b.onclick = () => {
          const r = Later.swap(later, t.sid, i, words.value, Date.now());
          later = r.all;
          save('later', later);
          fill(r.text);
          drawKept();
          words.focus();
        };
        return b;
      })
    );
  }
  $('say').onsubmit = (e) => {
    e.preventDefault();
    send();
  };
  words.oninput = () => {
    remember(front, words.value);
    if (!words.value && !$('draftReview').hidden) hand();
    grow();
  };
  words.onkeydown = (e) => {
    // Enter that ends a Korean syllable is not a request to send.
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!e.repeat) send();
    }
    if (e.code === 'KeyS' && e.ctrlKey && !e.altKey && !e.shiftKey) {
      e.preventDefault();
      keep();
    }
    if (e.key === 'Escape') lane?.node.focus();
  };

  // --- choosing a session ----------------------------------------------------
  let list = [];
  let at = 0;
  const pick = safe(async () => {
    cancelPress();
    $('picker').showModal();
    exposeCard();
    $('find').value = '';
    $('found').replaceChildren(el('div', 'dim pad', '세션을 찾는 중입니다…'));
    list = await api.list();
    at = 0;
    found();
  });
  const matches = () => {
    const want = $('find').value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const rank = (s) => (s.running ? 0 : 1);
    // Trials in a temporary folder only show up when someone looks for them.
    return list.filter((s) => (want.length || !s.temporary || s.running) && want.every((w) => (s.name + ' ' + s.title + ' ' + s.start + ' ' + s.last + ' ' + s.first).toLowerCase().includes(w))).sort((a, b) => rank(a) - rank(b) || b.lastAt - a.lastAt);
  };
  function found() {
    const rows = matches();
    at = Math.max(0, Math.min(at, rows.length - 1));
    const nodes = rows.slice(0, 120).map((s, i) => {
      const n = el('button', 'hit' + (i === at ? ' at' : ''));
      n.type = 'button';
      n.setAttribute('role', 'option');
      n.setAttribute('aria-selected', String(i === at));
      const top = el('div', 'top');
      top.append(el('b', '', s.name || s.title || s.first));
      if (s.running) top.append(el('span', 'tag ' + (s.status === 'waiting' ? 'tone-wait' : 'tone-work'), s.status === 'waiting' ? '답 필요' : s.running === 'terminal' ? '터미널에 떠 있음' : '뒤에서 도는 중'));
      if (s.open) top.append(el('span', 'tag', '탭에 있음'));
      top.append(el('span', 'dim', s.start), el('time', 'dim', W.when(s.lastAt)));
      n.append(top, el('div', 'dim last', s.last));
      n.onclick = () => choose(s);
      return n;
    });
    const hidden = $('find').value.trim() ? 0 : list.filter((s) => s.temporary && !s.running).length;
    if (hidden) nodes.push(el('div', 'dim pad', '임시 폴더에서 연 세션 ' + hidden + '개는 찾기로 볼 수 있습니다.'));
    $('found').replaceChildren(...(nodes.length ? nodes : [el('div', 'dim pad', '맞는 세션이 없습니다.')]));
    $('found').children[at]?.scrollIntoView({ block: 'nearest' });
  }
  const choose = safe(async (s) => {
    $('picker').close();
    await api.open(s.sid);
  });
  const begin = safe(async () => {
    $('picker').close();
    const cwd = await api.pick();
    if (cwd) await api.create(cwd);
  });
  $('add').onclick = pick;
  $('fresh').onclick = begin;
  const closePicker = button('닫기', '세션 고르기 닫기', () => $('picker').close());
  closePicker.id = 'closePicker';
  $('fresh').after(closePicker);
  $('find').oninput = () => {
    at = 0;
    found();
  };
  $('find').onkeydown = (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      at += e.key === 'ArrowDown' ? 1 : -1;
      found();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const s = matches()[at];
      if (s && !e.repeat) choose(s);
    }
  };

  // --- keys ------------------------------------------------------------------
  const writing = (n) => n && (n.matches?.('input, textarea') || n.closest?.('.screen'));
  addEventListener(
    'keydown',
    (e) => {
      // Enter on a focused submit button also sends the form, outside the
      // textarea's handler. Both the overview and the session have one.
      const composing = e.isComposing || e.keyCode === 229;
      if (e.key === 'Enter' && e.target?.type === 'submit' && (composing || e.repeat)) e.preventDefault();
      if (composing || $('picker').open) return;
      if (e.key === 'Escape' && overall && !document.activeElement?.value) return look(false);
      if (e.key === 'Escape' && digging && !writing(document.activeElement)) return void dig(null);
      if (e.key === 'Escape' && past && !writing(document.activeElement)) return present();
      const digit = e.code.match(/^Digit([1-9])$/)?.[1];
      const bare = !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey && !writing(document.activeElement);
      // Only with Ctrl. A sentence can start with a digit, and the rest of it
      // would go to another session.
      const mine = e.ctrlKey && !e.altKey && !e.shiftKey;
      if (mine && digit && tabs[digit - 1]) {
        e.preventDefault();
        if (overall) look(false);
        safe(() => api.select(tabs[digit - 1].key))();
      } else if (mine && e.code === 'Digit0') {
        // From one decision to the next. A key held down is one press.
        e.preventDefault();
        if (e.repeat) return;
        void safe(async () => {
          const row = await api.next();
          if (!row) return tell('나를 기다리는 것이 없습니다.');
          if (row.session) await goto({ ...row, key: tabs.find((t) => t.sid === row.session)?.key });
        })();
      } else if (mine && e.code === 'Backquote') {
        e.preventDefault();
        if (overall) look(false);
        // On screen but not in use yet: the first press steps into it.
        const inside = document.activeElement?.closest?.('.screen');
        turn(face === 'screen' && inside ? 'flow' : 'screen');
      } else if (e.ctrlKey && !e.altKey && !e.shiftKey && e.code === 'KeyT') {
        e.preventDefault();
        pick();
      } else if (mine && e.code === 'KeyJ') {
        e.preventDefault();
        focusOn(!short);
      } else if (e.ctrlKey && !e.altKey && !e.shiftKey && e.code === 'KeyH') {
        e.preventDefault();
        look(!overall);
      } else if (bare && !overall && e.key.length === 1 && e.code !== 'Space') {
        // Start writing from anywhere in the conversation.
        words.focus();
      }
    },
    true
  );
  document.addEventListener('click', (e) => {
    const a = e.target.closest?.('a[href]');
    if (!a) return;
    e.preventDefault();
    safe(() => api.link(a.href))();
  });

  // --- width of what is kept beside the work ---------------------------------
  // The work keeps at least 480px beside the rail.
  const width = (px) => {
    if (px) document.documentElement.style.setProperty('--side', Math.max(240, Math.min(px, innerWidth - $('bar').offsetWidth - 480)) + 'px');
    else document.documentElement.style.removeProperty('--side');
    save('side', px || 0);
  };
  width(saved('side', 0));
  $('grip').onpointerdown = (e) => {
    $('grip').setPointerCapture(e.pointerId);
    $('grip').onpointermove = (m) => width(innerWidth - m.clientX);
    $('grip').onpointerup = () => ($('grip').onpointermove = null);
  };
  $('grip').ondblclick = () => width(0);
  $('grip').onkeydown = (e) => {
    const by = { ArrowLeft: 24, ArrowRight: -24 }[e.key];
    if (by) width($('side').offsetWidth + by);
  };

  // --- account and limits ----------------------------------------------------
  let limits = null;
  let account = null;
  function meter() {
    const out = [];
    if (account) {
      const name = el('b', account.ok ? '' : 'bad', account.ok ? account.name.split('@')[0] : '로그인 필요');
      name.title = account.ok ? '지금 세션들이 쓰는 계정 ' + account.name : '터미널에서 /login 하세요';
      out.push(name);
    }
    const old = limits && Date.now() - limits.at > 1200000;
    const rows = (limits?.rows || []).filter((w) => w.reset > Date.now());
    if (rows.length) out.push(el('span', 'label', '구독 잔여'));
    for (const { label, left, reset } of rows) {
      const n = el('span', 'limit' + (left <= 15 ? ' tone-halt' : left <= 40 ? ' tone-wait' : ' tone-done') + (old ? ' old' : ''));
      const bar = el('i');
      bar.style.setProperty('--w', Math.max(0, Math.min(100, left)) + '%');
      n.append(label, bar, el('b', '', Math.round(left) + '%'), el('span', 'dim', W.left(reset - Date.now())));
      n.title = label + ' 한도의 ' + Math.round(left) + '% 가 남았습니다. ' + W.when(reset) + ' 에 초기화. ' + W.when(limits.at) + ' 기준';
      out.push(n);
    }
    $('meter').replaceChildren(...out);
  }
  setInterval(() => !document.hidden && meter(), 30000);

  // --- news from the desk ----------------------------------------------------
  function show(message) {
    const before = now();
    // Commit the current syllable to its own tab before the shared input
    // changes hands. A late IME commit and Enter must find no new editor.
    if (front !== message.front) {
      awaitingFocus = composing;
      if (composing) {
        words.blur();
        // Chromium can commit into the editor at the old selection even
        // after blur, then focus it again. End that selection here.
        document.getSelection()?.removeAllRanges();
      }
    }
    for (const t of message.tabs) {
      const had = tabs.find((x) => x.key === t.key);
      // A background row has its own send button. /clear or /resume
      // changes its conversation without changing the terminal's tab id.
      if (overall && had && had.sid !== t.sid) cancelPress();
      if (had && had.sid !== t.sid && later[had.sid]) {
        later = Later.move(later, had.sid, t.sid);
        save('later', later);
      }
    }
    tabs = message.tabs;
    front = message.front;
    queue = message.queue || [];
    drawQueue();
    const t = now();
    terms.keep(new Set(tabs.map((x) => x.key)));
    if (overall && !t) look(false);
    $('room').hidden = !t || overall;
    const calls = tabs.filter((x) => x.now?.state === 'wait' || (x.unseen && x.key !== front)).length;
    $('overall').textContent = '한눈에' + (calls ? ' ' + calls : '');
    $('overall').hidden = tabs.length < 2;
    if (overall) over.show(tabs, asks);
    $('empty').hidden = !!t;
    drawTabs();
    // Without a session it keeps the name of the page, which tells a loaded
    // window from an empty one.
    document.title = (tabs.some((x) => x.now?.state === 'wait') ? '● ' : '') + (t ? t.name + ' · Weave' : home);
    if (!t) return welcome();
    const moved = before?.key !== t.key;
    if (moved || before?.sid !== t.sid) cancelPress();
    for (const [sid, view] of lanes)
      if (!tabs.some((x) => x.sid === sid)) {
        view.node.remove();
        lanes.delete(sid);
      }
    if (t.sid !== shownSid || !lane) {
      if (digging) void dig(null);
      present();
      shownSid = t.sid;
      lane?.show(false);
      lane = laneOf(t.sid);
      lane.show(true);
    }
    lane.waiting(t.queue);
    lane.working(t.now?.state === 'work');
    if (moved) {
      words.value = drafts[t.key] || '';
      if (words.value) draftPlaced(words.form);
      grow();
      terms.show(t.key);
      turn(faces.get(t.key) || 'flow', !awaitingFocus && document.hasFocus() && !$('picker').open && t.now?.state !== 'wait');
    } else if (face === 'screen' && !faced(t)) turn('flow', false);
    mirror();
    if (moved && !near) back = null;
    if (moved) near ? arrive() : drawBack();
    drawCard();
    prompt(t);
    drawSide();
    drawNow();
    hand();
    drawKept();
  }
  function welcome() {
    const box = $('empty');
    if (box.childElementCount) return;
    box.append(el('h1', '', '열어 둔 세션이 없습니다'), el('p', '', '이 PC 의 Claude Code 세션을 골라 대화를 읽고, 여기서 바로 이어서 일할 수 있습니다.'));
    const b = button('세션 고르기', 'Ctrl+T', pick);
    b.classList.add('main');
    const c = button('폴더에서 새로 시작', '', begin);
    box.append(b, ' ', c);
  }
  const heard = {
    tabs: show,
    interrupt() {
      cancelPress();
      card.pause();
    },
    lane: (m) => {
      laneOf(m.sid).apply(m);
      if (m.sid !== shownSid) return;
      drawNow();
      if (back) drawBack();
    },
    outline: (m) => {
      const had = m.reset ? [] : outline.get(m.sid)?.items || [];
      outline.set(m.sid, { items: had.concat(m.items), done: m.done });
      if (now()?.sid !== m.sid) return;
      drawSide();
      if (back) drawBack();
    },
    terms: (m) => m.data.forEach((d) => terms.write(d)),
    mirror: (m) => terms.paint(m),
    // The app has one theme and one size of letters, and this page follows.
    wear: (m) => {
      document.documentElement.style.colorScheme = m.dark ? 'dark' : 'light';
      document.body.classList.toggle('tablet', !!m.tablet);
      slim();
      drawQueue();
      terms.letter(m.font);
    },
    // The rail of the workspace or another program pointed at a session. The page
    // may not be on screen yet, but the keys already have their place: an input
    // method needs it before the first of them.
    opened: () => {
      if (overall) look(false);
      if (!awaitingFocus && !$('picker').open && now()?.now?.state !== 'wait') turn(face);
    },
    asks: (m) => {
      asks = m.all;
      const t = now();
      if (!t) return;
      drawCard();
      drawBrief();
      prompt(t);
      hand();
    },
    // Later than we waited for it, but it is there.
    arrived: (m) => {
      const clear = took(m.key, m.text.trim());
      const t = tabs.find((x) => x.key === m.key);
      tell((m.key === front && !overall ? '' : (t?.name || '') + ' · ') + '늦게 확인했습니다. 앞의 말은 세션에 들어갔습니다.' + (clear ? '' : ' 입력 칸에 남은 글은 그대로 두었습니다.'));
    },
    eye: (m) => {
      eyes.set(m.sid, m);
      if (now()?.sid === m.sid) drawSide();
    },
    look: async (m) => api.screen(m.id, await terms.read(m.key)),
    beside: (m) => {
      drawWorks(m);
      others = m.waits;
      drawQueue();
      limits = m.limits;
      meter();
    },
    account: (m) => {
      account = m;
      meter();
    },
    terminal: (m) => m.key === front && setTimeout(() => turn('screen', false), 0),
    fault: (m) => tell(m.why, true),
  };
  api.listen((m) => heard[m.type]?.(m));
  drawKinds();
  // Which build this is stays in sight: a window left open for days is told from a new one.
  safe(async () => ($('ver').textContent = (await api.boot())?.version || ''))();
})();
