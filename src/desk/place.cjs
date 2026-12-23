'use strict';
// Where the window stood last, as far as a screen still shows it there. One
// that was on a monitor since taken away would open out of sight.

// This much of the title is enough to see the window and to take hold of it.
const GRIP = { width: 120, height: 32 };

// kept: { x, y, width } as saved · areas: the work area of every screen -> { x, y }, or {} for the usual place
function stood(kept, areas) {
  const { x, y } = kept;
  if (!Number.isInteger(x) || !Number.isInteger(y)) return {};
  const width = kept.width > 600 ? kept.width : 1395;
  const seen = areas.some((a) => Math.min(x + width, a.x + a.width) - Math.max(x, a.x) >= GRIP.width && y >= a.y - GRIP.height / 2 && y + GRIP.height <= a.y + a.height);
  return seen ? { x, y } : {};
}

module.exports = { stood };
