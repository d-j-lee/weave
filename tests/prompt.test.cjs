'use strict';
// Prompts as Claude Code 2.1.355 draws them, collected from real sessions.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const P = require('../src/desk/ui/prompt.js');
const shapes = require('./fixtures/prompts.json');

const ask = (tool, more) => ({ kind: 'permission', id: tool, at: 1, tool, target: '', file: '', cwd: 'D:\\ws', ...more });
const words = Array.from({ length: 150 }, (_, i) => 'word' + (i + 1)).join(' ');
const real = {
  multi: ask('Bash', { body: "echo one > a1.txt\nnode -e \"console.log('둘째 줄')\"" }),
  long: ask('Bash', { body: 'node -e "console.log(1)" ' + words }),
  edit: ask('Edit', { file: 'D:\\ws\\shape.txt', edit: { before: 'line 7', after: '일곱째 줄 <b>1. Yes</b>' } }),
  write: ask('Write', { file: 'D:\\ws\\new-shape.txt' }),
};
const command = (name) => P.read(shapes[name]).body.map((l) => l.replace(/^ *│ ?/, '')).join('').replace(/\s+/g, ' ').trim();
const written = (name) => P.read(shapes[name]).body.filter((l) => l.trim()).map((l) => l.replace(/^ *\d+ /, '').trim()).join('\n');

test('each real prompt is known as itself, wide or narrow, and as nothing else', () => {
  for (const width of [140, 84]) {
    const write = { ...real.write, body: written('write ' + width) };
    const all = { ...real, write };
    // The narrow run asked for the same things in its own words.
    all.long = { ...real.long, body: command('long ' + width) };
    assert(all.long.body.includes('word149'));
    for (const [name, a] of Object.entries(all)) {
      const box = P.read(shapes[name + ' ' + width]);
      assert(box, name + width);
      assert.deepEqual(box.options.map((o) => o.n), box.options.map((_, i) => i + 1));
      assert.deepEqual([box.options[0].on, box.options[0].text, box.options.at(-1).text], [true, 'Yes', 'No']);
      for (const [other, b] of Object.entries(all)) assert.equal(P.permission(b, box), other === name, name + ' as ' + other + ' ' + width);
    }
    // Not a shape whose whole content can be compared. Only the terminal answers.
    assert.equal(P.pick([ask('WebFetch', { body: '{}' })], shapes['fetch ' + width]), null);
  }
});

test('the same command in the conversation above does not make it the open prompt', () => {
  const lines = (open) => ['● Bash(p4 submit -c 111)', '  ⎿  Waiting…', '● Bash(p4 submit -c 222)', '  ⎿  Waiting…', '─'.repeat(100), ' Bash command', ' 서밋', '╌'.repeat(100), ' ' + open, '╌'.repeat(100), ' Do you want to proceed?', ' ❯ 1. Yes', '   2. Yes, and don’t ask again for: p4 *', '   3. No', '', ' esc to cancel'];
  const a = ask('Bash', { id: 'a', body: 'p4 submit -c 111' });
  const b = ask('Bash', { id: 'b', body: 'p4 submit -c 222' });
  assert.equal(P.pick([a, b], lines('p4 submit -c 222')).id, 'b');
  assert.equal(P.pick([a], lines('p4 submit -c 222')), null);
  // Shorter, longer, cut off, or another shell.
  for (const body of ['p4 submit', 'p4 submit -c 222 --force', 'p4 submit -c 22', '']) assert.equal(P.pick([ask('Bash', { body })], lines('p4 submit -c 222')), null, body);
  assert.equal(P.pick([ask('PowerShell', { body: 'p4 submit -c 222' })], lines('p4 submit -c 222')), null);
  // Two copies of one request are the same thing. Two that only look alike are not.
  assert.equal(P.pick([b, { ...b, id: 'c', at: 9 }], lines('p4 submit -c 222')).id, 'c');
  assert.equal(P.pick([{ ...b, id: 'c', body: 'p4 submit -c 2 22' }, b], lines('p4 submit -c 222')).id, 'b');
  // One space, one line or one sign apart is another command.
  const pairs = [['rm -rf D:/ws/build/old', 'rm -rf D:/ws/build /old'], ['echo a # rm b', 'echo a #\nrm b'], ['del "D:/a b"', 'del "D:/ab"'], ['deploy --env 🟢', 'deploy --env 🔴'], ['echo a  b', 'echo a b']];
  for (const [x, y] of pairs)
    for (const [seen, card] of [[x, y], [y, x]]) assert.equal(P.pick([ask('Bash', { body: card })], lines(seen)), null, card + ' as ' + seen);
  // A copy from before this prompt opened belongs to another one.
  assert.equal(P.pick([{ ...b, at: 5000 }], lines('p4 submit -c 222'), 9000), null);
  assert.equal(P.pick([{ ...b, at: 9300 }], lines('p4 submit -c 222'), 9000).id, 'b');
  // Another question under the same text, such as a file drawn like a command.
  assert.equal(P.pick([b], lines('p4 submit -c 222').map((l) => l.replace('Do you want to proceed?', 'Do you want to create x?'))), null);
});

test('a broken line is told from a new one', () => {
  const width = 40;
  const say = (text, ...rows) => P.drawn(rows, text, width);
  assert(say('node a.js one two three four five six seven', 'node a.js one two three four', ' five six seven'));
  // There was room for the next word, so this was a new line.
  assert.equal(say('echo a rm b', 'echo a', 'rm b'), false);
  assert(say('echo a\nrm b', 'echo a', 'rm b'));
  assert.equal(say('echo a\n\nrm b', 'echo a', 'rm b'), false);
  assert(say('echo a\n\nrm b', 'echo a', '', 'rm b'));
  assert(say('if x\n  then y', 'if x', '  then y'));
  assert.equal(say('if x\n  then y', 'if x', 'then y'), false);
  // A word is only broken when no line could hold it.
  const word = 'x'.repeat(60);
  assert(say('cat ' + word, 'cat ' + word.slice(0, 32), word.slice(32)));
  assert.equal(say('cat D:/ws/build/old/and/more/of/it', 'cat D:/ws/build/old/and/more', '/of/it'), false);
  assert.equal(say('abc', 'ab'), false);
  assert.equal(say('ab', 'abc'), false);
  assert.equal(say('', ''), false);
});

test('a file change is known by its whole path and exactly what it changes', () => {
  const box = P.read(shapes['edit 140']);
  const { edit } = real.edit;
  for (const more of [{ file: 'D:\\ws\\other.txt' }, { file: 'D:\\ws\\sub\\shape.txt' }, { cwd: 'D:\\other' }, { edit: { ...edit, after: edit.after + ' 다른 글' } }, { edit: { ...edit, after: '일곱째 줄' } }, { edit: { before: 'line 77', after: edit.after } }, { edit: { before: '', after: '' } }])
    assert.equal(P.permission({ ...real.edit, ...more }, box), false, JSON.stringify(more));
  const deep = shapes['edit 140'].map((l) => (l.trim() === 'shape.txt' ? ' sub\\shape.txt' : l));
  assert.equal(P.permission(real.edit, P.read(deep)), false);
  assert.equal(P.permission({ ...real.edit, file: 'D:/ws/sub/shape.txt' }, P.read(deep)), true);

  const shown = (...body) => P.read(['─'.repeat(80), ' Edit file', ' a.cpp', '╌'.repeat(80), ...body, '╌'.repeat(80), ' Do you want to make this edit to a.cpp?', ' ❯ 1. Yes', '   2. No']);
  const fits = (before, after, rest, ...body) => P.permission(ask('Edit', { file: 'D:\\ws\\a.cpp', edit: { before, after }, rest }), shown(...body));
  // One edit whose words are all inside another.
  assert.equal(fits('a', 'b', [], ' 3 -x = a;', ' 3 +x = bb;'), false);
  assert.equal(fits('a', 'bb', [], ' 3 -x = a;', ' 3 +x = bb;'), true);
  // Every place, one place, and a line that goes on below.
  const all = [['replace_all', 'true']];
  const twice = [' 3 -x = a;', ' 3 +x = b;', ' 4  y', ' 5 -z = a;', ' 5 +z = b;'];
  assert.deepEqual([fits('a', 'b', all, ...twice), fits('a', 'b', [], ...twice)], [true, false]);
  // Spaces and empty lines count. The console drops spaces at the end of a line.
  assert.deepEqual([fits('a b', 'a  b', [], ' 3 -a b', ' 3 +a  b'), fits('a b', 'a   b', [], ' 3 -a b', ' 3 +a  b')], [true, false]);
  assert(fits('x', 'x\n\ny ', [], ' 9 -x', ' 9 +x', '10 +', '11 +y'));
  assert(fits('\tx', '\ty', [], ' 3 -    x', ' 3 +    y'));
  // A line that goes on below cannot be compared for certain.
  assert.equal(fits('짧게', '아주 길게 이어지는 줄', [], ' 3 -// 짧게', ' 3 +// 아주 길게', '    이어지는 줄'), false);
});

test('the input line is empty only when it is seen empty', () => {
  const edge = '─'.repeat(80);
  const named = '─'.repeat(50) + ' 세션 이름 ─';
  assert.equal(P.draft(['● 답', edge, '❯ ', edge, '  auto mode on']), '');
  assert.equal(P.draft(['● 답', named, '❯', edge]), '');
  assert.equal(P.draft([edge, '❯ 쓰다 만', '  글', edge]), '쓰다 만\n  글');
  assert(P.free([edge, '❯ 1. 먼저 이것', '  2. 그다음', edge]));
  assert(P.free(['● 답', edge, '❯ ', edge]));
  for (const name of ['multi 140', 'edit 84', 'question one', 'more single']) assert.equal(P.free(shapes[name]), false, name);
  // Keys go in only where the input line is seen, never where nothing is known.
  assert(P.ready(['● 답', edge, '❯ 쓰던 글', edge]) && P.ready([edge, '! ls', edge]));
  for (const name of Object.keys(shapes)) assert.equal(P.ready(shapes[name]), false, name);
  for (const lines of [null, [], shapes['multi 140'].slice(-8)]) assert.equal(P.ready(lines), false);
  assert(P.holds([edge, '❯\u00a0이어서 진행해', '  주세요', edge], '이어서 진행해 주세요') && !P.holds([edge, '❯ 이어서 진행해 주세요 그리고', edge], '이어서 진행해 주세요'));
  for (const lines of [null, [], ['❯ '], [edge, '  목록', edge], shapes['multi 140']]) assert.equal(P.draft(lines), null);
});

test('questions are read step by step, whatever their words look like', () => {
  const Q = (question, many, ...labels) => ({ question, many, options: labels.map((label) => ({ label })) });
  const one = Q('배포는 언제 할까요? 1. Yes 라는 글이 섞여도 괜찮습니다', false, '지금 바로 (Recommended)', '점검이 끝난 뒤에 한꺼번에 묶어서 천천히 나누어 배포합니다');
  const two = Q('어디에 적용할까요?', true, '서버', '클라', '문서');
  const at = (name) => P.read(shapes['question ' + name]);
  assert(P.question(one, at('one')));
  assert(P.question(two, at('two')));
  assert(!P.question(two, at('one')) && !P.question(one, at('two')));
  assert.deepEqual(at('on own').options.map((o) => o.on), [false, false, true]);
  assert.equal(at('own typed').options[2].text, '초록에 가까운 답');
  assert.deepEqual(at('two toggled').options.map((o) => o.set), [true, false, false, false]);
  assert.deepEqual(at('submit').options.map((o) => o.text), ['Submit answers', 'Cancel']);
  // Another order, a missing option or a longer question is another question.
  for (const q of [Q(one.question, false, ...one.options.map((o) => o.label).reverse()), Q(one.question, false, '지금 바로 (Recommended)'), Q('정말 ' + one.question, false, ...one.options.map((o) => o.label))]) assert(!P.question(q, at('one')));
  assert.equal(P.pick([{ id: 'q', kind: 'question', questions: [one, two] }], shapes['question two']).id, 'q');
});

test('no prompt, half a prompt or a closed one reads as nothing', () => {
  for (const lines of [null, [], ['❯ ', '─'.repeat(100)], ['─'.repeat(100), ' 1. Yes', ' 2. No'], ['❯ 1. 내가 한 말', '  2. 둘째']]) assert.equal(P.read(lines), null);
  // The top has scrolled away, so the whole text cannot be seen.
  const cut = shapes['long 140'].slice(shapes['long 140'].findIndex((l) => /^─{20}/.test(l)) + 6);
  const long = { ...real.long, body: command('long 140') };
  assert.equal(P.pick([long], shapes['long 140']), long);
  assert.equal(P.pick([long], cut), null);
});

test('files with empty lines, tabs, long lines and folders outside are known too', () => {
  const see = (name, ask1) => P.permission(ask1, P.read(shapes['more ' + name]));
  const write = (name, body, more) => ask('Write', { file: 'D:\\ws\\' + name + '.txt', body, ...more });
  assert(see('blank', write('blank', 'a\n\nb\n\nc')));
  for (const body of ['a\nb\n\nc', 'a\n\nb\n\nc\n\nd', 'a\n\nb\n\nd', 'a\n\nb', '']) assert.equal(see('blank', write('blank', body)), false, JSON.stringify(body));
  assert(see('tab', write('tab', 'x\n\t\ty')));
  assert.equal(see('tab', write('tab', 'x\ny')), false);
  const long = '가나다라 마바사 '.repeat(27).trim();
  assert(see('wrap', write('wrap', long)));
  for (const body of [long.replace('라 마', '라마'), long + '!', long.slice(0, -1)]) assert.equal(see('wrap', write('wrap', body)), false);
  assert(see('outside', ask('Write', { file: 'D:\\a\\out\\weave-outside.txt', cwd: 'D:\\a\\b\\c', body: '밖' })));
  assert.equal(see('outside', ask('Write', { file: 'D:\\a\\b\\out\\weave-outside.txt', cwd: 'D:\\a\\b\\c', body: '밖' })), false);
  // What only the terminal shows in full: lines that go away, places left out.
  assert.equal(see('over', write('over', 'alpha\n\ndelta\n')), false);
  assert.equal(see('spots', ask('Edit', { file: 'D:\\ws\\shape.txt', edit: { before: 'MARK', after: '표시' }, rest: [['replace_all', 'true']] })), false);
  assert.match(P.notes(P.read(shapes['more spots'])), /doesn't show all/);
  assert.equal(P.notes(P.read(shapes['long 140'])), 'Parse error');
  const q = { question: '정말 Live 전체에 배포할까요?', header: '배포', options: [{ label: '예' }, { label: '아니오' }] };
  assert(P.question(q, P.read(shapes['more single'])));
  assert.equal(P.question({ ...q, question: '배포할까요?' }, P.read(shapes['more single'])), false);
});

test('only the whole question is the question', () => {
  const Q = (question, header = '배포') => ({ question, header, many: false, options: [{ label: '예' }, { label: '아니오' }] });
  const shown = (...rows) => P.read(['─'.repeat(100), '  Ask · 배포', '', ...rows.map((r) => '  ' + r), '  ❯ 1. 예', '    2. 아니오', '    3. Type something else', '']);
  assert(P.question(Q('정말 Live 전체에 배포할까요?'), shown('정말 Live 전체에 배포할까요?')));
  for (const rows of [['정말 Live 전체에 배포할까요?'], ['정말 Live 전체에', '배포할까요?'], ['바뀐 것이 있습니다.', '', '배포할까요?']]) assert.equal(P.question(Q('배포할까요?'), shown(...rows)), false, rows.join('|'));
  assert(P.question(Q('바뀐 것이 있습니다.\n\n배포할까요?'), shown('바뀐 것이 있습니다.', '', '배포할까요?')));
  assert.equal(P.question(Q('정말 Live 전체에 배포할까요?', '서버'), shown('정말 Live 전체에 배포할까요?')), false);
});

test('a prompt in a window the desk did not open is told of by its own words', () => {
  const { read, tells } = require('../src/desk/ui/prompt.js');
  const seen = (name) => tells(read(shapes[name]));
  const one = seen('outside one');
  assert.deepEqual([one.kind, one.steps, one.questions[0].header, one.questions[0].question, one.questions[0].many], ['question', { of: 1, done: 0 }, '배포 시점', '배포는 언제 할까요?', false]);
  assert.deepEqual(one.questions[0].options.map((o) => o.label), ['지금 바로 (Recommended)', '점검 뒤에', '하지 않는다']);
  // A long question is broken into rows with a bar in front.
  const first = seen('outside three first');
  assert.deepEqual(first.steps, { of: 3, done: 0 });
  assert.match(first.questions[0].question, /^어느 방식으로 저장할까요\? .* 둘 중 하나를 고르시면 그대로 진행합니다\.$/);
  const many = seen('outside three many');
  assert.deepEqual([many.steps.done, many.questions[0].many, many.questions[0].options.length], [2, true, 3]);
  assert.match(seen('outside three review').questions[0].question, /^고른 답을 보낼까요\? 저장 방식: 저장을 합치기 · 적용 대상: 서버, 클라 .* · 이름: weave$/);
  assert.equal(seen('outside low').steps.of, 4);
  // A permission is named, not judged. No prompt is no news.
  assert.deepEqual(['multi 140', 'write 140'].map((n) => [seen(n).kind, seen(n).tool]), [['permission', 'Bash command'], ['permission', 'Create file']]);
  assert.match(seen('fetch 140').tool + seen('fetch 140').target, /^Fetch · from the web-fetch agentClaude wants to fetch content from example\.com · url: https:\/\/example\.com\/$/);
  assert.equal(seen('multi 140').target, 'Write a1.txt and print the second line via node · echo one > a1.txt');
  assert.equal(tells(read(['─'.repeat(60), '❯ 1. 쓰던 글', '─'.repeat(60)])), null);
  assert.equal(tells(read(['아무 창도 없다'])), null);
});
