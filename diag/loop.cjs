'use strict';
// DIAG (never merged): run director-runtime.test.cjs in K concurrent copies for R rounds.
const { spawn } = require('node:child_process');
const [rounds = 10, k = 4, pattern = ''] = process.argv.slice(2);
const one = () =>
  new Promise((resolve) => {
    const args = ['--test', '--test-reporter=spec'];
    if (pattern) args.push('--test-name-pattern=' + pattern);
    args.push('tests/director-runtime.test.cjs');
    const c = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    c.stdout.on('data', (d) => (out += d));
    c.stderr.on('data', (d) => (out += d));
    c.on('close', (code) => resolve({ code, out }));
  });
(async () => {
  let runs = 0, failed = 0;
  const names = {};
  for (let r = 0; r < +rounds; r++) {
    const res = await Promise.all(Array.from({ length: +k }, one));
    for (const { code, out } of res) {
      runs++;
      if (!code) continue;
      failed++;
      for (const m of out.matchAll(/^\s*✖ (.+?) \(([\d.]+)ms\)$/gm)) names[m[1]] = (names[m[1]] || 0) + 1;
      const lines = out.split('\n').filter((l) => /DIAG|✖|AssertionError|Expected|actual|expected|director-runtime\.test\.cjs:\d+/.test(l));
      console.log('--- round ' + r + '\n' + lines.slice(0, 40).join('\n'));
    }
    console.log('round ' + r + ' runs=' + runs + ' failed=' + failed);
  }
  console.log('SUMMARY runs=' + runs + ' failed=' + failed + ' ' + JSON.stringify(names));
})();
