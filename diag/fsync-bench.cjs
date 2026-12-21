'use strict';
// Diagnostic only: cost of syncing a record's three files one after another
// versus all at once, with and without competing writers. Usage:
//   node diag/fsync-bench.cjs <dir> <label> [loadProcs]
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const [dir, label, load = '0'] = process.argv.slice(2);
if (process.argv[2] === '--load') {
  // Competing writer: write and sync small files until killed.
  const d = fs.mkdtempSync(path.join(process.argv[3], 'load-'));
  let i = 0;
  for (;;) {
    const f = path.join(d, 'f' + (i++ % 50));
    const fd = fs.openSync(f, 'w');
    fs.writeSync(fd, Buffer.alloc(16384, i & 255));
    fs.fsyncSync(fd);
    fs.closeSync(fd);
  }
}
const base = fs.mkdtempSync(path.join(dir, 'bench-'));
const bytes = Buffer.alloc(24 * 1024, 7);
const stamp = Buffer.from('1234567890123');
function stageFiles(n) {
  const fds = [];
  for (const [name, b] of [['j', bytes], ['h', stamp], ['m', bytes]]) {
    const fd = fs.openSync(path.join(base, name + n + '.tmp'), 'w');
    fs.writeSync(fd, b);
    fds.push(fd);
  }
  return fds;
}
const q = (a, p) => a[Math.min(a.length - 1, Math.floor(p * a.length))].toFixed(1);
async function main() {
  const kids = [];
  for (let k = 0; k < Number(load); k++)
    kids.push(spawn(process.execPath, [__filename, '--load', dir], { stdio: 'ignore' }));
  await new Promise((r) => setTimeout(r, kids.length ? 1500 : 0));
  const seq = [], par = [];
  for (let n = 0; n < 120; n++) {
    let fds = stageFiles(n);
    let t = performance.now();
    for (const fd of fds) fs.fsyncSync(fd);
    seq.push(performance.now() - t);
    fds.forEach((fd) => fs.closeSync(fd));
    fds = stageFiles(n + 1000);
    t = performance.now();
    await Promise.all(fds.map((fd) => new Promise((res, rej) => fs.fsync(fd, (e) => (e ? rej(e) : res())))));
    par.push(performance.now() - t);
    fds.forEach((fd) => fs.closeSync(fd));
  }
  for (const k of kids) k.kill();
  seq.sort((a, b) => a - b);
  par.sort((a, b) => a - b);
  console.log(`${label} load=${load} sequential p50 ${q(seq, 0.5)} p90 ${q(seq, 0.9)} max ${q(seq, 0.999)} ms | parallel p50 ${q(par, 0.5)} p90 ${q(par, 0.9)} max ${q(par, 0.999)} ms`);
}
main();
