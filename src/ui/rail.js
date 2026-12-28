'use strict';
// The rows of the rail that are the same on both screens: what waits for the
// person, and what belongs to the other screen. A row stays the same element
// while its item is there. What changes around it takes neither the press that
// is on its way, nor the keyboard, nor the scroll.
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
  // items: { id, tone, mark, name, note, title } in their order, an id once. One
  // with `text` has a second line. go(id): one was pressed.
  function draw(box, items, go) {
    const had = new Map([...box.children].map((row) => [row.dataset.row, row]));
    const once = new Map(items.map((item) => [item.id, item]));
    const rows = [...once.values()].map(({ id, tone, mark, name, note, title, text }) => {
      const row = had.get(id) || document.createElement('button');
      const parts = ['span', 'b', 'small', ...(text === undefined ? [] : ['em'])];
      if (!had.delete(id)) {
        row.type = 'button';
        row.dataset.row = id;
        row.append(...parts.map((tag) => document.createElement(tag)));
        row.onclick = () => go(id);
        way(row);
      }
      row.className = 'railRow tone-' + tone;
      row.title = title;
      [mark || marks[tone] || marks.off, name, note, text]
        .slice(0, parts.length)
        .forEach((words, i) => put(row.children[i], words));
      return row;
    });
    const at = document.activeElement;
    for (const gone of had.values()) gone.remove();
    rows.forEach((row, i) => {
      if (box.children[i] !== row) box.insertBefore(row, box.children[i] || null);
    });
    if (at !== document.activeElement && box.contains(at)) at.focus({ preventScroll: true });
  }
  // What waits for the person, on both screens the same: { id, kind, name, text,
  // since, until }. An answer comes first, then what is stuck, what there is to
  // decide, and turns that ended. One that runs out goes before the others of its
  // kind, and then the one that has waited longest.
  const kinds = {
    ask: ['wait', '!'],
    stuck: ['halt', '✕'],
    decide: ['wait', '?'],
    done: ['done', '✓'],
  };
  const rank = Object.keys(kinds);
  const order = (rows) =>
    rows
      .map((row, i) => ({ row, i }))
      .sort(
        (a, b) =>
          rank.indexOf(a.row.kind) - rank.indexOf(b.row.kind) ||
          (a.row.until || Infinity) - (b.row.until || Infinity) ||
          (a.row.since || Infinity) - (b.row.since || Infinity) ||
          a.i - b.i
      )
      .map(({ row }) => row);
  function ago(at, now = Date.now()) {
    const m = Math.floor((now - at) / 60000);
    if (!at || m < 0) return '';
    if (m < 1) return '방금';
    if (m < 60) return m + '분 전';
    return m < 1440 ? Math.floor(m / 60) + '시간 전' : Math.floor(m / 1440) + '일 전';
  }
  // The list under its name. What does not fit is a number that opens the rest.
  // go(row): one was pressed. brief: a rail of marks. Turns that ended wait behind
  // the number there, which has no room for words.
  // key: Ctrl+0 leads there. In a browser that key is its own.
  // A list that grows moves the rows under it. While the pointer is on its way over
  // the rail that waits a moment, so that a press lands on what the person saw.
  const most = 4;
  const still = 600;
  const ids = (rows = []) => rows.map((row) => row.id).join();
  function moving(box, rows) {
    const now = performance.now();
    const same = ids(box.waiting) === ids(rows);
    if (same || now - box.moved > still || now - (box.held ||= now) > 4000) {
      box.held = 0;
      return false;
    }
    clearTimeout(box.timer);
    box.timer = setTimeout(() => box.latest(), still);
    return true;
  }
  function waits(box, rows, go, { brief = false, key = true, title = () => '' } = {}) {
    if (!box.firstElementChild) {
      const [name, list, rest] = ['span', 'div', 'button'].map((tag) => document.createElement(tag));
      name.append('나를 기다리는 것');
      name.className = 'waitName';
      if (key) {
        name.append(Object.assign(document.createElement('kbd'), { textContent: 'Ctrl+0' }));
        name.title = 'Ctrl+0을 누를 때마다 다음 것으로 갑니다';
      }
      list.className = 'waitRows';
      rest.className = 'waitRest';
      rest.type = 'button';
      // This press is where it was meant. The list can show what it is by now.
      rest.onclick = () => {
        box.open = !box.open;
        box.moved = -Infinity;
        box.latest();
      };
      way(rest);
      box.append(name, list, rest);
      box.moved = -Infinity;
      box.parentElement.addEventListener('pointermove', () => (box.moved = performance.now()));
    }
    box.latest = () => waits(box, rows, go, { brief, key, title });
    if (moving(box, rows)) return;
    // A row that stays goes where it leads now, not where it led when it was made.
    box.waiting = rows;
    box.go = go;
    const [, list, rest] = box.children;
    const first = (brief ? rows.filter((row) => row.kind !== 'done') : rows).slice(0, most);
    if (first.length === rows.length) box.open = false;
    const shown = box.open ? rows : first;
    draw(
      list,
      shown.map((row) => ({
        id: row.id,
        tone: kinds[row.kind][0],
        mark: row.mark || kinds[row.kind][1],
        name: row.name,
        note: ago(row.since),
        text: (row.project ? '프로젝트 · ' : '') + row.text,
        title: [row.name, row.text, title(row)].filter(Boolean).join('\n'),
      })),
      (id) => {
        const row = box.waiting.find((r) => r.id === id);
        if (row) box.go(row);
      }
    );
    const more = rows.length - first.length;
    const words = first.length ? '외 ' + more + '개' : '끝난 턴 ' + more + '개';
    const mark = (first.length ? '+' : kinds.done[1] + ' ') + more;
    put(rest, box.open ? '접기' : brief ? mark : words);
    rest.title = box.open ? '' : words;
    rest.setAttribute('aria-expanded', String(!!box.open));
    rest.hidden = !more;
    box.hidden = !rows.length;
  }
  return { draw, way, order, waits, ago };
});
