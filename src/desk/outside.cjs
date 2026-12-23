'use strict';
// Types into a terminal the desk did not open. Between a look and a key the
// person can type there too and a prompt can open. So a key never follows from
// an earlier look: each goes in only if, in that very moment, the input line
// holds what the desk put there and nothing else.
const { entry, shows, part, read } = require('./ui/prompt.js');
const { pieces } = require('./typing.cjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const NO_LINE = '세션의 입력 줄이 보이지 않습니다. 그 터미널에 창이나 메뉴가 떠 있는지 확인하세요.';
const THEIRS = '터미널에 쓰다 만 글이 있습니다. 보내거나 지운 뒤 다시 보내세요.';
const CHANGED = '치는 사이에 그 터미널의 입력 줄이 달라져 멈췄습니다.';
const HELD = '그 터미널이 앞의 입력을 아직 처리하지 못해 멈췄습니다.';
const SPACE = ' 글 앞에 빈칸이 하나 남아 있을 수 있습니다.';
const blank = (box) => !box.rows.join('').trim();
const bare = (box) => box.rows.join('').replace(/\s/g, '');
// Outside every emoji looks the same, so these words cannot be told from others.
const faceless = (text) => /[\ud800-\udbff]|\ufffd/.test(text);

// row() -> the live row of that process, or null
function outside(reach, row, { patience = 12000, still = 100, lost = 2000, settle = 350 } = {}) {
  // The list of running sessions can be unreadable for an instant.
  async function live() {
    for (const end = Date.now() + lost; ; ) {
      const r = row();
      if (r || Date.now() > end) return r;
      await sleep(50);
    }
  }
  const see = async () => reach.look(await live());
  let flying = false; // A key was on its way when something broke.
  async function step(want, data) {
    const r = await live();
    flying = !!data;
    const got = await reach.step(r, want, data);
    flying = false;
    return got;
  }
  // Only these can happen after a key has gone in.
  const arriving = (error) => flying && ['fault', 'part'].includes(error.code);
  let laid = ''; // What this call has typed so far.
  // The screen follows the keys a moment later. Try until it has caught up.
  // `calm`: what a person types shows a moment later too. A key that acts on the
  // whole line waits until the line has stood like this for a while.
  async function when(want, data, ms, { stop = () => '', calm = false } = {}) {
    let was = '';
    let since = 0;
    // Keys that are not read yet pass in a moment.
    const least = Date.now() + 500;
    for (const end = Date.now() + ms; ; ) {
      if (!(await live())) return { why: '세션이 떠 있는지 확인하지 못했습니다.' };
      const why = stop();
      if (why) return { why };
      let got = await step(want, calm ? '' : data);
      if (got.done && calm) {
        await sleep(still);
        got = stop() ? { done: false, why: stop(), frame: { lines: [] } } : await step(want, data);
      }
      if (got.done || (Date.now() > end && !(got.held && Date.now() < least))) return got;
      // Another line than ours that has stood for this long stays another one.
      const now = settled(got);
      if (now !== was) [was, since] = [now, Date.now()];
      else if (now && Date.now() - since > settle * 8) return got;
      await sleep(15);
    }
  }
  // The line as it stands, once every key has been read. '' while more can come.
  const settled = ({ held, frame }) => {
    const box = !held && frame?.raw ? entry(frame.lines) : null;
    return box ? JSON.stringify([box.rows, box.more, frame.x, frame.y - box.y]) : '';
  };
  const like = (frame, box) => ({ rows: box.rows.join('\n'), mark: box.mark, x: frame.x, dy: frame.y - box.y });

  // From outside a faint suggestion looks like written words. Only the cursor
  // differs: it stands before a suggestion. A person can put it there too, so
  // one space settles it: a suggestion vanishes, words stay. It is taken back
  // only if nothing else has changed. -> '' when the line is free, or why not
  async function suggestion(frame, box, said) {
    said.space = true;
    if (!(await when(like(frame, box), ' ', 300)).done) {
      said.space = false;
      return CHANGED;
    }
    let seen = frame;
    let now = box;
    // It has settled once the cursor is one further on and stays there.
    for (let i = 0, same = 0; i < 100 && same < 3; i++) {
      await sleep(30);
      seen = await see();
      now = entry(seen.lines);
      if (!now) return NO_LINE + SPACE;
      same = seen.x === frame.x + 1 && seen.y - now.y === frame.y - box.y ? same + 1 : 0;
    }
    const alone = seen.x === frame.x + 1 && seen.y - now.y === frame.y - box.y;
    const kept = !blank(now) && bare(now) === bare(box);
    if (!alone || !(blank(now) || kept)) return CHANGED + SPACE;
    if (!(await when(like(seen, now), '\x7f', 600, { calm: true })).done) return CHANGED + SPACE;
    said.space = false;
    return kept ? THEIRS : '';
  }

  let mine = false; // Typed by this call, not found there.
  const hands = {
    // -> { there } the words already stand there, {} typed, or { reason, typed }
    async place(words, unsafe) {
      // The line can change before the first piece: a suggestion comes when a
      // turn ends. Nothing was typed then, so look again.
      for (let i = 0; ; i++) {
        const got = await hands.put(words, unsafe);
        if (!got.moved || i === 2) return got;
      }
    },
    async put(words, unsafe) {
      let n = 0;
      let done = '';
      const said = { space: false };
      const stop = (reason) => ({ reason, typed: n > 0 });
      mine = flying = false;
      laid = '';
      try {
        let frame = await see();
        let box = frame.raw ? entry(frame.lines) : null;
        if (!box) return stop(NO_LINE);
        const start = () => !box.more && frame.x === 2 && frame.y === box.y;
        // The very line that was seen, its cursor too: a space shows only there.
        let first = like(frame, box);
        // An empty shell line is one the person has begun.
        if (box.mark === '!' && blank(box)) return stop(THEIRS);
        if (box.more || box.mark !== '❯' || !blank(box)) {
          // Left there by an Enter that was not taken. Only when all of it shows.
          if (!start()) return !box.more && !faceless(words) && shows(box, words) ? { there: true } : stop(THEIRS);
          const why = unsafe() || (await suggestion(frame, box, said));
          if (why) return stop(why);
          for (let i = 0; i < 40; i++) {
            frame = await see();
            box = entry(frame.lines);
            if (!box || start()) break;
            await sleep(30);
          }
          if (!box) return stop(NO_LINE);
          // The line did not come back to where it was, so it is not only ours.
          if (!start()) return stop(CHANGED + SPACE);
          first = like(frame, box);
        }
        // A command is one only at the very start of the line.
        else if (/^[/!]/.test(words) && !start()) return stop(THEIRS);
        for (const piece of pieces(words)) {
          const got = await when(n ? { text: done, mine: true } : first, piece, n ? patience : 0, { stop: unsafe });
          if (!got.done && !n && !got.why && !got.held && entry(got.frame.lines)) return { ...stop(CHANGED), moved: true };
          if (!got.done) return stop(got.why || (got.held ? HELD : n ? CHANGED : NO_LINE));
          n++;
          mine = true;
          laid = done += piece.replace(/\x1b\[20[01]~/g, '');
        }
        return {};
      } catch (error) {
        if (!error.code) throw error;
        // A piece that was on its way may have arrived.
        const flew = arriving(error) && !said.space;
        if (flew) laid ||= pieces(words)[0];
        return { reason: error.message + (said.space ? SPACE : ''), typed: n > 0 || flew, code: error.code };
      }
    },
    // Enter, only while exactly these words stand there. -> { done }, { reason }
    // or { unsure } when it may have gone in.
    async press(words, unsafe, ms = patience, whole = false) {
      laid = words;
      flying = false;
      try {
        // The last piece has to show first. A line that was right and is not any
        // more was changed by someone: that is not waited for.
        const seen = ms && (await when({ text: words, mine, whole }, '', ms, { stop: unsafe })).done;
        const got = await when({ text: words, mine, whole }, '\r', seen ? 400 : 0, { stop: unsafe, calm: true });
        return got.done ? { done: true } : { reason: got.why || (got.held ? HELD : entry(got.frame.lines) ? CHANGED : NO_LINE) };
      } catch (error) {
        if (!error.code) throw error;
        return arriving(error) ? { unsure: true } : { reason: error.message };
      }
    },
    // Of a folded line only the end shows. Nobody can say it is still ours.
    again: (words) => hands.press(words, () => '', 0, true),
    // Where the words typed by this call are now: on the 'line', 'gone' from
    // it, behind a 'prompt', or '' when that cannot be told. 'start': they read
    // there, but behind the cursor. That is a suggestion of the same words, or a
    // person who went to the front of them. The screen trails
    // the keys, so an empty line has to stay empty, with no key left to read.
    async rest() {
      let empty = 0;
      for (let i = 0; i < 40; i++) {
        const frame = await see().catch(() => null);
        if (!frame) return '';
        const box = frame.raw ? entry(frame.lines) : null;
        if (!box) return read(frame.lines) ? 'prompt' : '';
        if (box.more || part(box, laid)) return !box.more && frame.x === 2 && frame.y === box.y ? 'start' : 'line';
        empty = frame.held ? 0 : empty || Date.now();
        if (empty && Date.now() - empty >= settle) return 'gone';
        await sleep(30);
      }
      return '';
    },
  };
  return hands;
}

module.exports = { outside };
