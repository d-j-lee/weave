'use strict';

// Only the host's deferred, one-use Codex request can start a cue. canReview
// checks the existing session and route in memory. Never inspect the operation.
function pending(ws, now) {
  if (
    ws?.provider !== 'codex' ||
    ws.phase !== 'approval' ||
    ws.disposed ||
    ws.closing ||
    ws.routing?.settings?.scope !== 'personal'
  )
    return;
  const driver = ws.pty;
  if (!driver?.pendingPermissionId || driver.permission?.reviewing || driver.canReview?.() !== true)
    return;
  const until = driver.pendingPermissionUntil;
  if (driver.permission?.at <= now && Number.isSafeInteger(until) && now < until)
    return { ticket: driver.permission, until };
}

function live(win) {
  try {
    return win && !win.isDestroyed();
  } catch {
    return false;
  }
}

function flash(win, start) {
  try {
    if (win.isDestroyed()) return false;
    win.flashFrame(start);
    return true;
  } catch {
    // A native window can disappear during docking. A failed cue must not
    // interrupt state delivery, change focus or fall back to a notification.
    return false;
  }
}

function createAttentionCue({ platform = process.platform } = {}) {
  const windows = new Set();
  const flashing = new Set();
  const announced = new WeakSet();
  const events = { focus, blur, minimize: blur, hide: blur, closed };
  let active = new WeakSet();
  let candidates = [];
  let expiry,
    switching,
    disposed = false;

  function focus() {
    clearTimeout(switching);
    switching = null;
    for (const win of flashing) flash(win, false);
    flashing.clear();
    active = new WeakSet();
  }

  function blur() {
    // A switch between Weave windows sends blur before focus.
    clearTimeout(switching);
    switching = setTimeout(() => {
      switching = null;
      refresh();
    }, 150);
    switching.unref();
  }

  function unwatch(win) {
    for (const [event, listener] of Object.entries(events)) win.off(event, listener);
    windows.delete(win);
  }

  function closed() {
    unwatch(this);
    refresh();
  }

  function away() {
    try {
      return ![...windows].some((win) => win.isFocused() && !win.isMinimized());
    } catch {
      return false;
    }
  }

  function refresh() {
    clearTimeout(expiry);
    const now = Date.now();
    const desired = new Map();
    const background = candidates.length && away();
    let deadline = Infinity;
    candidates = candidates.filter(({ ws, window }) => {
      if (!windows.has(window)) return false;
      const request = pending(ws.deref(), now);
      if (!request || (announced.has(request.ticket) && !active.has(request.ticket))) return false;
      deadline = Math.min(deadline, request.until);
      if (background && (!switching || active.has(request.ticket))) {
        if (!desired.has(window)) desired.set(window, []);
        desired.get(window).push(request.ticket);
      }
      return true;
    });
    if (deadline < Infinity) {
      expiry = setTimeout(refresh, deadline - now);
      expiry.unref();
    }
    // A window can own several requests. Transfer a live cue on docking,
    // and never restart an acknowledged one on a later blur or roster update.
    for (const win of flashing) {
      if (desired.has(win)) continue;
      flash(win, false);
      flashing.delete(win);
    }
    active = new WeakSet();
    for (const [win, tickets] of desired) {
      for (const ticket of tickets) announced.add(ticket);
      if (!flashing.has(win) && !flash(win, true)) continue;
      flashing.add(win);
      for (const ticket of tickets) active.add(ticket);
    }
  }

  function update({ enabled, windows: hosts = [], requests = [] }) {
    if (disposed || platform !== 'win32') return;
    const next = new Set(enabled === true ? hosts.filter(live) : []);
    for (const win of windows) if (!next.has(win)) unwatch(win);
    for (const win of next) {
      if (windows.has(win)) continue;
      for (const [event, listener] of Object.entries(events)) win.on(event, listener);
      windows.add(win);
    }
    if (!windows.size) focus();
    // Recheck on delayed blur and expiry without retaining a closed workspace.
    candidates = requests
      .filter(({ ws, window }) => windows.has(window) && ws?.phase === 'approval')
      .map(({ ws, window }) => ({ ws: new WeakRef(ws), window }));
    refresh();
  }

  function dispose() {
    update({ enabled: false });
    disposed = true;
  }
  return { update, dispose };
}

module.exports = { createAttentionCue };
