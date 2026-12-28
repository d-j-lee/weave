'use strict';
// The open question or permission of the session on screen, in full, where the
// person can answer it.
(function (root) {
  const W = root.Words;
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== '') n.textContent = text;
    return n;
  };
  // A card can appear under a moving pointer. Give the eye a moment first.
  const settle = 700;
  const composing = (e) => e.isComposing || e.keyCode === 229;
  // Characters that hide or reorder what is around them are written out.
  // An emoji comes from a window as a mark without a name.
  const plain = (s) => String(s).replace(/\ufffd/g, '□').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, (c) => (c === '\r' ? '' : '⟨U+' + c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0') + '⟩'));

  class Card {
    // act(ask, reply) sends it and resolves when the prompt has taken it.
    constructor(node, { act, terminal }) {
      Object.assign(this, { node, act, terminal });
      this.kept = new Map(); // ask id -> what the person has chosen so far
      this.id = '';
      this.busy = false;
      this.visible = true;
    }
    // Keep the choices and the input in place behind another view. Only
    // time in sight counts, and a press from the previous visit is spent.
    expose(visible) {
      if (visible === this.visible) return;
      this.visible = visible;
      this.pause();
    }
    pause() {
      if (this.press) this.press.ready = false;
      this.readyAt = this.visible ? performance.now() + settle : Infinity;
    }
    show(ask, note = '') {
      const id = ask ? ask.id : '';
      this.note = note;
      if (id === this.id) return;
      this.id = id;
      this.node.hidden = !ask;
      if (!ask) return this.node.replaceChildren();
      // What is ticked in the terminal already is ticked here.
      if (!this.kept.has(id)) this.kept.set(id, { picked: ask.seen ? ask.questions.map((q) => q.options.filter((o) => o.set).map((o) => o.label)) : [], own: [], reason: '' });
      this.draw(ask, this.kept.get(id));
    }
    draw(ask, state) {
      const head = el('div', 'label');
      const { of = 1, done = 0 } = ask.steps || {};
      head.append(ask.review ? '고른 답 보내기 ' : ask.kind === 'question' ? '질문에 답하기 ' + (of > 1 ? '· 물음 ' + of + '개' + (done ? ' 가운데 ' + done + '개 답함 ' : ' ') : '') : (ask.by ? ask.by + ' 에이전트가 ' : '') + '허락을 구합니다 ', el('time', '', W.clock(ask.at)));
      const body = el('div', 'cardBody');
      const foot = el('div', 'cardFoot');
      const say = el('span', 'cardSay');
      const see = el('button', 'btn', '터미널에서 보기');
      see.type = 'button';
      see.onclick = () => this.terminal();
      const send = async (reply, button) => {
        if (this.busy || this.id !== ask.id || !this.node.contains(button) || performance.now() < this.readyAt) return;
        for (const b of this.node.querySelectorAll('button, input')) b.disabled = true;
        button.textContent = '전하는 중…';
        this.busy = true;
        const r = await this.act(ask, reply);
        this.busy = false;
        if (this.id !== ask.id) return;
        if (r?.done) say.textContent = '전했습니다';
        else {
          say.className = 'cardSay bad';
          this.draw(ask, state);
          this.node.querySelector('.cardSay').textContent = r?.reason || '전하지 못했습니다.';
        }
      };
      if (ask.review) this.review(ask, body, foot, send);
      else if (ask.kind === 'question') this.question(ask, state, body, foot, send);
      else this.permission(ask, state, body, foot, send);
      foot.append(say, see);
      this.node.replaceChildren(head, body, foot);
      this.pause();
    }
    button(text, cls, act) {
      const b = el('button', 'btn ' + cls, text);
      b.type = 'button';
      // A tap must start after the pause and finish on the very same button.
      // Touch can keep delivering events to it even after the finger moves off.
      b.onpointerdown = (e) => {
        this.press = { button: b, id: e.pointerId, ready: e.button === 0 && e.timeStamp >= this.readyAt };
      };
      b.onpointerup = (e) => {
        const p = this.press;
        if (p) p.up = p.button === b && p.id === e.pointerId && (!e.isTrusted || b.contains(document.elementFromPoint(e.clientX, e.clientY)));
      };
      b.onpointercancel = () => (this.press = null);
      b.onkeydown = (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        this.press = null;
        if (composing(e) || e.repeat || e.timeStamp < this.readyAt) e.preventDefault();
      };
      b.onclick = (e) => {
        const p = this.press;
        this.press = null;
        // Keyboard and assistive activation have no pointer sequence.
        if (p || e.detail || e.pointerType) {
          if (!p?.ready || !p.up || p.button !== b || (e.pointerType && p.id !== e.pointerId)) return;
        }
        act(b);
      };
      return b;
    }
    enter(e, button) {
      if (e.key !== 'Enter' || composing(e)) return;
      e.preventDefault();
      if (!e.repeat && e.timeStamp >= this.readyAt && !button.disabled) {
        this.press = null;
        button.click();
      }
    }
    // The page that ends several questions. Sending them is a step of its own.
    review(ask, body, foot, send) {
      body.append(...ask.review.map((l) => el('div', 'what', plain(l))));
      foot.append(this.button('이대로 보내기', 'main', (b) => send({}, b)), el('span', 'dim', '고치려면 터미널에서 ← 로 돌아갑니다'));
    }
    question(ask, state, body, foot, send) {
      const go = this.button(ask.steps?.of > 1 ? '답하고 다음으로' : '이대로 답하기', 'main', (b) => send({ choices: ask.questions.map((_, i) => ({ picked: state.own[i]?.trim() ? [] : state.picked[i] || [], own: state.own[i] || '' })) }, b));
      const ready = () => (go.disabled = !ask.questions.every((_, i) => state.own[i]?.trim() || state.picked[i]?.length));
      const best = /\s*\((?:Recommended|권장|추천)\)\s*$/i;
      ask.questions.forEach((q, i) => {
        const box = el('fieldset', 'q');
        const title = el('legend', 'qt');
        if (q.header) title.append(el('span', 'tag', q.header), ' ');
        root.Md.line(document, title, plain(q.question));
        box.append(title);
        if (q.many) box.append(el('div', 'dim', '여러 개를 고를 수 있습니다'));
        for (const o of q.options) {
          const row = el('label', 'choice');
          const input = el('input');
          input.type = q.many ? 'checkbox' : 'radio';
          input.name = ask.id + i;
          input.checked = !!state.picked[i]?.includes(o.label);
          input.onchange = () => {
            const had = state.picked[i] || [];
            state.picked[i] = q.many ? (input.checked ? [...had, o.label] : had.filter((x) => x !== o.label)) : [o.label];
            if (!q.many && own) own.value = state.own[i] = '';
            ready();
          };
          const text = el('span');
          text.append(root.Md.line(document, el('b'), plain(o.label.replace(best, ''))));
          if (best.test(o.label)) text.append(' ', el('span', 'tag', '권장'));
          if (o.about) text.append(root.Md.line(document, el('span', 'about'), plain(o.about)));
          if (o.preview) text.append(el('pre', 'code', plain(o.preview)));
          row.append(input, text);
          box.append(row);
        }
        let own = null;
        if (!q.many) {
          own = el('input', 'own');
          own.type = 'text';
          own.placeholder = '직접 쓰기';
          own.value = state.own[i] || '';
          own.oninput = () => {
            state.own[i] = own.value;
            if (own.value.trim()) {
              state.picked[i] = [];
              for (const r of box.querySelectorAll('input[type=radio]')) r.checked = false;
            }
            ready();
          };
          own.onkeydown = (e) => this.enter(e, go);
          box.append(own);
        }
        body.append(box);
      });
      ready();
      foot.append(go);
    }
    permission(ask, state, body, foot, send) {
      const what = el('div', 'what');
      what.append(el('b', '', ask.tool), ' ', plain(ask.target));
      if (ask.server) what.append(' ', el('span', 'dim', ask.server));
      body.append(what);
      if (ask.file) body.append(el('div', 'dim path', plain(ask.file)));
      if (ask.edit) {
        const before = el('pre', 'code gone', plain(ask.edit.before));
        const after = el('pre', 'code new', plain(ask.edit.after));
        body.append(before, after);
      } else body.append(el('pre', 'code', plain(ask.body)));
      if (this.note) body.append(el('div', 'rest', '터미널의 안내: ' + plain(this.note)));
      // Everything else that would be allowed with it.
      for (const [name, value] of ask.rest || []) {
        const row = el('div', 'rest');
        row.append(el('b', '', name), ' ', plain(value));
        body.append(row);
      }
      const reason = el('input', 'own');
      reason.type = 'text';
      reason.placeholder = '거절하는 까닭이나 대신 할 일. 거절과 함께 전해져 세션이 바로 따릅니다';
      reason.value = state.reason;
      reason.oninput = () => (state.reason = reason.value);
      reason.onkeydown = (e) => this.enter(e, no);
      const yes = this.button('이번 한 번 허락', '', (b) => send({ allow: true }, b));
      const no = this.button('거절', '', (b) => send({ allow: false, reason: state.reason.trim() }, b));
      body.append(reason);
      foot.append(yes, no, el('span', 'dim', '앞으로도 허락하기는 터미널에서 고릅니다'));
    }
  }
  root.Card = Card;
})(window);
