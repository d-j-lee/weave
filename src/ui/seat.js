'use strict';
// The two pages under this header have their own views. Only their state
// belongs here, never the contents of a session or a Tower draft.
const seat = (() => {
  const host = window.desk;
  const root = document.documentElement;
  const header = document.querySelector('body > header');
  const opener = $('openSeat');
  let news = { here: false, shown: false, waits: [], sessions: [], limits: null };

  const ask = (arg) => host.seat(arg).catch((error) => tell(error.message));
  const end = () => Math.round(header.getBoundingClientRect().bottom);
  const covered = (item) => item.shown || item.tower?.visible;
  // Detect even a visit that starts and ends on the same mounted controls.
  const visits = new MutationObserver(cancelPress);
  for (const page of document.querySelectorAll('#monitor, #board, #handbook, dialog'))
    visits.observe(page, { attributeFilter: ['hidden', 'open'] });
  const backToWork = () => news.tower?.visible
    ? host.tower({ op: 'hide' }).catch((error) => tell(error.message))
    : ask({ show: false });

  function draw(next) {
    // Lock and suspend need not change the visibility of the document.
    if (next.cancelPress) return cancelPress();
    // The folder of a session, to be opened as a project from here.
    if (next.folder) return void safe(() => workUI.openFolder(next.folder))();
    if (news.front !== next.front || news.shown !== next.shown ||
        !!news.tower?.visible !== !!next.tower?.visible) cancelPress();
    const back = covered(news) && !covered(next);
    const resumed = next.front && news.front === false;
    news = next;
    tabletUI.enable(!!next.tablet);
    tabletUI.tower(next.tower);
    show(opener, next.here);
    document.body.classList.toggle('seated', next.shown);
    opener.setAttribute('aria-pressed', String(next.shown));
    show($('readTalk'), next.talk);
    mine(next.waits);
    rail(next);
    // A project can come forward under a page during recovery without
    // changing its own width, so its ResizeObserver need not have fired.
    if (resumed && innerWidth) void ask({ top: end(), font: deskUI.font() });
    // The built-in browser is a view of its own and was put away.
    if (back && next.front && state && tab === 'web' && !workspace.hidden && !main.hidden && !$('dialog').open)
      safe(() => host.reveal(bounds()))();
  }
  // What waits for the person, here and in the sessions, in one list. The rail
  // has it first on both screens, and the header says how many there are.
  function mine(rows) {
    news.waits = rows;
    again();
    deskUI.mine(rows);
  }
  const again = () => Rail.waits($('waits'), news.waits, go, { key: !!host?.seat });
  setInterval(() => news.waits.length && again(), 30000);
  // It is only a way there. Nothing is answered or approved by it. What a project
  // waited for can be over by the time of the press. The project is still there.
  const go = safe((row) => {
    if (row.session) return ask({ session: row.session, top: end() });
    const id = row.project;
    if (!row.signal) return api.switchWork({ id });
    return api.switchWork({ id, signal: row.signal }).catch(() => api.switchWork({ id }));
  });
  // The rail is the same on both screens. A session is drawn in full there, and
  // here with what it takes to see it and go there.
  const most = 8;
  function rail({ sessions, limits }) {
    show($('beside'), sessions.length > 0);
    putText($('besideTotal'), String(sessions.length));
    // Too many for the rail: those who wait and those of this folder stay in it.
    const first = (s) => (s.tone === 'wait' || s.tone === 'halt' ? 0 : s.near ? 1 : 2);
    const kept = new Set([...sessions].sort((a, b) => first(a) - first(b)).slice(0, most));
    Rail.draw(
      $('besideList'),
      sessions
        .filter((s) => kept.has(s))
        .map(({ sid, tone, mark, name, state, folder, near }) => ({
          id: sid,
          tone,
          mark,
          name,
          note: near ? '이 폴더' : folder,
          title: name + '\n' + state + '\n' + folder + (near ? ' (이 폴더)' : ''),
        })),
      (id) => ask({ session: id, top: end() })
    );
    show($('besideMore'), sessions.length > most);
    putText($('besideMore'), '외 ' + (sessions.length - most) + '개');
    remaining(limits);
  }
  // It fades when it is old, and a limit that began anew is not known.
  setInterval(() => remaining(news.limits), 60000);
  function remaining(limits) {
    const rows = (limits?.rows || []).filter((r) => r.reset > Date.now());
    show($('railLimits'), rows.length > 0);
    $('railLimits').classList.toggle('old', !!limits && Date.now() - limits.at > 1200000);
    $('railLimits').replaceChildren(
      node('span', 'railLabel', '구독 잔여'),
      ...rows.map((r) => {
        const line = node('span', 'railLimit');
        line.classList.add('tone-' + (r.left <= 15 ? 'halt' : r.left <= 40 ? 'wait' : 'done'));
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
    $('besideMore').onclick = $('besideAll').onclick;
    for (const way of [opener, $('besideAll'), $('besideMore'), $('readTalk')]) Rail.way(way);
    // Everything else in the header belongs to the project. Go back to it first.
    header.addEventListener(
      'click',
      (e) => {
        const button = e.target.closest('button');
        if (!button || !covered(news) || button === opener) return;
        // A connected Tower can come straight over the sessions. Pairing
        // instead opens a dialog on the project, which has to be visible.
        if (button.id === 'openTower' && news.tower?.connected) return;
        void backToWork();
      },
      true
    );
    // An open dialog makes the header deaf. Under the sessions nobody sees it, so
    // a press on the header leads back to it.
    const deaf = (e) => covered(news) && $('dialog').open && e.clientY < end();
    document.addEventListener('pointerdown', (e) => deaf(e) && void backToWork(), true);
    // The box the person wrote in there keeps the keys.
    document.addEventListener('mousedown', (e) => deaf(e) && e.preventDefault(), true);
    // A page that is loaded before it has its place in the window has no width yet.
    const size = () => (innerWidth ? { font: deskUI.font() } : {});
    new ResizeObserver(() => ask({ top: end(), ...size() })).observe(header);
    new MutationObserver(() => ask({ theme: root.dataset.theme })).observe(root, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    void ask({ top: end(), theme: root.dataset.theme, ...size() });
  }
  // Without the app there are no sessions, and the projects speak for themselves.
  const alone = (rows) => !host?.seat && mine(rows);
  return { draw, go, alone, letters: () => host?.seat && innerWidth && ask({ font: deskUI.font() }) };
})();
