'use strict';
// Puts a person's words into a live session the way a person would.
//
// Pasted in one piece, a long text reaches Claude marked as pasted content,
// which it may treat as someone else's words. Typed in small pieces it arrives
// exactly as written. Enter is pressed once, after the session has shown the
// text: an early Enter can be read as part of it, and a repeated Enter could
// approve a prompt that opened meanwhile.
const { setTimeout: sleep } = require('node:timers/promises');

const pieceSize = 48;
const pace = 12;
const maxText = 60000;
const signs = new Intl.Segmenter('ko', { granularity: 'grapheme' });

function pieces(text) {
  const out = [];
  let part = '';
  // Never through the middle of an emoji made of several signs.
  for (const { segment: ch } of signs.segment(text)) {
    // A tab would accept a suggestion. Paste just that character.
    if (ch === '\t') {
      if (part) out.push(part);
      out.push('\x1b[200~\t\x1b[201~');
      part = '';
      continue;
    }
    part += ch;
    // One line at a time. A long text scrolls inside its box, and the line a
    // piece begins on has to be in sight when the next one is due.
    if (part.length >= pieceSize || ch === '\n') {
      out.push(part);
      part = '';
    }
  }
  if (part) out.push(part);
  return out;
}
const clean = (text) => text.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
// What is left of terminal output for a comparison: no colours, moves, spaces
// or signs that terminals draw in their own way.
const bare = (raw) =>
  raw
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?<>=]*[ -/]*[@-~]/g, '')
    .replace(/[\s\x00-\x1f│\u200b-\u200d\ufe00-\ufe0f]|[\ud800-\udbff][\udc00-\udfff]/g, '');

// Why the desk must not type now. An unknown state counts as not safe.
function hold(row, draft) {
  if (!row) return '세션이 떠 있는지 확인하지 못했습니다.';
  if (row.watched === false) return '이 창이 세션 화면에서 벗어나 있습니다. 세션으로 돌아간 뒤 보내세요.';
  if (row.status === 'waiting') return '세션이 답을 기다리는 창을 띄웠습니다. 터미널에서 먼저 답하세요.';
  if (!['idle', 'busy'].includes(row.status)) return '세션이 아직 준비되지 않았습니다.';
  if (draft) return '터미널에 쓰다 만 글이 있습니다. 보내거나 지운 뒤 다시 보내세요.';
  return '';
}

// A terminal attached here: what it prints is known, so what it shows follows
// from that.
// port: write(data), mark() -> output size so far, since(mark) -> raw output after
//       it, row(), look(), draft(), holds(text) -> the session's input line shows
//       exactly this text, free() -> the screen shows no prompt, ready() -> its
//       input line is in sight, blank() -> it is there and empty
function attached(port, { echo }) {
  let entered = false;
  // The state is a moment late, the screen is not. A key goes in only while the
  // session's own input line is in sight: into a prompt a number is a choice and
  // Enter is a yes. A line that is only being drawn is waited for. -> why not
  async function barred(ms, unsafe) {
    for (const end = Date.now() + ms; ; ) {
      const open = !port.ready || (await port.ready());
      const why = unsafe();
      if (why || open) return why;
      if (Date.now() > end) return '세션의 입력 줄이 보이지 않습니다. 터미널에 창이나 메뉴가 떠 있는지 확인하세요.';
      await sleep(50);
    }
  }
  return {
    async place(words, unsafe) {
      // Left there by an Enter that was not taken: it only needs another one.
      const there = !!port.draft() && !!port.holds && (await port.holds(words));
      const reason = hold(port.row(), !there && port.draft());
      if (reason) return { reason };
      if (there) return { there };
      const from = port.mark();
      let n = 0;
      for (const piece of pieces(words)) {
        // A session that wakes takes a while to draw its line for the first time.
        const why = unsafe(n && n % 8 === 0 ? await port.look() : port.row()) || (await barred(n ? 1500 : echo, unsafe));
        if (why) return { reason: why, typed: n > 0 };
        port.write(piece);
        n++;
        await sleep(pace);
      }
      // Enter only follows words that are seen on the session's own screen.
      const sign = bare(words).slice(-10);
      let size = port.mark();
      let quiet = Date.now();
      const visible = () => !sign || bare(port.since(from)).includes(sign);
      let shown = visible();
      for (const end = Date.now() + echo; Date.now() < end; ) {
        await sleep(25);
        if (port.mark() !== size) {
          size = port.mark();
          quiet = Date.now();
          shown ||= visible();
        }
        if (shown && Date.now() - quiet > 100) break;
      }
      return shown ? {} : { reason: '글이 세션 화면에 나타나지 않아 보내지 않았습니다.', typed: true };
    },
    async press(words, unsafe) {
      if (port.free && !(await port.free())) return { reason: '세션이 답을 기다리는 창을 띄웠습니다.' };
      const why = await barred(1500, unsafe);
      if (why) return { reason: why };
      port.write('\r');
      entered = true;
      return { done: true };
    },
    async again(words) {
      if (!port.holds || !(await port.holds(words))) return {};
      port.write('\r');
      return { done: true };
    },
    async rest(words) {
      if (port.free && !(await port.free())) return 'prompt';
      if (port.holds && (await port.holds(words))) return 'line';
      // Nobody else types here while the desk does. Words that are not on
      // screen are late, unless Enter was pressed.
      return entered && (!port.blank || (await port.blank())) ? 'gone' : '';
    },
  };
}

// port: row() -> live row or null, look() -> the same, read afresh,
//       arrived(text, since) -> 'said' or 'queued' once the record shows it, and
//       either what `attached` needs or its own hands: place(words, unsafe),
//       press(words, unsafe), again(words), rest(words) -> where the typed words are:
//       'line', 'gone', 'prompt', 'start' or '' for not known. sid: the conversation the words are
//       for, when that was settled before
async function submit(text, port, { echo = 12000, confirm = 15000, again = 3000 } = {}) {
  let words = clean(text).trim();
  if (!words) throw new Error('보낼 글이 없습니다.');
  if (words.length > maxText) throw new Error('글이 너무 깁니다. 파일로 저장해 경로를 알려 주세요.');
  const command = /^[/!]/.test(words);
  const hands = port.place ? port : attached(port, { echo });
  const sid = port.sid || port.row()?.sid;
  // The state may have changed since the first look: a prompt opened, the
  // window left the session, or the session moved to another conversation.
  const unsafe = (row = port.row()) => hold(row, false) || (row.sid !== sid ? '세션의 대화가 바뀌었습니다.' : '');
  const typedAt = Date.now();
  // Typed, and then something came in between. What is true now decides what is
  // said: the words stand there, or an Enter of the person's took them along.
  // Our own Enter has not been pressed when this is asked. `entered`: since when
  // they may arrive after all. `open`: sending them again does no harm.
  const left = async (why) => {
    const rest = await hands.rest(words);
    const seen = port.arrived(words, typedAt);
    if (seen) return { sent: true, ...(seen === 'queued' ? { waiting: true } : {}) };
    const result = { sent: false, typed: true, entered: typedAt, open: true };
    if (rest === 'line') return { ...result, reason: why + ' 친 글은 터미널에 남아 있습니다.' };
    if (rest === 'prompt') return { ...result, reason: why + ' 치던 글이 그 창에 들어갔을 수 있으니 터미널을 확인하세요.' };
    if (rest === 'gone') return { ...result, open: false, reason: why + ' 친 글이 입력 줄에 없습니다. 이미 들어갔을 수 있으니 대화를 확인하세요.' };
    return { ...result, reason: why + ' 친 글이 터미널에 남아 있을 수 있습니다. 터미널을 확인하세요.' };
  };
  const early = unsafe();
  if (early) return { sent: false, reason: early };

  // A closing backslash would turn Enter into a new line.
  if (words.endsWith('\\')) words += ' ';
  const put = await hands.place(words, unsafe);
  if (put.reason) return put.typed ? left(put.reason) : { sent: false, reason: put.reason };
  // Look again right now, not at what was known a moment ago. The list of
  // running sessions can be unreadable for an instant.
  let last = await port.look();
  for (let i = 0; !last && i < 10; i++) {
    await sleep(150);
    last = await port.look();
  }
  const why = unsafe(last);
  if (why) return left(why);
  const began = Date.now();
  const enter = await hands.press(words, unsafe);
  if (enter.reason) return left(enter.reason);
  const end = Date.now() + confirm;
  let pressed = Date.now();
  let more = 2;
  let gone = 0;

  // From here on it may have gone in. Whatever happens, never call it unsent.
  while (Date.now() < end) {
    await sleep(60);
    const row = port.row();
    const seen = port.arrived(words, began);
    if (seen) return { sent: true, ...(seen === 'queued' ? { waiting: true } : {}) };
    // The list of running sessions can be empty for an instant.
    if (row) gone = 0;
    else if (/^\/(?:exit|quit)$/.test(words) && Date.now() - (gone ||= Date.now()) > 1200) return { sent: true };
    // Commands act in their own ways: a menu, a new conversation, plain work.
    const acted = row && (row.promptedAt > last.promptedAt || (command && (row.status === 'waiting' || row.sid !== sid || (row.status === 'busy' && last.status === 'idle'))));
    // Something moved. It was these words only if they left the line. A menu of
    // the command's own can cover it, but not that of a turn already running.
    if (acted) {
      const rest = await hands.rest(words);
      if (rest === 'gone' || rest === 'start' || (command && last.status === 'idle' && rest === 'prompt')) return { sent: true, ...(command && row.status === 'waiting' ? { prompt: true } : {}) };
    }
    // A session that has just woken can swallow an Enter. Press it again only
    // while the very same words still stand on its input line and nothing else
    // has happened. A prompt on screen hides that line.
    // While it works, screen and state can both be late, and a prompt could be
    // standing there already.
    if (more && last.status === 'idle' && Date.now() - pressed > again && row?.promptedAt === last.promptedAt) {
      const fresh = await port.look();
      if (!unsafe(fresh) && fresh.status === 'idle' && fresh.promptedAt === last.promptedAt && (await hands.again(words)).done) more--;
      pressed = Date.now();
    }
  }
  const rest = await hands.rest(words);
  const result = { sent: false, typed: true, entered: began };
  // Still there after all this time. Pressed again it would go in only once.
  if (rest === 'line') return { ...result, open: true, reason: '세션이 아직 Enter 를 받지 않았습니다. 친 글은 터미널에 남아 있습니다.' };
  if (rest === 'prompt') return { ...result, reason: '확인하는 사이에 세션이 창을 띄웠습니다. Enter 가 그 창에 들어갔을 수 있으니 터미널을 확인하세요.' };
  return { ...result, reason: '세션이 받았는지 아직 확인하지 못했습니다. 확인되면 입력 칸에서 지웁니다.' };
}

// The mouse, the focus and the terminal's answers to questions come the way of
// the keys and are none.
const REPORT = /^\x1b\[(?:<|I$|O$|\?|>|\d+;\d+R)/;

// What is written but not sent on the terminal's own input line, followed from
// the keys that go there. '' is empty, null is something we cannot name.
function follow(line, data, waiting) {
  if (data.startsWith('\x1b[200~')) return null;
  // In a prompt these answer it and leave the input line behind it alone.
  if (waiting && /^(?:\r|\x1b(?:\[|O)[ABCD]|\x1b)$/.test(data)) return line;
  if (data === '\r' || data === '\x03' || data === '\x1b\x1b') return '';
  if (/^\x1b(?:\[|O)[AB]$/.test(data) || /^[\x12\x13\x19]$/.test(data)) return null;
  if (data === '\x15') return line === null || line.includes('\n') ? null : '';
  if (data === '\x7f' || data === '\b') return line === null ? null : Array.from(line).slice(0, -1).join('');
  if (data.startsWith('\x1b') || /^[\x00-\x1f]$/.test(data)) return line && !REPORT.test(data) ? null : line;
  if (data.includes('\r')) return data.endsWith('\r') ? '' : null;
  return line === null ? null : line + data;
}

module.exports = { submit, pieces, hold, clean, bare, follow, REPORT };
