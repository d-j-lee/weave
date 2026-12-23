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

test('a document reads as it is now, only if this session wrote it, and from the record once it is gone', (t) => {
  const { Service } = require('../src/sessions/service.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-page-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sid = 'bbbbbbbb-0000-4000-8000-000000000000';
  const plan = path.join(dir, 'work', '계획.md');
  const code = path.join(dir, 'work', 'a.cjs');
  const other = path.join(dir, 'work', '남의 글.md');
  const old = path.join(dir, 'work', 'old.txt');
  fs.mkdirSync(path.dirname(plan));
  fs.writeFileSync(plan, '\ufeff# 계획\n\n고친 뒤의 글');
  fs.writeFileSync(code, 'x');
  fs.writeFileSync(other, '이 세션이 쓰지 않은 글');
  // Written long ago in the code page of a Korean Windows.
  fs.writeFileSync(old, Buffer.from([0xc7, 0xd1, 0xb1, 0xdb]));
  write(path.join(dir, 'projects', 'D--x', sid + '.jsonl'), [
    { type: 'user', uuid: 'u1', timestamp: at(0), cwd: 'D:\\x', message: { role: 'user', content: '계획을 써 줘' }, promptSource: 'typed' },
    made(1, plan, '# 계획\n\n처음 쓴 글\n'),
    edit(2, plan, ['-처음 쓴 글', '+고친 뒤의 글']),
    made(3, code, 'x'),
    made(4, old, '한글'),
    made(5, '\\\\far\\share\\note.md', '먼 곳의 글'),
    made(6, path.join(dir, 'work', 'CON.md'), '장치 이름'),
    made(7, path.join(dir, 'work', 'folder.md'), '폴더가 된 이름'),
  ]);
  fs.mkdirSync(path.join(dir, 'work', 'folder.md'));
  const service = new Service(() => {}, { projects: path.join(dir, 'projects'), running: '' }, () => []);
  service.watch([sid], sid);
  // Nothing is read before the session's changes are known.
  assert.equal(service.read(sid, plan), null);
  let got;
  do got = service.changes(sid);
  while (!got.done);
  assert.deepEqual(got.files.map((f) => [path.win32.basename(f.file), !!f.page]).sort(), [['CON.md', true], ['a.cjs', false], ['folder.md', true], ['note.md', true], ['old.txt', true], ['계획.md', true]]);
  // A share or a device is never asked: one that does not answer would hold up every session.
  assert.deepEqual(service.read(sid, '\\\\far\\share\\note.md'), { away: true });
  assert.deepEqual(service.read(sid, path.join(dir, 'work', 'CON.md')), { away: true });
  // Only a file is a page.
  assert.deepEqual(service.read(sid, path.join(dir, 'work', 'folder.md')), { gone: true });
  // As it is on disk now, whatever the case of the path.
  assert.equal(service.read(sid, plan.toUpperCase()).text, '# 계획\n\n고친 뒤의 글');
  assert.equal(service.read(sid, old).text, '한글');
  // Not a document, and not this session's.
  assert.equal(service.read(sid, code), null);
  assert.equal(service.read(sid, other), null);
  assert.equal(service.read('cccccccc-0000-4000-8000-000000000000', plan), null);
  // Too large to be a page.
  fs.writeFileSync(plan, 'x'.repeat(700 * 1024));
  assert.deepEqual(Object.keys(service.read(sid, plan)), ['big']);
  // Gone: what it first wrote is still in the record, and says so.
  fs.rmSync(plan);
  assert.deepEqual([service.read(sid, plan).text, service.read(sid, plan).kept], ['# 계획\n\n처음 쓴 글\n', true]);
});
