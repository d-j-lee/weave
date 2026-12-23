'use strict';
// Gives the person's answer to a question or permission prompt that is open in
// a session. The prompt stays Claude Code's own: this moves its cursor with the
// arrow keys. Before every key it reads the prompt again and goes on only while
// it is the one the person answered, word for word, and it presses Enter only
// with the cursor on what the person chose. Anything unexpected stops here, and
// the terminal is shown as it is.
const { setTimeout: sleep } = require('node:timers/promises');
const { pieces, clean } = require('./typing.cjs');
const { read, permission, question, bare } = require('./ui/prompt.js');

const UP = '\x1b[A';
const DOWN = '\x1b[B';
const RIGHT = '\x1b[C';
const ENTER = '\r';
const TAB = '\t';

class Unsure extends Error {}

// port: write(data), lines() -> the visible screen, look() -> live row read afresh
class Hand {
  // since: when the prompt opened. A later one is another prompt.
  constructor(port, { patience = 2500, step = 40, since = 0 } = {}) {
    Object.assign(this, { port, patience, step, since, pressed: false, foot: false });
  }
  async waits() {
    const row = await this.port.look();
    if (!row || row.watched === false || row.status !== 'waiting') throw new Unsure('질문이 이미 닫혔거나 세션 화면이 아닙니다.');
    if (this.since && row.statusAt !== this.since) throw new Unsure('이 카드 뒤에 다른 창이 열렸습니다.');
    return row;
  }
  async box() {
    return read(await this.port.lines(), this.foot);
  }
  async see(test, why) {
    for (const end = Date.now() + this.patience; ; ) {
      const box = await this.box();
      if (box && test(box)) return box;
      if (Date.now() > end) throw new Unsure(why);
      await sleep(this.step);
    }
  }
  // One key, given only to the prompt that passes `is` right now.
  async key(data, is, why) {
    await this.waits();
    const box = await this.box();
    if (!box || !is(box)) throw new Unsure(why);
    this.port.write(data);
    return box;
  }
  async move(n, is) {
    for (let i = 0; i < 40; i++) {
      const box = await this.see(is, '터미널에 열린 창이 이 카드와 다릅니다.');
      const at = box.options.find((o) => o.on).n;
      if (at === n) return box;
      await this.key(at < n ? DOWN : UP, (b) => is(b) && b.options.some((o) => o.on && o.n === at), '고르는 사이에 창이 바뀌었습니다.');
      await this.see((b) => is(b) && b.options.some((o) => o.on && o.n !== at), '고르는 줄이 움직이지 않습니다.');
    }
    throw new Unsure('고를 줄에 닿지 못했습니다.');
  }
  async enter(is) {
    await this.key(ENTER, is, '고른 줄이 맞는지 확인하지 못했습니다.');
  }
  // The last Enter. From here on this card is spent, whatever is seen next.
  async finish(is, mine) {
    const before = await this.waits();
    await this.key(ENTER, is, '고른 줄이 맞는지 확인하지 못했습니다.');
    this.pressed = true;
    let other = 0;
    for (const end = Date.now() + this.patience * 3; Date.now() < end; await sleep(this.step)) {
      const row = await this.port.look();
      if (row && (['busy', 'idle'].includes(row.status) || (row.status === 'waiting' && row.statusAt !== before.statusAt))) return;
      // The next prompt can take its place without a pause. One look can catch
      // the screen half drawn.
      const box = read(await this.port.lines());
      other = box && !mine(box) ? other + 1 : 0;
      if (other > 2) return;
    }
    throw new Unsure('답이 들어갔는지 확인하지 못했습니다.');
  }
}

// choices: one per question, { picked: [label], own: '' }
function problem(questions, choices) {
  if (!questions.length || questions.length !== choices?.length) return '질문과 답의 수가 다릅니다.';
  for (const [i, q] of questions.entries()) {
    const { picked = [], own = '' } = choices[i];
    if (!q.options.length || picked.some((p) => !q.options.some((o) => o.label === p))) return '고른 답이 선택지에 없습니다.';
    if (own && (q.many || picked.length)) return '직접 쓴 답은 하나만 고르는 질문에서 따로 보낼 수 있습니다.';
    if (questions.some((o, k) => k < i && bare(o.question) === bare(q.question))) return '같은 질문이 둘이라 구분하지 못합니다. 터미널에서 답하세요.';
    if (/[\r\n]/.test(own.trim()) || own.length > 2000) return '직접 쓴 답은 한 줄로 적어 주세요. 길면 터미널에서 답하세요.';
    if (!own.trim() && (q.many ? !picked.length : picked.length !== 1)) return '「' + (q.header || q.question) + '」 의 답을 고르세요.';
  }
  return '';
}
// The words an answer goes in as, in the order the prompt lists them.
const given = (q, { picked = [], own = '' }) => (own.trim() ? clean(own).trim() : q.options.map((o) => o.label).filter((l) => picked.includes(l)).join(', '));

// Ticked are these and nothing else, not words of the person's own that the
// card never showed either.
const only = (q, box, picked) => q.options.every((o, k) => box.options[k].set === picked.includes(o.label)) && !box.options[q.options.length].set && /^Type something/.test(box.options[q.options.length].text);

async function answer(questions, choices, port, options) {
  const wrong = problem(questions, choices);
  if (wrong) return { done: false, reason: wrong };
  const hand = new Hand(port, options);
  // Several questions end with a page that repeats every answer. One with
  // several picks ends on a line of its own.
  const review = questions.length > 1 || questions[0].many;
  return attempt(hand, async () => {
    for (const [i, q] of questions.entries()) {
      const is = (box) => question(q, box);
      const { picked = [], own = '' } = choices[i];
      const last = !review && i === questions.length - 1;
      const enter = (test) => (last ? hand.finish(test, is) : hand.enter(test));
      if (q.many) {
        for (const [k, o] of q.options.entries()) {
          const want = picked.includes(o.label);
          const box = await hand.see((b) => is(b) && b.options[k].set !== undefined, '선택지의 표시를 읽지 못했습니다.');
          if (box.options[k].set === want) continue;
          await hand.move(k + 1, is);
          await hand.enter((b) => is(b) && b.options[k].on && b.options[k].set !== want);
          await hand.see((b) => is(b) && b.options[k].set === want, '「' + o.label + '」 이 골라졌는지 확인하지 못했습니다.');
        }
        // On the line for own words the arrow does not go on.
        if ((await hand.see(is, '터미널에 열린 창이 이 카드와 다릅니다.')).options.at(-1).on) await hand.move(1, is);
        await hand.key(RIGHT, (b) => is(b) && only(q, b, picked), '고른 것이 화면과 다릅니다.');
      } else if (own.trim()) {
        const text = clean(own).trim();
        const k = q.options.length;
        await hand.move(k + 1, is);
        for (const piece of pieces(text)) await hand.key(piece, (b) => is(b) && b.options[k].on, '쓰는 사이에 창이 바뀌었습니다.');
        const written = (b) => is(b) && b.options[k].on && bare(b.options[k].full) === bare(text);
        await hand.see(written, '쓴 답이 화면에 보이지 않습니다.');
        await enter(written);
      } else {
        const k = q.options.findIndex((o) => o.label === picked[0]);
        await hand.move(k + 1, is);
        await enter((b) => is(b) && b.options[k].on);
      }
    }
    if (!review) return;
    if (questions.length === 1) {
      const [q] = questions;
      const mine = (b) => question(q, b) && only(q, b, choices[0].picked);
      hand.foot = true;
      await hand.see(mine, '답을 보내는 줄에 닿지 못했습니다.');
      return hand.finish(mine, mine);
    }
    const all = bare(questions.map((q, i) => q.header + ': ' + given(q, choices[i])).join(''));
    const page = (b) => b.options[0].text === 'Submit answers' && b.options[1]?.text === 'Cancel';
    await hand.see(page, '고른 답을 모아 보는 화면이 나오지 않았습니다.');
    const mine = (b) => page(b) && bare(b.asks).endsWith(all);
    await hand.see(mine, '모아 보는 화면의 답이 고른 것과 다릅니다.');
    await hand.finish((b) => mine(b) && b.options[0].on, mine);
  });
}

// Once, for exactly what the card shows. Wider choices stay in the terminal on
// purpose.
// A reason goes in with the refusal itself, so Claude carries on from it.
async function decide(ask, { allow, reason = '' }, port, options) {
  const text = clean(String(reason)).replace(/\s+/g, ' ').trim().slice(0, 2000);
  const hand = new Hand(port, options);
  return attempt(hand, async () => {
    const is = (box) => permission(ask, box);
    const box = await hand.see(is, '터미널에 열린 창이 이 카드와 다릅니다.');
    const k = allow ? box.options.findIndex((o) => o.text === 'Yes') : box.options.length - 1;
    const on = (want) => (b) => is(b) && b.options[k]?.on && bare(b.options[k].full) === bare(want);
    await hand.move(k + 1, is);
    if (allow || !text) return hand.finish(on(allow ? 'Yes' : 'No'), is);
    await hand.key(TAB, on('No'), '고른 줄이 맞는지 확인하지 못했습니다.');
    const field = 'No, and tell Claude what to do differently';
    await hand.see(on(field), '까닭을 적는 칸이 열리지 않았습니다.');
    for (const piece of pieces(text)) await hand.key(piece, (b) => is(b) && b.options[k]?.on, '쓰는 사이에 창이 바뀌었습니다.');
    await hand.see(on('No, ' + text), '적은 까닭이 화면에 보이지 않습니다.');
    await hand.finish(on('No, ' + text), is);
  });
}

async function attempt(hand, work) {
  try {
    await work();
    return { done: true, spent: true };
  } catch (error) {
    if (!(error instanceof Unsure)) throw error;
    return { done: false, stopped: true, spent: hand.pressed, reason: error.message + ' 터미널에서 이어서 답하세요.' };
  }
}

module.exports = { answer, decide, problem };
