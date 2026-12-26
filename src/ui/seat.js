'use strict';
// The sessions running on this PC have a place under this header. The page of
// a project only says where the header ends, which theme it wears and when to
// show them. What they say stays in their own view and never comes through here.
const seat = (() => {
  const host = window.desk;
  const root = document.documentElement;
  const header = document.querySelector('body > header');
  const button = $('openSeat');
  let news = { here: false, shown: false, waiting: 0, near: 0 };
  const ask = (arg) => host.seat(arg).catch((error) => tell(error.message));
  const end = () => Math.round(header.getBoundingClientRect().bottom);

  function draw(next) {
    // The folder of a session, to be opened as a project from here.
    if (next.folder) return void safe(() => workUI.openFolder(next.folder))();
    const back = news.shown && !next.shown;
    news = next;
    show(button, next.here);
    document.body.classList.toggle('seated', next.shown);
    button.setAttribute('aria-pressed', String(next.shown));
    const count = $('seatCount');
    show(count, next.waiting > 0 && !next.shown);
    putText(count, next.waiting > 99 ? '99+' : String(next.waiting));
    button.setAttribute(
      'aria-label',
      '세션' + (next.waiting ? ' · 나를 기다리는 것 ' + next.waiting : '')
    );
    show($('nearby'), next.near > 0);
    putText($('nearby').children[1], '이 폴더에 떠 있는 세션 ' + next.near);
    // The built-in browser is a view of its own and was put away.
    if (back && next.front && state && tab === 'web' && !workspace.hidden && !main.hidden && !$('dialog').open)
      safe(() => host.reveal(bounds()))();
  }
  if (host?.seat) {
    host.onseat(draw);
    button.onclick = () => ask({ show: !news.shown, top: end() });
    $('nearby').onclick = () => ask({ near: true, top: end() });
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
    document.addEventListener(
      'pointerdown',
      (e) => {
        if (news.shown && $('dialog').open && e.clientY < end()) void ask({ show: false });
      },
      true
    );
    new ResizeObserver(() => ask({ top: end() })).observe(header);
    new MutationObserver(() => ask({ theme: root.dataset.theme })).observe(root, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    void ask({ top: end(), theme: root.dataset.theme });
  }
  return { draw };
})();
