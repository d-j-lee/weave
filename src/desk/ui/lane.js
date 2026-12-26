'use strict';
// Draws one conversation. Items become blocks: what a person needs stays
// open, runs of tool work fold into one line. Only blocks that changed are
// drawn again, so reading, selection and opened details survive every update.
(function (root) {
  const W = root.Words;
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== '') n.textContent = text;
    return n;
  };
  const { blocks, order, quiet, gather } = root.Group;

  function toolLine(i) {
    const row = el('div', 'tool ' + i.state);
    row.append(el('b', '', i.name));
    if (i.target) row.append(' ', el('span', 'what', i.target));
    if (i.lines && (i.lines.add || i.lines.del)) row.append(' ', el('span', 'add', '+' + i.lines.add), ' ', el('span', 'del', '−' + i.lines.del));
    if (i.detail) row.append(' ', el('span', 'dim', i.detail));
    const note = { failed: '실패', denied: i.by === 'user' ? '내가 거절' : '거부됨', run: i.background ? '뒤에서 도는 중' : '도는 중', lost: '결과 없음', stopped: '멈춤' }[i.state];
    if (note) row.append(' ', el('span', 'state', note));
    if (i.result) row.append(' ', el('span', 'gist', i.result));
    if (i.command) row.title = i.command;
    return row;
  }

  function ask(i) {
    const card = el('div', 'card ask ' + (i.state === 'run' ? 'open' : ''));
    card.append(el('div', 'label', i.state === 'run' ? '질문 · 답을 기다립니다' : i.state === 'ok' ? '질문과 답' : '질문 · 답 없이 닫힘'));
    for (const q of i.questions) {
      const box = el('div', 'q');
      if (q.header) box.append(el('span', 'tag', q.header));
      box.append(root.Md.line(document, el('div', 'qt'), q.question));
      for (const o of q.options) {
        const picked = q.picked?.includes(o.label);
        const row = el('div', 'opt' + (picked ? ' picked' : ''));
        const best = /\s*\((?:Recommended|권장|추천)\)\s*$/i;
        row.append(el('span', 'dot', picked ? (q.many ? '☑' : '●') : q.many ? '☐' : '○'), root.Md.line(document, el('span', 'name'), o.label.replace(best, '')));
        if (best.test(o.label)) row.append(el('span', 'tag', '권장'));
        if (o.about) row.append(root.Md.line(document, el('div', 'about'), o.about));
        if (o.preview && picked) row.append(el('pre', 'code', o.preview));
        box.append(row);
      }
      if (q.own) box.append(row2('직접 쓴 답', q.own));
      if (q.note) box.append(row2('메모', q.note));
      card.append(box);
    }
    return card;
    function row2(name, text) {
      const r = el('div', 'opt picked');
      r.append(el('span', 'tag', name), el('span', 'own', text));
      return r;
    }
  }

  const MARKS = {
    end: (i) => ['턴 끝 ' + W.clock(i.at), i.ms ? W.span(i.ms) : '', i.tools ? '도구 ' + i.tools : ''].filter(Boolean).join(' · '),
    stop: () => '내가 멈췄습니다',
    halt: (i) => (W.HALT[i.why] || '멈췄습니다') + (i.text ? ' · ' + i.text : ''),
    compact: (i) => (i.auto ? '자동 압축' : '압축') + ' ' + W.clock(i.at) + (i.before ? ' · 압축 전 ' + W.tokens(i.before) : '') + (i.said ? ' · 「' + i.said + '」' : ''),
    model: (i) => (/^Set /.test(i.text) ? i.text : '모델이 ' + W.model(i.text) + '(으)로 바뀌었습니다'),
    name: (i) => '이름을 「' + i.text + '」(으)로 바꿨습니다',
    info: (i) => i.text,
  };

  function fold(summary, body, open) {
    const d = el('details');
    d.open = !!open;
    const s = el('summary');
    s.append(...[summary].flat());
    d.append(s);
    // Long details are only built when someone opens them.
    const fill = () => d.childElementCount === 1 && d.append(body());
    if (open) fill();
    else d.addEventListener('toggle', (d.fill = fill), { once: true });
    return d;
  }
  // The agent's own work, opened by whoever holds the lane.
  const inside = (i) => {
    const b = el('button', 'btn tiny', i.state === 'run' ? '하는 일 보기' : '한 일 보기');
    b.type = 'button';
    b.dataset.agent = i.call;
    return b;
  };
  const prose = (text, cls) => {
    const n = el('div', 'md ' + (cls || ''));
    n.append(root.Md.render(document, text));
    return n;
  };

  function draw(block) {
    const i = block.item;
    const n = el('article', 'b ' + block.kind);
    n.dataset.at = i.at;
    if (i.dropped) n.classList.add('dropped');
    const time = el('time', '', W.clock(i.at));
    switch (block.kind) {
      case 'day':
        n.append(W.day(i.at));
        break;
      case 'me': {
        const via = { inserted: '작업 중에 끼워 넣음', queued: '기다렸다가 보냄', command: '명령', shell: '직접 실행', start: '자동 실행의 시작 글' }[i.via];
        const head = el('div', 'label', i.via === 'start' ? '' : '나 ');
        head.append(time);
        if (via) head.append(' · ' + via);
        n.append(head);
        for (const p of i.parts || [{ text: i.text }])
          n.append(p.pasted ? fold('붙인 글 ' + p.text.split('\n').length + '줄 · ' + p.text.trim().split('\n')[0].slice(0, 80), () => el('pre', 'code', p.text)) : el('div', 'mine', p.text));
        if (i.image) n.append(el('div', 'dim', '[이미지]'));
        break;
      }
      case 'say':
        if (i.report) {
          const head = el('div', 'label', '보고 ');
          head.append(time);
          n.append(head);
          n.classList.add('report');
        } else if (!i.closes && !i.keep) n.classList.add('aside');
        n.append(prose(i.text));
        break;
      case 'run': {
        const r = W.run(block.items);
        const line = [];
        const calls = block.items.filter((t) => t.kind === 'tool');
        for (const f of r.files.slice(0, 4)) {
          const s = el('span', 'file');
          s.append(el('b', '', f.name));
          if (f.add || f.del) s.append(' ', el('span', 'add', '+' + f.add), ' ', el('span', 'del', '−' + f.del));
          line.push(s);
        }
        if (r.files.length > 4) line.push(el('span', '', '외 ' + (r.files.length - 4) + '개'));
        // One call says more by its name than by its number.
        if (calls.length === 1 && !r.files.length) line.push(el('span', 'about', [calls[0].name, calls[0].target, calls[0].detail].filter(Boolean).join(' ')));
        else {
          for (const c of r.counts) line.push(el('span', '', c));
          if (r.about) line.push(el('span', 'about', r.about));
        }
        if (r.failed) line.push(el('span', 'state bad', '실패 ' + r.failed));
        if (r.think >= 10000) line.push(el('span', '', '생각 ' + W.span(r.think)));
        if (!line.length) line.push(el('span', '', block.items.some((t) => t.kind === 'notice') ? '뒤에서 하던 일 끝' : '생각'));
        let head = line;
        if (block.lead) {
          const work = el('span', 'work');
          work.append(...line);
          const both = el('span', 'led');
          both.append(root.Md.line(document, el('span', 'lead'), block.lead.text), work);
          head = [both];
        }
        n.append(
          fold([time, ...head], () => {
            const box = el('div', 'tools');
            for (const t of block.items)
              if (t === block.lead) continue;
              else if (t.kind === 'tool') box.append(toolLine(t));
              else if (t.kind === 'notice') box.append(el('div', 'dim', '뒤에서 하던 일 끝: ' + t.text));
              else if (t.text) box.append(prose(t.text, 'thought'));
              else if (!quiet(t)) box.append(el('div', 'dim', '생각 ' + W.span(t.ms)));
            return box;
          })
        );
        break;
      }
      case 'work': {
        const r = W.work(block.items);
        const b = el('button', 'stretch');
        b.type = 'button';
        b.dataset.work = block.key;
        b.setAttribute('aria-expanded', String(block.open));
        b.title = (block.open ? '접습니다' : '그동안 한 일을 폅니다') + (r.files.length ? '\n고친 파일: ' + r.files.slice(0, 20).join(', ') : '');
        b.append(time, el('b', '', (block.live ? '작업 중 ' : '작업 ') + (r.ms >= 1000 ? W.span(r.ms) : '')));
        if (r.files.length) b.append(el('span', '', '고친 파일 ' + r.files.length));
        if (r.agents) b.append(el('span', '', '에이전트 ' + r.agents));
        if (r.failed) b.append(el('span', 'state bad', '실패 ' + r.failed));
        if (r.denied) b.append(el('span', 'state bad', '거부 ' + r.denied));
        n.append(b);
        break;
      }
      case 'update':
        n.append(time, root.Md.line(document, el('span', 'lead'), i.text));
        break;
      case 'tool':
        n.append(time, toolLine(i));
        break;
      case 'agent':
      case 'advisor': {
        const stateText = { run: '일하는 중', ok: '마침', failed: '실패', denied: '거부됨', lost: '결과를 못 봄', stopped: '멈춤' }[i.state] || '';
        const head = [time, el('span', 'tag', i.kind === 'agent' ? '에이전트' : '어드바이저'), el('b', '', i.kind === 'agent' ? i.title || i.name || '하위 작업' : '지금까지의 작업 검토')];
        if (i.type || i.model) head.push(el('span', 'dim', [i.type, i.model].filter(Boolean).join(' · ')));
        head.push(el('span', 'state ' + (i.state === 'run' ? 'work' : i.state === 'ok' ? '' : 'bad'), stateText + (i.end && i.at ? ' · ' + W.span(i.end - i.at) : '')));
        if (i.prompt || i.answer)
          n.append(
            fold(head, () => {
              const box = el('div', 'agentBody');
              if (i.answer) box.append(el('div', 'label', '보고'), prose(i.answer));
              else if (i.result) box.append(el('div', 'bad', i.result));
              if (i.call) box.append(inside(i));
              if (i.prompt) box.append(fold('맡긴 말', () => prose(i.prompt), !i.answer && !i.result));
              return box;
            })
          );
        else {
          const row = el('div', 'row');
          row.append(...head);
          n.append(row);
        }
        break;
      }
      case 'ask':
        n.append(ask(i));
        break;
      case 'note':
        n.append(fold([time, el('span', 'tag', '넘긴 메모'), i.text.split('\n')[0].slice(0, 120)], () => prose(i.text)));
        break;
      case 'peer':
        n.append(fold([time, el('span', 'tag', '다른 세션의 말'), el('span', '', i.text.trim().split('\n')[0].replace(/[#*]/g, '').slice(0, 120))], () => prose(i.text)));
        break;
      case 'output':
        n.append(i.text.length > 240 || i.text.split('\n').length > 3 ? fold(i.text.split('\n')[0].slice(0, 120), () => el('pre', 'code', i.text)) : el('div', 'dim', i.text));
        break;
      case 'notice':
        n.append(time, ' ', el('span', i.status === 'completed' ? 'dim' : 'bad', '뒤에서 하던 일 ' + ({ completed: '끝', failed: '실패', killed: '중단' }[i.status] || i.status || '알림') + ': ' + i.text));
        break;
      case 'mark':
        n.classList.add(i.mark);
        if (i.mark === 'away') {
          const head = el('div', 'label', '자리 비운 사이 ');
          head.append(time);
          n.append(head, prose(i.text));
        } else if (i.mark === 'compact' && i.text) n.append(fold(MARKS.compact(i), () => prose(i.text)));
        else n.append(el('span', '', (MARKS[i.mark] || ((x) => x.mark))(i)));
        break;
      default:
        n.append(el('span', 'dim', i.kind));
    }
    return n;
  }

  class LaneView {
    constructor({ onOlder, onNewer, onEnd }) {
      const node = (this.node = el('div', 'lane'));
      node.tabIndex = 0;
      node.setAttribute('aria-label', '대화 흐름');
      this.onOlder = onOlder;
      this.onNewer = onNewer;
      this.onEnd = onEnd;
      this.short = false; // only what matters
      this.live = false; // a turn is running
      this.opened = new Set(); // stretches of work the person opened
      node.addEventListener('click', (e) => {
        const key = e.target.closest?.('[data-work]')?.dataset.work;
        if (!key) return;
        this.opened.has(key) ? this.opened.delete(key) : this.opened.add(key);
        // The line that was pressed stays under the pointer.
        const from = this.#y(this.drawn.get(key).node) - node.scrollTop;
        this.#draw();
        node.scrollTop = this.#y(this.drawn.get(key).node) - from;
        this.#anew();
      });
      // Details that a person opens or closes push the line below them away. The
      // capture is for an event that does not bubble, the frame for what fills them.
      let pressed = null;
      node.addEventListener('click', (e) => (pressed = e.target.closest?.('summary')?.parentNode));
      node.addEventListener('toggle', (e) => e.target === pressed && requestAnimationFrame(() => this.#anew()), true);
      this.clear();
      node.addEventListener('scroll', () => {
        // Hidden while another session is on screen.
        if (!node.clientHeight) return;
        this.#hold();
        if (node.scrollTop < 300) this.#older();
        if (onNewer && node.scrollHeight - node.scrollTop - node.clientHeight < 600) this.#newer();
      });
      // Another size of the window or the composer keeps what is read in view: the
      // newest line, or the one the person is at. Coming back on screen is one too.
      new ResizeObserver(() => {
        if (!node.clientHeight) return;
        this.wide = node.clientWidth;
        this.#release();
        this.#hold();
      }).observe(node);
    }
    // Back on screen exactly where the person left it.
    show(on) {
      if (!on) this.#hold();
      this.node.classList.toggle('front', on);
      if (!on) return;
      this.wide = this.node.clientWidth;
      this.node.scrollTop = this.top;
      this.#release();
      this.onEnd(this.end, this.fresh);
    }
    // What is loaded of an earlier time has no end while more of it follows.
    #ended() {
      const { node } = this;
      if (!node.clientHeight) return;
      this.end = !this.more && node.scrollHeight - node.scrollTop - node.clientHeight < 40;
      if (this.end) this.fresh = 0;
      this.onEnd(this.end, this.fresh);
    }
    // The short form and back, at the place the person was reading. `change`
    // is what else moves the lines, so that the place is taken before it.
    form(short, change = () => {}) {
      this.#hold();
      change();
      if (this.short !== short) {
        this.short = short;
        this.#draw();
      }
      this.#release();
    }
    working(live) {
      if (this.live === live) return;
      this.live = live;
      if (!this.short) return;
      this.#hold();
      this.#draw();
      this.#release();
    }
    // What is being read: the first whole line on screen, by a letter in it, and how
    // far down it stands. Pixels say nothing once the lines are broken anew. Only a
    // scroll of the person changes it, so that a way there and back ends where it began.
    #hold() {
      const { node, top } = this;
      // Out of sight nothing can be measured, and nobody scrolls.
      if (!node.clientHeight || !node.checkVisibility({ visibilityProperty: true })) return;
      if (node.scrollTop !== top) this.#ended();
      else if (this.held || this.end) return;
      if (this.held) {
        // With more room, or less to show, the end comes down to where the person is.
        if (node.scrollTop < top && node.scrollHeight - node.scrollTop - node.clientHeight < 2) return (this.top = node.scrollTop);
        // Told before the new width is: the person went from the line they had. More
        // than a screen in that moment is not theirs.
        if (node.clientWidth !== this.wide) {
          const by = node.scrollTop - top;
          this.wide = node.clientWidth;
          this.#release();
          if (Math.abs(by) > node.clientHeight) return;
          node.scrollTop += by;
          this.#ended();
        }
      }
      this.top = node.scrollTop;
      this.held = this.end ? null : this.#letter() || this.#block();
    }
    // Something was opened or closed: what the person reads begins there.
    #anew() {
      this.held = null;
      this.#ended();
      this.#hold();
    }
    #letter() {
      const { node } = this;
      const { left, top } = node.getBoundingClientRect();
      for (let y = 2; y < Math.min(node.clientHeight, 120); y += 8) {
        const at = document.caretPositionFromPoint(left + 60, top + y);
        const text = at?.offsetNode;
        const block = text?.nodeType === Node.TEXT_NODE && text.parentElement.closest('.lane > .b, .lane > .ghosts');
        if (!block || block.parentNode !== node) continue;
        if (block.classList.contains('work')) {
          if (this.#y(block) + block.offsetHeight > node.scrollTop + 14) return this.#block(block);
          continue;
        }
        // By the way to it from the block: what stands before it can get other words.
        const path = [];
        for (let n = text; n !== block; n = n.parentNode) path.unshift(Array.prototype.indexOf.call(n.parentNode.childNodes, n));
        const held = { key: block.dataset.key, path, letter: Math.max(0, Math.min(at.offset, text.length - 1)) };
        held.down = this.#y(block, held) - node.scrollTop;
        if (held.down >= 0) return held;
      }
      return null;
    }
    // A block as a whole, the first on screen unless one is given. The line over a
    // stretch is only there in the short form; what it stands for is in both.
    #block(one) {
      const all = [...this.drawn];
      const { scrollTop } = this.node;
      const from = all.findIndex(([, d]) => (one ? d.node === one : !d.node.hidden && this.#y(d.node) + d.node.offsetHeight > scrollTop + 14));
      // Below them all are the words that wait to be read.
      if (from < 0) return this.ghosts.firstChild && { key: 'ghosts', down: this.#y(this.ghosts) - scrollTop };
      const [key, d] = all[from];
      return { key, down: this.#y(d.node) - scrollTop, for: d.kind === 'work' ? all[from + 1]?.[0] : '' };
    }
    #release() {
      const { node, held } = this;
      if (!node.clientHeight) return;
      if (!held) return this.end ? this.toEnd() : undefined;
      const itself = held.key === 'ghosts' ? this.ghosts : this.drawn.get(held.key)?.node;
      const seen = this.#near(itself || this.drawn.get(held.for)?.node);
      if (!seen) return;
      // Another line stands in for one that is out of sight. One that is gone moves
      // nothing, and what stands there now is read.
      const to = seen === itself ? this.#y(seen, held) - held.down : this.#y(seen) - 12;
      if (Number.isNaN(to)) return this.#anew();
      if (Math.abs(to - node.scrollTop) >= 1) node.scrollTop = to;
      this.top = node.scrollTop;
      this.#ended();
    }
    // Itself, or the line it is tucked under.
    #near(node) {
      while (node?.hidden) node = node.previousElementSibling;
      return node;
    }
    // Where a block begins, or a letter in it. Not a number when the letter is gone.
    #y(block, { path, letter } = {}) {
      let box = block.getBoundingClientRect();
      if (path) {
        const text = path.reduce((n, i) => n?.childNodes[i], block);
        if (text?.nodeType !== Node.TEXT_NODE || !text.length) return NaN;
        const range = document.createRange();
        range.setStart(text, Math.min(letter, text.length - 1));
        range.setEnd(text, Math.min(letter, text.length - 1) + 1);
        box = range.getBoundingClientRect();
        if (!box.height) return NaN;
      }
      return box.top - this.node.getBoundingClientRect().top + this.node.scrollTop;
    }
    // Words that were sent and not read yet stand after everything else.
    waiting(queue) {
      const key = JSON.stringify(queue);
      if (key === this.queued) return;
      this.queued = key;
      this.#hold();
      this.ghosts.replaceChildren(
        ...queue.map((q) => {
          const n = el('article', 'b me waiting');
          n.append(el('div', 'label', '나 ' + W.clock(q.at) + ' · 보냄. Claude 가 다음 틈에 읽습니다'), el('div', 'mine', q.text));
          return n;
        })
      );
      if (this.end) this.toEnd();
      else if (this.held?.key === 'ghosts') this.#anew();
    }
    clear() {
      this.queued = '[]';
      this.ghosts = el('div', 'ghosts');
      this.ghosts.dataset.key = 'ghosts';
      this.items = new Map();
      this.drawn = new Map();
      this.start = 0;
      this.end = true;
      this.held = null;
      this.top = 0;
      this.fresh = 0;
      this.busy = false;
      this.node.replaceChildren(this.ghosts);
    }
    toEnd() {
      this.node.scrollTop = this.node.scrollHeight;
      this.top = this.node.scrollTop;
      this.held = null;
      this.end = true;
      this.fresh = 0;
      this.onEnd(true, 0);
    }
    get(id) {
      return this.items.get(id);
    }
    // A line where the person stopped reading, before the first thing after it.
    mark(seen) {
      this.seen = seen;
      this.#hold();
      const was = this.lined;
      this.#line();
      if (this.held || this.lined !== was) this.#release();
    }
    #line() {
      const was = this.lined;
      const next = this.seen ? [...this.drawn.values()].find((d) => d.kind !== 'day' && !d.node.hidden && Number(d.node.dataset.at) > this.seen)?.node : null;
      if (was && was !== next) delete was.dataset.since;
      if (next && next.previousElementSibling) next.dataset.since = '여기까지 보셨습니다 · ' + W.when(this.seen);
      this.lined = next || null;
    }
    apply({ reset, start, items }) {
      if (reset) {
        this.clear();
        this.start = start;
      }
      let added = 0;
      for (const i of items) {
        if (!this.items.has(i.id) && ['me', 'say', 'ask'].includes(i.kind)) added++;
        i.seq = this.items.get(i.id)?.seq ?? this.items.size;
        this.items.set(i.id, i);
      }
      this.#hold();
      this.#draw();
      if (reset || this.end) return this.toEnd();
      this.#release();
      if (added && !this.end) this.onEnd(false, (this.fresh += added));
    }
    async #older() {
      if (this.busy || !(this.start > 0)) return;
      this.busy = true;
      const { items } = this;
      try {
        const page = await this.onOlder(this.start);
        if (this.items !== items || !page) return;
        this.start = page.start;
        for (const i of page.items) {
          i.seq = this.items.size - 1e6;
          this.items.set(i.id, i);
        }
        this.#hold();
        const { scrollHeight, scrollTop } = this.node;
        this.#draw();
        this.node.scrollTop = scrollTop + this.node.scrollHeight - scrollHeight;
        // Not the person's doing, so what they read stays the same. Only the line of a
        // day has gone up, to the first words of it.
        const { key } = this.held || {};
        if (this.node.clientHeight && this.drawn.has(key) && !key.startsWith('day')) this.top = this.node.scrollTop;
      } finally {
        this.busy = false;
      }
    }
    async #newer() {
      if (this.busy || !this.more) return;
      this.busy = true;
      const { items } = this;
      try {
        const page = await this.onNewer(this.stop);
        if (this.items !== items || !page) return;
        this.stop = page.end;
        this.more = page.more;
        for (const i of page.items) {
          i.seq = this.items.size;
          this.items.set(i.id, i);
        }
        this.#draw();
      } finally {
        this.busy = false;
      }
    }
    // Opens the past at one line and reads on from there.
    async open(off, at) {
      this.clear();
      this.end = false;
      const page = await this.onNewer(off);
      this.start = off;
      this.stop = page.end;
      this.more = page.more;
      page.items.forEach((i, n) => {
        i.seq = n;
        this.items.set(i.id, i);
      });
      this.#draw();
      // Something above it, so the moment does not hang at the very top.
      await this.#older();
      return this.goto(off, at);
    }
    // Brings a moment into view when it is loaded here.
    goto(off, at) {
      if (off < this.start) return false;
      const near = [...this.drawn.values()].map((d) => d.node).filter((n) => Number(n.dataset.at));
      // A tool stands inside a run that began before it.
      const hit = this.drawn.get(off + ':0')?.node || near.findLast((n) => Number(n.dataset.at) <= at && !n.classList.contains('day')) || near[0];
      if (!hit) return false;
      // Asked for, so it is opened.
      if (hit.hidden) {
        this.opened.add(this.#near(hit).querySelector('[data-work]').dataset.work);
        this.#draw();
      }
      this.end = false;
      hit.scrollIntoView({ block: 'start' });
      this.node.scrollTop -= 12;
      hit.classList.remove('flash');
      void hit.offsetWidth;
      hit.classList.add('flash');
      this.#anew();
      // Out of sight nothing scrolls. It is there when the page comes back.
      if (!this.node.clientHeight) this.held = { key: hit.dataset.key, down: 12 };
      return true;
    }
    #draw() {
      let list = blocks([...this.items.values()].sort(order));
      if (this.short) list = gather(list, { live: this.live, opened: this.opened });
      const next = new Map();
      let at = this.node.firstChild;
      for (const b of list) {
        const sig = b.items.map((i) => i.rev).join() + (b.kind === 'run' ? '' : b.item.dropped ? 'd' : '') + (b.open ? 'o' : '') + (b.live ? 'l' : '');
        const had = this.drawn.get(b.key);
        let node = had?.node;
        if (!had || had.sig !== sig || had.kind !== b.kind) {
          const open = !!node?.querySelector(':scope > details')?.open;
          // One item that cannot be drawn must not take the rest with it.
          try {
            node = draw(b);
          } catch {
            node = el('article', 'b output');
            node.append(el('pre', 'code', b.items.map((i) => i.text || i.target || i.kind).join('\n').slice(0, 20000)));
          }
          if (open) {
            const d = node.querySelector(':scope > details');
            // Filled now, not when it is told: the line that is read can be in it.
            if (d) {
              d.open = true;
              d.fill?.();
            }
          }
          had?.node.replaceWith(node);
          if (had && at === had.node) at = node;
        }
        node.hidden = !!b.tucked;
        node.classList.toggle('inner', !!b.inner);
        node.classList.toggle('told', !!b.told);
        node.dataset.key = b.key;
        next.set(b.key, { node, sig, kind: b.kind });
        if (at === node) at = at.nextSibling;
        else this.node.insertBefore(node, at);
      }
      for (const [key, d] of this.drawn) if (!next.has(key)) d.node.remove();
      this.node.append(this.ghosts);
      // In reading order: the line looks for the first one after a moment.
      this.drawn = next;
      this.#line();
    }
  }
  root.LaneView = LaneView;
  root.toolLine = toolLine;
})(window);
