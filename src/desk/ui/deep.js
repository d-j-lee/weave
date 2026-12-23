'use strict';
// A closer look without leaving the session: what an agent does, and what was
// changed in a file. Opens over the conversation and closes back to its place.
(function (root) {
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== '') n.textContent = text;
    return n;
  };
  const PAGE = 6000;
  const base = (file) => file.split(/[\\/]/).at(-1);
  const folder = (file) => file.slice(0, -base(file).length - 1);

  class Files {
    // Scratch files outnumber the work and are gone tomorrow.
    static temp = (f) => /[\\/]AppData[\\/]Local[\\/]Temp[\\/]/i.test(f.file);
    // read() -> { done, files, total }, open(file, page)
    constructor(node, { open }) {
      this.node = node;
      this.open = open;
      this.find = el('input', 'own');
      this.find.type = 'search';
      this.find.placeholder = '이름이나 폴더로 찾기';
      this.find.oninput = () => this.#draw();
      this.list = el('div', 'fileList');
      this.foot = el('p', 'dim', '편집 도구로 고친 것만 있습니다. 셸 명령으로 바꾼 파일은 기록에 내용이 남지 않습니다.');
      this.more = el('button', 'fold');
      this.more.type = 'button';
      this.more.onclick = () => {
        this.all = !this.all;
        this.#draw();
      };
      node.append(this.find, this.list, this.more, this.foot);
    }
    show(sid, got) {
      if (sid !== this.sid) {
        this.find.value = '';
        this.key = '';
      }
      this.sid = sid;
      this.got = got;
      this.#draw();
    }
    #draw() {
      const { files = [], done, total = 0 } = this.got || {};
      const want = this.find.value.trim().toLowerCase();
      const key = JSON.stringify([this.sid, this.all, want, done, total, files[0]?.at, files.reduce((n, f) => n + f.n + (f.shown || 0), 0), this.at]);
      if (key === this.key) return;
      this.key = key;
      const W = root.Words;
      const out = [];
      let day = 0;
      const { temp } = Files;
      const hits = files.filter((f) => !want || f.file.toLowerCase().includes(want));
      const kept = hits.filter((f) => this.all || !temp(f));
      const rest = hits.length - kept.length;
      this.more.hidden = !rest && !this.all;
      this.more.textContent = this.all ? '임시 파일 숨기기' : '임시 파일 ' + rest + '개 보기';
      for (const f of kept.slice(0, 400)) {
        if (!day || !W.sameDay(day, f.at)) out.push(el('div', 'day', W.day(f.at)));
        day = f.at;
        const b = el('button', 'file' + (f.file === this.at ? ' at' : ''));
        b.type = 'button';
        b.title = f.file + '\n' + f.n + '번 고침 · ' + W.when(f.first) + ' ~ ' + W.when(f.at) + (f.by.length ? '\n에이전트: ' + f.by.join(', ') : '') + (f.shown ? '\n' + W.when(f.shown) + ' 에 세션이 띄움' : '');
        const top = el('span', 'fileTop');
        top.append(el('time', '', W.clock(f.at)), el('b', '', base(f.file)), el('span', 'add', '+' + f.add), el('span', 'del', '−' + f.del));
        if (f.made) top.append(el('span', 'tag', '새 파일'));
        if (f.by.length) top.append(el('span', 'tag', '에이전트'));
        if (f.shown) top.append(el('span', 'tag', '띄움'));
        b.append(top, el('span', 'fileDir', folder(f.file)));
        // A document opens as it reads, anything else as what was changed in it.
        b.onclick = () => this.open(f.file, !!f.page);
        out.push(b);
      }
      if (!out.length) out.push(el('p', 'dim', !done ? '기록을 읽는 중입니다…' : want ? '맞는 파일이 없습니다.' : rest ? '임시 파일만 고쳤습니다.' : '이 세션이 고친 파일이 아직 없습니다.'));
      const { scrollTop } = this.list;
      this.list.replaceChildren(...out);
      this.list.scrollTop = scrollTop;
    }
    mark(file) {
      this.at = file;
      this.#draw();
    }
  }

  class Deep {
    // close(), visit({ off, at }), reveal(file), copy(text)
    constructor(node, { close, visit, reveal, copy }) {
      Object.assign(this, { node, close, visit, reveal, copy });
      this.bar = el('div', 'deepBar');
      this.body = el('div', 'deepBody');
      node.append(this.bar, this.body);
    }
    #button(text, title, act) {
      const b = el('button', 'btn tiny', text);
      b.type = 'button';
      b.title = title;
      b.onclick = act;
      return b;
    }
    #head(title, about, ...more) {
      this.bar.replaceChildren(el('b', '', title), el('span', 'dim deepAbout', about), ...more, this.#button('대화로 돌아가기', 'Esc', () => this.close()));
    }
    // got: { items, title, type, model }, state: run | ok | …
    agent(got, state) {
      const W = root.Words;
      if (!this.lane) {
        this.lane = new root.LaneView({ onOlder: async () => null, onEnd: () => {} });
        this.body.replaceChildren(this.lane.node);
        this.lane.show(true);
        this.lane.apply({ reset: true, start: 0, items: [] });
      }
      this.#head('에이전트 · ' + (got.title || '하위 작업'), [got.type, got.model && W.model(got.model), state].filter(Boolean).join(' · '));
      this.lane.apply({ items: got.items });
    }
    #about(name, other) {
      this.#head(base(name), folder(name), ...(other ? [other] : []), this.#button('경로 복사', name, () => this.copy(name)), this.#button('폴더에서 보기', '탐색기에서 이 파일을 가리킵니다', () => this.reveal(name)));
    }
    // A document as it reads now, beside the box the person answers in.
    // got: { text, at, kept, cut } | { big } | { gone } | { away } | { wait } | { busy } | null
    doc(name, got, toEdits) {
      const W = root.Words;
      const again = this.page === name;
      const { scrollTop } = this.body;
      this.lane = null;
      this.page = name;
      this.#about(name, this.#button('고친 곳 보기', '이 세션이 이 파일에서 바꾼 것을 봅니다', toEdits));
      const page = el('article', 'page md');
      if (!got) page.append(el('p', 'dim', '이 세션이 쓴 문서로 기록에 남아 있지 않아 여기서 열지 않습니다.'));
      else if (got.gone) page.append(el('p', 'dim', '이 파일은 지금 없고, 기록에도 내용이 남아 있지 않습니다.'));
      else if (got.wait) page.append(el('p', 'dim', '기록을 읽는 중입니다…'));
      else if (got.busy) page.append(el('p', 'dim', '지금은 이 파일을 읽지 못했습니다. 다른 프로그램이 쓰는 중일 수 있습니다. 곧 다시 읽습니다.'));
      else if (got.away) page.append(el('p', 'dim', '네트워크 폴더나 장치 이름, 다른 파일로 이어지는 링크처럼 여기서 읽지 않는 자리의 문서입니다.'));
      else if (got.big) page.append(el('p', 'dim', '문서가 커서(' + Math.round(got.big / 1024) + 'KB) 여기서 열지 않습니다. 「폴더에서 보기」로 여세요.'));
      else {
        page.append(el('p', 'dim pageAt', got.kept ? '파일이 지금은 없어, 세션이 처음 쓴 내용을 기록에서 보입니다' + (got.cut ? '(앞부분만 남아 있습니다)' : '') + ' · ' + W.when(got.at) : W.when(got.at) + ' 에 고친 판'));
        // No more than a person reads at a sitting is drawn. The file itself is one step away.
        const lines = root.Md.lines(got.text);
        page.append(root.Md.render(document, lines.length > PAGE ? lines.slice(0, PAGE).join('\n') : got.text));
        if (lines.length > PAGE) page.append(el('p', 'dim', '여기까지 ' + PAGE.toLocaleString() + '줄을 보였습니다. 나머지 ' + (lines.length - PAGE).toLocaleString() + '줄은 「폴더에서 보기」로 여세요.'));
      }
      this.body.replaceChildren(page);
      // Written on while it is read: the place stays.
      this.body.scrollTop = again ? scrollTop : 0;
    }
    file(name, got, toDoc) {
      const W = root.Words;
      this.lane = null;
      this.page = '';
      this.#about(name, toDoc && this.#button('문서로 읽기', '지금의 내용을 읽기 좋게 보입니다', toDoc));
      const out = [];
      if (got.more) out.push(el('p', 'dim', '먼저 고친 ' + got.more + '번은 줄였습니다.'));
      for (const e of got.edits.toReversed()) {
        const box = el('article', 'edit');
        const head = el('div', 'editHead');
        head.append(el('b', '', W.when(e.at)), el('span', 'add', '+' + e.add), el('span', 'del', '−' + e.del));
        if (e.by) head.append(el('span', 'tag', '에이전트 · ' + e.by));
        if (e.off) head.append(this.#button('그때 대화 보기', '이 고침이 있던 자리로 갑니다', () => this.visit({ off: e.off, at: e.at })));
        box.append(head);
        if (!e.hunks) box.append(el('p', 'dim', '이 고침의 내용을 기록에서 읽지 못했습니다.'));
        else if (e.text !== undefined) box.append(this.#lines(e.text.replace(/\n$/, '').split('\n').map((l) => '+' + l), 1, 1));
        else for (const h of e.hunks) box.append(this.#lines(h.lines, h.oldStart, h.newStart));
        out.push(box);
      }
      this.body.replaceChildren(...out);
      this.body.scrollTop = 0;
    }
    #lines(lines, old, now) {
      const pre = el('div', 'diff');
      const draw = (list) => {
        for (const l of list) {
          const row = el('div', l[0] === '+' ? 'plus' : l[0] === '-' ? 'minus' : '');
          row.append(el('span', 'no', l[0] === '+' ? '' : String(old)), el('span', 'no', l[0] === '-' ? '' : String(now)), el('span', 'ln', l.slice(1) || '\u00a0'));
          if (l[0] !== '+') old++;
          if (l[0] !== '-') now++;
          pre.append(row);
        }
      };
      // The end of a long new file is built only when someone asks for it.
      draw(lines.slice(0, 400));
      if (lines.length > 400) {
        const more = this.#button('나머지 ' + (lines.length - 400) + '줄 보기', '', () => {
          more.remove();
          draw(lines.slice(400));
        });
        const wrap = el('div', 'deepWrap');
        wrap.append(pre, more);
        return wrap;
      }
      return pre;
    }
    clear() {
      this.lane = null;
      this.page = '';
      this.body.replaceChildren();
    }
  }
  Object.assign(root, { Deep, Files });
})(window);
