'use strict';
// This file runs in the throwaway copy, not in Electron. Emit only bounded test metadata.
// A random stream marker prevents accidental log collisions. It is not an authentication token.
const path = require('node:path');
const mark = process.env.WEAVE_REPORT;
// Preloaded only in the single-process test copy. Discard the report marker and
// Windows-injected environment keys before any user module can observe them.
if (mark) {
  const keep = new Set(['TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'TZ', 'SYSTEMROOT']);
  for (const key of Object.keys(process.env)) {
    if (!keep.has(key.toUpperCase())) delete process.env[key];
  }
}
const tidy = (v, n) =>
  String(v ?? '')
    .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .slice(0, n);
module.exports = async function* report(events) {
  const stack = [];
  for await (const { type, data: d } of events) {
    if (type === 'test:start') {
      stack.length = d.nesting;
      stack.push(tidy(d.name, 160));
    }
    let payload;
    if (type === 'test:summary') {
      payload = { type: 'end', success: d.success, counts: d.counts, node: process.versions.node };
    } else if ((type === 'test:pass' || type === 'test:fail') && d.details?.type !== 'suite') {
      const error = d.details?.error;
      // Node can emit a passing file-level placeholder even when no tests were registered.
      const placeholder =
        d.nesting === 0 &&
        d.line === 1 &&
        d.column === 1 &&
        d.file &&
        path.resolve(d.name) === path.resolve(d.file);
      payload = {
        type: 'test',
        placeholder: !!placeholder,
        name: [...stack.slice(0, d.nesting), tidy(d.name, 160)].join(' › ').slice(0, 280),
        line: d.line || 0,
        state:
          d.skip !== undefined
            ? 'skip'
            : d.todo !== undefined
              ? 'todo'
              : type === 'test:pass'
                ? 'pass'
                : 'fail',
        ms: Math.round(d.details?.duration_ms || 0),
        reason: tidy(error?.cause?.message || error?.message, 350),
      };
    }
    if (payload) yield '\n' + mark + JSON.stringify(payload) + '\n';
  }
};
