'use strict';
// Summarize diag/trace.cjs output.
const fs = require('node:fs');
const lines = fs.readFileSync(process.argv[2], 'utf8').trim().split('\n').map((l) => {
  const [ms, pid, role, op, res, file] = l.split(' ');
  return { ms: +ms, pid, role, op, res, file: file || '' };
});
const ext = (f) => (f.match(/\.(json|tmp|reply|open|sent|active|ready|gap)(\.tmp)?$/) || ['', 'other'])[0];
console.log('lines', lines.length);
const errors = {};
for (const e of lines)
  if (['readFileSync', 'writeFileSync', 'unlinkSync', 'renameSync'].includes(e.op) && e.res !== 'ok') {
    const k = `${e.role} ${e.op} ${e.res} ${ext(e.file)}`;
    errors[k] = (errors[k] || 0) + 1;
  }
console.log('mailbox errors by role op code ext:', Object.keys(errors).length ? '' : 'none');
for (const [k, v] of Object.entries(errors).sort((a, b) => b[1] - a[1])) console.log('  ' + v + '  ' + k);
const slow = lines.filter((e) => /-slow$|^stall$/.test(e.op));
const ms = (e) => parseInt(e.res, 10);
const group = {};
for (const e of slow) (group[e.op] ||= []).push(ms(e));
for (const [op, v] of Object.entries(group)) {
  v.sort((a, b) => a - b);
  console.log(`${op}: n=${v.length} p50=${v[Math.floor(v.length / 2)]} max=${v.at(-1)}ms`);
}
// Per hook process timeline.
// Windows reuses PIDs: a 'start' line begins a new hook process.
const byPid = new Map();
const current = new Map();
let serial = 0;
for (const e of lines) {
  if (e.role !== 'hook') continue;
  if (e.op === 'start' || !current.has(e.pid)) current.set(e.pid, e.pid + '#' + serial++);
  const key = current.get(e.pid);
  (byPid.get(key) || byPid.set(key, []).get(key)).push(e);
}
const hostClaim = new Map(); // event file -> host unlink ok ms
for (const e of lines) if (e.role === 'host' && e.op === 'unlinkSync' && e.res === 'ok') hostClaim.set(e.file, e.ms);
const published = lines.filter((e) => e.role === 'host' && e.op === 'renameSync' && e.res === 'ok' && e.file.endsWith('.reply.tmp'));
let total = 0, suspicious = 0;
const rows = [];
for (const [pid, ev] of byPid) {
  total++;
  const start = ev.find((e) => e.op === 'start')?.ms ?? ev[0].ms;
  const made = ev.find((e) => e.op === 'renameSync' && e.res === 'ok' && e.file.endsWith('.tmp'));
  const eventFile = made && made.file.replace(/\.tmp$/, '.json');
  const claim = eventFile && hostClaim.get(eventFile);
  const exit = ev.find((e) => e.op === 'exit');
  const seenReply = ev.find((e) => e.op === 'exists' && e.res === 'ok');
  const unlinked = ev.find((e) => e.op === 'unlinkSync' && e.res === 'ok' && e.file.endsWith('.reply'));
  const failedOps = ev.filter((e) => ['readFileSync', 'unlinkSync'].includes(e.op) && e.res !== 'ok');
  const relayMissing = ev.find((e) => e.op === 'exists' && e.res === 'missing');
  const waited = exit ? exit.ms - start : null;
  const reply = claim ? published.find((p) => p.ms >= claim && p.ms - claim < 6000) : null;
  const rel = (t) => (t == null ? '-' : t - start);
  const flag = (seenReply && !unlinked) || failedOps.length || (waited != null && waited > 2500);
  if (!flag) continue;
  suspicious++;
  const near = slow.filter((e) => e.ms >= start && e.ms <= (exit?.ms ?? start + 6000)).map((e) => `${e.op}:${e.res}@${rel(e.ms)}`);
  rows.push(`pid ${pid}: near=[${near.slice(0, 8).join(',')}${near.length > 8 ? ',+' + (near.length - 8) : ''}] event@${rel(made?.ms)} hostClaim@${rel(claim)} replyPub@${rel(reply?.ms)} hookSaw@${rel(seenReply?.ms)} hookUnlink@${rel(unlinked?.ms)} errs=${failedOps.map((e) => e.op + ':' + e.res + '@' + rel(e.ms)).join(',') || 0} relayMissing@${rel(relayMissing?.ms)} exit=${exit?.res}`);
}
console.log(`hook processes ${total}, suspicious ${suspicious}`);
for (const r of rows.slice(0, 60)) console.log('  ' + r);
// Event latency: hook publishes .json, host claims it.
const lat = [];
for (const [, ev] of byPid) {
  const made = ev.find((e) => e.op === 'renameSync' && e.res === 'ok' && e.file.endsWith('.tmp'));
  const c = made && hostClaim.get(made.file.replace(/\.tmp$/, '.json'));
  if (c) lat.push(c - made.ms);
}
lat.sort((a, b) => a - b);
const q = (p) => (lat.length ? lat[Math.min(lat.length - 1, Math.floor(p * lat.length))] : null);
console.log(`hook event -> host claim ms: n=${lat.length} p50=${q(0.5)} p90=${q(0.9)} p99=${q(0.99)} max=${lat.at(-1) ?? null}`);
