'use strict';
// Reaches a session where it already runs, in a terminal the person opened.
// Nothing is moved and nothing is installed: the window is read, and keys are
// added to its keyboard the way the person's own would be.
const { fork } = require('node:child_process');
const path = require('node:path');

const WHY = {
  denied: '관리자 권한으로 띄운 터미널이라 여기서 닿을 수 없습니다.',
  gone: '그 세션이 방금 닫혔습니다.',
  none: '그 터미널의 화면을 읽지 못했습니다.',
  busy: '그 터미널을 지금 다른 프로그램이 쓰고 있습니다.',
  part: '글이 다 들어가지 않았습니다. 그 터미널을 확인하세요.',
  fault: '터미널에 닿지 못했습니다.',
  late: '이 PC 가 바빠 제때 넣지 못했습니다.',
};

class Reach {
  constructor({ start = () => fork(path.join(__dirname, 'console.cjs'), [], { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] }), patience = 8000, birth = 20000 } = {}) {
    Object.assign(this, { start, patience, birth });
    this.waiting = new Map();
    this.id = 0;
  }
  // Closing the very window it is reading can take the helper along. The next
  // request starts another. Keys are never repeated: they may have arrived.
  #child() {
    if (this.child) return this.child;
    const child = (this.child = this.start());
    child.on('message', (m) => {
      // On a busy PC it takes long to start. Only from now on is it slow.
      if (m.ready) {
        child.awake = true;
        for (const w of this.waiting.values()) this.#watch(w, child);
        return;
      }
      const w = this.waiting.get(m.id);
      if (!w) return;
      this.waiting.delete(m.id);
      clearTimeout(w.timer);
      if (m.error) w.reject(Object.assign(new Error(WHY[m.error] || WHY.fault), { code: m.error, detail: m.detail }));
      else w.resolve(m.value);
    });
    const end = () => {
      if (this.child !== child) return;
      this.child = null;
      for (const w of this.waiting.values()) {
        clearTimeout(w.timer);
        w.reject(Object.assign(new Error(WHY.fault), { code: 'fault' }));
      }
      this.waiting.clear();
    };
    child.end = end;
    child.on('exit', end);
    child.on('error', end);
    return child;
  }
  // A helper that hangs would hold every later request. The console of a session
  // that just started can take almost three seconds for a single look.
  #watch(w, child) {
    clearTimeout(w.timer);
    w.timer = setTimeout(() => child.kill(), child.awake ? this.patience : this.birth);
  }
  #ask(call, row, more) {
    return new Promise((resolve, reject) => {
      if (!row?.pid || !row.born) return reject(Object.assign(new Error(WHY.gone), { code: 'gone' }));
      const id = ++this.id;
      const child = this.#child();
      const w = { resolve, reject };
      this.waiting.set(id, w);
      this.#watch(w, child);
      child.send({ id, call, pid: row.pid, born: row.born, ...more }, (error) => error && child.kill());
    });
  }
  look(row, colour = false) {
    return this.#ask('look', row, { colour });
  }
  // Keys that go in only while the screen shows what is wanted. Without keys it
  // only says whether it does.
  // -> { done } or { done: false, frame }
  step(row, want, data) {
    return this.#ask('step', row, { want, data });
  }
  // Keys of the person's own, as they are pressed, and only while they are fresh.
  keys(row, data, fresh = 500) {
    const at = Date.now();
    return this.#ask('keys', row, { data, at, until: at + fresh });
  }
  dispose() {
    const { child } = this;
    child?.disconnect();
    // Nobody waits for an answer that cannot come any more.
    child?.end();
    this.child = null;
  }
}

module.exports = { Reach };
