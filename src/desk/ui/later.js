'use strict';
// Words kept for later, by session. There is no way to throw one away by
// accident: a kept one only ever goes back into the box, and what was in the
// box takes its place.
(function (root, make) {
  const api = make();
  if (typeof module === 'object') module.exports = api;
  else root.Later = api;
})(this, function () {
  const most = 50;
  // all: { sid: [{ t, at }] }. Each of these returns a new `all`.
  const put = (all, sid, text, at) => {
    const t = String(text).trim();
    if (!sid || !t) return all;
    return { ...all, [sid]: [...(all[sid] || []).filter((n) => n.t !== t), { t, at }].slice(-most) };
  };
  // Takes one out for the box. `box` is what stands there now.
  function swap(all, sid, i, box, at) {
    const list = all[sid] || [];
    if (!list[i]) return { all, text: box };
    const rest = { ...all, [sid]: list.filter((_, k) => k !== i) };
    if (!rest[sid].length) delete rest[sid];
    return { all: put(rest, sid, box, at), text: list[i].t };
  }
  // /clear gives a session a new number. Its words go along.
  function move(all, from, to) {
    if (!from || !to || from === to || !all[from]) return all;
    const { [from]: list, ...rest } = all;
    return { ...rest, [to]: [...(rest[to] || []), ...list].slice(-most) };
  }
  // What stays in the box once `sent` is known to have gone in. Words begun on a
  // new line stay, and so does a sentence that was changed meanwhile: with its
  // beginning cut off it would say something else.
  function rest(box, sent) {
    const text = String(box).trimStart();
    if (!sent || !text.startsWith(sent)) return box;
    const more = text.slice(sent.length);
    return /^\s*(?:\n|$)/.test(more) ? more.trimStart() : box;
  }
  return { put, swap, move, rest };
});
