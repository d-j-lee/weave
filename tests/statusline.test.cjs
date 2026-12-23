'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { config } = require('../src/core/hook.cjs');
const { inherited, gitBash, statusLine } = require('../src/core/statusline.cjs');
const { binaries } = require('../src/core/policy.cjs');

function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "weave 상태 it's "));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const put = (name, value) => {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
    return file;
  };
  return { dir, put };
}
const line = (command, more) => ({ type: 'command', command, ...more });

test('the first settings file that defines a status line wins and nothing is written', (t) => {
  const { dir, put } = folder(t);
  const cwd = path.join(dir, 'project');
  const home = path.join(dir, 'home');
  assert.equal(inherited(cwd, home), null);
  put('home/settings.json', '\uFEFF' + JSON.stringify({ statusLine: line('user', { refreshInterval: 30 }) }));
  assert.deepEqual(inherited(cwd, home), line('user', { refreshInterval: 30 }));
  put('project/.claude/settings.json', { statusLine: line('project') });
  assert.equal(inherited(cwd, home).command, 'project');
  put('project/.claude/settings.local.json', '{ broken');
  assert.equal(inherited(cwd, home).command, 'project');
  const local = put('project/.claude/settings.local.json', { statusLine: line('local') });
  const before = fs.readFileSync(local);
  assert.equal(inherited(cwd, home).command, 'local');
  assert.deepEqual(fs.readFileSync(local), before);
  for (const bad of [null, {}, line(''), line(7), line('x'.repeat(4001)), { type: 'other', command: 'x' }]) {
    put('project/.claude/settings.local.json', { statusLine: bad });
    assert.equal(inherited(cwd, home), null);
  }
});

test('display options survive, plain commands join the pipeline and shell syntax is grouped', () => {
  const args = ["C:/a b/node's.exe", 'D:/x $(id)/hook.cjs', 'inbox', 'meter'];
  const own = line('python -I -S C:/s.py', { refreshInterval: 30, padding: 2 });
  const plain = statusLine(args, { own, bash: true });
  assert.equal(plain.refreshInterval, 30);
  assert.equal(plain.padding, 2);
  assert(plain.command.startsWith("'C:/a b/node'\\''s.exe' 'D:/x $(id)/hook.cjs' 'inbox' 'meter' 'tee' | "));
  assert(plain.command.endsWith(' | python -I -S C:/s.py'));
  const two = statusLine(args, { own: line('a && b # note'), bash: true });
  assert(two.command.endsWith(" 'tee' | { a && b # note\n\n}"));
  assert.doesNotMatch(statusLine(args, { bash: true }).command, /tee|\|/);
  // PowerShell cannot take the same quoting. It keeps Weave's own line.
  const ps = statusLine(args, { own, bash: false });
  assert.match(ps.command, /^powershell\.exe .* -EncodedCommand [A-Za-z0-9+/=]+$/);
  assert.equal(ps.refreshInterval, undefined);
});

test('Git Bash is found beside git.exe or from its explicit setting', { skip: process.platform !== 'win32' }, (t) => {
  const { dir, put } = folder(t);
  assert.equal(gitBash(null, {}), false);
  assert.equal(gitBash(path.join(dir, 'Git/cmd/git.exe'), {}), false);
  const bash = put('Git/bin/bash.exe', '');
  assert.equal(gitBash(path.join(dir, 'Git/cmd/git.exe'), {}), true);
  assert.equal(gitBash(path.join(dir, 'Git/ucrt64/bin/git.exe'), {}), true);
  assert.equal(gitBash(null, { CLAUDE_CODE_GIT_BASH_PATH: bash }), true);
  assert.equal(gitBash(null, { CLAUDE_CODE_GIT_BASH_PATH: path.join(dir, 'none.exe') }), false);
});

// Run the composed command in the shell Claude Code uses, with a real command behind it.
const { git } = binaries();
const shell =
  process.platform !== 'win32'
    ? '/bin/bash' // Not sh: dash has no `time` keyword.
    : [path.dirname(path.dirname(git || '')), path.dirname(path.dirname(path.dirname(git || '')))]
        .map((root) => path.join(root, 'bin', 'bash.exe'))
        .find((p) => fs.existsSync(p));
test('the user command receives the exact input and Weave stores only usage', { skip: !shell }, (t) => {
  const { dir, put } = folder(t);
  const inbox = path.join(dir, 'inbox');
  fs.mkdirSync(inbox);
  const copy = path.join(dir, 'copy.json');
  const script = put(
    'own.cjs',
    `const b=require('fs').readFileSync(0);require('fs').writeFileSync(process.argv[2],b);console.log('내 상태 줄 '+JSON.parse(b).model.display_name)`
  );
  const q = (s) => "'" + s.replaceAll('\\', '/').replaceAll("'", "'\\''") + "'";
  const own = [process.execPath, script, copy].map(q).join(' ');
  const input = JSON.stringify({
    session_id: '11111111-1111-4111-8111-111111111111',
    model: { display_name: '한글 $HOME `x` 모델' },
    cwd: 'PRIVATE',
    cost: { total_api_duration_ms: 2300 },
    rate_limits: {
      five_hour: { used_percentage: 11, resets_at: Math.floor(Date.now() / 1000) + 3600 },
      seven_day: { used_percentage: 2, resets_at: Math.floor(Date.now() / 1000) + 86400 },
    },
  });
  for (const command of [own, 'true && ' + own + ' # note', 'time ' + own, 'true; ' + own + ' \\']) {
    const cfg = config(process.execPath, inbox, true, { own: line(command), bash: true });
    const r = spawnSync(shell, ['-c', cfg.statusLine.command], { input, encoding: 'utf8' });
    assert.equal(r.stdout, '내 상태 줄 한글 $HOME `x` 모델\n', command + r.stderr);
    assert.equal(fs.readFileSync(copy, 'utf8'), input);
    const [name] = fs.readdirSync(inbox).filter((f) => f.endsWith('.json'));
    const text = fs.readFileSync(path.join(inbox, name), 'utf8');
    assert.doesNotMatch(text, /PRIVATE|모델/);
    const e = JSON.parse(text);
    assert.equal(e.kind, 'Meter');
    assert.equal(e.api, 2300);
    assert.equal(e.rates.five_hour.used_percentage, 11);
    fs.unlinkSync(path.join(inbox, name));
  }
  // Input Weave cannot read still reaches the user's command.
  const cfg = config(process.execPath, inbox, true, { own: line('cat'), bash: true });
  const r = spawnSync(shell, ['-c', cfg.statusLine.command], { input: 'not json', encoding: 'utf8' });
  assert.equal(r.stdout, 'not json');
  assert.deepEqual(fs.readdirSync(inbox), []);
});
