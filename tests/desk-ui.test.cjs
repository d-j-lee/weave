'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Md = require('../src/desk/ui/md.js');
const W = require('../src/desk/ui/words.js');
const { blocks, order, gather } = require('../src/desk/ui/group.js');

// Enough of a document to see exactly which nodes text turns into.
const doc = {
  createElement: (tag) => ({ tag, kids: [], append(...n) { this.kids.push(...n); }, set textContent(t) { this.kids = [t]; } }),
  createDocumentFragment: () => doc.createElement('#'),
};
const flat = (n) => (typeof n === 'string' ? n : '<' + n.tag + (n.href ? ' ' + n.href : '') + '>' + n.kids.map(flat).join('') + '</' + n.tag + '>');
const html = (text) => flat(Md.render(doc, text));

test('conversation text becomes a fixed set of nodes and never markup', () => {
  const out = html('<img src=x onerror=alert(1)> ![그림](https://e.vil/x.png) [열기](javascript:alert(1)) [글](D:/a.md) https://ok.kr/a?b=1.');
  assert(!/<img|<a javascript|onerror="/.test(out.replace('<img src=x onerror=alert(1)>', '')));
  assert(out.includes('<img src=x onerror=alert(1)>')); // As plain text.
  assert.deepEqual([...out.matchAll(/<a ([^>]*)>/g)].map((m) => m[1]), ['https://e.vil/x.png', 'https://ok.kr/a?b=1']);
  assert.equal(html('```\n<b>**x**</b>\n```'), '<#><pre><code><b>**x**</b></code></pre></#>');
});

test('Korean emphasis, nested lists, tables and code read as written', () => {
  assert.equal(html('**됐습니다.** 다음은 `a*b*`입니다'), '<#><p><b>됐습니다.</b> 다음은 <code>a*b*</code>입니다</p></#>');
  assert.equal(html('**핵심**입니다'), '<#><p><b>핵심</b>입니다</p></#>');
  assert.equal(html('1. 하나\n   - 안쪽\n2. 둘'), '<#><ol><li>하나<ul><li>안쪽</li></ul></li><li>둘</li></ol></#>');
  assert.equal(html('| 가 | 나 |\n|---|---|\n| `a\\|b` | |'), '<#><div><table><thead><tr><th>가</th><th>나</th></tr></thead><tbody><tr><td><code>a|b</code></td><td></td></tr></tbody></table></div></#>');
  assert.equal(html('2*3*4 a_b_c'), '<#><p>2*3*4 a_b_c</p></#>');
  // An unfinished reply is still readable while it grows.
  assert.equal(html('```js\nconst a = 1;'), '<#><pre><code>const a = 1;</code></pre></#>');
  assert(html('> '.repeat(40) + 'y').includes('y'));
});

test('no text can hold the window up', () => {
  const began = performance.now();
  for (const text of ['`'.repeat(8000), '**a '.repeat(9000), '['.repeat(30000), '>'.repeat(5000) + 'x', Array.from({ length: 2000 }, (_, i) => ' '.repeat(i) + '- x').join('\n'), '~~a'.repeat(9000), '\ue0009\ue001'.repeat(50)]) assert(html(text).length);
  assert(performance.now() - began < 3000);
  assert.equal(html('**`a`와 b**'), '<#><p><b><code>a</code>와 b</b></p></#>');
  assert.equal(html('``a ` b`` `c'), '<#><p><code>a ` b</code> `c</p></#>');
});

const at = Date.parse('2026-12-22T04:00:00Z');
const item = (n, kind, more) => ({ id: n * 100 + ':0', at: at + n * 1000, rev: n, seq: n, kind, ...more });

test('what a person must see never folds away', () => {
  const tool = (n, more) => item(n, 'tool', { state: 'ok', family: 'shell', name: 'Bash', target: 't' + n, ...more });
  const list = blocks([
    item(1, 'me', { text: '해줘' }),
    tool(2), item(3, 'think', { ms: 900 }), tool(4, { state: 'failed' }),
    tool(5, { state: 'denied' }),
    tool(6), item(7, 'notice', { status: 'completed', text: '끝' }), item(8, 'notice', { status: 'failed', text: '실패' }),
    item(9, 'ask', { questions: [] }), item(10, 'agent', { title: '조사' }), item(11, 'think', { ms: 100 }), tool(12),
  ]);
  assert.deepEqual(list.map((b) => b.kind), ['day', 'me', 'run', 'tool', 'run', 'notice', 'ask', 'agent', 'tool']);
  const run = W.run(list[2].items);
  assert.deepEqual([run.counts, run.failed, run.about], [['셸 2'], 1, 't2 · t4']);
  const edits = W.run([tool(1, { family: 'edit', target: 'a.cpp', lines: { add: 3, del: 1 } }), tool(2, { family: 'edit', target: 'a.cpp', lines: { add: 2, del: 0 } })]);
  assert.deepEqual(edits.files, [{ name: 'a.cpp', add: 5, del: 1 }]);
  // The closing words come before the line that ends the turn.
  const end = { ...item(1, 'mark', { mark: 'end' }), at };
  const words = { ...item(2, 'say', { text: '다 했습니다' }), at };
  assert.deepEqual([end, words].sort(order).map((i) => i.kind), ['say', 'mark']);
});

test('what the session says while it works leads its work and is never folded away', () => {
  const tool = (n, more) => item(n, 'tool', { state: 'ok', family: 'shell', name: 'Bash', target: 't' + n, ...more });
  const up = (n) => item(n, 'update', { text: '알림 ' + n });
  const list = blocks([
    tool(1), up(2), item(3, 'think', { ms: 500 }), tool(4), tool(5), up(6), item(7, 'think', { ms: 500 }), up(8), item(9, 'say', { text: '말' }),
    up(10), tool(11, { state: 'denied' }), tool(12),
  ]);
  assert.deepEqual(list.map((b) => [b.kind, b.lead?.text || b.item.text || '']), [['day', ''], ['tool', ''], ['run', '알림 2'], ['update', '알림 6'], ['update', '알림 8'], ['say', '말'], ['update', '알림 10'], ['tool', ''], ['tool', '']]);
  assert.deepEqual(W.run(list[2].items).counts, ['셸 2']);
});

test('the short form keeps words, questions and refusals, and folds the rest without losing it', () => {
  const tool = (n, more) => item(n, 'tool', { state: 'ok', family: 'shell', name: 'Bash', target: 't' + n, ...more });
  const up = (n) => item(n, 'update', { text: '알림 ' + n });
  const list = blocks([
    item(1, 'me', { text: '해줘' }), up(2), tool(3, { state: 'denied', by: 'auto' }), tool(4, { state: 'failed' }), item(5, 'say', { text: '곁말' }), item(6, 'agent', { state: 'ok', end: at + 60000 }),
    tool(7, { state: 'denied', by: 'user' }), item(8, 'ask', { questions: [] }), tool(9, { family: 'edit', target: 'a.cpp' }), item(10, 'say', { text: '끝', closes: true }), item(11, 'mark', { mark: 'end' }),
    item(12, 'me', { text: '이어서' }), up(13), up(14), tool(15), up(16), up(17), up(18), up(19), tool(20),
  ]);
  const flat = (o) => gather(list, o);
  const seen = (o) => flat(o).filter((b) => !b.tucked).map((b) => b.kind);
  assert.deepEqual(seen(), ['day', 'me', 'work', 'tool', 'ask', 'work', 'say', 'mark', 'me', 'work']);
  // Nothing is gone, and what was drawn keeps its key.
  assert.deepEqual(flat().filter((b) => b.kind !== 'work').map((b) => b.key), list.map((b) => b.key));
  const [first] = flat().filter((b) => b.kind === 'work');
  assert.deepEqual(W.work(first.items), { ms: 58000, files: [], agents: 1, failed: 1, denied: 1 });
  // Work going on tells its last five steps. Finished work never does.
  assert.deepEqual(seen({ live: true }).slice(-6), ['work', 'run', 'update', 'update', 'update', 'run']);
  assert.deepEqual(flat({ live: true }).filter((b) => b.kind === 'work').map((b) => b.live), [false, false, true]);
  assert.equal(seen({ opened: new Set([first.key]) }).length, 10 + 5);
  // A turn that waits for an answer has no story after the question.
  assert.deepEqual(gather(blocks([tool(1), item(2, 'ask', { questions: [] })]), { live: true }).map((b) => [b.kind, !!b.live, !!b.tucked]), [['day', false, false], ['work', false, false], ['tool', false, true], ['ask', false, false]]);
});

test('every state says in words whose move it is', () => {
  assert.deepEqual([W.state({ state: 'wait', waiting: 'permission prompt' }).long, W.state({ state: 'wait', waiting: 'new kind' }).long], ['허락을 기다립니다', '답을 기다립니다']);
  assert.equal(W.state({ state: 'done' }, true).short, '끝남');
  assert.equal(W.state({ state: 'done' }, false).short, '쉬는 중');
  assert.equal(W.state(null).tone, 'off');
  assert.deepEqual([W.span(59000), W.span(200000), W.span(3900000), W.tokens(329000), W.left(6.9e6)], ['59초', '3분 20초', '1시간 5분', '32.9만', '1시간 55분']);
});

test('the page loads only bundled files and no inline script', () => {
  const dir = path.join(__dirname, '../src/desk');
  const page = fs.readFileSync(path.join(dir, 'ui/index.html'), 'utf8');
  const main = fs.readFileSync(path.join(dir, 'main.cjs'), 'utf8');
  assert.match(page, /default-src 'none'; script-src 'self'/);
  assert(!/<script(?![^>]*src=)|\son\w+=/i.test(page));
  for (const [, file] of page.matchAll(/(?:src|href)="([^"]+)"/g)) assert(main.includes("'/" + file + "'"), file);
  for (const file of fs.readdirSync(path.join(dir, 'ui')))
    if (file.endsWith('.js')) assert(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(/.test(fs.readFileSync(path.join(dir, 'ui', file), 'utf8')), file);
});

test('what waits for me: blocked first, the longest wait first, never the one on screen', () => {
  const { waiting } = require('../src/desk/waiting.cjs');
  const row = (sid, more) => ({ sid, kind: 'background', status: 'waiting', waitingFor: 'permission prompt', statusAt: 50, name: 'r-' + sid, ...more });
  const tab = (sid, more) => ({ sid, key: 'k' + sid, name: 't-' + sid, unseen: false, now: { state: 'work' }, ...more });
  const tabs = [tab('a'), tab('b', { unseen: true, now: { state: 'done', since: 10 } }), tab('c', { unseen: true, now: { state: 'halt', why: 'limit', since: 30 } }), tab('d', { unseen: true }), tab('e', { now: { state: 'done', since: 5 } }), tab('f')];
  const rows = [row('a'), row('f', { statusAt: 40 }), row('x', { statusAt: 20, kind: 'terminal', waitingFor: 'input needed' }), row('y', { status: 'busy' })];
  const asks = { f: [{ kind: 'permission', tool: 'Bash', target: '서밋' }], x: [{ kind: 'question', questions: [{ question: '언제\n할까요?' }] }] };
  const q = waiting({ tabs, front: 'ka', rows, asks });
  assert.deepEqual(q.map((i) => [i.sid, i.key, i.kind, i.text]), [['x', '', 'wait', '언제 할까요?'], ['f', 'kf', 'wait', 'Bash 서밋'], ['c', 'kc', 'halt', ''], ['b', 'kb', 'done', '']]);
  assert.deepEqual([q[0].elsewhere, q[0].name, q[1].name], [true, 'r-x', 't-f']);
  // Two programs that hold one conversation are one that waits.
  assert.deepEqual(waiting({ tabs, front: 'ka', rows: [...rows, row('f', { pid: 2 })], asks }), q);
  // The closing words say what a turn came to, if they answer the last request. A board says it better.
  const said = (at, told) => waiting({ tabs: [tab('b', { unseen: true, now: { state: 'done', since: 10 }, said: { at }, told })], front: '', rows: [] })[0].text;
  assert.deepEqual([said(5, { at: 9, text: '배포할까요?' }), said(9, { at: 5, text: '옛 답' })], ['배포할까요?', '']);
  assert.equal(waiting({ tabs: [tab('b', { unseen: true, now: { state: 'done', since: 10 }, told: { at: 9, text: '끝' } })], front: '', rows: [], hint: () => '고를 것: 가' })[0].text, '고를 것: 가');
  // Not knowing who runs hides nothing that is known.
  assert.deepEqual(waiting({ tabs, front: 'ka', rows: null }).map((i) => i.sid), ['c', 'b']);
  const W = require('../src/desk/ui/words.js');
  assert.deepEqual(q.map((i) => [W.kind(i), W.waits(i).text]), [['ask', '언제 할까요?'], ['ask', 'Bash 서밋'], ['stuck', '사용 한도에 닿아 멈췄습니다'], ['done', '턴이 끝났습니다. 다음 지시를 기다립니다']]);
});

test('only words that went in leave the box, never the beginning of others', () => {
  const { rest } = require('../src/desk/ui/later.js');
  assert.deepEqual([rest('배포 진행해', '배포 진행해'), rest(' 배포 진행해 \n', '배포 진행해'), rest('배포 진행해\n\n그리고 알려줘', '배포 진행해')], ['', '', '그리고 알려줘']);
  for (const changed of ['배포 진행해도 되는지 확인해', '배포 진행해 말고 기다려', '배포 멈춰']) assert.equal(rest(changed, '배포 진행해'), changed);
  assert.equal(rest('계속하지 마', '계속'), '계속하지 마');
  assert.equal(rest('쓰던 글', ''), '쓰던 글');
});

test('words kept for later never get lost', () => {
  const { put, swap, move } = require('../src/desk/ui/later.js');
  let all = put({}, 's', ' 하나 ', 1);
  all = put(all, 's', '둘', 2);
  assert.equal(put(all, 's', '  ', 3), all);
  assert.deepEqual(put(all, 's', '하나', 3).s.map((n) => n.t), ['둘', '하나']);
  // Into the box, and what was there takes its place.
  const r = swap(all, 's', 0, '쓰던 글', 4);
  assert.deepEqual([r.text, r.all.s.map((n) => n.t)], ['하나', ['둘', '쓰던 글']]);
  const last = swap(put({}, 's', '하나', 1), 's', 0, '', 4);
  assert.deepEqual([last.text, last.all], ['하나', {}]);
  assert.deepEqual(swap(all, 's', 9, '쓰던 글', 4), { all, text: '쓰던 글' });
  assert.deepEqual(move(all, 's', 't').t.map((n) => n.t), ['하나', '둘']);
  assert.equal(move(all, 'x', 't'), all);
  assert.deepEqual(all.s.length, 2);
});

test('a heading or a table never costs more than its length', () => {
  const began = performance.now();
  assert.equal(Md.blocks('# a' + ' '.repeat(200000) + 'b')[0].t, 'h');
  assert.equal(Md.blocks('#' + ' '.repeat(200000))[0].t, 'p');
  // The marks that close a heading go, a mark that belongs to its words stays.
  assert.equal(Md.blocks('## 제목 ##   ')[0].text, '제목');
  assert.equal(Md.blocks('# C# 과 F#')[0].text, 'C# 과 F#');
  // A table is drawn columns times rows. Past what a person reads it stays text.
  assert.notEqual(Md.blocks('|' + 'a|'.repeat(5000) + '\n|' + '-|'.repeat(5000) + '\n' + '|\n'.repeat(5000))[0].t, 'table');
  assert.notEqual(Md.blocks('|a|\n|-' + ' '.repeat(100000) + 'x|\n|1|')[0].t, 'table');
  const tall = Md.blocks('|a|b|\n|-|-|\n' + '|1|2|\n'.repeat(5000));
  assert.deepEqual([tall[0].t, tall[0].rows.length], ['table', 2000]);
  // The separators Unicode adds end a line. A list line with one is not walked back over.
  assert.deepEqual(Md.blocks('- ' + ' '.repeat(300000) + 'a\u2028b').map((b) => b.t), ['ul', 'p']);
  // Every table of one text draws from the same room.
  const many = Md.blocks(('|a'.repeat(40) + '\n-|\n' + '|\n'.repeat(2000) + '\n').repeat(150));
  const drawn = many.filter((b) => b.t === 'table').reduce((n, b) => n + b.head.length * (b.rows.length + 1), 0);
  assert(drawn > 0 && drawn <= 20000, String(drawn));
  assert(performance.now() - began < 2500, String(performance.now() - began));
});

test('a line under a table heading is judged at the cost of its length', () => {
  const began = performance.now();
  const wide = ' '.repeat(660) + ':-' + ' '.repeat(1330) + 'x|';
  assert.notEqual(Md.blocks('a|b\n' + (wide + '\n').repeat(20))[0].t, 'table');
  assert(performance.now() - began < 1500, String(performance.now() - began));
  const under = (bar) => Md.blocks('|a|b|\n' + bar + '\n|1|2|')[0].t === 'table';
  for (const bar of ['|-|-|', '---|---', '| :-- | --: |', '  |:-:|-|  ', '-|', '|-']) assert(under(bar), bar);
  for (const bar of ['---', '|', '||', '|-||', '|- -|', '|:|-|', '|-x|', '| |', '::-|-']) assert(!under(bar), bar);
});

test('the lines of a text are counted where they are drawn, whatever ends them', () => {
  assert.deepEqual(Md.lines('a\nb\r\nc\rd\u2028e\u2029f'), ['a', 'b', 'c', 'd', 'e', 'f']);
  // The limit of a page is a number of these lines.
  assert.match(fs.readFileSync(path.join(__dirname, '../src/desk/ui/deep.js'), 'utf8'), /Md\.lines\(got\.text\)/);
});

test('files of the same name are told apart by the folders that differ', () => {
  assert.deepEqual(W.names(['D:\\w\\rc6\\PR.md', 'D:/w/rc7/pr.md', 'D:\\w\\TICKET.md']), ['rc6/PR.md', 'rc7/pr.md', 'TICKET.md']);
  assert.deepEqual(W.names(['D:\\a\\docs\\plan.md', 'D:\\b\\docs\\plan.md', 'D:\\b\\docs\\plan.md']), ['a/docs/plan.md', 'D:/b/docs/plan.md', 'D:/b/docs/plan.md']);
  assert.deepEqual(W.names([]), []);
});

test('a model is named by its family and number, not by the date in its id', () => {
  const names = { 'claude-opus-5-6': 'Opus 5.6', 'claude-opus-5-6-20261001': 'Opus 5.6', 'claude-haiku-5-5[1m]': 'Haiku 5.5', 'claude-sonnet-4-20250514': 'Sonnet 4', 'claude-sonnet-5': 'Sonnet 5' };
  for (const [id, name] of Object.entries(names)) assert.equal(W.model(id), name);
  // Named in another way, it keeps its own words.
  assert.equal(W.model('claude-3-5-sonnet-20241022'), '3-5-sonnet-20241022');
  assert.equal(W.model('opus'), 'Opus');
});

test('no grid around the conversation asks how tall all of it would be', () => {
  // A track that is sized by its content lays every line out again with each letter
  // typed below. tools/words-performance.cjs measures it.
  const css = fs.readFileSync(path.join(__dirname, '../src/desk/ui/desk.css'), 'utf8');
  for (const id of ['room', 'views', 'lanes']) {
    const rule = new RegExp('^#' + id + ' \\{([^}]*)\\}', 'm').exec(css)[1];
    assert.match(rule, /display: grid/);
    assert.match(rule, /grid-template(?:-rows)?: minmax\(0, 1fr\)/, '#' + id);
  }
});

test('the workspace gets the name and the state of a session, and never what it asks or says', () => {
  const secret = '운영 서버 주소가 무엇인가요?';
  const rows = [
    { sid: 's1', key: 'k', name: '하나', kind: 'wait', why: secret, since: 5, text: secret, elsewhere: true },
    { sid: 's2', key: '', name: '둘', kind: 'halt', why: 'limit', since: 6, text: secret, elsewhere: false },
    { sid: 's3', key: '', name: '셋', kind: 'done', why: '', since: 7, text: secret, elsewhere: false },
  ].map(W.outside);
  assert(!JSON.stringify(rows).includes(secret));
  assert.deepEqual(rows[0], { id: 's:s1', session: 's1', kind: 'ask', mark: '!', name: '하나', text: '답을 기다립니다', since: 5 });
  assert.deepEqual(rows.map((r) => [r.kind, r.text]).slice(1), [['stuck', '사용 한도에 닿아 멈췄습니다'], ['done', '턴이 끝났습니다. 다음 지시를 기다립니다']]);
});
