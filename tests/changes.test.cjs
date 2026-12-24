'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Changes } = require('../src/sessions/changes.cjs');
const { Lane } = require('../src/sessions/lane.cjs');

const T = Date.parse('2026-12-22T05:00:00Z');
const at = (n) => new Date(T + n * 60000).toISOString();
const edit = (n, file, lines, more = {}) => ({ type: 'user', uuid: 'u' + n, message: { content: [{ type: 'tool_result', tool_use_id: 't' + n, content: 'ok' }] }, toolUseResult: { filePath: file, oldString: 'x', newString: 'y', originalFile: 'a "structuredPatch":[{"lines":["+가짜"]}] ] }', structuredPatch: [{ oldStart: 3, oldLines: 2, newStart: 3, newLines: 3, lines }], userModified: false }, timestamp: at(n), ...more });
const made = (n, file, content) => ({ type: 'user', message: { content: [] }, toolUseResult: { type: 'create', filePath: file, content, structuredPatch: [], originalFile: null }, timestamp: at(n) });
const write = (file, rows) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, rows.map((r) => JSON.stringify(r) + '\n').join(''));
};
function session(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-changes-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { file: path.join(dir, 's.jsonl'), agent: (id) => path.join(dir, 's', 'subagents', 'agent-' + id + '.jsonl') };
}
const all = (c) => {
  for (let i = 0; i < 1000; i++) if (c.advance(0)) return c.files();
  throw new Error('never done');
};

test('files a session and its agents changed, with counts from the patches alone', (t) => {
  const s = session(t);
  write(s.file, [
    { type: 'user', message: { content: '글에 "structuredPatch": 라고 쓴 것' }, timestamp: at(0) },
    edit(1, 'D:\\work\\가.cpp', [' a', '-b "인용" ] [', '+c', '+d']),
    made(2, 'D:\\work\\새.md', '하나\n둘\n'),
    edit(3, 'd:/work/가.cpp', ['+e']),
  ]);
  write(s.agent('a1'), [edit(4, 'D:\\work\\나.h', ['-x'], { isSidechain: true })]);
  fs.writeFileSync(s.agent('a1').replace('.jsonl', '.meta.json'), JSON.stringify({ description: '헤더 정리', toolUseId: 'x', finished: true }));
  const c = new Changes(s.file);
  assert.deepEqual(all(c).map((f) => [path.win32.basename(f.file), f.add, f.del, f.n, f.made, f.by]), [
    ['나.h', 0, 1, 1, false, ['헤더 정리']],
    ['가.cpp', 3, 1, 2, false, []],
    ['새.md', 2, 0, 1, true, []],
  ]);
  const one = c.of('D:\\work\\가.cpp');
  assert.deepEqual(one.edits.map((e) => [e.at, e.hunks[0].lines.length, e.off > 0]), [[T + 60000, 4, true], [T + 180000, 1, true]]);
  assert.equal(c.of('D:\\work\\새.md').edits[0].text, '하나\n둘\n');
  // What an agent did is not a place in this conversation.
  assert.equal(c.of('D:\\work\\나.h').edits[0].off, 0);
});

test('only what was added is read again, also from an agent that was sent on', (t) => {
  const s = session(t);
  write(s.file, [edit(1, 'a', ['+1'])]);
  for (const id of ['done', 'busy']) {
    write(s.agent(id), [edit(2, id, ['+1'])]);
    fs.writeFileSync(s.agent(id).replace('.jsonl', '.meta.json'), JSON.stringify({ description: id, ...(id === 'done' ? { finished: true } : {}) }));
  }
  const c = new Changes(s.file);
  all(c);
  for (const f of [s.file, s.agent('done'), s.agent('busy')]) write(f, [edit(5, 'later', ['+1'])]);
  assert.equal(all(c).find((f) => f.file === 'later').n, 3);
  // Half a row is not a row yet.
  fs.appendFileSync(s.file, JSON.stringify(edit(6, 'half', ['+1'])).slice(0, 200));
  assert(!all(c).some((f) => f.file === 'half'));
});

test('a record that starts over is counted from the start', (t) => {
  const s = session(t);
  write(s.file, [edit(1, 'old', ['+1']), edit(2, 'old', ['+1'])]);
  const c = new Changes(s.file);
  all(c);
  fs.writeFileSync(s.file, JSON.stringify(edit(3, 'new', ['+1'])) + '\n');
  assert.deepEqual(all(c).map((f) => f.file), ['new']);
  assert.deepEqual(new Changes(path.join(path.dirname(s.file), 'none', 's.jsonl')).files(), []);
});

test('an agent’s own record reads as a lane, and stays out of the session’s', () => {
  const rows = [{ off: 0, row: { type: 'assistant', isSidechain: true, uuid: 'a', timestamp: at(1), message: { id: 'm', content: [{ type: 'text', text: '찾았습니다' }] } } }];
  assert.equal(new Lane().push(rows).items.length, 0);
  assert.deepEqual(new Lane({ side: true }).push(rows).items.map((i) => i.text), ['찾았습니다']);
});

test('a session missing for one look keeps its running work, a gone one does not', (t) => {
  const { Service } = require('../src/sessions/service.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-blip-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sid = 'aaaaaaaa-0000-4000-8000-000000000000';
  const file = path.join(dir, 'projects', 'D--x', sid + '.jsonl');
  write(file, [
    { type: 'user', uuid: 'u1', timestamp: at(0), cwd: 'D:\\x', message: { role: 'user', content: '돌려줘' }, promptSource: 'typed' },
    { type: 'assistant', uuid: 'a1', timestamp: at(1), message: { id: 'm', content: [{ type: 'tool_use', id: 'g', name: 'Agent', input: { description: '조사' } }] } },
    { type: 'user', uuid: 'u2', timestamp: at(2), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'g', content: 'Async agent launched successfully.' }] }, toolUseResult: { status: 'async_launched', agentId: 'a1' } },
    { type: 'assistant', uuid: 'a2', timestamp: at(3), message: { id: 'n', stop_reason: 'end_turn', content: [{ type: 'text', text: '기다립니다' }] } },
  ]);
  let rows = [{ pid: 1, sid, kind: 'terminal', status: 'idle', watched: true }];
  const heard = [];
  const service = new Service((m) => m.type === 'state' && heard.push(m.now.state), { projects: path.join(dir, 'projects'), running: '' }, () => rows);
  service.watch([sid], sid);
  service.grace = 40;
  assert.equal(heard.at(-1), 'side');
  const row = rows;
  rows = [];
  service.tick();
  rows = row;
  service.tick();
  assert.equal(heard.at(-1), 'side');
  rows = [];
  service.tick();
  const end = Date.now() + 60;
  while (Date.now() < end);
  service.tick();
  rows = row;
  service.tick();
  assert.equal(heard.at(-1), 'done');
});

const shell = (n, id, command, more = {}) => ({ type: 'assistant', cwd: 'D:\\work', timestamp: at(n), message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] }, ...more });
const back = (n, id, more = {}) => ({ type: 'user', timestamp: at(n), message: { role: 'user', content: [{ tool_use_id: id, type: 'tool_result', content: '', ...more }] }, toolUseResult: { stdout: '', stderr: '', interrupted: false } });

test('a document the session opened for the person is marked, once that call came back', (t) => {
  const { opens } = require('../src/sessions/changes.cjs');
  // The two shells' ways to name a file, and lines that only mention one.
  assert.deepEqual(opens('code "D:/work/a b.md" 2>&1; python -X utf8 D:/tools/view.py open \'D:/work/c.md\' | tail -1', true), ['D:/work/a b.md', 'D:/work/c.md']);
  assert.deepEqual(opens('cd docs && code -r plan.md notes.txt && start "" ../README.md', true), ['docs/plan.md', 'docs/notes.txt', 'docs/../README.md']);
  assert.deepEqual(opens('cd /d D:/work; cd docs; code plan.md; code -g "notes.md:191" | head -2', true), ['D:/work/docs/plan.md', 'D:/work/docs/notes.md']);
  assert.deepEqual(opens("code 'D:\\work\\가 나.md'; Invoke-Item D:\\work\\b.md; & 'C:\\Program Files\\App\\Code.exe' D:\\work\\d.md", false), ['D:\\work\\가 나.md', 'D:\\work\\b.md', 'D:\\work\\d.md']);
  for (const line of ['cat plan.md', 'git commit -m "open plan.md"', 'echo open > plan.md', 'echo open plan.md', 'tool > open plan.md', 'gh issue list --state open plan.md', 'grep -n code plan.md', 'code *.md', 'code "$DOC.md"', 'code "plan.md', 'rm plan.md && codegen open.md', 'code > plan.md']) assert.deepEqual(opens(line, true), [], line);
  // `open` is a word like any other unless a script of one's own stands before it.
  for (const line of ['grep open plan.md', 'rg open plan.md', 'mytool open plan.md', 'echo python view.py open plan.md']) assert.deepEqual(opens(line, true), [], line);
  assert.deepEqual(opens('./view open plan.md; bin\\view.exe open notes.md', false), ['plan.md', 'notes.md']);
  // A text handed to a command and a comment are not commands, in either shell.
  assert.deepEqual(opens("cat > notes.sh <<'EOF'\ncode plan.md\nEOF\ncode real.md", true), ['real.md']);
  assert.deepEqual(opens('git commit -F - <<-EOF\n\tfix\n\n\topen.py open plan.md\n\tEOF', true), []);
  assert.deepEqual(opens('ls # not now; code plan.md\ncode real.md # code other.md', true), ['real.md']);
  assert.deepEqual(opens("$t = @'\ncode plan.md\n'@; code real.md", false), ['real.md']);
  assert.deepEqual(opens('<#\ncode plan.md\n#>\ncode real.md', false), ['real.md']);
  // The message of a commit is often given so, inside quotes and with quotes of its own.
  assert.deepEqual(opens('git commit -m "$(cat <<\'EOF\'\nsay "open it"\n\ncode plan.md\nEOF\n)"; code real.md', true), ['real.md']);
  // Three of them hand over a word, and two in a sum shift a number: neither is such a text.
  assert.deepEqual(opens('wc -c <<< $v; code a.md\necho $((1<<4))\ncode b.md', true), ['a.md', 'b.md']);
  // Back out of a folder, a setting in front of the command, and a folder nobody can name.
  assert.deepEqual(opens('pushd sub; code in.md; popd; FOO=1 BAR=2 code out.md', true), ['sub/in.md', 'out.md']);
  for (const line of ['cd; code plan.md', 'cd -; code plan.md', 'cd ' + 'd'.repeat(2000) + '; code plan.md', 'popd; code plan.md']) assert.deepEqual(opens(line, true), [], line.slice(0, 30));
  // From there a whole path still says which file, and a whole folder says where the line is again.
  assert.deepEqual(opens('cd /c && code D:/work/plan.md; code lost.md; cd D:/work; code found.md', true), ['D:/work/plan.md', 'D:/work/found.md']);
  // However long a line is, it is read once, and one call shows a handful at most.
  const began = performance.now();
  assert.equal(opens('code' + ' a.md'.repeat(3000), true).length, 8);
  assert.deepEqual(opens('cd ' + '/'.repeat(8000) + 'x; code' + ' a.md'.repeat(1500), true), []);
  assert.deepEqual(opens('cd a' + '; cd b'.repeat(2500) + '; code plan.md', true), []);
  assert(performance.now() - began < 500, String(performance.now() - began));

  const s = session(t);
  write(s.file, [
    made(1, 'D:\\work\\plan.md', '# 계획\n'),
    made(1, 'D:\\work\\docs\\notes.md', '적은 것\n'),
    made(1, 'D:\\work\\rc6\\PR.md', '여섯\n'),
    made(1, 'D:\\work\\rc7\\PR.md', '일곱\n'),
    made(1, 'D:\\work\\main.cpp', 'int x;\n'),
    made(1, 'D:\\work\\late.md', '아직\n'),
    made(1, 'D:\\work\\twice.md', '두 번\n'),
    // Whole, in the form Git Bash gives a drive, and with another program in the same line.
    shell(2, 't2', 'code /d/work/plan.md; python D:/tools/view.py open "D:/work/twice.md"'),
    back(2, 't2'),
    // From the folder the call was made in, and from one the line itself went to.
    shell(3, 't3', 'code docs/notes.md'),
    back(3, 't3', { is_error: false }),
    shell(4, 't4', 'cd rc7 && code PR.md', { cwd: 'D:\\work\\.local' }),
    back(4, 't4'),
    // Not a document, not this session's, refused, and not yet answered.
    shell(5, 't5', 'code D:/work/main.cpp D:/else/other.md'),
    back(5, 't5'),
    shell(6, 't6', 'code D:/work/rc6/PR.md'),
    back(6, 't6', { is_error: true }),
    shell(7, 't7', 'code D:/work/late.md'),
    // The same words where no call was made.
    { type: 'user', timestamp: at(7), message: { role: 'user', content: '{"type":"tool_use","id":"t9","name":"Bash","input":{"command":"code D:/work/rc6/PR.md"}}' } },
    { type: 'user', timestamp: at(7), message: { role: 'user', content: [{ tool_use_id: 't9', type: 'tool_result', content: '' }] } },
    shell(8, 't8', 'code D:/work/twice.md'),
    back(8, 't8'),
  ]);
  const c = new Changes(s.file);
  const shown = () => Object.fromEntries(all(c).map((f) => [f.file.slice('D:\\work\\'.length), f.shown ? (f.shown - T) / 60000 : 0]));
  assert.deepEqual(shown(), { 'plan.md': 2, 'docs\\notes.md': 3, 'rc7\\PR.md': 4, 'rc6\\PR.md': 0, 'main.cpp': 0, 'late.md': 0, 'twice.md': 8 });
  // The answer comes later, as it does while a session works.
  write(s.file, [back(9, 't7')]);
  assert.equal(shown()['late.md'], 7);
  // Two documents end the same way: a line that does not say which marks neither.
  write(s.file, [shell(10, 't10', 'code PR.md', { cwd: undefined }), back(10, 't10')]);
  assert.deepEqual([shown()['rc6\\PR.md'], shown()['rc7\\PR.md']], [0, 4]);
  // A bare name stands for the file in the folder the call was made in, not for one of that name elsewhere.
  write(s.file, [made(11, 'D:\\work\\deep\\only.md', '하나뿐\n'), shell(11, 't11', 'code only.md'), back(11, 't11'), shell(11, 't12', 'code deep/only.md', { cwd: 'D:\\elsewhere' }), back(11, 't12')]);
  assert.equal(shown()['deep\\only.md'], 11);
  write(s.file, [made(12, 'D:\\work\\deep\\lone.md', '하나뿐\n'), shell(12, 't13', 'code lone.md'), back(12, 't13')]);
  assert.equal(shown()['deep\\lone.md'], 0);
  // A call that was stopped showed nothing.
  write(s.file, [shell(13, 't14', 'code D:/work/main.cpp D:/work/deep/lone.md'), { ...back(13, 't14'), toolUseResult: { stdout: '', stderr: '', interrupted: true } }]);
  assert.equal(shown()['deep\\lone.md'], 0);
  // An agent does not speak to the person: what it opened is not put before them.
  write(s.agent('a1'), [shell(14, 'a14', 'code D:/work/deep/lone.md'), back(14, 'a14')]);
  assert.equal(shown()['deep\\lone.md'], 0);
});

// What this process has worked, in ms. The clock on the wall also counts the time
// a busy computer gave to others, and that says nothing about the reading.
const cost = () => {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1000;
};
test('whatever a record says, it is read once and the same edits are never counted twice', (t) => {
  const s = session(t);
  // A time that is no time made the reading stop half way, and every look counted the edit again.
  write(s.file, [made(1, 'D:\\work\\a.md', '글\n'), { ...shell(2, 't1', 'code D:/work/a.md'), timestamp: { toString: 1, valueOf: 1 } }, back(2, 't1')]);
  const c = new Changes(s.file);
  for (let i = 0; i < 3; i++) assert.deepEqual(all(c).map((f) => [f.n, f.shown]), [[1, 0]]);
  // Thousands of calls nobody answered, in rows as long as real ones, then answers nobody asked for in one row.
  write(
    s.file,
    Array.from({ length: 3000 }, (_, i) => shell(3, 'q' + i, 'code D:/work/a.md', { pad: 'x'.repeat(1200) })),
  );
  const first = cost();
  all(c);
  assert(cost() - first < 700, String(cost() - first));
  write(s.file, [{ type: 'user', timestamp: at(4), message: { role: 'user', content: Array.from({ length: 3000 }, (_, i) => ({ tool_use_id: 'x' + i, type: 'tool_result', content: '' })) } }]);
  // Many folders named in one call, in many calls.
  write(s.file, Array.from({ length: 40 }, (_, i) => [shell(5, 'm' + i, 'cd ' + 'd'.repeat(900) + i + '; code' + ' a.md'.repeat(1500)), back(5, 'm' + i)]).flat());
  const began = cost();
  assert.deepEqual(all(c).map((f) => [f.n, f.shown]), [[1, 0]]);
  assert(cost() - began < 1500, String(cost() - began));
  assert(c.main.asked.size <= 64 && c.main.shows.size <= 40 * 8, [c.main.asked.size, c.main.shows.size].join());
  // The last of them is still answered.
  write(s.file, [back(6, 'q2999')]);
  assert.equal(all(c)[0].shown - T, 3 * 60000);
  // One row that makes thousands of calls, many times over.
  const wide = { ...shell(7, 'w', ''), cwd: 'D:\\' + 'a'.repeat(1000), message: { role: 'assistant', content: Array.from({ length: 2200 }, (_, i) => ({ type: 'tool_use', id: 'w' + i, name: 'Bash', input: { command: 'code' + ' a.md'.repeat(8) } })) } };
  write(s.file, Array(16).fill(wide));
  const again = cost();
  all(c);
  assert(cost() - again < 1000, String(cost() - again));
});

test('a row that only names a call does not answer it', (t) => {
  const s = session(t);
  write(s.file, [made(1, 'D:\\work\\plan.md', '글\n'), shell(2, 'c1', 'code plan.md'), { type: 'progress', timestamp: at(2), data: { tool_use_id: 'c1' } }, back(3, 'c1')]);
  assert.equal(all(new Changes(s.file))[0].shown, T + 2 * 60000);
});

test('calls and their answers are read in the order of their rows, the first time as later', (t) => {
  const s = session(t);
  const rows = Array.from({ length: 200 }, (_, i) => [made(1, 'D:\\work\\d' + i + '.md', '글\n'), shell(2, 'c' + i, 'code D:/work/d' + i + '.md'), back(2, 'c' + i)]).flat();
  write(s.file, rows);
  assert.equal(all(new Changes(s.file)).filter((f) => f.shown).length, 200);
});

test('a document reads as it is now, only if this session wrote it, and from the record once it is gone', (t) => {
  const { Service } = require('../src/sessions/service.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-page-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sid = 'bbbbbbbb-0000-4000-8000-000000000000';
  const at2 = (name) => path.join(dir, 'work', name);
  const plan = at2('계획.md');
  fs.mkdirSync(path.dirname(plan));
  fs.writeFileSync(plan, '\ufeff# 계획\n\n고친 뒤의 글');
  fs.writeFileSync(at2('a.cjs'), 'x');
  fs.writeFileSync(at2('남의 글.md'), '이 세션이 쓰지 않은 글');
  fs.writeFileSync(at2('흉내.txt'), '도구가 고치지 않은 글');
  // Written long ago in the code page of a Korean Windows, and by a tool that writes two bytes a letter.
  fs.writeFileSync(at2('old.txt'), Buffer.from([0xc7, 0xd1, 0xb1, 0xdb]));
  // The same code page, ending in a letter and a line end: three bytes that are not half a letter.
  fs.writeFileSync(at2('old2.txt'), Buffer.from([0x6f, 0x77, 0x6e, 0x65, 0x72, 0x3a, 0x20, 0xb3, 0xa1, 0x0a]));
  fs.writeFileSync(at2('wide.txt'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('넓은 글', 'utf16le')]));
  // Caught while it is being written: the last letter is cut in half.
  fs.writeFileSync(at2('half.md'), Buffer.from('쓰는 중', 'utf8').subarray(0, -1));
  fs.mkdirSync(at2('folder.md'));
  const record = path.join(dir, 'projects', 'D--x', sid + '.jsonl');
  write(record, [
    { type: 'user', uuid: 'u1', timestamp: at(0), cwd: 'D:\\x', message: { role: 'user', content: '계획을 써 줘' }, promptSource: 'typed' },
    made(1, plan, '# 계획\n\n처음 쓴 글\n'),
    ...Array.from({ length: 205 }, (_, i) => edit(2, plan, ['-처음 쓴 글', '+고친 뒤의 글 ' + i])),
    made(3, at2('a.cjs'), 'x'),
    made(4, at2('old.txt'), '한글'),
    made(4, at2('old2.txt'), 'owner: 끝\n'),
    made(4, at2('wide.txt'), '넓은 글'),
    made(4, at2('half.md'), '쓰는 중'),
    made(5, '\\\\far\\share\\note.md', '먼 곳의 글'),
    made(6, at2('CON.md'), '장치 이름'),
    made(6, at2('x.pem:foo.txt'), '다른 파일에 붙은 글'),
    made(6, at2('dot.md.'), '끝에 점'),
    made(6, 'rel\\note.md', '어디인지 모를 글'),
    made(7, at2('folder.md'), '폴더가 된 이름'),
    made(8, at2('long.md'), 'x'.repeat(200001)),
    // The words of an edit, where no editing tool left them: in a call that was refused, and in what another tool returned.
    { type: 'assistant', timestamp: at(9), message: { role: 'assistant', content: [{ type: 'tool_use', id: 't9', name: 'Bash', input: { command: 'true', filePath: at2('흉내.txt'), structuredPatch: [] } }] } },
    { type: 'user', timestamp: at(9), message: { content: [{ type: 'tool_result', tool_use_id: 't9', is_error: true, content: 'denied' }] }, toolUseResult: 'Error: denied' },
    { type: 'user', timestamp: at(9), message: { content: [] }, mcpMeta: { structuredContent: { filePath: at2('남의 글.md'), structuredPatch: [] } } },
    { type: 'user', timestamp: at(9), message: { content: [] }, toolUseResult: [{ type: 'text', text: '{"filePath":"x","structuredPatch":[]}' }] },
  ]);
  const service = new Service(() => {}, { projects: path.join(dir, 'projects'), running: '' }, () => []);
  service.watch([sid], sid);
  const read = (file, have) => service.read(sid, file, have);
  // Asked before the list was ever opened: it says to wait, or it already knows.
  const early = read(plan);
  assert(early.wait || early.text, JSON.stringify(early));
  let got;
  do got = service.changes(sid);
  while (!got.done);
  assert.deepEqual(got.files.map((f) => path.win32.basename(f.file)).sort(), ['CON.md', 'a.cjs', 'dot.md.', 'folder.md', 'x.pem:foo.txt', 'half.md', 'long.md', 'note.md', 'note.md', 'old.txt', 'old2.txt', 'wide.txt', '계획.md'].sort());
  assert.deepEqual(got.files.filter((f) => !f.page).map((f) => path.basename(f.file)).sort(), ['a.cjs', 'dot.md.']);
  // As it is on disk now, whatever the case of the path, and nothing twice.
  const now = read(plan.toUpperCase());
  assert.equal(now.text, '# 계획\n\n고친 뒤의 글');
  assert.deepEqual(read(plan, now.mark), { same: true });
  assert.equal(read(at2('old.txt')).text, '한글');
  assert.equal(read(at2('old2.txt')).text, 'owner: 끝\n');
  assert.equal(read(at2('wide.txt')).text, '넓은 글');
  assert.equal(read(at2('half.md')).text, '쓰는 ');
  // Not a document, not this session's, not left by an editing tool, not a path at all.
  for (const file of [at2('a.cjs'), at2('dot.md.'), at2('남의 글.md'), at2('흉내.txt'), '', plan + '\0', 'C:\\' + 'a\\'.repeat(600)]) assert.equal(read(file), null, file.slice(0, 40));
  // A question that is no path gets no error either.
  assert.deepEqual(service.changes(sid, {}), { more: 0, edits: [] });
  assert.equal(service.read('cccccccc-0000-4000-8000-000000000000', plan), null);
  const began = performance.now();
  assert.equal(read('C:\\' + 'a\\'.repeat(2000000)), null);
  assert(performance.now() - began < 200);
  // A share, a device, a stream behind another file, a name the disk reads otherwise,
  // a place nobody can name: never asked, since one that does not answer would hold up every session.
  for (const file of ['\\\\far\\share\\note.md', at2('CON.md'), at2('x.pem:foo.txt'), 'rel\\note.md']) assert.deepEqual(read(file), { away: true }, file);
  // A link that took the place of a document leads to a file no tool of this session touched. It is not followed.
  let link;
  try {
    fs.rmSync(at2('wide.txt'));
    fs.symlinkSync(at2('남의 글.md'), at2('wide.txt'), 'file');
    link = true;
  } catch (error) {
    // Windows lets a person without the right to make links make none.
    if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
  }
  if (link) assert.deepEqual(read(at2('wide.txt')), { away: true });
  // Only a file is a page. What it first wrote is still in the record.
  assert.deepEqual([read(at2('folder.md')).text, read(at2('folder.md')).kept], ['폴더가 된 이름', true]);
  // Too large to be a page, also when it grows between the look and the reading.
  fs.writeFileSync(plan, 'x'.repeat(700 * 1024));
  assert.deepEqual(Object.keys(read(plan)), ['big']);
  const { fstatSync } = fs;
  // Only the document says it is small. The record is read as it is.
  fs.fstatSync = (fd) => {
    const stat = fstatSync(fd);
    return stat.size === 700 * 1024 ? Object.assign(stat, { size: 5 }) : stat;
  };
  t.after(() => (fs.fstatSync = fstatSync));
  assert.deepEqual(Object.keys(read(plan)), ['big']);
  fs.fstatSync = fstatSync;
  // Gone: what it first wrote is in the record, behind however many edits, and says so.
  fs.rmSync(plan);
  const kept = read(plan);
  assert.deepEqual([kept.text, kept.kept, kept.cut], ['# 계획\n\n처음 쓴 글\n', true, false]);
  assert.deepEqual(read(plan, kept.mark), { same: true });
  assert.deepEqual([read(at2('long.md')).text.length, read(at2('long.md')).cut], [200000, true]);
  // The record gone as well: nothing to show, and nothing thrown.
  fs.rmSync(record);
  assert.deepEqual(read(plan), { gone: true });
});
