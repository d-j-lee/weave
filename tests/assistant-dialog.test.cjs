'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { create } = require('../src/core/assistant-dialog.js');
const { project } = require('../src/core/assistant-facts.js');

const secret = 'PRIVATE 한글 원문';
const minute = 60000;
function setup(factory = create) {
  let time = 1700000000000;
  const facts = project({ goal: secret, provider: 'claude', phase: 'ready' });
  const { dispatch } = factory({ now: () => time });
  const view = () => dispatch('view', {}, facts);
  const act = (op, input, revision = view().revision, channel) =>
    dispatch(op, { revision, ...input }, facts, channel);
  return {
    facts,
    view,
    dispatch,
    say: (text, revision, channel) => act('say', { text }, revision, channel),
    prompt: () => act('export', {}).prompt,
    receive: (answer, revision) => act('import', { answer }, revision),
    advance: (n) => {
      time += n;
    },
  };
}

const codes = (prompt) => prompt.match(/WEAVE-[0-9A-F]{16}-[1-9]/g);
const bad = { status: 400 };
const changed = { status: 409 };

test('Korean read-only commands distinguish evidence, alternatives and questions', () => {
  const { view, facts, say } = setup();
  const start = view();
  for (const text of [
    '진행 상황 알려줘',
    '지금 내가 결정할 일 있어?',
    '위브야, 아까 그거 어떻게 됐어?',
  ]) {
    const r = say(text);
    assert.ok(r.spoken.includes(facts.headline));
    assert.equal(r.listen, true);
  }
  assert.ok(say('짧게').spoken.length < start.spoken.length);
  for (const text of ['왜', '근거', '왜 그렇게 판단했어?', '자세히 설명해 주세요.'])
    assert.ok(say(text).spoken.includes(facts.advice));
  assert.ok(say('선택지').spoken.includes(facts.choices[1].title));
  const comparison = say('선택지를 비교해줘').spoken;
  for (const option of facts.choices) assert.ok(comparison.includes(option.detail));
  for (const text of ['2번?', '두 번째 설명해줘', '이 번은 뭐야?', facts.choices[1].title + '?'])
    assert.ok(say(text).spoken.includes(facts.choices[1].detail));
  assert.ok(say('근거').spoken.includes(facts.evidence[0]));
  assert.deepEqual(view(), start);
});

test('briefing states remaining seconds at query time without changing revision on polling', () => {
  const { facts, view, say, advance } = setup();
  facts.deadline = 1700000000000 + 120000;
  const first = view();
  assert.match(first.spoken, /120초/);
  advance(60_300);
  assert.match(say('브리핑').spoken, /60초/);
  assert.equal(view().revision, first.revision);
});

test('a handback replaces the active turn on the PC and in an open conversation', () => {
  const { entry } = require('../src/core/worklist.js');
  const s = {
    provider: 'claude',
    active: true,
    phase: 'busy',
    flight: { armed: true, status: 'active', remaining: 3 },
    director: { armed: true, handback: 'edit', left: 3, until: Date.now() + minute },
  };
  const { facts, view, say } = setup();
  Object.assign(facts, project(s));
  const key = facts.key;
  const pending = say('첫 번째');
  assert.ok(pending.draft);
  s.director.handbackCue = secret;
  Object.assign(facts, project(s));
  assert.notEqual(facts.key, key);
  assert.equal(facts.phase, 'Claude · ' + entry('one', s).label);
  assert.match(facts.headline, /이번 턴 뒤 인계/);
  assert.match(facts.advice, /자동 후속 없음/);
  assert.match(facts.evidence.join(' '), /미사용 3회/);
  assert.doesNotMatch(JSON.stringify(facts), /PRIVATE|3회 남음/);
  assert.equal(view().draft, null);
  assert.throws(() => say('확정', pending.revision), changed);
  assert.match(say('브리핑').spoken, /이번 턴 뒤 인계/);
  s.phase = 'approval';
  const approval = project(s);
  assert.match(approval.headline, /권한/);
  assert.match(approval.evidence.join(' '), /자동 후속 없음/);
});

test('phone and PC can correct a shared choice but only mark it for review', () => {
  const { say, view, facts } = setup();
  const start = view();
  const first = say('첫 번째', start.revision, 'assist');
  assert.equal(first.draft.confirmed, false);
  assert.equal(first.listen, true);
  const next = say('아니, 두 번째로', first.revision, 'android');
  assert.equal(next.draft.id, facts.choices[1].id);
  assert.notEqual(next.revision, first.revision);
  assert.throws(() => say('확정', first.revision, 'desktop'), changed);
  for (const text of [
    '네',
    '응',
    '확정?',
    '다 고쳐',
    '확정하지 마',
    '첫 번째, 아니 세 번째',
    '취소할까?',
    '잠깐',
  ])
    assert.deepEqual(say(text).draft, next.draft);
  const staged = say('확정해 주세요.', next.revision, 'chatgpt');
  assert.equal(staged.draft.confirmed, true);
  assert.equal(staged.listen, false);
  assert.match(staged.spoken, /실행하거나 승인하지 않았어요/);
  assert.equal(say('확정').revision, staged.revision);
  assert.equal(say('세 번째로 바꿔 줘').draft.confirmed, false);
  assert.equal(say('초안 취소').draft, null);
  assert.equal(say('확정').draft, null);
  for (const c of facts.choices) assert.equal(say(c.title).draft.id, c.id);
  assert.equal(say('3번 말고 1번').draft.id, facts.choices[0].id);
  assert.equal(say('보류').draft, null);
});

test('spoken changes compare explicit briefings, ignoring background polling and private keys', () => {
  const { facts, view, say } = setup();
  say('브리핑');
  facts.key += '2';
  assert.match(say('아까 이후로 뭐가 바뀌었어?').spoken, /같아요/);
  facts.progress = { done: 2, total: 3 };
  view();
  assert.match(say('변경 사항 알려줘').spoken, /3건 중 2건/);
  facts.phase = '검증 대기';
  view();
  assert.match(say('뭐가 달라졌어?').spoken, /검증 대기/);
});

test('only public fields are returned and caller mutation cannot edit the canonical draft', () => {
  const { prompt, view, facts, say } = setup();
  facts.extra = facts.progress.file = facts.choices[0].reason = secret;
  assert.ok(facts.key.includes(secret));
  const reply = say('1번');
  assert.ok(!JSON.stringify(reply).includes(secret));
  reply.draft.confirmed = true;
  reply.choices[0].title = reply.draft.title = secret;
  reply.evidence.push(secret);
  assert.equal(view().draft.confirmed, false);
  assert.ok(!JSON.stringify(say(secret)).includes(secret));
  assert.ok(!prompt().includes(secret));
});

test('ChatGPT handoff uses numbered choices and accepts exactly one unformatted matching line', () => {
  const { view, prompt, facts, receive } = setup();
  const start = view();
  const message = prompt();
  const answers = codes(message);
  assert.equal(answers.length, facts.choices.length);
  assert.equal(prompt(), message);
  assert.deepEqual(view(), start);
  for (const answer of [
    null,
    2,
    '',
    answers[0] + '\n',
    answers[0] + '\n' + answers[1],
    ' ' + answers[0],
    answers[0] + ' 실행',
    answers[0].toLowerCase(),
    answers[0].slice(0, -1) + '9',
  ])
    assert.throws(() => receive(answer), bad);
  assert.throws(() => receive(codes(setup().prompt())[0]), changed);
  assert.equal(view().draft, null);
  const imported = receive(answers[1]);
  assert.equal(imported.draft.id, facts.choices[1].id);
  assert.equal(imported.draft.confirmed, false);
  assert.throws(() => receive(answers[0], start.revision), changed);
  assert.throws(() => receive(answers[0]), changed);
});

test('handoff does not survive evidence replacement, a canceled draft, expiry or a backward clock', () => {
  for (const invalidate of [
    (s) => s.advance(10 * minute),
    (s) => s.advance(-100),
    (s) => s.say('취소'),
    (s) => s.say('변화 알려줘'),
    (s) => {
      s.facts.key += ' changed';
    },
    (s) => s.facts.choices.reverse(),
  ]) {
    const state = setup();
    const answer = codes(state.prompt())[0];
    invalidate(state);
    assert.throws(() => state.receive(answer), changed);
    assert.equal(state.view().draft, null);
    assert.notEqual(codes(state.prompt())[0], answer);
  }
  const { facts, view, say } = setup();
  say('일 번');
  const ready = say('확정');
  facts.key += 'revision';
  assert.throws(() => say('이 번', ready.revision), changed);
  assert.equal(view().draft, null);
});

test('notices are opt-in, generic, coalesced and cancelable', () => {
  const { facts, view, say, advance } = setup();
  facts.phase = '검증';
  assert.equal(view().notice, null);
  assert.equal(say('변화 알려줘').watch, 'changes');
  facts.key += 'only private key';
  assert.equal(view().notice, null);
  facts.phase = '검증 실패';
  const first = view().notice;
  assert.ok(first.id);
  assert.doesNotMatch(first.text, /실패|검증/);
  facts.phase = '재확인 필요';
  advance(minute - 1);
  assert.deepEqual(view().notice, first);
  advance(1);
  assert.notEqual(view().notice.id, first.id);
  assert.equal(say('조용히').notice, null);
  facts.phase = '변화';
  advance(minute);
  assert.equal(view().notice, null);
  assert.equal(say('알림 끄기').watch, 'off');
});

test('thirty minute deferral resumes an existing subscription once without reviving a cancelled one', () => {
  const { view, say, advance } = setup();
  assert.equal(say('30분 뒤에 알려 줘').watch, 'off');
  say('변화 알려줘');
  assert.equal(say('삼십 분 후에 다시 알려 주세요').watch, 'quiet');
  advance(30 * minute - 1);
  assert.equal(view().notice, null);
  advance(1);
  const after = view();
  assert.equal(after.watch, 'changes');
  assert.match(after.notice.text, /다시 확인/);
  assert.deepEqual(view(), after);
  say('30분 뒤에 알려 줘');
  say('알림 꺼 줘');
  advance(31 * minute);
  assert.equal(view().notice, null);
  assert.equal(view().watch, 'off');
});

test('unknown operations and invalid payloads cannot stage any change', () => {
  const { dispatch, facts, say, view } = setup();
  const first = view();
  for (const text of [null, {}, '', '\n', '1'.repeat(301), '\uD800'])
    assert.throws(() => say(text), bad);
  assert.throws(() => dispatch('arm', {}, facts), bad);
  assert.throws(() => dispatch('view', { extra: true }, facts), bad);
  assert.throws(() => dispatch('view', {}, facts, 'other'), bad);
  assert.deepEqual(view(), first);
});

test('offline renderer uses the same protocol in a clean context without Node globals', () => {
  const context = { crypto: globalThis.crypto };
  vm.runInNewContext(
    fs.readFileSync(require.resolve('../src/core/assistant-dialog.js'), 'utf8'),
    context
  );
  const { say, prompt, receive } = setup(context.WeaveAssistant.create);
  assert.equal(receive(codes(prompt())[1]).draft.confirmed, false);
  assert.equal(say('확정').draft.confirmed, true);
});
