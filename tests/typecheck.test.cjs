'use strict';
// The type checker as a gate: today's diagnostics are recorded, new ones fail.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  programs,
  diagnose,
  check,
  compare,
  report,
  readBaseline,
  main,
} = require('../tools/typecheck.cjs');

function scratch(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-types-'));
  const file = (name, text) => {
    fs.writeFileSync(path.join(dir, name), text);
    return path.join(dir, name);
  };
  try {
    return run(file, dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
const found = (diagnostics) =>
  diagnostics.map((d) => path.basename(d.file) + ' ' + d.code + ' line ' + d.line);

test('type diagnostics match the recorded baseline', () => {
  const result = check();
  const diff = compare(result, readBaseline());
  assert(diff.compiler && diff.changes.length === 0, '\n' + report(result, diff, () => null));
});

test('the Node program reports the faults the gate is meant to stop', () =>
  scratch((file) => {
    const host = file(
      'host.cjs',
      [
        "'use strict';",
        "const moved = require('./moved.cjs');",
        'class Meter {',
        '  reserve(amount) {',
        '    return amount;',
        '  }',
        '}',
        'const meter = new Meter();',
        'meter.reserv(1);',
        'meter.reserve(1, 2);',
        'removedHelper();',
        'new Set([1]).union(new Set([2]));',
        '// @ts-ignore',
        'module.exports = { moved };',
        '',
      ].join('\n')
    );
    assert.deepEqual(found(diagnose('node', [host])), [
      'host.cjs TS2307 line 2',
      'host.cjs TS2551 line 9',
      'host.cjs TS2554 line 10',
      'host.cjs TS2304 line 11',
      'host.cjs ts-ignore line 13',
    ]);
  }));

test('renderer scripts share one global scope with the globals the runtime adds', () =>
  scratch((file) => {
    // A shared module: its Node branch never runs in the renderer, and its global is
    // declared for the scripts loaded after it.
    const shared = file(
      'shared.js',
      [
        '(function (root, bind) {',
        "  if (typeof module === 'object') module.exports = bind(require('./node-only.cjs'));",
        '  else root.WeaveProbe = bind();',
        '})(globalThis, function () {',
        '  return { ready: true };',
        '});',
        '',
      ].join('\n')
    );
    const first = file('first.js', 'function renderBoard() {}\n');
    const second = file(
      'second.js',
      [
        'renderBoard();',
        'renderBorad();',
        'void WeaveProbe;',
        'void WeaveMissing;',
        'desk.init();',
        'desk.inti();',
        'new Terminal({ rows: 4 });',
        '',
      ].join('\n')
    );
    const xterm = programs.renderer
      .roots()
      .find((f) => f.split(path.sep).join('/').includes('/@xterm/xterm/'));
    assert(xterm, 'The renderer loads the bundled terminal');
    assert.deepEqual(found(diagnose('renderer', [xterm, shared, first, second])), [
      'second.js TS2552 line 2',
      'second.js TS2304 line 4',
      'second.js TS2339 line 6',
    ]);
  }));

test('a changed count fails in either direction and the report points at new lines', () => {
  const result = {
    typescript: '5.9.3',
    programs: { node: { 'src/a.cjs': { TS2339: 2 }, 'src/b.cjs': { TS2304: 1 } } },
    diagnostics: [
      { program: 'node', file: 'src/a.cjs', line: 3, column: 1, code: 'TS2339', message: 'one' },
      { program: 'node', file: 'src/a.cjs', line: 9, column: 1, code: 'TS2339', message: 'two' },
      { program: 'node', file: 'src/b.cjs', line: 1, column: 1, code: 'TS2304', message: 'three' },
    ],
  };
  const same = { typescript: '5.9.3', programs: result.programs };
  assert.deepEqual(compare(result, same), { compiler: true, changes: [] });

  const more = compare(result, {
    typescript: '5.9.3',
    programs: { node: { 'src/a.cjs': { TS2339: 1 }, 'src/b.cjs': { TS2304: 1 } } },
  });
  assert.deepEqual(more.changes, [
    { program: 'node', file: 'src/a.cjs', code: 'TS2339', from: 1, to: 2 },
  ]);
  const text = report(result, more, () => new Set([9]));
  assert.match(text, /^\+ src\/a\.cjs:9:1 two$/m);
  assert.match(text, /^ {2}src\/a\.cjs:3:1 one$/m);
  assert.match(text, /Do not raise the baseline/);
  assert.match(text, /--update --accept-new/);

  const fewer = compare(result, {
    typescript: '5.9.3',
    programs: {
      node: { 'src/a.cjs': { TS2339: 2 }, 'src/b.cjs': { TS2304: 1 }, 'src/c.cjs': { TS2551: 1 } },
    },
  });
  assert.deepEqual(fewer.changes, [
    { program: 'node', file: 'src/c.cjs', code: 'TS2551', from: 1, to: 0 },
  ]);
  assert.match(
    report(result, fewer, () => null),
    /npm run typecheck -- --update/
  );

  assert.equal(compare(result, { ...same, typescript: '5.8.0' }).compiler, false);
});

test('--update records a lower count and needs --accept-new for a higher one', () =>
  scratch((file) => {
    const quiet = { log: () => {}, warn: () => {} };
    const result = (count) => ({
      typescript: '5.9.3',
      programs: { node: { 'src/a.cjs': { TS2339: count } } },
      diagnostics: [],
    });
    const baseline = file(
      'baseline.json',
      JSON.stringify({ typescript: '5.9.3', programs: result(2).programs })
    );
    const recorded = () => readBaseline(baseline).programs.node['src/a.cjs'].TS2339;

    assert.equal(main(['--update'], { result: result(3), file: baseline, ...quiet }), 1);
    assert.equal(recorded(), 2);
    assert.equal(main([], { result: result(3), file: baseline, ...quiet }), 1);
    assert.equal(
      main(['--update', '--accept-new'], { result: result(3), file: baseline, ...quiet }),
      0
    );
    assert.equal(recorded(), 3);
    assert.equal(main(['--update'], { result: result(1), file: baseline, ...quiet }), 0);
    assert.equal(recorded(), 1);
    assert.equal(main([], { result: result(1), file: baseline, ...quiet }), 0);
  }));
