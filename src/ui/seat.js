'use strict';
// The sessions running on this PC have a place under this header. The page of
// a project only says where the header ends, which theme it wears and when to
// show them. What they say stays in their own view and never comes through here.
const seat = (() => {
  const host = window.desk;
  const root = document.documentElement;
  const header = document.querySelector('body > header');
  const opener = $('openSeat');
  let news = { here: false, shown: false, waiting: 0, sessions: [], limits: null };
  let rows = '';
  let left = '';
  const ask = (arg) => host.seat(arg).catch((error) => tell(error.message));
  const end = () => Math.round(header.getBoundingClientRect().bottom);

  function draw(next) {
    // The folder of a session, to be opened as a project from here.
    if (next.folder) return void safe(() => workUI.openFolder(next.folder))();
    const back = news.shown && !next.shown;
    news = next;
    show(opener, next.here);
    document.body.classList.toggle('seated', next.shown);
    opener.setAttribute('aria-pressed', String(next.shown));
    const count = $('seatCount');
    show(count, next.waiting > 0 && !next.shown);
    putText(count, next.waiting > 99 ? '99+' : String(next.waiting));
    opener.setAttribute(
      'aria-label',
      '세션' + (next.waiting ? ' · 나를 기다리는 것 ' + next.waiting : '')
    );
    show($('readTalk'), next.talk);
    rail(next);
    // The built-in browser is a view of its own and was put away.
    if (back && next.front && state && tab === 'web' && !workspace.hidden && !main.hidden && !$('dialog').open)
      safe(() => host.reveal(bounds()))();
  }
  // The rail is the same on both screens. A session is drawn in full there, and
  // here with what it takes to see it and go there.
  const most = 8;
  const mark = { wait: '!', work: '●', done: '✓', halt: '✕', rest: '✓', off: '○' };
  function rail({ sessions, limits }) {
    const next = JSON.stringify(sessions);
    if (next !== rows) beside(sessions);
    rows = next;
    const now = JSON.stringify(limits);
    if (now !== left) remaining(limits);
    left = now;
  }
  // It fades when it is old, and a limit that began anew is not known.
  setInterval(() => news.limits && remaining(news.limits), 60000);
  function beside(sessions) {
    // Drawn again, the list keeps the keyboard on the same session.
    const at = document.activeElement?.dataset.sid;
    show($('beside'), sessions.length > 0);
    putText($('besideTotal'), String(sessions.length));
    // Too many for the rail: those of this folder and those who wait stay in it.
    const first = (s) => (s.tone === 'wait' || s.tone === 'halt' ? 0 : s.near ? 1 : 2);
    const kept = new Set([...sessions].sort((a, b) => first(a) - first(b)).slice(0, most));
    $('besideList').replaceChildren(
      ...sessions
        .filter((s) => kept.has(s))
        .map((s) => {
          const b = button('', () => ask({ session: s.sid, top: end() }), 'besideRow');
          b.dataset.beside = s.tone;
          b.dataset.sid = s.sid;
          b.title = s.name + ' · ' + s.state + ' · ' + s.folder + (s.near ? ' (이 폴더)' : '');
          b.append(
            node('span', 'glyph', mark[s.tone] || '○'),
            node('b', '', s.name),
            node('small', '', s.near ? '이 폴더' : s.folder)
          );
          return b;
        }),
      ...(sessions.length > most
        ? [button('외 ' + (sessions.length - most) + '개', () => ask({ show: true, top: end() }), 'besideRow more')]
        : [])
    );
    if (at) [...$('besideList').children].find((b) => b.dataset.sid === at)?.focus();
  }
  function remaining(limits) {
    const rows = (limits?.rows || []).filter((r) => r.reset > Date.now());
    show($('railLimits'), rows.length > 0);
    $('railLimits').classList.toggle('old', !!limits && Date.now() - limits.at > 1200000);
    $('railLimits').replaceChildren(
      node('span', 'railLabel', '구독 잔여'),
      ...rows.map((r) => {
        const line = node('span', 'railLimit');
        line.dataset.beside = r.left <= 15 ? 'halt' : r.left <= 40 ? 'wait' : 'done';
        const bar = node('i');
        bar.style.setProperty('--w', Math.max(0, Math.min(100, r.left)) + '%');
        line.append(r.label, bar, node('b', '', Math.round(r.left) + '%'));
        line.title =
          r.label + ' 한도의 ' + Math.round(r.left) + '% 가 남았습니다. ' + time(limits.at) + ' 기준';
        return line;
      })
    );
  }
  if (host?.seat) {
    host.onseat(draw);
    opener.onclick = () => ask({ show: !news.shown, top: end() });
    $('besideAll').onclick = () => ask({ show: true, top: end() });
    $('readTalk').onclick = () => ask({ talk: true, top: end() });
    // A press on a way to the other screen leaves the keys where the person writes.
    // Otherwise the next space, after coming back, would press it again.
    for (const way of [opener, $('beside'), $('readTalk')])
      way.addEventListener('mousedown', (e) => e.preventDefault());
    // Everything else in the header belongs to the project. Go back to it first.
    header.addEventListener(
      'click',
      (e) => {
        if (news.shown && e.target.closest('button') && !e.target.closest('#openSeat'))
          void ask({ show: false });
      },
      true
    );
    // An open dialog makes the header deaf. Under the sessions nobody sees it, so
    // a press on the header leads back to it.
    const deaf = (e) => news.shown && $('dialog').open && e.clientY < end();
    document.addEventListener('pointerdown', (e) => deaf(e) && void ask({ show: false }), true);
    // The box the person wrote in there keeps the keys.
    document.addEventListener('mousedown', (e) => deaf(e) && e.preventDefault(), true);
    new ResizeObserver(() => ask({ top: end() })).observe(header);
    new MutationObserver(() => ask({ theme: root.dataset.theme })).observe(root, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    void ask({ top: end(), theme: root.dataset.theme, font: deskUI.font() });
  }
  return { draw, letters: () => host?.seat && ask({ font: deskUI.font() }) };
})();
