// Exercise the actual Windows pseudo console with no network, model or credentials.
'use strict';
const { app } = require('electron');
const assert = require('node:assert/strict'),
  path = require('node:path'),
  fs = require('node:fs'),
  os = require('node:os');
app
  .whenReady()
  .then(async () => {
    assert.equal(process.platform, 'win32');
    assert.equal(process.arch, 'x64');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'Weave 시험 폴더 '));
    try {
      const pty = require('node-pty');
      const shell = path.join(process.env.SystemRoot, 'System32', 'cmd.exe');
      await new Promise((resolve, reject) => {
        const p = pty.spawn(shell, ['/d', '/q'], {
          cwd: dir,
          env: { ...process.env, WEAVE_SMOKE_TOKEN: 'terminal-round-trip-ok' },
          cols: 90,
          rows: 24,
          useConpty: true,
        });
        const timeout = setTimeout(() => {
          p.kill();
          reject(Error('ConPTY timeout'));
        }, 20000);
        let output = '',
          sent = false;
        p.onData((data) => {
          output += data;
          if (!sent) {
            sent = true;
            p.resize(100, 30);
            p.write('echo %WEAVE_SMOKE_TOKEN%\r');
          }
          if (output.includes('terminal-round-trip-ok') && !output.includes('done-writing')) {
            output += 'done-writing';
            p.write('exit 0\r');
          }
        });
        p.onExit(({ exitCode }) => {
          clearTimeout(timeout);
          if (exitCode === 0 && output.includes('terminal-round-trip-ok')) resolve();
          else reject(Error('ConPTY exit ' + exitCode));
        });
      });
      console.log('Windows ConPTY input, resize, output and exit passed.');
    } finally {
      fs.rmSync(dir, { force: true, recursive: true });
    }
    app.quit();
  })
  .catch((e) => {
    console.error(e);
    app.exit(1);
  });
