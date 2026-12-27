'use strict';
// The board beside a session: what it is for, where it stands and what waits
// for the person's judgement. What to decide comes first, what it rests on is
// folded behind. Written by a model, so it is kept apart from what the desk
// itself measured.
(function (root) {
  const W = root.Words;
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== '') n.textContent = text;
    return n;
  };
  const STEP = { done: ['✓', '끝남'], now: ['▸', '지금'], next: ['○', '남음'], wait: ['…', '기다림'], block: ['✕', '막힘'] };
  const BEST = { choose: '고를 것', caution: '주의', care: '챙길 것' };
  const SURE = { measured: '실측', derived: '도출', guess: '추정', unknown: '미확인' };
  const REST = { limit: '5시간 한도의 85%를 넘어 쉽니다', fail: '세 번 이어 실패해 쉽니다', cap: '오늘 쓸 만큼 써서 저절로는 쉽니다' };

  class Board {
    // act(what, value), say(text), visit(ref)
    constructor(node, { act, say, visit }) {
      Object.assign(this, { node, say, visit });
      this.seen = new Map(); // sid -> lines the person has had on screen
      this.wide = new Set(); // sids whose finished steps are open
      this.head = el('div', 'boardHead');
      this.state = el('span', 'dim');
      const button = (text, title, fn) => {
        const b = el('button', 'btn tiny', text);
        b.type = 'button';
        b.title = title;
        b.onclick = fn;
        return b;
      };
      this.again = button('다시 쓰기', '지금 바로 판을 새로 씁니다', () => act('now', null, this.sid));
      this.power = button('', '', () => act('on', !this.on, this.sid));
      this.head.append(this.state, this.again, this.power);
      this.about = el('p', 'dim', '같은 계정의 Claude 가 이 대화를 처음부터(사람의 말과 그 결과, 최근 흐름은 자세히) 읽고 정할 것을 한 장으로 씁니다. 사용 한도를 씁니다.');
      this.wish = el('input', 'own');
      this.wish.type = 'text';
      this.wish.maxLength = 300;
      this.wish.placeholder = '특히 보고 싶은 것 한 줄. 예: DB 변경이 섞이면 알려줘';
      this.wish.onkeydown = (e) => e.key === 'Enter' && !e.isComposing && this.wish.blur();
      this.wish.onchange = () => this.sid && act('set', { wish: this.wish.value }, this.sid);
      this.body = el('div', 'boardBody');
      this.foot = el('div', 'boardFoot dim');
      this.model = el('select');
      for (const [value, name] of [['opus', 'Opus'], ['sonnet', 'Sonnet'], ['haiku', 'Haiku']]) {
        const o = el('option', '', name);
        o.value = value;
        this.model.append(o);
      }
      this.model.title = '판을 쓰는 모델. 가벼울수록 싸고, 무거울수록 깊이 봅니다';
      this.model.onchange = () => act('set', { model: this.model.value }, this.sid);
      this.cost = el('span');
      this.cap = el('select');
      for (const n of [2, 5, 10, 20, 0]) {
        const o = el('option', '', n ? '하루 $' + n + ' 까지' : '상한 없음');
        o.value = n;
        this.cap.append(o);
      }
      this.cap.title = '모든 세션의 곁눈을 합친 하루 상한입니다. 넘으면 저절로 쓰는 것만 쉽니다. 「다시 쓰기」는 언제든 됩니다';
      this.cap.onchange = () => act('set', { cap: Number(this.cap.value) }, this.sid);
      this.foot.append(this.model, this.cap, this.cost);
      node.append(this.head, this.about, this.wish, this.body, this.foot);
    }
    show(sid, m) {
      const moved = sid !== this.sid;
      if (moved) {
        // Words still being written belong to the session they were written for.
        if (document.activeElement === this.wish) this.wish.blur();
        this.#leave();
      }
      this.sid = sid;
      this.on = !!m?.on;
      if (!m) return;
      const b = m.board;
      this.state.textContent = m.busy ? '쓰는 중…' : m.rest ? REST[m.rest] : b ? W.when(m.at) + ' 기준' + (m.on ? '' : ' · 꺼짐') + (m.soon ? ' · 곧 갱신' : '') : m.on ? '첫 판을 준비합니다' : '';
      this.power.textContent = m.on ? '끄기' : '켜기';
      this.power.title = m.on ? '더는 읽지 않습니다. 지금 판은 남습니다' : '이 세션에서만 켭니다';
      this.again.hidden = !m.on || m.busy;
      // What is sent has grown since a board without `kept` was written. It says so
      // until the first new one is there.
      this.about.hidden = b ? !!b.kept : m.on;
      this.wish.hidden = this.foot.hidden = !m.on;
      if (moved || document.activeElement !== this.wish) this.wish.value = m.wish || '';
      this.model.value = m.model;
      const { n, usd, cut, last, all, cap } = m.cost;
      this.cap.value = String(cap ?? 5);
      this.cost.textContent = n ? '오늘 $' + usd.toFixed(2) + ' · ' + n + '번' : '아직 쓴 것 없음';
      this.cost.title = ['오늘 모든 세션 $' + (all || 0).toFixed(2), last && '마지막 한 장 $' + last.toFixed(3), cut && '도중에 멈춘 ' + cut + '번은 값을 몰라 한 장 값으로 어림해 합계에 넣었습니다', '구독 한도에서 나가는 양을 API 값으로 셈한 것입니다'].filter(Boolean).join('\n');
      const key = JSON.stringify([sid, b, m.error, this.wide.has(sid)]);
      if (key === this.key) return;
      if (!moved && this.at !== m.at) this.#leave();
      this.key = key;
      this.at = m.at;
      this.body.replaceChildren(...this.#draw(b, m));
      this.since = Date.now();
      this.lines = b ? this.#lines(b) : null;
    }
    // Lines count as seen once they were on screen long enough to read.
    #leave() {
      if (this.sid && this.lines && Date.now() - this.since > 5000 && document.hasFocus()) this.seen.set(this.sid, new Set(this.lines));
    }
    #lines(b) {
      return [b.now.t, ...b.flow.map((f) => f.st + f.t), ...b.best.map((x) => x.t), ...(b.kept || []).map((k) => k.t)];
    }
    #draw(b, m) {
      const out = [];
      if (m.error) out.push(el('p', 'bad', m.error));
      if (!b) return out;
      const seen = this.seen.get(this.sid);
      const fresh = (n, text) => (seen && !seen.has(text) && n.classList.add('new'), n);
      const link = (n, ref) => {
        if (!ref) return n;
        n.classList.add('go');
        n.title = '대화의 그 자리로 갑니다';
        n.onclick = () => this.visit(ref);
        return n;
      };
      const part = (name, ...nodes) => {
        const s = el('div', 'part');
        s.append(el('div', 'label', name), ...nodes);
        return s;
      };
      if (b.note) {
        const n = part('적어 둔 한 줄', link(el('div', 'text', b.note.t), b.note.ref));
        if (b.note.hit) n.classList.add('hit');
        out.push(n);
      }
      out.push(part('지금', link(fresh(el('div', 'text', b.now.t), b.now.t), b.now.ref)));
      if (b.aim.k !== 'align') {
        const n = part(b.aim.k === 'off' ? '방향이 벗어났습니다' : '방향이 흔들립니다', el('div', 'text', b.aim.t));
        n.classList.add('hit');
        out.push(n);
      }
      if (b.best.length)
        out.push(
          part(
            '정하고 챙길 것',
            ...b.best.map((x) => {
              const row = fresh(el('div', 'best ' + x.k), x.t);
              const t = link(el('div', 'text'), x.ref);
              t.append(el('span', 'tag', BEST[x.k]), ' ', x.t);
              row.append(t);
              if (x.why) row.append(el('div', 'dim', x.why));
              for (const s of x.says || []) {
                const say = el('button', 'btn tiny', '✎ ' + (s.label || '입력 칸에 넣기'));
                say.type = 'button';
                say.title = '입력 칸에 넣습니다. 보내기 전에 고칠 수 있습니다\n\n' + s.t;
                say.onclick = () => this.say(s.t);
                row.append(say, ' ');
              }
              return row;
            })
          )
        );
      // What the person settled and the session has to keep to, however long ago.
      const kept = b.kept || [];
      if (kept.length) out.push(part('정해 둔 것', ...kept.map((k) => link(fresh(el('div', 'text kept', k.t), k.t), k.ref))));
      const step = (f) => {
        const row = link(fresh(el('div', 'step ' + f.st), f.st + f.t), f.ref);
        const g = el('span', 'glyph', STEP[f.st][0]);
        g.title = STEP[f.st][1];
        row.append(g, el('span', '', f.t));
        return row;
      };
      const done = b.flow.filter((f) => f.st === 'done');
      const left = b.flow.filter((f) => f.st !== 'done');
      const open = this.wide.has(this.sid);
      const fold = el('button', 'fold', (open ? '▾' : '▸') + ' 끝난 단계 ' + done.length);
      fold.type = 'button';
      fold.onclick = () => {
        open ? this.wide.delete(this.sid) : this.wide.add(this.sid);
        this.show(this.sid, this.last || m);
      };
      this.last = m;
      out.push(part('단계', ...(done.length ? [fold] : []), ...(open ? done.map(step) : []), ...left.map(step)));
      out.push(part('목적', el('div', 'text', b.purpose)));
      const more = el('details');
      more.append(el('summary', 'dim', '무엇에 기대나 ' + b.sure.length + (b.unseen.length ? ' · 못 본 것 ' + b.unseen.length : '')));
      if (b.aim.k === 'align') more.append(el('div', 'dim', '방향 맞음. ' + b.aim.t));
      for (const s of b.sure) {
        const row = link(el('div', 'text'), s.ref);
        row.append(el('span', 'tag', SURE[s.g]), ' ', s.t);
        more.append(row);
        if (s.close) more.append(el('div', 'dim', '확인하려면: ' + s.close));
      }
      for (const u of b.unseen) {
        const row = el('div', 'text');
        row.append(el('span', 'tag', '못 봄'), ' ', u);
        more.append(row);
      }
      if (b.kept) more.append(el('div', 'dim', '처음부터 내가 한 말과 그 결과, 최근 흐름을 보내 받은 판입니다.'));
      out.push(more);
      return out;
    }
  }
  root.Board = Board;
})(window);
