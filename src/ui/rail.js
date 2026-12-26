'use strict';
// The rows of the rail that belong to the other screen, the same on both. A row
// stays the same element while its item is there. What changes around it takes
// neither the press that is on its way, nor the keyboard, nor the scroll.
(function (root, make) {
  const api = make();
  if (typeof module === 'object') module.exports = api;
  else root.Rail = api;
})(this, () => {
  const marks = { wait: '!', work: '●', done: '✓', halt: '✕', rest: '✓', off: '○' };
  const put = (node, text) => {
    if (node.textContent !== text) node.textContent = text;
  };
  // A press on a way to the other screen leaves the keys where the person writes.
  // Otherwise the next space, after coming back, would press it again.
  const way = (node) => node.addEventListener('mousedown', (e) => e.preventDefault());
  // items: { id, tone, mark, name, note, title } in their order, an id once.
  // go(id): one was pressed.
  function draw(box, items, go) {
    const had = new Map([...box.children].map((row) => [row.dataset.row, row]));
    const once = new Map(items.map((item) => [item.id, item]));
    const rows = [...once.values()].map(({ id, tone, mark, name, note, title }) => {
      const row = had.get(id) || document.createElement('button');
      if (!had.delete(id)) {
        row.type = 'button';
        row.dataset.row = id;
        row.append(...['span', 'b', 'small'].map((tag) => document.createElement(tag)));
        row.onclick = () => go(id);
        way(row);
      }
      row.className = 'railRow tone-' + tone;
      row.title = title;
      [mark || marks[tone] || marks.off, name, note].forEach((text, i) => put(row.children[i], text));
      return row;
    });
    const at = document.activeElement;
    for (const gone of had.values()) gone.remove();
    rows.forEach((row, i) => {
      if (box.children[i] !== row) box.insertBefore(row, box.children[i] || null);
    });
    if (at !== document.activeElement && box.contains(at)) at.focus({ preventScroll: true });
  }
  return { draw, way };
});
