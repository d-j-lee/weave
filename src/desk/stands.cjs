'use strict';
const { entry, shows, read, exact } = require('./ui/prompt.js');

// Whether a terminal shows what is wanted.
//   want: { text, mine }  the input line holds exactly these words. `mine`: the
//                         desk typed them just now, so its cursor ends them
//                         `whole`: all of them are in sight, none scrolled away
//         { rows, mark, x, dy } it looks exactly like this, cursor included. The
//                         line itself can move when there is more to show above
//         { prompt }      this very prompt is open, down to its cursor
function stands(frame, want) {
  if (want.prompt !== undefined) return !!want.prompt && frame.raw && [false, true].some((foot) => exact(read(frame.lines, foot)) === want.prompt);
  // Someone else reads the keys, or a prompt or a menu took the line's place.
  const box = frame.raw ? entry(frame.lines) : null;
  if (!box) return false;
  if (want.text !== undefined) return !(want.whole && box.more) && shows(box, want.text, want.mine ? frame : null);
  return box.rows.join('\n') === want.rows && box.mark === want.mark && frame.x === want.x && frame.y - box.y === want.dy;
}

// A key answers what the person saw. Held up too long it would answer something
// else, and what was pressed right behind it goes with it: the end of a line
// without its beginning is another line. state: { dropped }
function fresh(state, { at, until }, now = Date.now()) {
  if (!until || (now <= until && at > (state.dropped || 0))) return true;
  state.dropped = now;
  return false;
}

module.exports = { stands, fresh };
