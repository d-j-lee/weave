'use strict';
// The hands and eyes of the desk at a terminal it did not open.
//
// A program can join the console of another one: read what its window shows and
// add keys to its keyboard queue. It can join only one console at a time, and
// closing that window ends everything that is joined to it. So this runs as its
// own small process, joins for the few milliseconds of one request and leaves.
const koffi = require('koffi');
const { stands, fresh } = require('./stands.cjs');
const k = koffi.load('kernel32.dll');
const f = (sig) => k.func(sig);
const AttachConsole = f('int __stdcall AttachConsole(uint32_t pid)');
const FreeConsole = f('int __stdcall FreeConsole()');
const GetLastError = f('uint32_t __stdcall GetLastError()');
const SetConsoleCtrlHandler = f('int __stdcall SetConsoleCtrlHandler(void *handler, int add)');
const CreateFileW = f('intptr_t __stdcall CreateFileW(str16 name, uint32_t access, uint32_t share, void *security, uint32_t how, uint32_t flags, intptr_t template)');
const CloseHandle = f('int __stdcall CloseHandle(intptr_t handle)');
const GetConsoleMode = f('int __stdcall GetConsoleMode(intptr_t handle, _Out_ uint8_t *mode)');
const GetConsoleScreenBufferInfo = f('int __stdcall GetConsoleScreenBufferInfo(intptr_t handle, _Out_ uint8_t *info)');
// A COORD is two shorts and travels as one 32-bit value.
const ReadConsoleOutputW = f('int __stdcall ReadConsoleOutputW(intptr_t handle, _Out_ uint8_t *cells, uint32_t size, uint32_t at, _Inout_ uint8_t *region)');
const GetNumberOfConsoleInputEvents = f('int __stdcall GetNumberOfConsoleInputEvents(intptr_t handle, _Out_ uint8_t *count)');
const WriteConsoleInputW = f('int __stdcall WriteConsoleInputW(intptr_t handle, uint8_t *records, uint32_t count, _Out_ uint8_t *written)');
const OpenProcess = f('intptr_t __stdcall OpenProcess(uint32_t access, int inherit, uint32_t pid)');
const GetProcessTimes = f('int __stdcall GetProcessTimes(intptr_t handle, _Out_ uint8_t *born, _Out_ uint8_t *ended, _Out_ uint8_t *kernel, _Out_ uint8_t *user)');

const LINE_INPUT = 2;
const VT_INPUT = 0x200;
const LEADING = 0x100;
const TRAILING = 0x200;
const coord = (x, y) => ((y << 16) | (x & 0xffff)) >>> 0;
const fail = (code, detail) => Object.assign(new Error(code), { code, detail });

// Started from a shell this process already has a console. It must let go first.
FreeConsole();
SetConsoleCtrlHandler(null, 1);

// Process numbers are used again. The time it was born names it for good, and
// while its handle is held the number stays its own.
function held(pid, born, use) {
  const h = OpenProcess(0x1000, 0, pid);
  if (!Number(h)) throw fail(GetLastError() === 5 ? 'denied' : 'gone');
  try {
    const at = [0, 0, 0, 0].map(() => Buffer.alloc(8));
    if (!GetProcessTimes(h, ...at)) throw fail('gone');
    if (at[0].readBigUInt64LE().toString() !== String(born)) throw fail('gone');
    return use();
  } finally {
    CloseHandle(h);
  }
}
const joined = (m, use) => held(m.pid, m.born, () => join(m, use));
function join({ pid }, use) {
  if (!AttachConsole(pid)) {
    const why = GetLastError();
    throw fail(why === 5 ? 'denied' : why === 6 ? 'none' : 'gone', why);
  }
  const open = [];
  try {
    return use((name) => {
      const h = CreateFileW(name, 0xc0000000, 3, null, 3, 0, 0);
      if (Number(h) === -1) throw fail('none', GetLastError());
      open.push(h);
      return h;
    });
  } finally {
    for (const h of open) CloseHandle(h);
    FreeConsole();
  }
}

// Colours come back in the console's own order: blue, green, red, bright.
const ansi = (n) => ((n & 1) << 2) | (n & 2) | ((n >> 2) & 1);
function paint(attr) {
  const fg = attr & 15;
  const bg = (attr >> 4) & 15;
  const out = ['0'];
  if (fg !== 7) out.push(String((fg & 8 ? 90 : 30) + ansi(fg)));
  if (bg) out.push(String((bg & 8 ? 100 : 40) + ansi(bg)));
  if (attr & 0x4000) out.push('7');
  if (attr & 0x8000) out.push('4');
  return '\x1b[' + out.join(';') + 'm';
}

function look({ colour }, handle) {
  const out = handle('CONOUT$');
  const info = Buffer.alloc(22);
  if (!GetConsoleScreenBufferInfo(out, info)) throw fail('none', GetLastError());
  const [x, y] = [info.readInt16LE(4), info.readInt16LE(6)];
  const [left, top, right, bottom] = [10, 12, 14, 16].map((o) => info.readInt16LE(o));
  const cols = right - left + 1;
  const rows = bottom - top + 1;
  if (!(cols > 0 && rows > 0 && cols <= 2000 && rows <= 1000)) throw fail('none');
  const lines = [];
  const painted = [];
  // Older consoles refuse more than 64 KB in one piece.
  const step = Math.max(1, Math.floor(32000 / (cols * 4)));
  for (let from = 0; from < rows; from += step) {
    const n = Math.min(step, rows - from);
    const cells = Buffer.alloc(cols * n * 4);
    const region = Buffer.alloc(8);
    [left, top + from, right, top + from + n - 1].forEach((v, i) => region.writeInt16LE(v, i * 2));
    if (!ReadConsoleOutputW(out, cells, coord(cols, n), 0, region)) throw fail('none', GetLastError());
    for (let r = 0; r < n; r++) {
      let text = '';
      let drawn = '';
      let last = -1;
      for (let c = 0; c < cols; c++) {
        const o = (r * cols + c) * 4;
        const attr = cells.readUInt16LE(o + 2);
        // The right half of a wide letter.
        if (attr & TRAILING) continue;
        const ch = String.fromCharCode(cells.readUInt16LE(o) || 32);
        text += ch;
        if (!colour) continue;
        // An emoji takes two columns there. Its stand-in takes one.
        const wide = ch === '\ufffd' && attr & LEADING;
        const look = attr & 0xc0ff;
        if (look !== last) drawn += paint((last = look));
        drawn += wide ? ch + ' ' : ch;
      }
      lines.push(text.trimEnd());
      if (colour) painted.push(drawn.trimEnd());
    }
  }
  const mode = Buffer.alloc(4);
  // Keys go to whoever reads them raw. A shell or an editor that took the window
  // over reads whole lines.
  const into = handle('CONIN$');
  // Keys that are not even read yet, the person's or ours.
  const waiting = Buffer.alloc(4);
  const held = !GetNumberOfConsoleInputEvents(into, waiting) || waiting.readUInt32LE() > 0;
  const raw = !!GetConsoleMode(into, mode) && !(mode.readUInt32LE() & LINE_INPUT) && !!(mode.readUInt32LE() & VT_INPUT);
  return { cols, rows, x: x - left, y: y - top, raw, held, lines, ...(colour ? { painted } : {}) };
}

const late = {};
function keys({ data, at, until }, handle) {
  if (!fresh(late, { at, until })) throw fail('late');
  const into = handle('CONIN$');
  const mode = Buffer.alloc(4);
  if (!GetConsoleMode(into, mode) || mode.readUInt32LE() & LINE_INPUT || !(mode.readUInt32LE() & VT_INPUT)) throw fail('busy');
  const records = Buffer.alloc(data.length * 2 * 20);
  for (let i = 0; i < data.length; i++)
    for (let up = 0; up < 2; up++) {
      const o = (i * 2 + up) * 20;
      const code = data.charCodeAt(i);
      records.writeUInt16LE(1, o);
      records.writeInt32LE(1 - up, o + 4);
      records.writeUInt16LE(1, o + 8);
      records.writeUInt16LE(code === 13 ? 13 : 0, o + 10);
      records.writeUInt16LE(code === 13 ? 28 : 0, o + 12);
      records.writeUInt16LE(code, o + 14);
    }
  const n = Buffer.alloc(4);
  if (!WriteConsoleInputW(into, records, data.length * 2, n)) throw fail('none', GetLastError());
  if (n.readUInt32LE() !== data.length * 2) throw fail('part');
  return true;
}

// Every key the desk sends by itself goes through here: only if the screen is,
// in this same moment, what the desk believes it to be.
function step({ want, data }, handle) {
  const frame = look({}, handle);
  if (frame.held || !stands(frame, want)) return { done: false, held: frame.held, frame };
  if (data) keys({ data }, handle);
  return { done: true };
}

const calls = { look, keys, step };
process.on('message', (m) => {
  try {
    process.send({ id: m.id, value: joined(m, (handle) => calls[m.call](m, handle)) });
  } catch (error) {
    process.send({ id: m.id, error: error.code || 'fault', detail: String(error.detail ?? error.message) });
  }
});
process.on('disconnect', () => process.exit(0));
process.send({ ready: true });
