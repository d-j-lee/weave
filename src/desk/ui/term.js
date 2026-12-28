'use strict';
// One live terminal per connected session. Each stays the size of the stage
// while the conversation covers it, so turning to it never reflows the session.
(function (root) {
  const { look, copies } = root.TerminalLook || {};
  // A line as text. On the input line, faint letters are only a
  // suggestion. The options of a prompt are never touched.
  function plain(line) {
    const text = line?.translateToString(true) ?? '';
    if (!/^\s*❯/.test(text) || /^\s*❯\s*\d+\./.test(text)) return text;
    let out = '';
    for (let x = 0; x < line.length; x++) {
      const c = line.getCell(x);
      if (c.getWidth()) out += c.isDim() ? ' ' : c.getChars() || ' ';
    }
    return out.trimEnd();
  }
  class Terms {
    constructor(node, { type, size, copy, flip, pick }) {
      Object.assign(this, { node, type, size, copy, flip, pick });
      this.all = new Map();
      this.letters = 14;
      new ResizeObserver(() => this.fit()).observe(node);
    }
    #make(key) {
      const box = document.createElement('div');
      box.className = 'screen';
      box.dataset.key = key;
      this.node.append(box);
      const term = new Terminal({
        ...look(this.letters),
        cursorBlink: true,
        cursorInactiveStyle: 'outline',
        allowProposedApi: false,
      });
      const fit = new FitAddon.FitAddon();
      term.loadAddon(fit);
      term.open(box);
      term.onData((data) => this.type(key, data));
      term.attachCustomKeyEventHandler((e) => {
        if (e.ctrlKey && !e.altKey && (e.code === 'Backquote' || /^Digit[1-9]$/.test(e.code) || e.code === 'KeyT' || e.code === 'KeyH' || e.code === 'KeyJ')) return false;
        if (copies(e)) {
          this.copy(term.getSelection());
          return false;
        }
        // Let the browser paste, so the terminal gets it as pasted text.
        if (e.ctrlKey && !e.shiftKey && !e.altKey && e.code === 'KeyV') return false;
        return true;
      });
      const it = { key, box, term, fit };
      this.all.set(key, it);
      // The tab can be on screen before its session gets a terminal.
      box.classList.toggle('front', key === this.front);
      return it;
    }
    write({ key, reset, data }) {
      const it = this.all.get(key) || this.#make(key);
      if (reset) it.term.reset();
      if (it.mirror) {
        it.mirror = false;
        it.box.classList.remove('stale', 'mirror');
        it.term.options.fontSize = this.letters;
      }
      if (data) it.term.write(data);
      if (reset) this.fit();
    }
    // A terminal that lives in another window. It keeps the size it has there,
    // so the letters give way instead.
    paint({ key, cols, rows, data, stale }) {
      const it = this.all.get(key) || this.#make(key);
      it.box.classList.toggle('stale', !!stale);
      if (stale) return;
      if (!it.mirror) {
        it.mirror = true;
        it.box.classList.add('mirror');
        it.term.reset();
        // What is pasted here must arrive there marked as pasted.
        it.term.write('\x1b[?2004h');
        this.fit();
        // It was asked for before it was there.
        if (this.wanted === key) it.term.focus();
      }
      if (it.term.cols !== cols || it.term.rows !== rows) {
        it.term.resize(cols, rows);
        this.fit();
      }
      it.term.write(data);
    }
    keep(keys) {
      for (const [key, it] of this.all)
        if (!keys.has(key)) {
          it.term.dispose();
          it.box.remove();
          this.all.delete(key);
        }
    }
    show(key) {
      this.front = key;
      for (const it of this.all.values()) it.box.classList.toggle('front', it.key === key);
      this.fit();
    }
    // The visible lines, once everything received so far has been drawn.
    read(key) {
      const it = this.all.get(key);
      if (!it) return Promise.resolve(null);
      return new Promise((done) =>
        it.term.write('', () => {
          const b = it.term.buffer.active;
          const out = [];
          for (let y = 0; y < it.term.rows; y++) out.push(plain(b.getLine(b.baseY + y)));
          done(out);
        })
      );
    }
    // The size of the letters is set in the workspace, for both screens.
    letter(size) {
      if (size === this.letters) return;
      this.letters = size;
      for (const it of this.all.values()) it.term.options.fontSize = size;
      this.fit();
    }
    has(key) {
      return this.all.has(key);
    }
    focus() {
      this.wanted = this.front;
      this.all.get(this.front)?.term.focus();
    }
    blur() {
      this.wanted = '';
      this.all.get(this.front)?.term.blur();
    }
    fit() {
      const it = this.all.get(this.front);
      if (!it || !this.node.clientHeight) return;
      if (it.mirror) {
        const screen = it.box.querySelector('.xterm-screen');
        if (!screen?.offsetWidth) return;
        const now = it.term.options.fontSize;
        const room = Math.min((it.box.clientWidth - 16) / screen.offsetWidth, it.box.clientHeight / screen.offsetHeight);
        const size = Math.max(7, Math.min(this.letters, Math.floor(now * room * 2) / 2));
        if (size !== now) it.term.options.fontSize = size;
        return;
      }
      const d = it.fit.proposeDimensions();
      if (!d || !(d.cols >= 20) || !(d.rows >= 5)) return;
      if (d.cols !== it.term.cols || d.rows !== it.term.rows) it.term.resize(d.cols, d.rows);
      this.size(it.key, d.cols, d.rows);
    }
  }
  root.Terms = Terms;
})(window);
