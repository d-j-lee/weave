'use strict';

// Only the host sees every journal write, even while Chromium is throttled.
// These cursors drive a local summary. They never authorize a request or read.
function point(slot) {
  const { director, journal } = slot.ws;
  const available = director?.store?.available === true;
  return {
    since: slot.away,
    through: journal.data.seq,
    directorRevision: available && Number.isSafeInteger(director.revision) ? director.revision : null,
    directorStream: available && Number.isSafeInteger(director.stream) ? director.stream : null,
  };
}

function presence(notify) {
  const windows = new Map();
  const blocked = new Set();
  const pendingFocus = new WeakMap();
  let focusVersion = 0;

  function leave(slot) {
    if (!slot?.ws || slot.closed || slot.away !== undefined) return;
    const { seq, read } = slot.ws.journal.data;
    slot.away = Math.max(slot.unseen ?? seq, read);
    if (!slot.recovering) notify(slot, { presence: 'away', ...point(slot) });
  }

  function active(win) {
    return (
      !blocked.size && !win.isDestroyed() && win.isVisible() && !win.isMinimized() && win.isFocused()
    );
  }

  // A focus event can precede the previous window's blur. Only the view
  // currently owned by the focused window can finish an absence.
  function claim(win) {
    const slot = windows.get(win)?.();
    if (!slot || slot.closed || !active(win)) return;
    focusVersion++;
    for (const [other, current] of windows) if (other !== win) leave(current());
    return slot;
  }

  function finish(slot) {
    // A suspended timer can fire after focus. Settle an elapsed deadline
    // before freezing the return, without running a model or a work cycle.
    slot.ws.director?.expire?.();
    const data = point(slot);
    if (data.since !== undefined && data.since < data.through) slot.unseen = data.since;
    slot.away = undefined;
    return data;
  }

  function enter(win) {
    const expected = focusVersion;
    const slot = claim(win);
    if (!slot) return false;
    if (slot.ws && !slot.recovering && slot.away !== undefined)
      notify(slot, { presence: 'back', ...finish(slot) });
    const intent = pendingFocus.get(win);
    pendingFocus.delete(win);
    if (intent?.slot === slot && intent.version === expected && !slot.recovering)
      intent.onFocus(slot);
    return true;
  }

  function watch(win, current, onFocus) {
    windows.set(win, current);
    // Resolve ownership on every event. The same view can be docked and
    // detached again before an old window finishes closing.
    let pending;
    function away() {
      pendingFocus.delete(win);
      clearImmediate(pending);
      leave(windows.get(win)?.());
    }
    function wake(focus) {
      clearImmediate(pending);
      const slot = windows.get(win)?.();
      if (!slot || slot.closed) return;
      const expected = focusVersion;
      // Restore/show and unlock can be the first events with a usable window.
      if (focus && onFocus) pendingFocus.set(win, { slot, version: expected, onFocus });
      if (blocked.size) return;
      // Windows can report focus before visibility and minimization settle.
      // A later focus, blur or view move invalidates this delayed check.
      if (!enter(win))
        pending = setImmediate(() => {
          if (expected === focusVersion && windows.get(win)?.() === slot) enter(win);
        });
    }
    for (const event of ['blur', 'hide', 'minimize']) win.on(event, away);
    for (const event of ['show', 'restore']) win.on(event, () => wake(false));
    win.on('focus', () => wake(true));
    win.once('closed', () => {
      clearImmediate(pending);
      windows.delete(win);
    });
  }

  function monitor(power) {
    for (const [start, end] of [
      ['lock-screen', 'unlock-screen'],
      ['suspend', 'resume'],
    ]) {
      power.on(start, () => {
        blocked.add(start);
        for (const current of windows.values()) leave(current());
      });
      power.on(end, () => {
        if (!blocked.delete(start) || blocked.size) return;
        for (const win of windows.keys()) if (enter(win)) break;
      });
    }
  }

  function select(win, slot, target) {
    if (windows.get(win)?.() !== slot || slot.closed || !slot.ws || slot.recovering) return;
    if (claim(win)) return { ...finish(slot), target };
    // Explicit navigation still needs its destination when OS focus is
    // asynchronous. Keep the cursor until the window really comes forward.
    leave(slot);
    return { ...point(slot), since: undefined, target };
  }

  function sync(slot) {
    if (!slot?.ws || slot.closed || slot.recovering) return;
    // A replacement renderer never saw the last departure. Start its
    // director comparison with the currently accessible account only.
    if (slot.away !== undefined) notify(slot, { presence: 'away', ...point(slot) });
    for (const [win, current] of windows) if (current() === slot && enter(win)) return;
    leave(slot);
  }

  function read(slot) {
    const { seq, read } = slot.ws.journal.data;
    if (slot.away !== undefined) slot.away = Math.max(slot.away, read);
    if (read >= seq) slot.unseen = undefined;
    else if (slot.unseen !== undefined) slot.unseen = Math.max(slot.unseen, read);
  }
  return { watch, monitor, leave, select, sync, read };
}

module.exports = { presence };
