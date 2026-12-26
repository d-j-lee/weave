'use strict';
// How a terminal looks in Weave, in a project and in a session alike. What a
// key does for the program inside is not decided here.
(function (root, make) {
  const api = make();
  if (typeof module === 'object') module.exports = api;
  else root.TerminalLook = api;
})(this, () => {
  const look = (fontSize) => ({
    fontFamily:
      '"Cascadia Mono", Consolas, "D2Coding", "Liberation Mono", "Malgun Gothic", monospace',
    fontSize,
    lineHeight: 1.35,
    scrollback: 6500,
    theme: {
      background: '#111d2d',
      foreground: '#dbe2e7',
      cursor: '#89e8c2',
      selectionBackground: '#37574f',
    },
  });
  // Ctrl+C belongs to the program. The selection is copied with Shift.
  const copies = (e) =>
    e.type === 'keydown' && e.ctrlKey && e.shiftKey && !e.altKey && e.code === 'KeyC';
  return { look, copies };
});
