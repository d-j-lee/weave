// Pass trusted Weave source roots in comparison order. Measure only the two
// readers fed by xterm. Keep fixture generation and equality checks outside.
'use strict';
const path = require('node:path');
const assert = require('node:assert/strict');
const roots = process.argv.length > 2 ? process.argv.slice(2) : [path.join(__dirname, '..')];
const targets = roots.map((root) => ({
  lens: require(path.resolve(root, 'src/core/lens.js')),
  story: require(path.resolve(root, 'src/core/story.js')),
}));
const rows = 6500;
const log = Array.from({ length: rows }, (_, i) => {
  switch (i % 12) {
    case 0:
      return '● Bash(npm test -- group-' + i + ')';
    case 1:
      return 'PASS 1 passed';
    case 2:
      return '● Read(src/ledger/transaction-' + i + '.ts)';
    case 8:
      return '● Update(src/api/payment-' + i + '.ts)';
    case 9:
      return '  + await payments.runOnce(key)';
    default:
      return 'regel-' + i + ' · 요청별 메모 · 처리된 레코드 ' + i;
  }
});
function measure(name, initial, change) {
  const runs = targets.map(({ lens, story }) => ({
    read: lens.reader(),
    summarize: story.reader(),
    samples: [],
  }));
  let lines = initial;
  for (let i = -5; i < 25; i++) {
    lines = change(lines, i);
    assert.equal(lines.length, rows);
    for (const run of i % 2 ? [...runs].reverse() : runs) {
      const input = Object.freeze(lines.join('\n').split('\n'));
      const start = performance.now();
      const groups = run.read(input);
      const summary = run.summarize(groups);
      const elapsed = performance.now() - start;
      if (i >= 0) run.samples.push(elapsed);
      run.output = { groups, summary };
    }
    for (const run of runs.slice(1)) assert.deepEqual(run.output, runs[0].output);
    if (i === 0 || i === 24) {
      const groups = targets[0].lens.digest(lines);
      assert.deepEqual(runs[0].output, { groups, summary: targets[0].story.build(groups) });
    }
  }
  for (const [index, { samples }] of runs.entries()) {
    const sorted = [...samples].sort((a, b) => a - b);
    const rank = (p) => +sorted[Math.ceil(p * sorted.length) - 1].toFixed(3);
    console.log(
      JSON.stringify({ name, index, n: samples.length, p50ms: rank(0.5), p95ms: rank(0.95) })
    );
  }
}
measure('redraw', log, (lines, i) => [...lines.slice(0, -1), '● 결과 확인 중 ' + i]);
measure('scroll', log, (lines, i) => [
  ...lines.slice(3),
  '● Bash(gradlew test)',
  'Tests run: 9, Failures: 1, Errors: 0, Skipped: 2',
  'FAIL check-' + i,
]);
const attempt = (i) => ['● Bash(npm test)', '사례 ' + i, i % 2 ? 'PASS 확인' : 'FAIL 확인', '끝'];
const repeated = Array.from({ length: rows / 4 }, (_, i) => attempt(i + 100)).flat();
measure('retry', repeated, (lines, i) => [...lines.slice(4), ...attempt(i)]);
const batch = (start, length) =>
  Array.from({ length }, (_, i) => 'RAW_0#' + String(start + i).padStart(6, '0') + ' 한글');
measure('bulk', batch(0, rows), (lines, i) => [...lines.slice(200), ...batch(rows + (i + 5) * 200, 200)]);
