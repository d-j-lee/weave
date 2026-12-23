'use strict';
// Answers a question that stands in a terminal of the person's own, one page at
// a time. Claude Code takes the number of a line as the choice of that line,
// wherever its cursor stands. So a choice is one key, given in the same look
// that finds the page to be the very one the person answered. There is no
// cursor to move and no second key that could meet something else.
//
// Words of the person's own go in as pasted text. Pasted text is never read as
// a choice: from any line it lands on the line for own words.
const { setTimeout: sleep } = require('node:timers/promises');
const { clean } = require('./typing.cjs');
const { problem } = require('./answer.cjs');
const { read, exact, sheet, page, leaf, wrote } = require('./ui/prompt.js');

const UP = '\x1b[A';
const RIGHT = '\x1b[C';
const ENTER = '\r';
const most = 300; // Longer words of one's own do not fit the box of a small window.
const signs = new Intl.Segmenter('ko', { granularity: 'grapheme' });
// Small enough to stay text: a long paste is shown as a mark for it.
function pastes(text, size = 40) {
  const out = [];
  let part = '';
  for (const { segment } of signs.segment(text)) {
    part += segment;
    if (part.length >= size) {
      out.push(part);
      part = '';
    }
  }
  if (part) out.push(part);
  return out;
}

class Unsure extends Error {}
// Nothing of ours went in yet, and the window moved: a key of someone else
// waits there unread, or was drawn this moment. The page is read anew.
class Again extends Unsure {}
const OTHER = '터미널에 열린 창이 이 카드와 다릅니다.';
const CHANGED = '답하는 사이에 창이 바뀌었습니다.';
const UNSEEN = '답이 들어갔는지 확인하지 못했습니다.';
const THEIRS = '그 터미널에서 다른 키가 눌려 멈췄습니다.';

// ask: what `tells` made of the window · choice: { picked: [label], own }
// port: view() -> { lines, held } the visible screen, and whether a key waits
//       there unread, look() -> live row read afresh, press(data, box) -> true
//       when it went in, which it does only while that very box stands there,
//       'held' when a key waits there unread. Throws with a code when nobody
//       can say.
// settle: how long a window has to stand before what a key did is on it
// -> { done, spent, reason }. spent: something went in, so this card is over.
async function turn(ask, choice, port, { since = 0, patience = 2500, step = 30, calm = 120, settle = 350 } = {}) {
  if (!ask.page) return { done: false, reason: '이 창은 터미널에서만 답할 수 있습니다.' };
  const [q] = ask.questions;
  const { picked = [], own = '' } = choice || {};
  const text = clean(String(own)).trim();
  const wrong = ask.review ? '' : own && !text ? '직접 쓴 답이 비어 있습니다.' : problem([q], [{ picked, own: text }]) || (text.length > most ? '직접 쓴 답이 깁니다. 터미널에서 답하세요.' : '');
  if (wrong) return { done: false, reason: wrong };

  let sent = false;
  let foot = false; // On the line below the options that gives the answer.
  const ours = (box) => sheet(box) === ask.sheet;
  const last = (box) => box.options.at(-1);
  // What the screen shows is only true while no key waits unread. Until one of
  // ours went in such a key is the person's.
  async function look() {
    const { lines, held } = await port.view();
    if (held && !sent) throw new Again(THEIRS);
    const box = read(lines, foot);
    return box && { ...box, held };
  }
  async function see(test, why, ms = patience) {
    for (const end = Date.now() + ms; ; await sleep(step)) {
      const box = await look();
      // What ours did is there to see, so the key that waits is not ours.
      if (box && test(box) && box.held) throw new Unsure(THEIRS);
      if (box && test(box)) return box;
      if (Date.now() > end) throw new Unsure(why);
    }
  }
  const open = (row) => row && row.status === 'waiting' && (!since || row.statusAt === since);
  async function key(data, test, why = CHANGED) {
    const row = await port.look();
    if (!open(row)) throw new Unsure(row ? '질문이 이미 닫혔습니다.' : '세션이 떠 있는지 확인하지 못했습니다.');
    const box = await look();
    if (box?.held) throw new Unsure(THEIRS);
    if (!box || !test(box)) throw new (sent ? Unsure : Again)(why);
    let went;
    try {
      went = await port.press(data, box);
    } catch (error) {
      if (!error.code) throw error;
      if (!['fault', 'part'].includes(error.code)) throw new Unsure(error.message);
      sent = true;
      throw new Unsure('마지막 키가 들어갔는지 모릅니다.');
    }
    // What the person pressed there is not on screen yet. It may change the
    // very thing this key is for.
    if (went === 'held') throw new (sent ? Unsure : Again)(THEIRS);
    if (!went) throw new (sent ? Unsure : Again)(why);
    sent = true;
  }
  // Someone pressed a key there. What it does shows a moment after it is read.
  // So nothing follows until no key waits unread and the window has stood
  // unchanged for a while.
  async function quiet() {
    let was = null;
    let from = 0;
    for (const end = Date.now() + patience * 2; Date.now() < end; await sleep(step)) {
      const { lines, held } = await port.view();
      const box = held ? null : read(lines, foot);
      const now = box ? exact(box) : '';
      if (now !== was) [was, from] = [now, Date.now()];
      else if (now && Date.now() - from >= settle) return;
    }
    throw new Unsure(THEIRS);
  }
  // What came of the last key. Only the session itself can say that an answer
  // was given: it goes on. Between several questions another one stands there,
  // stays there, and the mark of this one has appeared, of this one alone.
  async function gone() {
    const final = ask.review || ask.steps.of === 1;
    let was = '';
    let from = 0;
    for (const end = Date.now() + patience * 3; Date.now() < end; await sleep(step)) {
      // Not to be found for a moment is not the same as going on.
      const row = await port.look();
      if (row && !open(row)) return;
      const box = final ? null : read((await port.view()).lines);
      const now = box && !ours(box) && leaf(box);
      // One look can catch the screen half drawn, or a key still on its way.
      const state = now ? sheet(box) + now.flags : '';
      if (state !== was) [was, from] = [state, Date.now()];
      if (!state || Date.now() - from < settle) continue;
      if (q.many) return;
      const on = now.flags.filter((f, i) => f && !ask.flags[i]).length;
      const off = now.flags.some((f, i) => !f && ask.flags[i]);
      // Back from the last page to change an answer: every mark is there before.
      if (!off && now.flags.length === ask.flags.length && (on === 1 || ask.flags.every(Boolean))) return;
      break;
    }
    throw new Unsure(UNSEEN);
  }

  async function answer() {
    // Exactly the page of the card, and standing still: what the person pressed
    // there a moment ago is drawn by then.
    const first = exact(await see((b) => page(b) === ask.page, OTHER, 400));
    await sleep(calm);
    let begun = false;
    const press = async (data, test) => {
      await key(data, (b) => ours(b) && (begun || exact(b) === first) && test(b));
      begun = true;
    };
    if (ask.review) return press('1', (b) => b.options[0].text === 'Submit answers');
    if (text) {
      const box = await see(ours, OTHER);
      // The box grows by the rows the words take, the first one is there already.
      // What scrolls out of the window cannot be checked.
      if (Math.ceil((text.length * 2) / Math.max(20, box.width - 9)) - 1 > box.rows - box.height) throw new Unsure('직접 쓴 답이 이 창에 다 보이지 않습니다.');
      let done = '';
      for (const piece of pastes(text)) {
        await press('\x1b[200~' + piece + '\x1b[201~', (b) => wrote(b, done) && (!done || last(b).on));
        done += piece;
        await see((b) => ours(b) && last(b).on && wrote(b, done), '쓴 답이 화면에 보이지 않습니다.');
      }
      await sleep(calm);
      return press(ENTER, (b) => last(b).on && wrote(b, text));
    }
    // On the line for own words a number would be written there. The arrow only
    // leaves that line: which line is chosen never depends on where it lands.
    if (last(await see(ours, OTHER)).on) {
      await press(UP, (b) => last(b).on && wrote(b, ''));
      await see((b) => ours(b) && !last(b).on, '고르는 줄로 돌아가지 못했습니다.');
      await sleep(calm);
    }
    if (!q.many) return press(String(q.options.findIndex((o) => o.label === picked[0]) + 1), (b) => !last(b).on);
    const want = q.options.map((o) => picked.includes(o.label));
    for (const [k, on] of want.entries()) {
      if ((await see(ours, CHANGED)).options[k].set === on) continue;
      await press(String(k + 1), (b) => !last(b).on && b.options[k].set !== on);
      await see((b) => ours(b) && b.options[k].set === on, '「' + q.options[k].label + '」 이 골라졌는지 확인하지 못했습니다.');
    }
    // Nothing but these, not words written on the last line meanwhile either.
    const all = (b) => !last(b).on && last(b).set === false && wrote(b, '') && want.every((on, k) => b.options[k].set === on);
    await press(RIGHT, all);
    // Alone it has no page to look the answer over, only a line that gives it.
    if (ask.steps.of > 1) return;
    foot = true;
    await see((b) => ours(b) && all(b), '답을 보내는 줄에 닿지 못했습니다.');
    await sleep(calm);
    await press(ENTER, all);
  }

  try {
    for (let again = 0; ; again++) {
      try {
        await answer();
        break;
      } catch (error) {
        // Before anything went in the page is read anew, from the start. If it
        // is another one by then, that ends it.
        if (!(error instanceof Again) || again > 3) throw error;
        await quiet();
      }
    }
    await gone();
    return { done: true, spent: true };
  } catch (error) {
    if (!(error instanceof Unsure)) throw error;
    return { done: false, stopped: true, spent: sent, reason: error.message + ' 터미널에서 이어서 답하세요.' };
  }
}

module.exports = { turn, pastes };
