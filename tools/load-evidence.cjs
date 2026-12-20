'use strict';

// A rejected renderer call can contain paths, scripts or journal contents.
// Retain known failure classes and the test line, never a raw message or stack.
function cause(error) {
  if (error === 'time limit' || error === 'error box' || error === 'frame lost') return error;
  if (error?.code === 'ERR_ASSERTION') return 'assertion';
  if (error?.message === 'condition timeout') return 'condition timeout';
  if (error?.message === 'Object has been destroyed') return 'object destroyed';
  if (error?.message === 'Render frame was disposed before the request completed')
    return 'frame disposed';
  return error instanceof TypeError ? 'TypeError' : 'Error';
}

function observeLoad(app, { frames, hosts, samples }, write = console.error) {
  const started = performance.now();
  const stopped = new Error('Load already stopped');
  let phase = 'running',
    position = { operation: 'startup' },
    since = started,
    mainWindow,
    lostFrame;
  function running() {
    // Let Electron finish dispatching the loss event before requesting exit.
    if (phase === 'running' && lostFrame) fail('frame lost');
    return phase === 'running';
  }
  function step(operation, location) {
    // A timer or an IPC response may resume the loop while app.exit is closing views.
    if (!running()) throw stopped;
    position = { operation, ...location };
    since = performance.now();
  }
  function completed() {
    return Object.fromEntries(
      Object.entries(samples).map(([name, values]) => [
        name,
        { n: values.length, totalMs: Math.round(values.reduce((a, b) => a + b, 0)) },
      ])
    );
  }
  function record(event, details) {
    if (phase === 'passed') return;
    const now = performance.now();
    const elapsedMs = Math.round(now - started);
    const operationMs = Math.round(now - since);
    write('LOAD', JSON.stringify({ event, phase, elapsedMs, operationMs, ...position, ...details }));
  }
  app.once('browser-window-created', (_, win) => {
    mainWindow = win;
    win.on('close', () => record('window-close'));
    win.once('closed', () => record('window-closed'));
  });
  app.on('web-contents-created', (_, wc) => {
    const id = wc.id; // Capture the ID while the WebContents is alive.
    function lost(event, details) {
      const frame = frames.indexOf(wc);
      const source = { webContentsId: id, frame, ...details };
      if (phase === 'running' && frame >= 0) lostFrame ??= { event, ...source };
      record(event, source);
    }
    wc.on('render-process-gone', (_, { reason, exitCode }) =>
      lost('render-process-gone', { reason, exitCode })
    );
    wc.once('destroyed', () => lost('destroyed'));
  });
  function fail(error) {
    if (error === stopped) return;
    const stack = typeof error?.stack === 'string' ? error.stack : '';
    const line = stack.match(/^\s+at .*load-test\.cjs:(\d+):\d+\)?$/m)?.[1];
    const detail = { cause: cause(error), line };
    if (phase !== 'running') return record('secondary-error', detail);
    record('failure', {
      ...detail,
      lostFrame,
      windowDestroyed: mainWindow?.isDestroyed(),
      framesDestroyed: frames.map((wc) => wc.isDestroyed()),
      ptyWrites: hosts.map((h) => h.pty?.writes ?? null),
      completed: completed(),
    });
    // app.exit can destroy views and reject a pending executeJavaScript.
    phase = 'teardown';
    app.exit(1);
  }
  function succeed() {
    if (!running()) return;
    phase = 'passed';
    app.exit(0);
  }
  return { step, completed, fail, succeed };
}

module.exports = { observeLoad };
