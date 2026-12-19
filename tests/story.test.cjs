'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const { digest, shade } = require('../src/core/lens.js');
const { build, collapse } = require('../src/core/story.js');
const read = (lines) => build(digest(lines));
test('a turn links exact repeated commands to the old and new assertions in screen order', () => {
  const s = read([
    '❯ 재현해 줘',
    '● Bash(npm test -- race)',
    'FAIL 같은 키',
    'Expected 1',
    'Received 4',
    'at src/test.ts:12',
    '● 실패',
    '❯ 다시 확인',
    '● Bash(npm test -- race)',
    'PASS 9 passed',
    'Expected 1',
    'Received 1',
  ]);
  assert.equal(s.turns.length, 2);
  assert.deepEqual(
    s.turns.map((t) => t.no),
    [1, 2]
  );
  const a = s.byId.get(2),
    b = s.byId.get(9);
  assert.equal(a.measure, '기대 1 / 실제 4');
  assert.match(a.sub, /src\/test.ts:12/);
  assert.equal(b.before, a.id);
  assert.equal(b.change, '실패 → 통과 표시');
  assert.equal(b.measure, '기대 1 / 실제 1');
});
test('different commands, long truncated labels and standalone pass text cannot imply recovery', () => {
  for (const [a, b] of [
    ['npm test -- a', 'npm test -- b'],
    ['npm test ' + 'x'.repeat(490), 'npm test ' + 'x'.repeat(490)],
  ]) {
    const s = read([
      '❯ a',
      '● Bash(' + a + ')',
      'FAIL',
      '❯ b',
      '● Bash(' + b + ')',
      'PASS',
      '❯ c',
      'PASS',
    ]);
    assert(s.turns.every((t) => !t.delta));
  }
});
test('test regression is reported and repeated prompts have separate keys', () => {
  const s = read(['❯ 재실행', '● Bash(npm test)', 'PASS', '❯ 재실행', '● Bash(npm test)', 'FAIL']);
  assert.equal(s.turns[1].delta, '통과 → 실패 표시');
  assert.notEqual(s.turns[1].key, s.turns[0].key);
});
test('npm command echoes remain in their parent command, mixed test totals are failure clues', () => {
  const s = read([
    '❯ 실행',
    '● Bash(npm test)',
    '> example@1.0 test',
    '> vitest run',
    '18 passed, 2 failed',
    '● 확인 중',
  ]);
  assert.equal(s.turns.length, 1);
  assert.equal(s.byId.get(2).mark, 'bad');
  assert.equal(shade('0 failed'), '');
  assert.equal(shade('3 passed, 0 failed'), 'pos');
});
test('path collisions stay distinct and added calls are attributed only to visible plus lines', () => {
  const t = read([
    '● Read(a/x.ts)',
    '● Read(b/x.ts)',
    '● Update(a/x.ts)',
    '  − old.run()',
    '  + await payments.runOnce(key)',
    '  + await db.save(key)',
  ]).turns[0];
  assert.match(t.items[0].main, /a\/x.ts.*b\/x.ts/);
  assert.match(t.items[1].sub, /payments\.runOnce\(\).*db\.save/);
  assert(!t.items[1].sub.includes('old.run'));
  assert.equal(t.edit, 1);
});
test('a compact run retains all source links; warnings, edits, checks and the current activity stay visible', () => {
  const rows = read([
    '❯ 구현',
    '● Read(a)',
    '● Bash(ls)',
    '● Read(b)',
    '● Bash(pwd)',
    'warning: disk',
    '● Bash(check)',
    '● Update(x)',
    '● Read(c)',
    '● Bash(date)',
    '● Read(d)',
  ]).turns[0].items;
  const result = collapse(rows, new Set());
  assert.equal(result.filter((x) => x.bundle).length, 1);
  assert.equal(result[1].bundle.length, 3);
  assert.deepEqual(
    result.flatMap((x) => x.bundle || [x]),
    rows
  );
  assert.equal(result.at(-1), rows.at(-1));
  assert.equal(collapse(rows, new Set([3])).length, rows.length);
});
test('permission-like output is never a grant or a suppressible step', () => {
  const s = read([
    '● Bash(ls)',
    'Allow this action?',
    '● Bash(print)',
    '권한 요청',
    '● Bash(date)',
    'Permission denied',
  ]);
  for (const item of s.byId.values()) {
    assert.equal(item.quiet, false);
    assert(!Object.hasOwn(item, 'approval'));
  }
});
test('summary contains no raw code lines from the edit and can be rebuilt after a redraw', () => {
  const s = read(['❯ 정리', '● Update(module.ts)', '  + const PRIVATE_LITERAL = 1;']);
  assert(!JSON.stringify(s.turns).includes('PRIVATE_LITERAL'));
  assert.equal(read(['❯ 새 일']).turns[0].items.length, 1);
});

test('unknown or chained commands stay visible among repeated lookups', () => {
  const rows = read([
    '● Bash(git status -s)',
    '● Bash(ls && deploy)',
    '● Bash(pwsh ./publish.ps1)',
    '● Bash(pwd)',
  ]).turns[0].items;
  assert.deepEqual(
    rows.map((row) => row.quiet),
    [true, false, false, true]
  );
});

test('only exact tracked paths in the current Git list are linked, never a basename guess', () => {
  const { relatedFiles } = require('../src/core/story.js');
  const files = ['src/a.ts', 'test/a.ts', 'src/b.js'].map((name) => ({ name, status: ' M' }));
  files.push({ name: 'secrets.txt', status: '??' });
  const links = (lines) => {
    const groups = digest(lines);
    return relatedFiles(groups[0], build(groups).turns[0].items[0], files);
  };
  assert.deepEqual(links(['● Bash(npm test)', 'FAIL', 'at test/a.ts:42:16']), ['test/a.ts']);
  assert.deepEqual(links(['● Update(.\\src\\a.ts)']), ['src/a.ts']);
  assert.deepEqual(links(['● Update(a.ts)', '● Update(../src/b.js)', '● Update(secrets.txt)']), []);
  assert.deepEqual(links(['● Bash(npm test)', 'at D:\\src\\a.ts:16', 'at a.ts:42']), []);
});
test('server-side runner summaries separate failures, errors and omitted tests', () => {
  const { totals, assess, defaults } = require('../src/core/lens.js');
  for (const [cmd, line] of [
    [
      '.\\mvnw.cmd verify',
      '[ERROR] Tests run: 9, Failures: 1, Errors: 1, Skipped: 2, Time elapsed: 0.199 s <<< FAILURE! -- in org.example.Tests',
    ],
    ['./gradlew test', '9 tests completed, 2 failed, 2 skipped'],
    [
      'dotnet test',
      'Failed!  - Failed:   2, Passed: 5, Skipped:  2, Total:  9, Duration: 190 ms - Payment.Tests.dll',
    ],
    ['pytest', '=============== 2 failed, 5 passed, 2 skipped in 0.31s ==============='],
    ['npm test', 'Tests:  2 failed, 2 skipped, 5 passed, 9 total'],
  ]) {
    const rows = totals(line);
    assert.equal(rows.passed, 5, line);
    assert.equal(rows.failed + rows.errors, 2);
    assert.equal(rows.skipped, 2);
    const groups = digest(['❯ test', '● Bash(' + cmd + ')', line]);
    const item = build(groups).byId.get(2);
    assert.equal(item.mark, 'bad');
    assert.match(item.main, /통과 5\/9.*제외 2/);
    assert.equal(item.cmd, cmd);
    const analysis = assess({ active: true, phase: 'ready', goal: 'test' }, groups, defaults());
    assert.equal(analysis.code, 'risk');
    assert.match(analysis.detail, /통과 5\/9/);
    assert(!analysis.draft.includes(line));
  }
});
test('skipped-only, inconsistent and incomplete counts cannot confirm a passing suite', () => {
  const { totals } = require('../src/core/lens.js');
  for (const line of [
    'Tests: 1 passed, 8 total',
    'Tests: 2 passed, 1 passed, 3 total',
    'Tests run: 1, Failures: 2, Errors: 1, Skipped: 0',
    'tests: 0 passed, 0 total',
    'tests: 8 passed, 8 total. rerun',
  ])
    assert.equal(totals(line), null);
  assert.equal(shade('Tests run: 2, Failures: 0, Errors: 0, Skipped: 2'), 'warn');
  assert.equal(shade('Tests run: 2, Failures: 0, Errors: 0, Skipped: 0'), 'pos');
  const mixed = read([
    '● Bash(mvn test)',
    '[ERROR] Tests run: 2, Failures: 1, Errors: 0, Skipped: 0',
    '[INFO] Tests run: 7, Failures: 0, Errors: 0, Skipped: 0',
  ]);
  assert.match(mixed.turns[0].items[0].main, /통과 1\/2.*실패 1/);
});
test('wrapper commands keep their turn and terminal evidence stays attached on recovery', () => {
  const result = read([
    '❯ 테스트',
    './gradlew test',
    '> Task :core:test FAILED',
    '9 tests completed, 2 failed',
    '❯ 재시도',
    './gradlew test',
    '9 tests completed',
  ]);
  assert.equal(result.turns.length, 2);
  assert.equal(result.turns[1].delta, '실패 → 통과 표시');
  assert.match(result.turns[0].items[1].sub, /통과 7\/9/);
  assert.equal(shade('Caused by: java.lang.IllegalStateException: bad'), 'neg');
  assert.equal(shade('--- FAIL: TestWallet (0.02s)'), 'neg');
});
test('node test and TAP totals account for cancellation, pending tests and skips', () => {
  for (const token of ['ℹ', '#']) {
    const groups = digest([
      '● Bash(node --test)',
      ...['tests 8', 'suites 0', 'pass 4', 'fail 1', 'cancelled 1', 'skipped 1', 'todo 1'].map(
        (k) => token + ' ' + k
      ),
    ]);
    assert.deepEqual(groups[0].totals, { total: 8, passed: 4, failed: 1, errors: 1, skipped: 2 });
    assert.equal(groups[0].hits, 1);
    assert.match(build(groups).byId.get(1).main, /통과 4\/8.*오류 1/);
  }
  const g = digest(['● Bash(node --test)', 'ℹ tests 4', 'ℹ pass 1', 'ℹ fail 0'])[0];
  assert.equal(g.totals, undefined);
  assert.equal(g.pass, 0);
});
