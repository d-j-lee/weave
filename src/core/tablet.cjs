'use strict';

// Electron's work area already excludes the taskbar and accounts for display
// scaling. Leave the other side for the browser, whose bounds we never change.
const minimum = Object.freeze({ width: 780, height: 600 });
const desktop = Object.freeze({ width: 1030, height: 700 });
function layout(area, side) {
  if (!area || !['left', 'right', 'whole'].includes(side)) return null;
  const { x, y, width, height } = area;
  if (![x, y, width, height, x + width, y + height].every(Number.isSafeInteger)) return null;
  if (width < minimum.width || height < minimum.height) return null;
  if (side === 'whole') return { x, y, width, height };
  const space = Math.min(Math.round(width * 0.38), width - minimum.width);
  if (space < 424) return null;
  return { x: side === 'right' ? x + space : x, y, width: width - space, height };
}

// Store the desktop position per window, not per project. A tablet can go
// away between opening settings and choosing a layout, or before shutdown.
const saved = new WeakMap();
const active = (win) => saved.has(win);
const position = (win) => saved.get(win) || { ...win.getNormalBounds(), max: win.isMaximized() };
function target({ id, workArea: { x, y, width, height }, scaleFactor }) {
  return [id, x, y, width, height, scaleFactor].join('/');
}
function apply(win, screen, arg) {
  const op = arg?.op;
  const move = ['left', 'right', 'whole'].includes(op);
  if ((!move && !['list', 'here', 'off'].includes(op)) || Object.keys(arg).length !== (move ? 2 : 1))
    throw Error('화면 배치를 다시 선택하세요.');
  const displays = screen.getAllDisplays();
  if (op === 'list') {
    const current = screen.getDisplayMatching(win.getBounds()).id;
    return displays.map((d) => ({
      target: target(d), current: d.id === current, label: d.label,
      width: d.workArea.width, height: d.workArea.height,
      scale: Number.isFinite(d.scaleFactor) ? Math.round(100 * d.scaleFactor) : null,
      split: !!layout(d.workArea, 'right'), whole: !!layout(d.workArea, 'whole'),
    }));
  }
  if (win.isFullScreen()) throw Error('전체 화면을 종료한 뒤 다시 시도하세요.');
  const area = move && displays.find((d) => target(d) === arg.target)?.workArea;
  const bounds = move && layout(area, op);
  if (move && !bounds) throw Error('선택한 화면이나 크기가 바뀌었습니다. 다시 선택하세요.');
  if (op === 'off') {
    const prior = saved.get(win);
    if (!prior) return false;
    const { workArea } = screen.getDisplayMatching(prior);
    const width = Math.max(desktop.width, Math.min(prior.width, workArea.width));
    const height = Math.max(desktop.height, Math.min(prior.height, workArea.height));
    const x = Math.max(workArea.x, Math.min(prior.x, workArea.x + workArea.width - width));
    const y = Math.max(workArea.y, Math.min(prior.y, workArea.y + workArea.height - height));
    if (win.isMaximized()) win.unmaximize();
    win.setMinimumSize(desktop.width, desktop.height);
    win.setBounds({ x, y, width, height });
    if (prior.max) win.maximize();
    saved.delete(win);
    return false;
  }
  const prior = position(win);
  win.setMinimumSize(minimum.width, minimum.height);
  if (bounds) {
    if (win.isMaximized()) win.unmaximize();
    win.setBounds(bounds);
  }
  saved.set(win, prior);
  return true;
}

module.exports = { layout, minimum, desktop, active, position, apply };
