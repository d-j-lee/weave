'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: turn } = require('node:timers/promises');
const { Terminal } = require('@xterm/xterm');
const { channel } = require('../src/core/output.cjs');
const L = require('../src/core/lens.js');
const S = require('../src/core/story.js');

test('one transport per project, preserving partial escapes, IME and surrogate halves across chunks', async () => {
  const messages = [[], []];
  const links = messages.map((data) => channel((k, v) => data.push([k, v])));
  for (const raw of ['\x1b', '[32m한', '글 입력', '\ud83d', '\udcbb', '\x1b[0m']) {
    links[0].send('data', raw);
    links[1].send('data', 'x');
  }
  await turn();
  assert.deepEqual(messages, [[['data', '\x1b[32m한글 입력💻\x1b[0m']], [['data', 'xxxxxx']]]);
});
test('a state or approval is an immediate ordering barrier and no queued text reaches a closed frame', async () => {
  const log = [];
  const c = channel((k, v) => log.push([k, v]));
  c.send('data', 'a');
  c.send('data', 'b');
  c.send('state', { phase: 'approval' });
  assert.deepEqual(log, [
    ['data', 'ab'],
    ['state', { phase: 'approval' }],
  ]);
  c.send('data', 'private');
  c.close();
  c.send('data', 'later');
  await turn();
  assert.equal(log.length, 2);
});
test('a burst of 4096 deltas uses 16 deliveries and respects ordering and chunk limits', async () => {
  const log = [];
  const c = channel((k, v) => log.push(v));
  const chunks = Array.from({ length: 4096 }, (_, i) => String(i) + '·');
  chunks.forEach((s) => c.send('data', s));
  assert.equal(log.length, 16);
  assert.equal(log.join(''), chunks.join(''));
  const large = ['one', '가'.repeat(32767), '나'.repeat(32768), '②', '\n'];
  large.forEach((s) => c.send('data', s));
  await turn();
  assert.equal(log.slice(16).join(''), large.join(''));
  assert(log.every((s) => s.length <= 32768));
});
function terminal(t, options) {
  const term = new Terminal(options);
  const history = L.scrollback(term);
  const write = (data) => new Promise((done) => term.write(data, done));
  const read = (rows, chars) => {
    const b = term.buffer.active;
    const viewport = b.viewportY;
    const fresh = L.screen(b, rows, chars);
    assert.deepEqual(L.screen(b, rows, chars, history), fresh);
    assert.equal(b.viewportY, viewport);
    return fresh;
  };
  t.after(() => {
    history.dispose();
    term.dispose();
  });
  return { term, history, write, read };
}
test('xterm only retranslates the live page and new history as a full buffer rotates', async (t) => {
  const { term, history, write, read } = terminal(t, { cols: 60, rows: 12, scrollback: 6500 });
  await write(Array.from({ length: 6600 }, (_, i) => '검증 ' + i + '\r\n').join(''));
  const b = term.buffer.active;
  assert.equal(b.baseY, 6500);
  const get = b.getLine.bind(b);
  let translations = 0;
  b.getLine = (index) => {
    const row = get(index);
    const translate = row.translateToString.bind(row);
    row.translateToString = (...args) => {
      translations++;
      return translate(...args);
    };
    return row;
  };
  const check = (count) => {
    translations = 0;
    const snap = read();
    assert.equal(translations - 6500, count);
    return snap;
  };
  check(6500);
  await write('\r\x1b[2K● 검사 중');
  assert.equal(check(term.rows).lines.at(-1), '● 검사 중');
  term.scrollLines(-60);
  await write('\r\n● Bash(npm test)\r\nFAIL 결과\r\n정리');
  assert.equal(check(term.rows + 3).lines.at(-1), '정리');
  history.clear();
  check(6500);
});
test('xterm rewrites, wrap boundaries, reflow, alternate screens and resets match a full read', async (t) => {
  const { term, write, read } = terminal(t, { cols: 15, rows: 8, scrollback: 32 });
  const log = (title) =>
    Array.from({ length: 45 }, (_, i) => title + i + ' e\u0301 한글💻\r\n').join('');
  await write(log('첫 화면'));
  read();
  for (const data of [
    '\x1b[H\x1b[2K덮어쓰기\x1b[8;1H',
    '가나다라'.repeat(20),
    '\x1b[4;6r\x1b[?6h\x1b#8',
    '\x1b[?6l\x1b[5;1H한글\r\n쓰기\r\n다음\r\n',
    '\x1b[r\x1b[8;1H\x1b[2K나눔\ud83d',
    '\udcbb\r\n한글',
    '\x1b[1;15H\x1b[1J',
    '\x1b[?1049h대화형',
    '\x1b[?1049l',
    '\x1b[3J' + log('지움'),
    '\x1bc' + log('교체'),
    log('전체 회전'),
  ]) {
    await write(data);
    read();
  }
  read(20, 175);
  read();
  term.resize(27, 10);
  read();
  term.resize(15, 8);
  read();
  term.clear();
  await write(log('새 출력'));
  read();
  term.reset();
  await write(log('새 세션'));
  assert.ok(read().lines.at(-1).includes('새 세션'));
});
test('identical lines can be reused but offsets, failures and repeated commands belong to this frame', () => {
  const read = L.reader(),
    story = S.reader();
  const first = read([
    '❯ 하나',
    '● Bash(npm test)',
    'FAIL bad',
    '❯ 둘',
    '● Bash(npm test)',
    'PASS ok',
  ]);
  const v1 = story(first);
  assert.equal(v1.byId.get(5).before, 2);
  const shifted = read(['❯ 둘', '● Bash(npm test)', 'PASS ok']);
  assert.equal(shifted[1].lines, first[3].lines);
  assert.equal(story(shifted).byId.get(2).before, null);
  const rewritten = read(['❯ 둘', '● Bash(npm test)', 'FAIL mismatch']);
  assert.notEqual(shifted[1].lines, rewritten[1].lines);
  assert.equal(story(rewritten).byId.get(2).mark, 'bad');
  assert.equal(v1.byId.get(5).before, 2);
  assert.equal(v1.byId.get(5).mark, 'good');
});
test('per-reader cache is bounded to one frame and is invalidated on alternate screens', () => {
  const one = L.reader(),
    two = L.reader();
  const frame = ['● Read(src/a.ts)', '둘째 줄', '● Bash(test)', 'FAIL 1'];
  const a = one(frame);
  assert.equal(one(frame)[0], a[0]);
  assert.notEqual(two(frame)[0], a[0]);
  const b = one(frame, 'alternate');
  assert.notEqual(b[0], a[0]);
  assert.notEqual(one(frame)[0], b[0]);
  one(['all new']);
  assert.notEqual(one(frame)[0].lines, a[0].lines);
});
test('repeated and identical outputs keep separate ids through grouping and turn changes', () => {
  const parse = L.reader(),
    story = S.reader();
  const src = ['❯ X', '● Bash(test)', 'PASS ok', '❯ X', '● Bash(test)', 'PASS ok'];
  const groups = parse(src);
  assert.deepEqual(groups, L.digest(src));
  assert.deepEqual(story(groups), S.build(L.digest(src)));
  assert.equal(story(groups).byId.size, 4);
  assert.equal(new Set(groups.map((g) => g.id)).size, 4);
  assert.deepEqual(
    groups.map((g) => g.turn),
    [1, 1, 2, 2]
  );
});
test('distinct results of one command survive reordering and expire after one frame', () => {
  const read = L.reader(),
    story = S.reader();
  const run = (n) => ['❯ 재검증', '● Bash(npm test)', '사례 ' + n, n % 2 ? 'FAIL' : 'PASS', '끝'];
  const ids = Array.from({ length: 1024 }, (_, i) => i);
  const before = read(ids.flatMap(run));
  story(before);
  const frame = ids.reverse().flatMap(run);
  const after = read(frame);
  const fresh = L.digest(frame);
  assert.deepEqual(after, fresh);
  assert.deepEqual(story(after), S.build(fresh));
  for (const [i, id] of ids.entries())
    assert.equal(after[2 * i + 1].lines, before[2 * id + 1].lines);
  const kept = read(run(0));
  assert.equal(kept[1].lines, before[1].lines);
  assert.notEqual(read(run(1))[1].lines, before[3].lines);
});
test('interior blanks and long rows remain distinct with identical headings and tails', () => {
  const read = L.reader();
  const head = '● Bash(npm test)',
    detail = '한글💻.'.repeat(1600),
    tail = 'PASS 끝';
  const a = read([head, detail, '', tail, '  '])[0];
  assert.equal(read([head, detail, ' ', '', tail])[0], a);
  const frames = [
    [head, detail, tail],
    [head, '', detail, tail],
    [head, detail.slice(0, -1) + '!', tail],
    [head, detail + '\n한 줄', tail],
    [head, detail, '한 줄', tail],
    [head, '\u202e다른 결과', tail],
  ];
  for (const lines of frames) {
    const groups = read(Object.freeze(lines));
    assert.deepEqual(groups, L.digest(lines));
    assert.notEqual(groups[0].lines, a.lines);
    assert.equal(read(lines)[0], groups[0]);
  }
});
test('a shifted continuation keeps the current command and retry links across 120-row chunks', () => {
  const read = L.reader(),
    story = S.reader();
  const run = (result) => ['● Bash(npm test)', ...Array(119).fill('검증 중'), result];
  const output = [...run('FAIL 오류'), '❯ 다시', ...run('PASS 성공')];
  for (const [lines, previous] of [
    [['❯ 시작', ...output], 122],
    [output, 121],
    [output.slice(122), null],
  ]) {
    const current = read(lines);
    const fresh = L.digest(lines);
    const summary = story(current);
    assert.deepEqual(current, fresh);
    assert.deepEqual(summary, S.build(fresh));
    assert.equal(current.at(-1).from, current.at(-2).id);
    assert.equal(summary.byId.get(current.at(-1).id).before, previous);
  }
});
test('incremental and full parsers agree under rewrites, repeated scroll, blanks and 120-line boundaries', () => {
  let seed = 61;
  const next = (n) => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % n;
  const choices = [
    '',
    '   ',
    '❯ 결제 테스트',
    '● Read(src/pay.ts)',
    '● Read(src/test.ts)',
    '권한 요청일 수 있음',
    '● Bash(npm test)',
    '> echo test',
    'Tests: 2 passed, 2 total',
    '● Bash(.\\gradlew test)',
    '9 tests completed, 3 failed',
    'FAIL mismatch',
    'PASS ok',
    'Expected 1',
    'Received 4',
    '● Update(src/pay.ts)',
    '  + await db.save(x)',
    '  - remove(x)',
    '  ▀',
    '\u202e위험',
    '100%',
    '● 응답',
    'PS C:\\work> go test',
    '--- FAIL: TestMain (0.02s)',
    '=== 3 passed in 0.22s ===',
    'ℹ tests 2',
    'ℹ pass 1',
    'ℹ fail 1',
    'ℹ cancelled 0',
    '# skipped 0',
    'v'.repeat(1000),
  ];
  const read = L.reader(),
    story = S.reader();
  const lines = ['❯ 테스트', '● Bash(npm test)', ...Array(246).fill('내용')];
  for (let i = 0; i < 180; i++) {
    if (i % 7 === 0) lines.splice(0, next(6));
    if (i % 3 === 0) lines[next(lines.length)] = choices[next(choices.length)];
    lines.push(choices[next(choices.length)]);
    const type = i % 13 === 0 ? 'alternate' : 'normal';
    const fresh = L.digest(lines, type),
      actual = read(lines, type);
    assert.deepEqual(actual, fresh, 'frame ' + i);
    assert.deepEqual(story(actual), S.build(fresh), 'story ' + i);
  }
});
