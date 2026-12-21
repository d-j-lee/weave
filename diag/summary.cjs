'use strict';
// Summarize diag/trace.cjs output: sharing errors and the fate of each reply.
const fs = require('node:fs');
const lines = fs.readFileSync(process.argv[2], 'utf8').trim().split('\n').map((l) => {
  const [ms, pid, role, op, res, file] = l.split(' ');
  return { ms: +ms, pid, role, op, res, file: file || '' };
});
const ext = (f) => (f.match(/\.(json|tmp|reply|open|sent|active|ready|gap)(\.tmp)?$/) || ['', 'other'])[0];
const errors = {};
for (const e of lines) if (!['ok', 'missing'].includes(e.res) && e.op !== 'exit') {
  const k = `${e.role} ${e.op} ${e.res} ${ext(e.file)}`;
  errors[k] = (errors[k] || 0) + 1;
}
console.log('lines', lines.length);
console.log('sharing/other errors by role op code ext:');
for (const [k, v] of Object.entries(errors).sort((a, b) => b[1] - a[1])) console.log('  ' + v + '  ' + k);
// Reply lifecycle per ticket (basename without extension).
const tickets = new Map();
const tk = (f) => f.replace(/\.(reply|open|sent)(\.tmp)?$/, '');
for (const e of lines) {
  if (!/\.(reply)(\.tmp)?$/.test(e.file)) continue;
  const t = tickets.get(tk(e.file)) || { events: [] };
  t.events.push(e);
  tickets.set(tk(e.file), t);
}
let published = 0, claimed = 0, untouched = 0;
const unclaimed = [];
for (const [id, t] of tickets) {
  const pub = t.events.find((e) => e.role === 'host' && e.op === 'renameSync' && e.res === 'ok');
  if (!pub) continue;
  published++;
  const claim = t.events.find((e) => e.role === 'hook' && e.op === 'unlinkSync' && e.res === 'ok');
  if (claim) { claimed++; continue; }
  if (!t.events.some((e) => e.role === 'hook')) { untouched++; continue; }
  const rel = (e) => `${e.role}:${e.op}:${e.res}@${e.ms - pub.ms}ms`;
  const hookExit = lines.find((e) => e.op === 'exit' && t.events.some((x) => x.pid === e.pid));
  unclaimed.push(id.slice(0, 8) + ' ' + t.events.map(rel).join(' ') + (hookExit ? ' exit ' + hookExit.res + '@' + (hookExit.ms - pub.ms) + 'ms' : ''));
}
console.log(`replies published ${published}, claimed by hook ${claimed}, never touched by a hook ${untouched}, seen by a hook but unclaimed ${unclaimed.length}`);
for (const u of unclaimed.slice(0, 40)) console.log('  ' + u);
// Event latency: hook publishes .json, host claims it.
const made = new Map();
const lat = [];
for (const e of lines) {
  if (e.role === 'hook' && e.op === 'renameSync' && e.res === 'ok') made.set(e.file.replace(/\.tmp$/, '.json'), e.ms);
  if (e.role === 'host' && e.op === 'unlinkSync' && e.res === 'ok' && made.has(e.file)) lat.push(e.ms - made.get(e.file));
}
lat.sort((a, b) => a - b);
const q = (p) => lat.length ? lat[Math.min(lat.length - 1, Math.floor(p * lat.length))] : null;
console.log(`hook event -> host claim ms: n=${lat.length} p50=${q(0.5)} p90=${q(0.9)} p99=${q(0.99)} max=${lat.at(-1) ?? null}`);
