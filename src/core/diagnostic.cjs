'use strict';
const os = require('node:os'),
  path = require('node:path'),
  fs = require('node:fs');
const { randomUUID } = require('node:crypto');
// No Claude launch, model traffic, file payload or credential in the result.
function consoleProbe() {
  if (process.platform !== 'win32' || process.arch !== 'x64')
    return Promise.reject(Error('Windows x64 전용 진단입니다.'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'Weave 콘솔 ')),
    token = randomUUID(),
    begin = Date.now();
  return new Promise((resolve, reject) => {
    const p = require('node-pty').spawn(
      path.join(process.env.SystemRoot, 'System32', 'cmd.exe'),
      ['/d', '/q'],
      { cwd: dir, env: { ...process.env, WEAVE_PROBE: token }, useConpty: true, cols: 80, rows: 22 }
    );
    let buffer = '',
      sent = false,
      matched = false;
    const timer = setTimeout(() => {
      try {
        p.kill();
      } catch {}
      reject(Error('ConPTY 응답 지연'));
    }, 12000);
    p.onData((chunk) => {
      buffer = (buffer + chunk).slice(-4096);
      if (!sent) {
        sent = true;
        p.resize(111, 31);
        p.write('echo %WEAVE_PROBE%\r');
      }
      if (!matched && buffer.includes(token)) {
        matched = true;
        p.write('exit 0\r');
      }
    });
    p.onExit(({ exitCode }) => {
      clearTimeout(timer);
      if (matched && exitCode === 0)
        resolve('ConPTY 입출력·크기 변경·정상 종료 확인 · ' + (Date.now() - begin) + ' ms');
      else reject(Error('콘솔 입출력을 확인하지 못했습니다.'));
    });
  }).finally(() => {
    try {
      fs.rmdirSync(dir);
    } catch {}
  });
}
module.exports = { consoleProbe };
