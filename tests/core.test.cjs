'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const crypto = require('node:crypto'),
  fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const { spawnSync, execFileSync } = require('node:child_process');
const { Journal, ReviewWindow, initial, next } = require('../src/core/journal.cjs');
const { minimize, config } = require('../src/core/hook.cjs');
const {
  launch,
  reviewArgs,
  reviewPrompt,
  url,
  size,
  binaries,
  uuid,
} = require('../src/core/policy.cjs');
const git = require('../src/core/git.cjs');
function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave 한글 '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
test('hook discards command, output, paths, agent and prompt', () => {
  const v = minimize({
    hook_event_name: 'PostToolUse',
    tool_name: 'Read',
    tool_input: { file: 'secret' },
    tool_response: 'secret',
    cwd: 'secret',
    agent_id: 'secret',
    prompt: 'secret',
  });
  assert.deepEqual(v, { kind: 'PostToolUse', tool: 'Read', nested: true });
  assert.equal(minimize({ hook_event_name: 'Unsupported' }), null);
  assert.equal(
    minimize({ hook_event_name: 'PostToolUse', tool_name: 'mcp__private__id' }).tool,
    ''
  );
});
test('external hook reads a real stdin stream, publishes one redacted file and stays silent', (t) => {
  const dir = temp(t);
  const cfg = config(process.execPath, dir).hooks.PostToolUse[0].hooks[0];
  const p = spawnSync(cfg.command, cfg.args, {
    input: JSON.stringify({
      hook_event_name: 'PostToolUse',
      tool_name: 'Edit',
      tool_input: 'SECRET',
    }),
  });
  assert.equal(p.status, 0);
  assert.equal(p.stdout.length, 0);
  assert.equal(p.stderr.length, 0);
  const out = fs.readdirSync(dir);
  assert.equal(out.length, 1);
  assert.ok(out[0].endsWith('.json'));
  const e = fs.readFileSync(path.join(dir, out[0]), 'utf8');
  assert(!e.includes('SECRET'));
  assert.equal(JSON.parse(e).tool, 'Edit');
});
test('an interrupted observation carries no input, session data or request', (t) => {
  for (const monitor of [false, true]) {
    const dir = temp(t);
    const cfg = config(process.execPath, dir, monitor).hooks.PostToolUse[0].hooks[0];
    const r = spawnSync(cfg.command, cfg.args, { input: '{"private":"fixture' });
    assert.equal(r.status, 0);
    assert.equal(r.stdout.length + r.stderr.length, 0);
    const files = fs.readdirSync(dir);
    assert.equal(files.length, 1);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, files[0]))), {
      kind: 'ObservationGap',
    });
  }
});
test('a missing optional usage sample does not interrupt observations', (t) => {
  const dir = temp(t);
  const r = spawnSync(process.execPath, [require.resolve('../src/core/hook.cjs'), dir, 'meter'], {
    input: 'not-json',
  });
  assert.equal(r.status, 0);
  assert.deepEqual(fs.readdirSync(dir), []);
});
test('ring retains exactly the last 300 events, sequence remains monotonic', () => {
  let d = initial();
  for (let i = 0; i < 340; i++) d = next(d, { kind: 'Stop', message: 'SECRET' }, i);
  assert.equal(d.seq, 340);
  assert.equal(d.events.length, 300);
  assert.equal(d.events[0].seq, 41);
  assert.ok(!JSON.stringify(d).includes('SECRET'));
});
test('journal restores per-directory cursor, goal, note and session', (t) => {
  const dir = temp(t),
    j = new Journal(dir, 'D:/project');
  const session = crypto.randomUUID();
  j.set({ session, goal: '테스트' });
  j.add({ kind: 'Note', message: '결정' });
  j.set({ read: 1 });
  assert.deepEqual(new Journal(dir, 'D:/project').data, j.data);
  assert.equal(new Journal(dir, 'D:/other').data.seq, 0);
  j.clear();
  assert.deepEqual(j.data, initial());
  assert(!fs.existsSync(j.file));
});
test('corruption cannot silently replace local history', (t) => {
  const dir = temp(t),
    j = new Journal(dir, 'work');
  fs.writeFileSync(j.file, '{');
  assert.throws(() => new Journal(dir, 'work'));
  assert.equal(fs.readFileSync(j.file, 'utf8'), '{');
});
test('one-shot gate needs user opt-in and a successful main edit, then fires exactly once', () => {
  const g = new ReviewWindow(),
    edit = { kind: 'PostToolUse', tool: 'Edit' },
    stop = { kind: 'Stop' };
  g.observe(edit);
  assert(!g.observe(stop));
  g.set(true);
  g.observe({ ...edit, nested: true });
  assert(!g.observe(stop));
  g.observe({ kind: 'PostToolUseFailure', tool: 'Edit' });
  assert(!g.observe(stop));
  g.observe(edit);
  assert(!g.observe({ ...stop, nested: true }));
  assert(g.observe(stop));
  assert(!g.observe(stop));
  assert(!g.armed);
});
test('API failure and cancellation both disarm review', () => {
  const g = new ReviewWindow();
  for (const kind of ['SessionEnd', 'StopFailure', 'Closed', 'Exited']) {
    g.set(true);
    g.observe({ kind: 'PostToolUse', tool: 'Write' });
    g.observe({ kind });
    assert(!g.observe({ kind: 'Stop' }));
    assert(!g.armed);
  }
});
test('rejects navigation to local schemes and embedded credentials', () => {
  for (const address of [
    'http://example.org',
    'file:///C:/',
    'javascript:alert(1)',
    'https://u:p@example.org',
    'weave://desk/',
    'data:text/html,x',
  ])
    assert.throws(() => url(address));
  assert.equal(url('https://example.org'), 'https://example.org/');
});
test('terminal bounds are finite and bounded', () => {
  assert.throws(() => size({ cols: NaN, rows: 8 }));
  assert.throws(() => size({ cols: 80, rows: -2 }));
  assert.deepEqual(size({ cols: 999, rows: 1 }), { cols: 450, rows: 5 });
});
test('native launch and PowerShell invocation avoid shell interpolation', () => {
  const id = crypto.randomUUID(),
    bin = { claude: 'C:/home A/claude.exe', pwsh: 'C:/pwsh.exe' },
    file = 'D:/x $(& foo)/settings.json';
  const direct = launch(bin, id, false, file, false);
  assert.equal(direct.exe, bin.claude);
  assert.deepEqual(direct.args, [
    '--session-id',
    id,
    '--permission-mode',
    'default',
    '--settings',
    file,
  ]);
  const p = launch(bin, id, true, file, true);
  assert(!p.args.join(' ').includes('foo'));
  assert.equal(p.env.WEAVE_ARG5, file);
  assert.equal(p.env.WEAVE_ARG0, '--resume');
  assert.throws(() => launch(bin, 'x', false, '', true));
  assert(!uuid(''));
  assert(uuid(id));
});
test('helper invocation has no write, shell or MCP capability in the CLI arguments', () => {
  const args = reviewArgs();
  assert.equal(args[args.indexOf('--tools') + 1], 'Read,Glob,Grep');
  for (const key of [
    '--restricted',
    '--strict-mcp-config',
    '--no-session-persistence',
    '--max-budget-usd',
    'dontAsk',
    'mcp__*',
  ])
    assert(args.includes(key));
  const req = '--dangerously-skip-permissions';
  assert(reviewPrompt('test', req, []).includes(req));
  assert(!args.includes(req));
  assert.throws(() => reviewPrompt('constructor', '', []));
});
test('porcelain parser preserves spaces, unicode and rename target', () => {
  const s = git.parse('## main...origin/main\0R  foo bar\0old\0 M 경로.txt\0?? new\0');
  assert.equal(s.branch, 'main');
  assert.deepEqual(
    s.files.map((f) => f.name),
    ['foo bar', '경로.txt', 'new']
  );
});
test('real git repo with staged and unstaged edits rejects unlisted paths', async (t) => {
  const dir = temp(t),
    exe = binaries().git;
  const run = (...args) => execFileSync(exe, args, { cwd: dir, stdio: 'ignore' });
  run('init', '-b', 'main');
  const name = '결제 로직.txt',
    p = path.join(dir, name);
  fs.writeFileSync(p, 'old\n');
  run('add', '--', name);
  run('-c', 'user.name=Test', '-c', 'user.email=t@example.org', 'commit', '-m', 'initial');
  fs.writeFileSync(p, 'stage\n');
  run('add', '--', name);
  fs.writeFileSync(p, 'next\n');
  fs.writeFileSync(path.join(dir, 'new.txt'), 'NEVER_READ');
  const status = await git.status(exe, dir);
  assert.equal(status.branch, 'main');
  assert.equal(status.files.length, 2);
  const patch = await git.diff(exe, dir, name);
  assert.match(patch, /\+stage/);
  assert.match(patch, /\+next/);
  assert(!(await git.diff(exe, dir, 'new.txt')).includes('NEVER_READ'));
  await assert.rejects(git.diff(exe, dir, '../other'));
  await assert.rejects(git.diff(exe, dir, '*.txt'));
});
test('Git previews recheck one literal path after rename, stage, restore and delete', async (t) => {
  const dir = temp(t),
    exe = binaries().git;
  const run = (...args) => execFileSync(exe, args, { cwd: dir, stdio: 'ignore' });
  run('init', '-b', 'main');
  const original = '첫 파일.txt',
    name = 'src/-새 이름[3].txt';
  fs.writeFileSync(path.join(dir, original), 'original\n');
  run('add', '--', original);
  run('-c', 'user.name=Test', '-c', 'user.email=t@example.org', 'commit', '-m', 'start');
  fs.mkdirSync(path.join(dir, 'src'));
  run('mv', '--', original, name);
  fs.appendFileSync(path.join(dir, name), 'new line\n');
  const preview = await git.diff(exe, dir, name);
  assert.match(preview, /\+original/);
  assert.match(preview, /\+new line/);
  for (const n of [
    'src',
    'src/*',
    'src/../' + name,
    '../unrelated',
    path.resolve(dir, name),
    '',
    null,
  ]) {
    await assert.rejects(git.diff(exe, dir, n));
  }
  await assert.rejects(git.diff(exe, path.join(dir, 'src'), '-새 이름[3].txt'));
  run('add', '--', name);
  run('-c', 'user.name=Test', '-c', 'user.email=t@example.org', 'commit', '-m', 'rename');
  await assert.rejects(git.diff(exe, dir, name));
  fs.unlinkSync(path.join(dir, name));
  assert.match(await git.diff(exe, dir, name), /-new line/);
});
test('ambient review counts at most once per edited turn and expires after 30 minutes', () => {
  const gate = new ReviewWindow(),
    edit = { kind: 'PostToolUse', tool: 'Edit' },
    stop = { kind: 'Stop' };
  gate.set(true, 3, 0);
  let count = 0;
  for (let i = 0; i < 100; i++) {
    gate.observe(edit, i);
    gate.observe(edit, i);
    if (gate.observe(stop, i)) count++;
    if (gate.observe(stop, i)) count++;
  }
  assert.equal(count, 3);
  assert(!gate.armed);
  gate.set(true, 5, 0);
  gate.observe(edit, 100);
  assert(!gate.observe(stop, 1800000));
  assert(!gate.armed);
  assert.throws(() => gate.set(true, 6));
});
