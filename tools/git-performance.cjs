// Run with trusted Weave source roots only, oldest first. Git never touches
// the projects in those roots. All generated files live in a new temporary repo.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { binaries } = require('../src/core/policy.cjs');
const exe = binaries().git;
const roots = process.argv.length > 2 ? process.argv.slice(2) : [path.join(__dirname, '..')];
const targets = roots.map((root) => ({
  diff: require(path.resolve(root, 'src/core/git.cjs')).diff,
  version: require(path.resolve(root, 'package.json')).version,
  samples: [],
}));
async function compare() {
  assert(exe, 'Git required');
  for (const k of Object.keys(process.env)) if (/^GIT_/i.test(k)) delete process.env[k];
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  process.env.GIT_CONFIG_GLOBAL = process.platform === 'win32' ? 'NUL' : '/dev/null';
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-git-perf-'));
  const run = (...args) => execFileSync(exe, args, { cwd, windowsHide: true, encoding: 'utf8' });
  try {
    run('init', '--quiet', '--template=', '-b', 'main');
    fs.mkdirSync(path.join(cwd, 'src'));
    const count = 5000;
    const name = (i) => 'src/module-' + i + '.txt';
    for (let i = 0; i < count; i++) fs.writeFileSync(path.join(cwd, name(i)), 'base ' + i + '\n');
    run('add', '--', 'src');
    fs.appendFileSync(path.join(cwd, name(count - 1)), 'changed\n');
    assert.equal(run('status', '--porcelain=v1', '-z').split('\0').length - 1, count);
    let reference;
    for (let i = -2; i < 16; i++) {
      for (const target of i % 2 ? [...targets].reverse() : targets) {
        const start = performance.now();
        const diff = await target.diff(exe, cwd, name(count - 1));
        const elapsed = performance.now() - start;
        assert(diff.includes('+base 4999') && diff.includes('+changed'));
        reference ??= diff;
        assert.equal(diff, reference);
        if (i >= 0) target.samples.push(Math.round(elapsed * 100) / 100);
      }
    }
    for (const { version, samples } of targets) {
      const sorted = [...samples].sort((a, b) => a - b);
      const median = (sorted[7] + sorted[8]) / 2;
      console.log(
        JSON.stringify({ version, git: run('--version').trim(), files: count, samples, median })
      );
    }
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 3 });
  }
}
compare().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
