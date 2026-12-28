'use strict';
// Every session at once: what I said last, what it came to, whose move it is.
// Words can be sent from here, so coming back needs no walk through the tabs.
(function (root, make) {
  const api = make(root);
  if (typeof module === 'object') module.exports = api;
  else Object.assign(root, api);
})(this, function (root) {
  // The person's move first, the one that waited longest on top. Then work in
  // progress, then what rests.
  function rank(t) {
    const s = t.now?.state;
    if (s === 'wait') return 0;
    if (s === 'halt') return 1;
    if (t.unseen && (s === 'done' || s === 'stopped')) return 2;
    if (s === 'work' || s === 'side') return 3;
    if (s === 'closed') return 5;
    return 4;
  }
  const order = (tabs) => [...tabs].sort((a, b) => rank(a) - rank(b) || (rank(a) < 3 ? (a.now?.since || 0) - (b.now?.since || 0) : (b.asked || 0) - (a.asked || 0)));
  // One sentence for what the last words came to. While it works there is no
  // result yet, and an old one would read as the answer.
  function came(t, ask) {
    const s = t.now?.state;
    if (s === 'wait') return ask || '';
    const said = t.said?.at || t.asked || 0;
    if (t.doing && t.doing.at >= Math.max(said, t.told?.at || 0)) return t.doing.text;
    if (t.away && t.away.at > said && t.away.at >= (t.told?.at || 0)) return t.away.text;
    if (t.told && t.told.at >= said) return t.told.text;
    const doing = s === 'work' && t.now.open?.at(-1);
    return doing ? '지금 ' + [doing.name, doing.target || doing.title].filter(Boolean).join(' ') : '';
  }

  // What there is to choose from, and how many questions stand behind this one.
  function picks(ask) {
    const q = ask?.kind === 'question' && ask.questions?.[0];
    if (!q) return '';
    const of = ask.steps?.of || ask.questions.length;
    const more = of > 1 ? '물음 ' + of + '개' + (ask.steps?.done ? ' 가운데 ' + ask.steps.done + '개 답함' : '') : '';
    return [q.options.map((o, i) => i + 1 + ' ' + o.label).join('   '), q.many && '여러 개 고르기', more].filter(Boolean).join(' · ');
  }

  class Over {
    // go(key), say(key, text) -> sent?, draft(key, text?) reads or keeps the words
    constructor(node, { go, say, draft, reviewDraft }) {
      Object.assign(this, { node, go, say, draft, reviewDraft });
      this.rows = new Map();
    }
    #el(tag, cls, text) {
      const n = document.createElement(tag);
      if (cls) n.className = cls;
      if (text) n.textContent = text;
      return n;
    }
    #make(key) {
      const el = this.#el;
      const box = el('article', 'one');
      const head = el('button', 'oneHead');
      head.type = 'button';
      head.title = '이 세션으로 갑니다';
      head.onclick = () => this.go(key);
      const r = { key, box, head, mark: el('span', 'glyph'), name: el('b'), state: el('span', 'st'), place: el('span', 'dim place'), mine: el('div', 'mineLine'), came: el('div', 'came'), picks: el('div', 'dim picks'), hint: el('div', 'hint'), form: el('form', 'oneSay'), words: el('textarea') };
      head.append(r.mark, r.name, r.state, r.place);
      r.words.rows = 1;
      r.words.setAttribute('aria-label', '이 세션에 할 말');
      r.words.oninput = () => {
        this.draft(key, r.words.value);
        if (!r.words.value && !r.review.hidden) {
          r.review.hidden = true;
          r.send.disabled = !!r.busy;
        }
        this.#grow(r.words);
      };
      r.words.onkeydown = (e) => {
        if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229) return;
        e.preventDefault();
        if (!e.repeat) void this.#send(r);
      };
      r.send = el('button', 'btn main', '보내기');
      r.review = el('div', 'draftReview');
      r.review.hidden = true;
      r.form.onsubmit = (e) => {
        e.preventDefault();
        void this.#send(r);
      };
      r.form.append(r.words, r.send, r.review);
      box.append(head, r.mine, r.came, r.picks, r.hint, r.form);
      return r;
    }
    #grow(n) {
      n.style.height = 'auto';
      n.style.height = Math.min(n.scrollHeight + 2, 160) + 'px';
    }
    async #send(r) {
      const text = r.words.value.trim();
      if (!text || r.busy || r.form.hidden || this.rows.get(r.key) !== r) return;
      r.busy = r.send.disabled = true;
      r.send.textContent = '보내는 중…';
      try {
        if (await this.say(r.key, text)) r.words.value = this.draft(r.key);
      } finally {
        r.busy = false;
        r.send.textContent = '보내기';
        this.show(this.last, this.asks);
      }
    }
    // The words of one row changed elsewhere, also while the person is in it.
    fix(key) {
      const r = this.rows.get(key);
      if (!r || r.words.value === this.draft(key)) return;
      r.words.value = this.draft(key);
      this.#grow(r.words);
    }
    show(tabs, asks = {}) {
      this.last = tabs;
      this.asks = asks;
      const W = root.Words;
      // Rows stay where they are while the person writes in one.
      const writing = this.node.contains(document.activeElement) && document.activeElement.tagName === 'TEXTAREA';
      const list = writing ? [...this.rows.keys()].map((k) => tabs.find((t) => t.key === k)).filter(Boolean).concat(tabs.filter((t) => !this.rows.has(t.key))) : order(tabs);
      const next = new Map();
      list.forEach((t, i) => {
        const r = this.rows.get(t.key) || this.#make(t.key);
        next.set(t.key, r);
        const s = W.state(t.now, t.unseen);
        r.box.className = 'one tone-' + s.tone;
        r.mark.textContent = s.mark;
        r.name.textContent = t.name;
        const since = t.now?.state === 'work' ? t.now.since : t.now?.since || t.now?.lastAt;
        r.state.textContent = s.long + (since && t.now.state !== 'closed' ? ' · ' + W.span(Date.now() - since) + (t.now.state === 'work' ? '째' : ' 전') : '');
        r.place.textContent = t.cwd;
        r.mine.textContent = t.said ? W.when(t.said.at) + '  ' + t.said.text : '';
        r.mine.hidden = !t.said;
        const ask = asks[t.sid]?.at(-1);
        r.came.textContent = came(t, ask && (ask.kind === 'question' ? ask.questions?.[0]?.question : [ask.tool, ask.target].filter(Boolean).join(' ')));
        r.came.hidden = !r.came.textContent;
        r.picks.textContent = t.now?.state === 'wait' ? picks(ask) : '';
        r.picks.hidden = !r.picks.textContent;
        r.hint.textContent = t.hint || '';
        r.hint.hidden = !t.hint;
        const able = (t.hands === 'on' || t.hands === 'reach') && t.now?.state !== 'wait';
        r.form.hidden = !able;
        r.words.placeholder = t.now?.state === 'work' ? '작업 중에 끼워 넣을 말' : '다음 지시';
        if (!r.busy) r.send.disabled = !!this.reviewDraft?.(r.review, t, r.words);
        if (document.activeElement !== r.words && !r.busy) r.words.value = this.draft(t.key);
        if (this.node.children[i] !== r.box) this.node.insertBefore(r.box, this.node.children[i] || null);
        this.#grow(r.words);
      });
      for (const [key, r] of this.rows) if (!next.has(key)) r.box.remove();
      this.rows = next;
    }
    focus() {
      this.node.querySelector('.oneHead')?.focus();
    }
  }
  return { Over, over: { order, came, rank, picks } };
});
