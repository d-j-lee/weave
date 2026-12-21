'use strict';
// Diagnostic only: Date.now() resolution and the gap between a child's last
// Date.now() and the parent's first Date.now() after the child closes.
const { spawn } = require('node:child_process');
if (process.argv[2] === 'child') {
  process.stdout.write(String(Date.now()));
  process.exit(0);
}
const steps = new Map();
let last = Date.now();
const end = performance.now() + 2000;
while (performance.now() < end) {
  const now = Date.now();
  if (now !== last) {
    const d = now - last;
    steps.set(d, (steps.get(d) || 0) + 1);
    last = now;
  }
}
console.log('Date.now() step ms -> count', JSON.stringify([...steps].sort((a, b) => b[1] - a[1]).slice(0, 6)));
(async () => {
  const gaps = [];
  for (let i = 0; i < 40; i++) {
    const out = await new Promise((resolve) => {
      let s = '';
      const c = spawn(process.execPath, [__filename, 'child']);
      c.stdout.on('data', (d) => (s += d));
      c.on('close', () => resolve(s));
    });
    gaps.push(Date.now() - Number(out));
  }
  gaps.sort((a, b) => a - b);
  console.log('parent-after-close minus child-last ms: min', gaps[0], 'p10', gaps[4], 'p50', gaps[20], 'count<=0', gaps.filter((g) => g <= 0).length, 'of', gaps.length);
})();
