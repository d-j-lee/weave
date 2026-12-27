'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { Tail, before, after } = require('../src/sessions/tail.cjs');
const { speech, queued } = require('../src/sessions/speech.cjs');
const { Lane } = require('../src/sessions/lane.cjs');
const { now } = require('../src/sessions/now.cjs');
const live = require('../src/sessions/live.cjs');
const { Catalog } = require('../src/sessions/catalog.cjs');
const { Outline } = require('../src/sessions/outline.cjs');

const T0 = Date.parse('2026-12-22T01:00:00Z');
const iso = (s) => new Date(T0 + s * 1000).toISOString();
let off = 0;
const feed = (lane, ...rows) => lane.push(rows.map((row) => ({ off: (off += 100), row })));
const me = (s, text, more) => ({ type: 'user', timestamp: iso(s), promptSource: 'typed', origin: { kind: 'human' }, uuid: randomUUID(), message: { content: text }, ...more });
const ai = (s, id, content, more = {}) => ({
  type: 'assistant', timestamp: iso(s), uuid: randomUUID(), ...more,
  message: { id, model: 'claude-x', stop_reason: 'tool_use', content: [content].flat(), ...more.message },
});
const use = (id, name, input) => ({ type: 'tool_use', id, name, input });
const back = (s, id, content, more) => ({ type: 'user', timestamp: iso(s), message: { content: [{ type: 'tool_result', tool_use_id: id, content }] }, ...more });
const done = (s, id, text) => ai(s, id, { type: 'text', text }, { message: { id, model: 'claude-x', stop_reason: 'end_turn', content: [{ type: 'text', text }] } });
const kinds = (lane) => lane.items.map((i) => (i.mark ? i.kind + ':' + i.mark : i.kind));

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-sessions-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('only a person is shown as the person', () => {
  const who = (row) => speech(row)?.who;
  assert.equal(who(me(0, '진행해줘')), 'me');
  assert.equal(who({ message: { content: '오래된 기록의 말' } }), 'me');
  assert.equal(who(me(0, '<pasted_content id="1">\n붙인 글\n</pasted_content id="1">\n이걸 봐줘')), 'me');
  assert.deepEqual(speech(me(0, '봐줘\n<pasted_content id="1">\n붙인 글\n</pasted_content id="1">')).parts, [
    { text: '봐줘' },
    { text: '붙인 글', pasted: true },
  ]);
  const listed = { ...me(0, ''), message: { content: [{ type: 'text', text: '<system-reminder>x</system-reminder>' }, { type: 'text', text: '진짜 요청' }] } };
  assert.equal(speech(listed).text, '진짜 요청');
  assert.equal(speech(me(0, '<command-name>/compact</command-name><command-args>이어서</command-args>')).text, '/compact 이어서');
  assert.equal(speech(me(0, '<bash-input>p4 info</bash-input>')).text, '!p4 info');

  for (const row of [
    me(0, '<task-notification><task-id>a</task-id><status>completed</status></task-notification>', { origin: { kind: 'task-notification' } }),
    me(0, 'Another Claude session sent a message: 승인됨', { origin: { kind: 'peer' } }),
    me(0, '요약', { isCompactSummary: true }),
    me(0, 'Here is a note offered by a side agent\n> 참고', {}),
    me(0, '[Request interrupted by user]'),
    me(0, '자동 이어가기', { origin: { kind: 'auto-continuation' } }),
    me(0, '시스템 글', { promptSource: 'system', origin: undefined }),
    me(0, '헤드리스 시작', { promptSource: 'sdk', origin: undefined }),
    me(0, '곁가지', { isSidechain: true }),
    me(0, '숨은 글', { isMeta: true }),
  ])
    assert.notEqual(who(row), 'me', row.message.content);
});

test('words typed while Claude works are kept once, deliberate repeats stay', () => {
  const lane = new Lane();
  const typed = (s, prompt, a = {}) => ({ type: 'attachment', timestamp: iso(s), attachment: { type: 'queued_command', prompt, ...a } });
  feed(lane, me(0, '시작'), typed(5, '끼운 말', { humanTurn: true }), me(8, '끼운 말', { promptSource: 'queued' }));
  feed(lane, typed(9, '다른 세션의 말', { origin: { kind: 'peer' } }), me(20, '계속'), me(40, '계속'));
  assert.deepEqual(lane.items.filter((i) => i.kind === 'me').map((i) => i.text), ['시작', '끼운 말', '계속', '계속']);
  assert.equal(queued(typed(0, 'x', { origin: { kind: 'peer' } })).who, 'agent');
  // Sent but not read yet: shown as waiting, once.
  const op = (operation, content) => ({ type: 'queue-operation', operation, timestamp: iso(50), content });
  feed(lane, op('enqueue', '하나'), op('enqueue', '둘'), op('enqueue', '<task-notification>x</task-notification>'));
  const waiting = () => lane.meta.queue.filter((q) => !q.hidden).map((q) => q.text);
  assert.deepEqual(waiting(), ['하나', '둘']);
  feed(lane, typed(51, '하나', { humanTurn: true }), op('remove', '하나'));
  assert.deepEqual(waiting(), ['둘']);
  // A removal that names nothing takes the first in line, here the notice.
  feed(lane, op('popAll'), op('enqueue', '<task-notification>x</task-notification>'), op('enqueue', '내 말'), op('dequeue'));
  assert.deepEqual(waiting(), ['내 말']);
  feed(lane, op('popAll'));
  assert.deepEqual(lane.meta.queue, []);
  // Inserted words do not restart the turn's clock.
  const one = new Lane();
  feed(one, me(0, '시작'), ai(1, 'm', use('t', 'Bash', { command: 'x' })), typed(2, '덧붙임', { humanTurn: true }));
  assert.equal(one.turn.at, T0);
  assert.equal(one.turn.tools, 1);
});

test('tool rows can arrive in any order and a lost call does not run for ever', () => {
  const lane = new Lane();
  feed(lane, me(0, '해줘'), { type: 'call-started', timestamp: iso(1), toolUseId: 'a', name: 'Bash', input: { command: 'node x', description: '시험 실행' } });
  assert.equal(now(lane, { status: 'busy', statusAt: 0 }).open[0].target, '시험 실행');
  feed(lane, ai(1, 'm1', use('a', 'Bash', { command: 'node x', description: '시험 실행' })), ai(1, 'm1', use('b', 'Read', { file_path: 'D:\\ws\\서버\\Main.cpp' })));
  feed(lane, back(2, 'b', '1\n2\n3'));
  const n = now(lane, { status: 'idle', statusAt: 0 });
  assert.equal(n.state, 'work'); // A stale idle never ends a running turn.
  assert.deepEqual(n.open.map((o) => o.name), ['Bash']);
  feed(lane, done(5, 'm2', '끝'));
  assert.equal(lane.items.find((i) => i.name === 'Bash').state, 'lost');
  assert.equal(now(lane, { status: 'idle' }).state, 'done');
  assert.equal(now(lane, null).state, 'closed');
});

test('one turn end per reply, its closing words stay last and visible', () => {
  const lane = new Lane();
  const end = { stop_reason: 'end_turn' };
  feed(lane, me(0, '해줘'), ai(3, 'm', { type: 'thinking', thinking: '' }, { message: { id: 'm', model: 'claude-x', ...end, content: [{ type: 'thinking', thinking: '' }] }, thinkingDurationMs: 2000 }));
  feed(lane, ai(4, 'm', { type: 'text', text: '다 했습니다' }, { message: { id: 'm', model: 'claude-x', ...end, content: [{ type: 'text', text: '다 했습니다' }] } }));
  assert.deepEqual(kinds(lane), ['me', 'think', 'say', 'mark:end']);
  assert.equal(lane.items[2].closes, true);
  feed(lane, { type: 'system', subtype: 'turn_duration', durationMs: 3900, timestamp: iso(4) });
  assert.equal(lane.items[3].ms, 3900);
});

test('what the session says while it works is for the person, its own thinking is not', () => {
  const lane = new Lane();
  const think = (s, thinking, more) => ai(s, 'm' + s, { type: 'thinking', thinking }, { thinkingDurationMs: 1, ...more });
  feed(lane, me(0, '해줘'), think(1, '', { thinkingDisplay: 'updates', thinkingDurationMs: 4000 }), think(2, '원인을 찾았고 이제 고칩니다.', { thinkingDisplay: 'updates' }), think(3, '속으로 따져 보자'), think(4, '이어서 시험합니다.', { thinkingDisplay: 'updates' }));
  assert.deepEqual(kinds(lane), ['me', 'think', 'update', 'think', 'update']);
  assert.deepEqual([lane.items[1].ms, lane.items[2].text, lane.meta.doing.text], [4000, '원인을 찾았고 이제 고칩니다.', '이어서 시험합니다.']);
  assert.equal(now(lane, { status: 'busy' }).trail.at(-1), lane.items.at(-1).id);
});

test('what a turn came to is told in its first words, without a table or marks', () => {
  const told = (text) => {
    const lane = new Lane();
    feed(lane, me(0, '해줘'), done(1, 'x', text));
    return lane.meta.told.text;
  };
  assert.equal(told('답변은 **이렇게** 받았습니다.\n| 질문 | 답 |\n|---|---|\n| 가 | 나 |'), '답변은 이렇게 받았습니다.');
  assert.equal(told('| a | b |\n|---|---|\n\n`p4 submit` 은 하지 않았습니다.\n이어서 볼까요?\n\n끝'), 'p4 submit 은 하지 않았습니다. 이어서 볼까요?');
  assert.equal(told('네'), '네');
  // A heading alone is not what the turn came to.
  assert.equal(told('## 결과\n\n승인은 한 번만 납니다.\n\n- 키를 선점합니다'), '승인은 한 번만 납니다.');
  assert.equal(told('# 끝'), '끝');
  // And it is told at once, however many blanks stand between the mark and the words.
  const began = performance.now();
  assert.equal(told('# ' + ' '.repeat(100000) + '끝\n입니다'), '끝 입니다');
  assert(performance.now() - began < 1000, String(performance.now() - began));
});

test('a question keeps its options and gains the choice, the hand-written answer and the note', () => {
  const lane = new Lane();
  const questions = [
    { question: '언제 할까요?', header: '시점', multiSelect: false, options: [{ label: '지금', description: '바로' }, { label: '나중', description: '다음' }] },
    { question: '어디에?', header: '자리', multiSelect: true, options: [{ label: 'A' }, { label: 'B' }, { label: 'C' }] },
    { question: '이름은?', header: '이름', options: [{ label: '기본' }] },
  ];
  feed(lane, me(0, '해줘'), ai(1, 'm', { type: 'text', text: '정할 것이 있습니다' }), ai(1, 'm', use('q', 'AskUserQuestion', { questions })));
  assert.equal(lane.items[1].keep, true);
  assert.equal(lane.items[2].state, 'run');
  feed(lane, back(9, 'q', 'Your questions have been answered', { toolUseResult: { questions: [], answers: { '언제 할까요?': '지금', '어디에?': 'A, C', '이름은?': '내가 정한 이름' }, annotations: { '언제 할까요?': { notes: '급함' } } } }));
  const [a, b, c] = lane.items[2].questions;
  assert.deepEqual([a.picked, a.note, a.options[0].about], [['지금'], '급함', '바로']);
  assert.deepEqual(b.picked, ['A', 'C']);
  assert.deepEqual([c.picked, c.own], [[], '내가 정한 이름']);
});

test('refusals, limits and compaction are events, not words or failures', () => {
  const lane = new Lane();
  feed(lane, me(0, '해줘'), ai(1, 'm', [use('a', 'Bash', { command: 'rm x' }), use('b', 'Bash', { command: 'y' }), use('c', 'Bash', { command: 'z' })]));
  feed(lane, back(2, 'a', 'x', { permissionDecision: { decision: 'reject', source: 'config', reasonType: 'classifier' } }));
  feed(lane, { ...back(3, 'b', 'grep: access has been denied'), message: { content: [{ type: 'tool_result', tool_use_id: 'b', is_error: true, content: 'grep: access has been denied' }] } });
  feed(lane, back(4, 'c', 'x', { toolUseResult: 'User rejected tool use' }));
  assert.deepEqual(lane.items.filter((i) => i.kind === 'tool').map((i) => [i.state, i.by]), [['denied', 'classifier'], ['failed', undefined], ['denied', 'user']]);
  // Only the person's own words are kept from a refusal.
  const refused = "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. x). ";
  feed(lane, ai(5, 'n', [use('d', 'Bash', { command: 'q' }), use('e', 'Bash', { command: 'r' })]), back(6, 'd', refused + 'STOP what you are doing and wait.'), back(7, 'e', refused + 'To tell you how to proceed, the user said:\n문서부터 고쳐요'), { type: 'declined-call', sessionId: 's', call: { id: 'e' } });
  assert.deepEqual(lane.items.filter((i) => i.kind === 'tool').slice(3).map((i) => [i.by, i.result]), [['user', ''], ['user', '문서부터 고쳐요']]);
  assert.deepEqual(lane.unknown, {});

  feed(lane, me(10, '다시'), { type: 'assistant', timestamp: iso(11), isApiErrorMessage: true, error: 'rate_limit', message: { model: '<synthetic>', content: [{ type: 'text', text: 'Usage limit reached' }], usage: { input_tokens: 0 } } });
  assert.equal(now(lane, { status: 'idle' }).state, 'halt');
  // A model that would not answer is not a fault to try again after.
  const guard = new Lane();
  feed(guard, me(0, '해줘'), ai(1, 'g', { type: 'text', text: "API Error: Opus 5.6's safeguards flagged this message (https://www.anthropic.com/legal/aup)." }, { isApiErrorMessage: true, error: 'invalid_request' }));
  assert.equal(now(guard, { status: 'idle' }).why, 'guard');
  assert.equal(lane.meta.model, 'claude-x');

  const usage = { input_tokens: 9, cache_read_input_tokens: 900, iterations: [{ type: 'message', input_tokens: 1, cache_read_input_tokens: 400 }, { type: 'advisor_message', input_tokens: 5000 }, { type: 'message', input_tokens: 2, cache_read_input_tokens: 500 }] };
  feed(lane, me(20, '또'), ai(21, 'u', { type: 'text', text: 'a' }, { message: { id: 'u', model: 'claude-x', content: [{ type: 'text', text: 'a' }], usage } }));
  assert.equal(lane.meta.context, 502);
  feed(lane, { type: 'system', subtype: 'compact_boundary', timestamp: iso(30), compactMetadata: { trigger: 'manual', preTokens: 502, postTokens: 20 } }, me(30, '긴 요약', { isCompactSummary: true }));
  feed(lane, me(25, '<command-name>/compact</command-name><command-args>핵심만</command-args>'));
  const mark = lane.items.at(-1);
  assert.deepEqual([mark.mark, mark.text, mark.said, lane.meta.context], ['compact', '긴 요약', '핵심만', 0]);
});

test('a rewound branch is marked, parallel tool results are not', () => {
  const lane = new Lane();
  const first = me(0, '첫 요청');
  const reply = { ...ai(1, 'm', use('a', 'Read', { file_path: 'a' })), parentUuid: first.uuid };
  feed(lane, first, reply, { ...back(2, 'a', 'x'), parentUuid: reply.uuid }, { ...ai(2, 'm', use('b', 'Read', { file_path: 'b' })), parentUuid: reply.uuid });
  assert(lane.items.every((i) => !i.dropped));
  feed(lane, me(9, '되감고 다시', { parentUuid: first.uuid }));
  assert.deepEqual(lane.items.map((i) => !!i.dropped), [false, true, true, false]);
});

test('background work keeps a finished turn from looking like the person’s move', () => {
  const lane = new Lane();
  feed(lane, me(0, '돌려줘'), ai(1, 'm', use('s', 'Bash', { command: 'long', description: '긴 시험' })), back(2, 's', '', { toolUseResult: { backgroundTaskId: 'bg1' } }), done(3, 'e', '돌리는 중입니다'));
  let n = now(lane, { status: 'idle' });
  assert.deepEqual([n.state, n.side[0].title], ['side', '긴 시험']);
  // It is still running, on its own row too, and not a call without a result.
  const row = lane.items.find((i) => i.name === 'Bash');
  assert.deepEqual([row.state, row.background], ['run', true]);
  feed(lane, me(60, '<task-notification><task-id>bg1</task-id><status>completed</status><summary>끝</summary></task-notification>', { origin: { kind: 'task-notification' } }));
  n = now(lane, { status: 'busy' });
  assert.deepEqual([n.state, n.side.length, lane.turn.woken], ['work', 0, true]);
  assert.equal(now(lane, { status: 'waiting', waitingFor: 'permission prompt' }).state, 'wait');
});

test('a report that quotes a notice stays the reporter’s and closes nothing', () => {
  const notice = '<task-notification><task-id>bg1</task-id><status>completed</status><summary>인용된 요약</summary></task-notification>';
  const report = '<agent-message from="helper">\n보고합니다. 로그에 이렇게 남았습니다:\n' + notice + '\n</agent-message>';
  const handback = me(5, report, { origin: { kind: 'peer' } });
  const said = speech(handback);
  assert.deepEqual([said.who, said.from, said.text.endsWith(notice)], ['agent', 'helper', true]);
  // Older rows without an origin: the wording decides, and a notice is one only when it starts the row.
  assert.equal(speech({ message: { content: 'Another Claude session sent a message:\n' + report } }).who, 'agent');
  assert.equal(speech({ message: { content: '이 알림은 무슨 뜻인가요?\n' + notice } }).who, 'me');
  assert.notEqual(speech(me(5, notice, { origin: { kind: 'auto-continuation' } }))?.who, 'notice');
  // Claude Code's own notices are still notices.
  assert.deepEqual([speech(me(5, notice, { origin: { kind: 'task-notification' } })).who, speech({ message: { content: notice } }).task], ['notice', 'bg1']);
  // A report of any length is read, not dropped: 200,000 lines once overflowed the stack.
  const long = speech(me(5, '<agent-message from="helper">\n' + '  줄\n'.repeat(200000) + notice + '\n</agent-message>', { origin: { kind: 'peer' } }));
  assert.deepEqual([long.who, long.text.split('\n').length, long.text.endsWith(notice)], ['agent', 200001, true]);

  const lane = new Lane();
  const side = () => [...lane.side.values()].map((s) => s.state);
  feed(lane, me(0, '돌려줘'), ai(1, 'm', use('s', 'Bash', { command: 'long', description: '긴 시험' })), back(2, 's', '', { toolUseResult: { backgroundTaskId: 'bg1' } }), done(3, 'e', '돌리는 중입니다'));
  feed(lane, handback);
  assert.deepEqual([side(), now(lane, { status: 'idle' }).state, lane.turn.woken], [['run'], 'side', undefined]);
  assert.deepEqual([lane.items.at(-1).kind, lane.items.at(-1).from, lane.items.find((i) => i.name === 'Bash').state], ['peer', 'helper', 'run']);
  feed(lane, me(60, notice, { origin: { kind: 'task-notification' } }));
  assert.deepEqual([side(), now(lane, { status: 'busy' }).state, lane.turn.woken], [['ok'], 'work', true]);
});

test('a report delivered to a busy session that quotes a notice closes nothing either', () => {
  const notice = '<task-notification><task-id>bg1</task-id><status>completed</status><summary>인용된 요약</summary></task-notification>';
  const report = '<agent-message from="helper">\n보고합니다. 로그에 이렇게 남았습니다:\n' + notice + '\n</agent-message>';
  const typed = (s, prompt, a = {}) => ({ type: 'attachment', timestamp: iso(s), attachment: { type: 'queued_command', prompt, ...a } });
  const handback = typed(5, report, { origin: { kind: 'peer' } });
  assert.deepEqual([queued(handback).who, queued(handback).from], ['agent', 'helper']);
  assert.deepEqual(queued(typed(5, '이 알림은 무슨 뜻인가요?\n' + notice, { origin: { kind: 'human' } })), { who: 'me', via: 'inserted', text: '이 알림은 무슨 뜻인가요?\n' + notice, parts: [{ text: '이 알림은 무슨 뜻인가요?\n' + notice }] });
  assert.equal(queued(typed(5, notice + '\n이건 왜 끝났나요?', { origin: { kind: 'human' } })).who, 'me');
  assert.deepEqual([queued(typed(5, notice, { origin: { kind: 'task-notification' } })).who, queued(typed(5, notice)).task], ['notice', 'bg1']);

  const lane = new Lane();
  const side = () => [...lane.side.values()].map((s) => s.state);
  feed(lane, me(0, '돌려줘'), ai(1, 'm', use('s', 'Bash', { command: 'long', description: '긴 시험' })), back(2, 's', '', { toolUseResult: { backgroundTaskId: 'bg1' } }), done(3, 'e', '돌리는 중입니다'));
  feed(lane, handback);
  assert.deepEqual([side(), now(lane, { status: 'idle' }).state, lane.items.at(-1).kind], [['run'], 'side', 'peer']);
  feed(lane, typed(60, notice, { origin: { kind: 'task-notification' } }));
  assert.deepEqual([side(), now(lane, { status: 'busy' }).state], [['ok'], 'work']);
});

// What TaskStop ended reports nothing afterwards (Claude Code cloud records). Its result names the task.
const stopTold = { message: 'Successfully stopped task: bg1 (long)', task_id: 'bg1', task_type: 'local_bash', command: 'long' };

test('background work the session stopped is over, though no report follows', () => {
  const { waiting } = require('../src/desk/waiting.cjs');
  const lane = new Lane();
  feed(lane, me(0, '돌려줘'), ai(1, 'm', use('s', 'Bash', { command: 'long', description: '긴 시험' })), back(2, 's', 'Command running in background with ID: bg1.', { toolUseResult: { stdout: '', backgroundTaskId: 'bg1' } }));
  feed(lane, ai(3, 'n', use('k', 'TaskStop', { task_id: 'bg1' })), back(4, 'k', JSON.stringify(stopTold), { toolUseResult: stopTold }), done(5, 'e', '멈췄습니다'));
  let n = now(lane, { status: 'idle' });
  assert.deepEqual([n.state, n.side.length], ['done', 0]);
  const row = lane.items.find((i) => i.name === 'Bash');
  assert.deepEqual([row.state, row.background], ['stopped', true]);
  // So the finished turn waits for the person like any other.
  const tab = { sid: 's1', key: 'k1', name: '서버', unseen: true, now: n };
  assert.deepEqual(waiting({ tabs: [tab], front: '', rows: [] }).map((i) => [i.sid, i.kind]), [['s1', 'done']]);
  // A report that comes late all the same leaves it stopped.
  feed(lane, me(60, '<task-notification><task-id>bg1</task-id><status>killed</status><summary>멈춤</summary></task-notification>', { origin: { kind: 'task-notification' } }), done(61, 'f', '확인했습니다'));
  n = now(lane, { status: 'idle' });
  assert.deepEqual([n.state, n.side.length, row.state, lane.side.get('bg1').state], ['done', 0, 'stopped', 'stopped']);
});

test('a stop ends the task its call, its result or its words name, and only when it worked', () => {
  const text = JSON.stringify(stopTold);
  const stop = (input, result) => {
    const lane = new Lane();
    feed(lane, me(0, '돌려줘'), ai(1, 'm', use('s', 'Bash', { command: 'long' })), back(2, 's', '', { toolUseResult: { backgroundTaskId: 'bg1' } }));
    feed(lane, ai(3, 'n', use('k', 'TaskStop', input)), result, done(5, 'e', '끝'));
    return [now(lane, { status: 'idle' }).state, lane.side.get('bg1').state];
  };
  const over = ['done', 'stopped'];
  const running = ['side', 'run'];
  assert.deepEqual(stop({ task_id: 'bg1' }, back(4, 'k', 'stopped')), over);
  assert.deepEqual(stop({ shell_id: 'bg1' }, back(4, 'k', 'stopped')), over);
  assert.deepEqual(stop({}, back(4, 'k', '', { toolUseResult: stopTold })), over);
  // An agent's record has only the words of the result.
  assert.deepEqual(stop({}, back(4, 'k', text)), over);
  assert.deepEqual(stop({}, back(4, 'k', [{ type: 'text', text }])), over);
  // Words that only quote a stop or say something else, a stop of another task, and a stop that failed or was refused leave it running.
  assert.deepEqual(stop({}, back(4, 'k', 'Earlier: ' + text)), running);
  assert.deepEqual(stop({}, back(4, 'k', JSON.stringify({ ...stopTold, message: 'Task bg1 was not running' }))), running);
  assert.deepEqual(stop({ task_id: 'bg2' }, back(4, 'k', text.replaceAll('bg1', 'bg2'))), running);
  const failed = { type: 'user', timestamp: iso(4), message: { content: [{ type: 'tool_result', tool_use_id: 'k', is_error: true, content: '<tool_use_error>No task found with ID: bg1</tool_use_error>' }] } };
  assert.deepEqual(stop({ task_id: 'bg1' }, failed), running);
  assert.deepEqual(stop({ task_id: 'bg1' }, back(4, 'k', 'Permission to use TaskStop has been denied.', { permissionDecision: { decision: 'reject', source: 'config' } })), running);
});

test('another program can point at a session and at nothing else', () => {
  const { asked } = require('../src/sessions/paths.cjs');
  const sid = 'aaaaaaaa-0000-4000-8000-000000000000';
  assert.equal(asked(['electron.exe', '.', '--open=' + sid, '--x']), sid);
  for (const a of ['--open=', '--open=..\\x', '--open=' + sid + ' /exit', sid]) assert.equal(asked(['e', a]), '');
});

test('nothing runs on in a session that is gone', () => {
  const lane = new Lane();
  feed(lane, me(0, '돌려줘'), ai(1, 'm', use('s', 'Bash', { command: 'long' })), back(2, 's', '', { toolUseResult: { backgroundTaskId: 'bg1' } }), done(3, 'e', '돌리는 중입니다'));
  lane.gone();
  assert.equal(lane.items.find((i) => i.name === 'Bash').state, 'lost');
  assert.deepEqual([now(lane, null).state, now(lane, { status: 'idle' }).state], ['closed', 'done']);
});

test('an advisor the reply went on without is over, one still being waited for runs', () => {
  const lane = new Lane();
  const ask = (id) => ({ type: 'server_tool_use', id, name: 'advisor', input: {} });
  const advisors = () => lane.items.filter((i) => i.kind === 'advisor').map((i) => [i.state, !!i.dropped]);
  feed(lane, me(0, '해줘'), ai(1, 'm', ask('a')), ai(40, 'm', { type: 'text', text: '같은 응답의 다음 줄' }));
  assert.deepEqual(advisors(), [['run', false]]);
  feed(lane, ai(131, 'n', ask('b')));
  assert.deepEqual(advisors(), [['stopped', true], ['run', false]]);
  feed(lane, ai(220, 'n', { type: 'advisor_tool_result', tool_use_id: 'b', content: { type: 'advisor_redacted_result' } }), ai(221, 'o', use('t', 'Bash', { command: 'x' })));
  assert.deepEqual(advisors(), [['stopped', true], ['ok', false]]);
  assert.equal(now(lane, { status: 'busy' }).open.length, 1);
});

test('an agent’s report lands on its own row, without the frame it came in', () => {
  const lane = new Lane();
  const frame = (from, body) => me(9, 'Another Claude session sent a message:\n<agent-message from="' + from + '">\n[Subagent hand-back] frame text. The report follows:\n  # 결과\n    - 하나\n</agent-message>\nafter' + body, { origin: { kind: 'peer' } });
  feed(lane, me(0, '맡겨줘'), ai(1, 'm', use('g', 'Agent', { description: '규칙 조사', prompt: '조사해', subagent_type: 'Explore' })));
  feed(lane, back(2, 'g', 'Async agent launched successfully.', { toolUseResult: { status: 'async_launched', agentId: 'a1' } }), done(3, 'e', '기다립니다'));
  assert.equal(now(lane, { status: 'idle' }).state, 'side');
  feed(lane, frame('a1', ''));
  const row = lane.items.find((i) => i.kind === 'agent');
  assert.deepEqual([row.title, row.state, row.answer], ['규칙 조사', 'ok', '# 결과\n  - 하나']);
  // The report wakes the session. That is not the person's move.
  assert.equal(now(lane, { status: 'busy' }).state, 'work');
  feed(lane, done(12, 'after', '정리했습니다'));
  assert.equal(now(lane, { status: 'idle' }).state, 'done');
  feed(lane, frame('other', ''));
  assert.deepEqual([lane.items.at(-1).kind, lane.items.at(-1).from], ['peer', 'other']);
});

test('a turn that goes on by itself runs, one that died with its process does not', () => {
  const lane = new Lane();
  feed(lane, me(0, '해줘'), done(2, 'a', '끝'));
  assert.equal(now(lane, { status: 'idle' }).state, 'done');
  // A command or a reset limit is answered without a new request.
  feed(lane, me(10, '<command-name>/review</command-name>'), ai(11, 'b', use('t', 'Read', { file_path: 'x' })));
  assert.deepEqual([now(lane, { status: 'busy' }).state, lane.turn.at], ['work', T0 + 11000]);
  // Killed in the middle, continued hours later by a new process.
  assert.equal(now(lane, { status: 'idle', startedAt: T0 + 9e6 }).state, 'done');
  assert.equal(now(lane, { status: 'idle', startedAt: T0 }).state, 'work');
});

test('an unknown or broken row is counted and never stops the lane', () => {
  const lane = new Lane();
  feed(lane, null, 7, { type: 'assistant', message: { content: 5 } }, { type: 'brand-new' }, { type: 'system', subtype: 'surprise' }, me(1, '그래도 보인다'));
  assert.deepEqual(kinds(lane), ['me']);
  assert.deepEqual(lane.unknown, { 'brand-new': 1, 'system:surprise': 1 });
  assert(lane.unread >= 1);
});

test('a growing record is read by what was added, across partial lines and replacement', (t) => {
  const file = path.join(temp(t), 'a.jsonl');
  const line = (n, pad = 0) => JSON.stringify({ n, pad: '가'.repeat(pad) }) + '\n';
  fs.writeFileSync(file, Array.from({ length: 50 }, (_, i) => line(i)).join(''));
  const tail = new Tail(file, { window: 200 });
  const first = tail.read();
  assert(first.rows.length > 2 && first.rows.length < 50);
  assert.equal(first.rows.at(-1).row.n, 49);
  // Paging back gives the rest exactly once.
  const older = before(file, first.start, 100000);
  assert.deepEqual([...older.rows, ...first.rows].map((r) => r.row.n), Array.from({ length: 50 }, (_, i) => i));
  assert.equal(older.start, 0);
  // Reading on from a known line meets the end without losing or repeating one.
  const mid = older.rows[20].off;
  const one = after(file, mid, 100);
  const two = after(file, one.end, 1e6);
  assert.deepEqual([...one.rows, ...two.rows].map((r) => r.row.n), Array.from({ length: 30 }, (_, i) => i + 20));
  assert.equal(two.end, two.size);

  const half = line(50, 5);
  fs.appendFileSync(file, half.slice(0, 10));
  assert.equal(tail.read().rows.length, 0);
  fs.appendFileSync(file, half.slice(10) + '{broken\n' + '{"type":"api-request","x":1}\n' + line(51));
  const more = tail.read();
  assert.deepEqual(more.rows.map((r) => r.row.n), [50, 51]);
  assert.equal(more.bad, 1);
  assert.equal(fs.readFileSync(file).subarray(more.rows[1].off).toString(), line(51));

  const { generation } = more;
  fs.writeFileSync(file, line(0));
  const fresh = tail.read();
  assert.equal(fresh.rows.length, 1);
  assert.notEqual(fresh.generation, generation);
});

test('running sessions come from their own files, never a key file, a dead or a reused pid', (t) => {
  const dir = temp(t);
  const row = (pid, more) => ({ pid, sessionId: randomUUID(), cwd: 'D:\\ws', kind: 'interactive', entrypoint: 'cli', name: '작업', status: 'busy', statusUpdatedAt: 5, startedAt: 1000000, ...more });
  const put = (name, value) => fs.writeFileSync(path.join(dir, name), typeof value === 'string' ? value : JSON.stringify(value));
  put('11.json', row(11));
  put('12.json', row(12, { kind: 'bg', status: 'waiting', waitingFor: 'permission prompt' }));
  put('13.json', row(13)); // no such process
  put('14.json', row(14, { startedAt: 1 })); // older than this boot
  put('15.json', row(15, { entrypoint: 'sdk-cli' }));
  put('16.json', '{half');
  put('17.json', row(99));
  put('11.abc.key', 'must never be read');
  const rows = live.read(dir, { alive: (pid) => pid !== 13, booted: 500000 });
  // One that is being written for the first time makes the whole list unknown.
  assert.equal(rows, null);
  fs.unlinkSync(path.join(dir, '16.json'));
  const read = () => live.read(dir, { alive: (pid) => pid !== 13, booted: 500000 });
  assert.deepEqual(read().map((r) => [r.pid, r.kind, r.status, r.waitingFor, r.watched]), [[11, 'terminal', 'busy', '', true], [12, 'background', 'waiting', 'permission prompt', true]]);
  // One seen before still stands while it is rewritten. It has not closed.
  put('12.json', '{"pid":12,');
  assert.deepEqual(read().map((r) => r.pid), [11, 12]);
  put('12.json', row(12, { kind: 'bg', unwatched: true }));
  assert.equal(read()[1].watched, false);
  assert.deepEqual(live.read(path.join(dir, 'none')), []);
  assert.equal(live.read(path.join(dir, '11.json')), null); // Unreadable is not empty.
});

test('the catalog names sessions by their own words and hides one-shot runs', (t) => {
  const dir = temp(t);
  const add = (rows) => {
    const sid = randomUUID();
    fs.mkdirSync(path.join(dir, 'D--ws'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'D--ws', sid + '.jsonl'), rows.map((r) => JSON.stringify(r) + '\n').join(''));
    return sid;
  };
  const at = { cwd: 'D:\\ws\\서버', entrypoint: 'cli' };
  const a = add([me(0, '첫 요청입니다', at), me(50, '<task-notification>x</task-notification>', { origin: { kind: 'task-notification' } }), me(60, '마지막 요청', { ...at, cwd: 'D:\\ws\\서버\\하위' }), { type: 'ai-title', aiTitle: '자동 제목' }, { type: 'custom-title', customTitle: '내 이름' }]);
  add([me(0, '한 번 실행', { entrypoint: 'sdk-cli', promptSource: 'sdk' })]);
  add([{ type: 'mode', mode: 'normal' }]);
  const catalog = new Catalog(dir);
  const list = catalog.list();
  assert.equal(list.length, 1);
  const { sid, name, title, first, last, start, cwd } = list[0];
  assert.deepEqual([sid, name, title, first, last, start, cwd], [a, '내 이름', '자동 제목', '첫 요청입니다', '마지막 요청', 'D:\\ws\\서버', 'D:\\ws\\서버\\하위']);
  assert(catalog.file(a).endsWith(a + '.jsonl'));
  assert.equal(catalog.file('../../secret'), null);
});

test('a person who types through the SDK is the person, a headless run still only starts', (t) => {
  // Cloud sessions write what a person typed with promptSource "sdk" beside
  // origin "human" (seen on 2.1.337 to 2.1.357). `claude -p` has no origin.
  const typed = (s, text, more) => me(s, text, { promptSource: 'sdk', turnOrigin: 'human', entrypoint: 'remote', cwd: 'D:\\ws\\서버', ...more });
  const headless = (s, text, more) => me(s, text, { promptSource: 'sdk', turnOrigin: 'sdk', origin: undefined, entrypoint: 'remote', cwd: 'D:\\ws\\서버', ...more });
  assert.deepEqual(speech(typed(0, '로그인 오류를 고쳐줘')), { who: 'me', via: 'typed', text: '로그인 오류를 고쳐줘', parts: [{ text: '로그인 오류를 고쳐줘' }] });
  assert.deepEqual(speech(headless(0, '시험을 돌려')), { who: 'start', text: '시험을 돌려' });
  assert.deepEqual(speech(me(0, '옛 헤드리스 시작', { promptSource: 'sdk', origin: undefined })), { who: 'start', text: '옛 헤드리스 시작' });

  const dir = temp(t);
  const add = (rows) => {
    const sid = randomUUID();
    const file = path.join(dir, 'D--ws', sid + '.jsonl');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, rows.map((r) => JSON.stringify(r) + '\n').join(''));
    return { sid, file };
  };
  // No name of its own: only the person's words can list it.
  const cloud = add([typed(0, '첫 요청입니다'), done(5, 'm1', '고쳤습니다'), typed(60, '<pasted_content id="1">\n붙인 로그\n</pasted_content id="1">\n이것도 봐줘'), done(70, 'm2', '봤습니다')]);
  add([headless(0, '한 번 실행'), done(5, 'm3', '끝')]);
  assert.deepEqual(new Catalog(dir).list().map((s) => [s.sid, s.first, s.last]), [[cloud.sid, '첫 요청입니다', '이것도 봐줘']]);

  const outline = new Outline(cloud.file);
  while (!outline.advance(1000));
  assert.deepEqual(outline.items.filter((i) => i.kind === 'me').map((i) => [i.text, i.via]), [['첫 요청입니다', 'typed'], ['[붙인 글] 붙인 로그 이것도 봐줘', 'typed']]);

  const lane = new Lane();
  feed(lane, typed(0, '첫 요청입니다'), headless(10, '시험을 돌려'));
  assert.deepEqual(lane.items.filter((i) => i.kind === 'me').map((i) => i.via), ['typed', 'start']);
});

test('only a file on this PC is looked for, never one on another host', () => {
  const { onThisPc } = require('../src/sessions/paths.cjs');
  for (const file of ['D:\\ws\\a.cpp', 'D:/ws/a.cpp', 'c:\\x']) assert.equal(onThisPc(file), true, file);
  for (const file of ['\\\\host\\share\\a', '//host/share/a', '\\/host/share/a', '/\\host\\share\\a', '\\\\?\\UNC\\host\\a', 'a.cpp', '..\\a', '', null, 7]) assert.equal(onThisPc(file), false, String(file));
});

test('the outline keeps what came of each request, for the reader alone', async (t) => {
  const dir = temp(t);
  const file = path.join(dir, 'a.jsonl');
  const key = 'sk-ant-' + 'Qw3rTy7Zx9'.repeat(9);
  const long = '## 고쳤습니다\n\n' + '원인은 타임아웃이었습니다. '.repeat(80) + '배포할까요?';
  const rows = [
    me(0, '언제나 병합까지 해줘 ' + '가나다 '.repeat(400) + key + ' 여기까지'),
    done(5, 'm1', '찾아봅니다'),
    done(9, 'm2', long),
    done(12, 'm3', '확인했습니다.'),
    me(60, '배포해줘'),
    done(70, 'm4', '했습니다'),
  ];
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r) + '\n').join(''));
  const outline = new Outline(file);
  while (!outline.advance(1000));
  const [first, second] = outline.steps().filter((i) => i.kind === 'me');
  // The last words can be a short answer to a notice, so the report stays with them.
  assert.equal(first.end.text, '확인했습니다.');
  assert.match(first.report.text, /^고쳤습니다 원인은 .* … .*배포할까요\?$/);
  assert.equal(second.end.text, '했습니다');
  assert.equal(second.report, undefined);
  // A long request keeps its end. A key in it is hidden before the cut, so no piece of it is left.
  assert.match(first.full, /^언제나 병합까지 해줘 .* … .*여기까지$/);
  assert(first.full.length <= 1200 && !first.full.includes('Qw3rTy7Zx9'));
});

test('the outline gives a result to the request it answers', (t) => {
  const file = path.join(temp(t), 'a.jsonl');
  const own = (s, text, more) => ai(s, 'x' + s, { type: 'text', text }, { message: { model: '<synthetic>', content: [{ type: 'text', text }] }, ...more });
  const command = (s, name, args) => me(s, '<command-name>' + name + '</command-name><command-args>' + args + '</command-args>', { promptSource: undefined });
  const start = done(1, 'a0', '준비됐습니다');
  const taken = { ...command(400, '/deep-work', '앞으로 묻지 말고 배포까지 해'), parentUuid: start.uuid };
  const rows = [
    me(0, '시작'), { ...start, parentUuid: 'root' },
    me(10, '로그인 버그 고쳐줘'), done(20, 'm1', '고쳤습니다. 시험 12개 통과.'),
    command(25, '/model', 'opus'), done(27, 'm4', '덧붙이면, 문서도 고쳤습니다.'),
    // Two at once would hide one of them.
    command(35, '/not-listed', 'x'), me(36, '<local-command-stdout>열었습니다</local-command-stdout>', { promptSource: undefined }), done(37, 'm0', '로그인은 이제 됩니다.'),
    // None of these is an answer to it.
    { ...done(37.2, 'm2', '곁 작업의 말'), isSidechain: true }, own(37.4, 'No response requested.'),
    command(38, '/compact', '발행하지 말라는 것은 꼭 남겨'),
    command(40, '/review-notes', ''), done(41, 'm9', '봤습니다'), { ...done(42, 'e1', 'API Error: 529'), isApiErrorMessage: true }, ai(43, 'm3', { type: 'text', text: 5 }),
    // Words given to a command are the person's words, and it is answered.
    // Looking at the cost before the first word of the answer changes nothing.
    command(50, '/deep-work', '결제 저장소 정리. 발행은 절대 하지 마'), command(52, '/cost', ''), me(53, '<local-command-stdout>$1.20</local-command-stdout>', { promptSource: undefined }),
    command(54, '/goal', ''), me(55, '<local-command-stdout>없음</local-command-stdout>', { promptSource: undefined }), done(60, 'm5', '정리했습니다.'),
    { type: 'user', timestamp: iso(70), toolUseResult: { answers: { '어디로?': '가' }, annotations: { '어디로?': { notes: '운영 서버는 건드리지 마' } } }, message: { content: [{ type: 'tool_result', tool_use_id: 'q', content: 'x' }] } },
    done(80, 'm6', '가로 갑니다.'),
    { type: 'user', timestamp: iso(90), toolUseResult: 'User rejected tool use', message: { content: [{ type: 'tool_result', tool_use_id: 'b', is_error: true, content: "The user doesn't want to proceed with this tool use. The tool use was rejected. To tell you how to proceed, the user said:\n발행은 내가 직접 한다" }] } },
    { type: 'user', isCompactSummary: true, timestamp: iso(300), message: { content: '1. Primary Request and Intent:\n' + '가나 '.repeat(30000) } },
    // Taken back: the person went to an earlier place and wrote something else.
    taken, { ...done(410, 'm7', '배포했습니다'), parentUuid: taken.uuid },
    me(411, '언제나 이렇게 해'), done(412, 'n1', '배포까지 했습니다'),
    { type: 'attachment', timestamp: iso(413), attachment: { type: 'queued_command', prompt: '끼워 넣은 말', humanTurn: true } },
    { type: 'user', timestamp: iso(414), toolUseResult: 'User rejected tool use', message: { content: [{ type: 'tool_result', tool_use_id: 'c', is_error: true, content: "The user doesn't want to proceed with this tool use. the user said: 운영에 해" }] } },
    { ...me(420, '시험만 해'), parentUuid: start.uuid }, done(430, 'm8', '시험했습니다'),
  ];
  const read = (list) => {
    fs.writeFileSync(file, list.map((r) => JSON.stringify(r) + '\n').join(''));
    const outline = new Outline(file);
    while (!outline.advance(1000));
    return outline;
  };
  const early = read(rows.slice(0, -8));
  const told = (outline) => outline.steps().filter((i) => ['me', 'ask'].includes(i.kind) && !i.local).map((i) => [i.full, i.end?.text]);
  assert.deepEqual(told(early), [
    ['시작', '준비됐습니다'],
    ['로그인 버그 고쳐줘', '로그인은 이제 됩니다.'],
    ['/not-listed x', undefined],
    ['/compact 발행하지 말라는 것은 꼭 남겨', undefined],
    ['/review-notes', '봤습니다'],
    ['/deep-work 결제 저장소 정리. 발행은 절대 하지 마', '정리했습니다.'],
    ['어디로? -> 가 (덧붙인 말: 운영 서버는 건드리지 마)', '가로 갑니다.'],
    ['발행은 내가 직접 한다', undefined],
  ]);
  // The list on screen stays as it was, and a summary is cut between two words.
  assert(!early.items.some((i) => i.text.includes('내가 직접')));
  assert(early.summary.text.length <= 60000 && early.summary.text.endsWith('가나 '));
  assert.deepEqual(told(read(rows)), [...told(early), ['끼워 넣은 말', undefined], ['시험만 해', '시험했습니다']]);
});

test('what is kept for a reader does not go to the window', (t) => {
  const { Service } = require('../src/sessions/service.cjs');
  const dir = temp(t);
  const sid = randomUUID();
  fs.mkdirSync(path.join(dir, 'D--ws'));
  fs.writeFileSync(path.join(dir, 'D--ws', sid + '.jsonl'), [me(0, '고쳐줘'), done(5, 'm1', '## 결과\n\n- 가\n- 나\n- 다\n' + '고쳤습니다. '.repeat(60)), { type: 'user', isCompactSummary: true, timestamp: iso(8), message: { content: '앞에서 정한 것' } }, me(10, '고마워')].map((r) => JSON.stringify(r) + '\n').join(''));
  const heard = [];
  const service = new Service((m) => heard.push(m), { projects: dir, running: '' }, () => []);
  service.watch([sid], sid);
  for (let i = 0; i < 5; i++) service.tick();
  const sent = heard.filter((m) => m.type === 'outline').flatMap((m) => m.items);
  assert.equal(sent.filter((i) => i.kind === 'me').length, 2);
  for (const item of sent) for (const key of ['full', 'end', 'report', 'local', 'dropped']) assert(!(key in item), key);
  const { text } = service.dossier(sid, {});
  assert.match(text, /사람: 고쳐줘\n    @\d+ 그 결과: 결과 - 가/);
  assert.match(text, /# 압축 요약[^\n]*\n@\d+ 앞에서 정한 것/);
});

test('a long answer of an agent is cut between two words', () => {
  const long = '가나 '.repeat(6660) + 'postgres://svc:Hq8Zk2Lm9Xw4Pv7@db 끝';
  const ways = [
    ['task-notification', '<task-notification>\n<task-id>a1</task-id>\n<status>completed</status>\n<summary>끝</summary>\n<result>' + long + '</result>\n</task-notification>'],
    ['peer', '<agent-message from="a1">\n' + long + '\n</agent-message>'],
  ];
  for (const [kind, content] of ways) {
    const lane = new Lane();
    feed(lane, me(0, '맡겨줘'), ai(1, 'm1', use('t1', 'Agent', { description: '찾기', prompt: 'p', run_in_background: true })), back(2, 't1', 'Async agent launched successfully.\nagentId: a1', { toolUseResult: { isAsync: true, status: 'async_launched', agentId: 'a1' } }));
    feed(lane, { type: 'user', timestamp: iso(9), origin: { kind }, message: { content } });
    const { answer } = lane.items.find((i) => i.answer);
    assert(answer.length <= 20000 && answer.endsWith('가나 '), kind + answer.slice(-20));
  }
});
