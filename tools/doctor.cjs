'use strict';
const { binaries, capabilities } = require('../src/core/policy.cjs');
const bin = binaries();
(async () => {
  const cap = await capabilities(bin);
  console.table({
    OS: process.platform + ' ' + process.arch,
    Node: process.version,
    ...Object.fromEntries(Object.entries(bin).map(([k, v]) => [k, v || 'not found'])),
    version: cap.version,
    hooks: cap.hooks,
    review: cap.review,
    delegation: !!cap.batch,
  });
  if ((!bin.claude && !bin.codex) || process.platform !== 'win32' || process.arch !== 'x64') {
    console.warn('Live terminal target: Windows x64 + native claude.exe or codex.exe.');
    process.exitCode = 1;
  }
})();
