'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { turn, pastes } = require('../src/desk/pages.cjs');
const { stands } = require('../src/desk/stands.cjs');
const { read, tells, exact } = require('../src/desk/ui/prompt.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const RULE = '─'.repeat(110);
const OWN = 'Type something else';
const Q = (question, labels, many = false, header = question.slice(0, 5)) => ({ question, header, many, labels });

// A question as Claude Code 2.1.355 shows and answers it: the number of a line
// chooses it wherever the cursor is, except on the line for own words, where it
// is a letter. A key waits `unread` for some ms, is worked on for `work` ms and
// drawn `lag` ms later. Only the first of these can be seen from outside.
function dialog(questions, { unread = 0, work = 0, lag = 0, width = 0, rows = 40 } = {}) {
  const d = { page: 0, on: 0, sets: questions.map((q) => q.labels.map(() => false)), own: questions.map(() => ''), ownSet: questions.map(() => false), given: questions.map(() => null), answers: null, status: 'waiting', since: 7, log: [], width };
  const review = questions.length > 1;
  const seen = (t) => Array.from(new Intl.Segmenter('ko').segment(t), ({ segment: s }) => (/[\ud800-\udbff]/.test(s) ? '\ufffd' : s)).join('');
  const chosen = (i) => (questions[i].many ? [...questions[i].labels.filter((_, k) => d.sets[i][k]), ...(d.ownSet[i] && d.own[i] ? [d.own[i]] : [])].join(', ') : d.given[i]);
  const end = () => ((d.answers = questions.map((_, i) => chosen(i))), (d.status = 'busy'));
  // A window of `rows` lines with the prompt at its foot.
  const fit = (L) => [...Array(Math.max(0, rows - L.length)).fill('  앞의 대화'), ...L];
  const draw = () => fit(body());
  const body = () => {
    if (d.other) return [RULE, ...d.other];
    if (d.status !== 'waiting') return ['대화', RULE, '❯ ' + (d.line || ''), RULE];
    const done = (i) => (questions[i].many ? chosen(i) !== '' : d.given[i] !== null);
    const head = review ? '  Ask  ' + questions.map((q, i) => q.header + (done(i) ? ' ✔' : '')).join('   ') + '   Submit' : '  Ask · ' + questions[0].header;
    const q = questions[d.page];
    const row = (i, text) => (d.on === i ? '  ❯ ' : '    ') + (i + 1) + '. ' + text;
    if (!q) return ['대화', RULE, head, '', ...questions.map((x, i) => '  ' + x.header + ':  ' + seen(chosen(i) || '')), '', row(0, 'Submit answers'), row(1, 'Cancel')];
    const box = (on) => (q.many ? (on ? '[✔] ' : '[ ] ') : '');
    const words = d.width ? q.question.match(new RegExp('.{1,' + d.width + '}(?: |$)', 'g')) : [q.question];
    return ['대화', RULE, head, '', ...words.map((w) => '  ' + seen(w)), ...q.labels.flatMap((l, i) => [row(i, box(d.sets[d.page][i]) + seen(l)), '       ' + seen(l) + ' 설명']), row(q.labels.length, box(d.ownSet[d.page]) + (seen(d.own[d.page]) || OWN)), ...(q.many ? [(d.on === q.labels.length + 1 ? '  ❯ ' : '    ') + '   ' + (review ? 'Next' : 'Submit')] : []), '', '  esc to cancel'];
  };
  const apply = (key) => {
    if (d.status !== 'waiting') return void (d.line = (d.line || '') + key);
    if (d.other) return void (d.hit = (d.hit || '') + key);
    const q = questions[d.page];
    // Below the options of several picks stands one more line.
    const size = q ? q.labels.length + 1 : 2;
    const lines = size + (q?.many ? 1 : 0);
    if (q?.many && d.on === size && !/^\x1b\[[AB]$/.test(key)) return key === '\r' ? (review ? go(d.page + 1) : end()) : undefined;
    const go = (n) => ((d.page = Math.max(0, Math.min(questions.length, n))), (d.on = 0));
    const next = () => (review ? go(d.page + 1) : end());
    const choose = (text) => ((d.given[d.page] = text), next());
    // Pasted text is never a choice. From any line it lands on the one for own words.
    const pasted = /^\x1b\[200~([\s\S]*)\x1b\[201~$/.exec(key);
    if (pasted) {
      if (!q) return;
      const there = d.on === size - 1;
      d.on = size - 1;
      d.own[d.page] = there ? d.own[d.page] + pasted[1] : pasted[1] + d.own[d.page];
      if (q.many) d.ownSet[d.page] = true;
      return;
    }
    if (key === '\x1b[A' || key === '\x1b[B') return void (d.on = (d.on + (key === '\x1b[A' ? lines - 1 : 1)) % lines);
    if (!q) return key === '1' || (key === '\r' && d.on === 0) ? end() : key === '\x1b[D' ? go(d.page - 1) : undefined;
    const own = d.on === size - 1;
    if (own && key === '\r') return q.many ? void (d.ownSet[d.page] = !d.ownSet[d.page]) : d.own[d.page] && choose(d.own[d.page]);
    if (own && !key.startsWith('\x1b')) return void ((d.own[d.page] += key), q.many && (d.ownSet[d.page] = true));
    if (key === '\x1b[C') return own ? undefined : review ? go(d.page + 1) : q.many ? void (d.on = size) : undefined;
    if (key === '\x1b[D') return go(d.page - 1);
    const k = key === '\r' ? d.on : Number(key) - 1;
    if (!(k >= 0 && k < size)) return;
    if (!q.many) return k === size - 1 ? void (d.on = k) : choose(q.labels[k]);
    if (k === size - 1) d.ownSet[d.page] = !d.ownSet[d.page];
    else d.sets[d.page][k] = !d.sets[d.page][k];
  };
  let shown = draw();
  // entry: [who, key, pressed, drawn]. Between the two nobody can see it.
  const paint = (entry) => {
    const f = draw();
    const set = () => {
      shown = f;
      if (entry) entry[3] = performance.now();
      if (entry?.[0] === 'person') d.knew = false;
    };
    lag ? setTimeout(set, lag) : set();
  };
  const queue = [];
  let busy = false;
  const run = async () => {
    if (busy) return;
    busy = true;
    while (queue.length) {
      if (unread) await sleep(unread);
      const [key, entry] = queue.shift();
      if (work) await sleep(work);
      apply(key);
      paint(entry);
    }
    busy = false;
  };
  const push = (who, data, keys) => {
    const entry = [who, data, performance.now(), Infinity];
    d.log.push(entry);
    keys.forEach((k, i) => queue.push([k, i === keys.length - 1 ? entry : null]));
    void run();
  };
  d.person = (key) => push('person', key, [key]);
  d.paint = paint;
  d.lines = () => shown;
  // Told that a key waits, with nothing of the desk's own on its way: from then
  // on it knows of a key of the person's until that is drawn.
  const held = () => {
    if (queue.length && !d.log.some(([who, , , drawn]) => who === 'desk' && drawn === Infinity)) d.knew = d.told = true;
    return queue.length > 0;
  };
  d.port = {
    view: async () => (await sleep(0), d.before?.('view'), { lines: shown, held: held() }),
    look: async () => ({ status: d.status, statusAt: d.since }),
    press: async (data, box) => {
      d.before?.('press', data);
      // As in the helper: a key that waits unread, or another box, and nothing goes in.
      if (held()) return 'held';
      if (!stands({ raw: true, x: 0, y: 0, lines: shown }, { prompt: exact(box) })) return false;
      if (d.knew) d.blind = data;
      push('desk', data, /^\x1b\[/.test(data) ? [data] : Array.from(data));
      if (d.after) d.after(data);
      return true;
    },
  };
  d.card = () => tells(read(shown));
  d.answer = (ask, choice, more) => turn(ask, choice, d.port, { patience: 400, step: 4, calm: 15, settle: work + lag + 25, since: 7, ...more });
  d.keys = () => d.log.filter(([who]) => who === 'desk').map(([, k]) => k);
  return d;
}
const pick = (...picked) => ({ picked });
const ok = { done: true, spent: true };

test('one key is one choice, page by page, and sending the whole is a step of its own', async () => {
  for (const [work, lag] of [[0, 0], [10, 30], [60, 20]]) {
    const d = dialog([Q('언제 할까요?', ['지금', '나중']), Q('어디에 적용할까요?', ['서버', '클라', '문서'], true), Q('이름은 무엇으로 할까요?', ['기본', '새로'])], { work, lag });
    const settle = () => sleep(work * 3 + lag + 20);
    assert.deepEqual(await d.answer(d.card(), pick('나중')), ok);
    assert.deepEqual(d.keys(), ['2']);
    await settle();
    assert.deepEqual(await d.answer(d.card(), pick('문서', '서버')), ok);
    assert.deepEqual(d.keys().slice(1), ['1', '3', '\x1b[C']);
    await settle();
    assert.deepEqual(await d.answer(d.card(), { own: '3번처럼 초록 😀 에 가까운 청록' }, { patience: 3000 }), ok);
    await settle();
    // Nothing is given before the person has sent the whole.
    assert.equal(d.answers, null);
    assert.equal(d.card().review.length, 3);
    assert.deepEqual(await d.answer(d.card(), {}), ok);
    assert.deepEqual(d.answers, ['나중', '서버, 문서', '3번처럼 초록 😀 에 가까운 청록']);
  }
  const one = dialog([Q('지울까요?', ['예', '아니오'])]);
  assert.deepEqual(await one.answer(one.card(), pick('아니오')), ok);
  assert.deepEqual([one.answers, one.keys()], [['아니오'], ['2']]);
  // Several picks of one question: a line below them gives the answer.
  const only = dialog([Q('어디에 적용할까요?', ['서버', '클라', '문서'], true)], { work: 5, lag: 20 });
  assert.deepEqual(await only.answer(only.card(), pick('문서', '클라')), ok);
  assert.deepEqual([only.answers, only.keys()], [['클라, 문서'], ['2', '3', '\x1b[C', '\r']]);
});

test('a number is never written as a letter, and own words never choose a line', async () => {
  const d = dialog([Q('언제 할까요?', ['지금', '나중'])]);
  d.person('\x1b[A'); // Around the top onto the line for own words.
  await sleep(5);
  assert.match(d.lines().join('\n'), /❯ 3\. Type something/);
  assert.deepEqual(await d.answer(d.card(), pick('나중')), ok);
  assert.deepEqual([d.keys(), d.answers], [['\x1b[A', '2'], ['나중']]);
  const own = dialog([Q('언제 할까요?', ['지금', '나중'])], { work: 2 });
  assert.deepEqual(await own.answer(own.card(), { own: '1' }), ok);
  assert.deepEqual(own.answers, ['1']);
  // Long words go in by pieces, each one seen before the next.
  const long = '아주 길게 직접 쓴 답입니다. '.repeat(15).trim();
  for (const lag of [0, 25, 60]) {
    const l = dialog([Q('언제 할까요?', ['지금', '나중'])], { lag });
    assert.deepEqual(await l.answer(l.card(), { own: long }, { patience: 1500 }), ok);
    assert.deepEqual(l.answers, [long]);
  }
});

test('what the person does there at the same time never turns into another answer', async () => {
  // Any key of theirs at any moment while the card is being answered.
  const cases = [
    [[Q('Dev 에 배포할까요?', ['예', '아니오', '나중']), Q('Live 에 배포할까요?', ['예', '아니오', '나중'])], pick('나중')],
    [[Q('어디에 적용할까요?', ['Dev', 'Live', '문서'], true), Q('Live 에 배포할까요?', ['예', '아니오'])], pick('Dev', '문서')],
    [[Q('어디에 적용할까요?', ['Dev', 'Live'], true)], pick('Dev')],
    [[Q('이름은 무엇으로?', ['예', '아니오']), Q('Live 에 배포할까요?', ['예', '아니오'])], { own: '1안과 2안을 합쳐 1번으로' }],
    [[Q('지울까요?', ['예', '아니오', '나중'])], pick('나중')],
  ];
  const runs = [];
  for (const [questions, choice] of cases)
    for (const key of ['\x1b[B', '\x1b[A', '\r', '\x1b[C', '1', '2'])
      for (const [unread, work, lag] of [[0, 0, 0], [0, 20, 10], [30, 10, 60], [60, 0, 90]])
        for (let at = -40; at < 120; at += 8)
          runs.push(async () => {
            const d = dialog(questions, { unread, work, lag });
            const ask = d.card();
            // Also right before the card is pressed.
            setTimeout(() => d.person(key), Math.max(0, at));
            if (at < 0) await sleep(-at);
            const r = await d.answer(ask, choice);
            await sleep((unread + work) * 6 + lag + 30);
            const name = JSON.stringify([questions[0].header, key, unread, work, lag, at, r, d.log.map(([w, k]) => w[0] + k), d.given, d.sets, d.own, d.answers]);
            // Never a key while one of theirs is known to be on its way.
            assert.equal(d.blind, undefined, name);
            const mine = d.log.filter(([w]) => w === 'desk');
            const theirs = d.log.find(([w]) => w === 'person');
            if (!mine.length) return assert.deepEqual([r.done, r.spent], [false, false], name);
            // A key that was pressed while the other's was not on screen yet is
            // the gap that is known, whoever was first.
            const blind = (a, b) => b[2] >= a[2] - 1 && b[2] <= a[3] + 2;
            if (theirs && mine.some((m) => blind(theirs, m) || blind(m, theirs))) return;
            const [q] = questions;
            const alone = questions.length === 1;
            // Said to be given: then it is, and it is what the card showed.
            if (r.done && q.many) assert.deepEqual(d.sets[0], q.labels.map((l) => choice.picked.includes(l)), name);
            if (r.done && !q.many) assert.equal(alone ? d.answers?.[0] : d.given[0], choice.own || choice.picked[0], name);
            if (r.done && alone) assert(d.answers, name);
            // Several questions are only ever sent by the person.
            if (!alone) assert.equal(d.answers, null, name);
            // No letter of an answer ever chose a line of the next question.
            if (!alone && !theirs) assert.equal(d.given[1], null, name);
          });
  // Not all at once: timers that slip would make another test of it.
  for (let i = 0; i < runs.length; i += 90) await Promise.all(runs.slice(i, i + 90).map((run) => run()));
});

test('a key of the person that is not read yet is waited for, and then the page is read anew', async () => {
  const set = () => [Q('Dev 에 배포할까요?', ['예', '아니오']), Q('Live 에 배포할까요?', ['예', '아니오'])];
  // Their Enter takes the first line and goes on. The card was for 「아니오」.
  const d = dialog(set(), { unread: 90, lag: 60 });
  const ask = d.card();
  d.person('\r');
  const r = await d.answer(ask, pick('아니오'));
  assert.deepEqual([r.done, r.spent, d.keys(), d.given], [false, false, [], ['예', null]]);
  // A key that changes nothing of the page: the answer goes in afterwards.
  const moved = dialog(set(), { unread: 90, lag: 60 });
  const card = moved.card();
  moved.person('\x1b[B');
  assert.deepEqual(await moved.answer(card, pick('아니오')), ok);
  assert.deepEqual(moved.given, ['아니오', null]);
  // It waited there when the card was pressed, and was read a moment later. The
  // window still shows the old page, and nobody but the first look could tell.
  const runs = [];
  let told = 0;
  for (const [unread, lag] of [[30, 150], [100, 150], [150, 280]])
    for (let before = 0; before < unread; before += 14)
      runs.push(async () => {
        const t = dialog(set(), { unread, lag });
        const old = t.card();
        t.person('\r');
        await sleep(before);
        const r = await t.answer(old, pick('아니오'), { calm: 120 });
        // Read before the first look: that is the gap nobody can see.
        if (!t.told) return;
        told++;
        assert.deepEqual([r.done, t.keys(), t.given, t.blind], [false, [], ['예', null], undefined], unread + ' ' + before);
      });
  await Promise.all(runs.map((run) => run()));
  assert(told > 12, 'told ' + told);
});

test('given is only what the session shows as given', async () => {
  const set = () => [Q('Dev 에 배포할까요?', ['예', '아니오']), Q('Live 에 배포할까요?', ['예', '아니오'])];
  // The key is lost, and the person goes on to the next page themselves.
  const d = dialog(set());
  d.port.press = async () => (setTimeout(() => d.person('\x1b[C'), 5), true);
  const r = await d.answer(d.card(), pick('예'), { patience: 150 });
  assert.deepEqual([r.done, r.spent, d.given], [false, true, [null, null]]);
  assert.match(r.reason, /확인하지 못했습니다/);
  // On the page that sends them all, only the session going on counts.
  const end = dialog(set());
  for (const k of ['1', '1']) end.person(k);
  await sleep(5);
  const last = end.card();
  assert.equal(last.review.length, 2);
  end.port.press = async () => (setTimeout(() => end.person('\x1b[D'), 5), true);
  const e = await end.answer(last, {}, { patience: 150 });
  assert.deepEqual([e.done, e.spent, end.answers], [false, true, null]);
});

test('a session that cannot be found for a moment has not gone on', async () => {
  const d = dialog([Q('지울까요?', ['예', '아니오'])]);
  const { look } = d.port;
  let n = 0;
  d.port.look = async () => (n++ ? null : look());
  d.port.press = async () => true; // Swallowed: nothing was answered.
  const r = await d.answer(d.card(), pick('예'), { patience: 100 });
  assert.deepEqual([r.done, r.spent, d.answers], [false, true, null]);
  // Hidden only for a while, and answered: that is seen.
  const late = dialog([Q('지울까요?', ['예', '아니오'])], { work: 30 });
  const real = late.port.look;
  let k = 0;
  late.port.look = async () => (k++ > 0 && k < 5 ? null : real());
  assert.deepEqual(await late.answer(late.card(), pick('예')), ok);
});

test('an answer can be changed from the last page, as its card says', async () => {
  const d = dialog([Q('Dev 에 배포할까요?', ['예', '아니오']), Q('Live 에 배포할까요?', ['예', '아니오'])]);
  for (const k of ['1', '1', '\x1b[D', '\x1b[D']) d.person(k);
  await sleep(5);
  const back = d.card();
  assert.deepEqual([back.questions[0].question, back.steps.done], ['Dev 에 배포할까요?', 2]);
  assert.deepEqual(await d.answer(back, pick('아니오')), ok);
  assert.deepEqual([d.given, d.answers], [['아니오', '예'], null]);
});

test('words of the person’s own never choose a line, wherever the cursor went', async () => {
  // Pasted text lands on the line for own words from anywhere.
  const paste = dialog([Q('Dev 에 배포할까요?', ['예', '아니오']), Q('Live 에 배포할까요?', ['예', '아니오'])]);
  paste.person('\x1b[200~12\x1b[201~');
  await sleep(5);
  assert.deepEqual([paste.given, paste.own[0], paste.on], [[null, null], '12', 2]);
  // The person leaves that line between two pieces of a long answer.
  const text = '1안과 2안을 합쳐 1번으로 하고 2번은 버립니다. '.repeat(3).trim();
  assert(pastes(text).length > 2);
  const d = dialog([Q('이름은 무엇으로?', ['예', '아니오']), Q('Live 에 배포할까요?', ['예', '아니오'])], { lag: 10 });
  let n = 0;
  const { press } = d.port;
  d.port.press = async (data, box) => {
    if (n++ === 1) {
      d.person('\x1b[A');
      await sleep(30);
    }
    return press(data, box);
  };
  const r = await d.answer(d.card(), { own: text });
  assert.deepEqual([r.done, r.spent, d.given, d.answers], [false, true, [null, null], null]);
  // Never through the middle of an emoji, and never long enough to become a mark.
  for (const sign of ['👍🏽', '👩‍💻', '🇰🇷']) for (let k = 30; k < 42; k++) assert(pastes('가'.repeat(k) + sign + '나').some((p) => p.includes(sign)));
  assert(pastes('가'.repeat(300)).every((p) => p.length <= 40));
});

test('a card is for one page: not for another, nor after it was used', async () => {
  // Answered there meanwhile. The same options stand on the next page.
  const d = dialog([Q('Dev 에 배포할까요?', ['예', '아니오']), Q('Live 에 배포할까요?', ['예', '아니오'])]);
  const ask = d.card();
  d.person('2');
  await sleep(5);
  const r = await d.answer(ask, pick('예'));
  assert.deepEqual([r.done, r.spent, d.given], [false, false, ['아니오', null]]);
  // Two that differ in an emoji alone are one outside: no card for either.
  const twin = dialog([Q('🟢 배포할까요?', ['예', '아니오'], false, '첫째'), Q('🔴 배포할까요?', ['예', '아니오'], false, '둘째')]);
  assert.equal(twin.card().page, undefined);
  assert.deepEqual([(await twin.answer(twin.card(), pick('예'))).done, twin.keys()], [false, []]);
  // An emoji in a choice is no reason to go without a card.
  const choice = dialog([Q('어디에 적용할까요?', ['서버', '클라 🎮']), Q('이름은?', ['가', '나'])]);
  assert.deepEqual(await choice.answer(choice.card(), pick('클라 \ufffd')), ok);
  assert.deepEqual(choice.given, ['클라 🎮', null]);
  // Alone it cannot be taken for another.
  const one = dialog([Q('🟢 배포할까요?', ['예', '아니오'])]);
  assert.deepEqual(await one.answer(one.card(), pick('아니오')), ok);
});

test('marks and words the card did not show stop it', async () => {
  const many = () => dialog([Q('어디에 적용할까요?', ['서버', '클라'], true)]);
  // Ticked there after the card was made.
  const ticked = many();
  const ask = ticked.card();
  ticked.person('2');
  await sleep(5);
  assert.deepEqual([(await ticked.answer(ask, pick('서버'))).done, ticked.keys()], [false, []]);
  assert.deepEqual(ticked.card().questions[0].options.map((o) => o.set), [false, true]);
  // Written there while it is being answered.
  const wrote = many();
  const card = wrote.card();
  wrote.before = (what, data) => {
    if (what !== 'press' || data !== '\x1b[C') return;
    wrote.before = null;
    for (const k of ['\x1b[A', '\x1b[A', 'x', '\x1b[A']) wrote.person(k);
  };
  const r = await wrote.answer(card, pick('서버'));
  assert.deepEqual([r.done, r.spent, wrote.answers], [false, true, null]);
  assert.equal(wrote.page, 0);
});

test('when nobody can say, it says so and is over', async () => {
  // The helper dies right behind the key.
  const d = dialog([Q('지울까요?', ['예', '아니오'])]);
  d.after = () => {
    throw Object.assign(new Error('닿지 못함'), { code: 'fault' });
  };
  const r = await d.answer(d.card(), pick('예'));
  assert.deepEqual([r.done, r.spent, d.answers], [false, true, ['예']]);
  assert.match(r.reason, /모릅니다/);
  // Before any key it is only not possible.
  const early = dialog([Q('지울까요?', ['예', '아니오'])]);
  early.port.press = async () => Promise.reject(Object.assign(new Error('방금 닫혔습니다.'), { code: 'gone' }));
  assert.deepEqual([(await early.answer(early.card(), pick('예'))).spent, early.answers], [false, null]);
  // A key that was swallowed, while the window became narrower, is no answer.
  const lost = dialog([Q('이 긴 물음을 어떻게 할까요 정말로?', ['예', '아니오'])]);
  lost.port.press = async () => ((lost.width = 9), lost.paint(), true);
  const l = await lost.answer(lost.card(), pick('예'), { patience: 120 });
  assert.deepEqual([l.done, l.spent, lost.answers], [false, true, null]);
  assert.match(l.reason, /확인하지 못했습니다/);
});

test('a window that does not show all of it gets no card', async () => {
  const lines = (...l) => tells(read([RULE, ...l]));
  const good = ['  Ask · 때', '', '  언제 할까요?', '  ❯ 1. 지금', '       바로 합니다', '    2. 나중', '    3. Type something else'];
  assert(lines(...good).page);
  const odd = {
    'words begun': good.with(6, '    3. 쓰던 답'),
    'a label cut': good.with(3, '  ❯ 1. 지금 바로 …'),
    'a description cut': good.with(4, '       바로 합니…'),
    'two alike': good.with(5, '    2. 지금'),
    'words behind an empty line': good.toSpliced(5, 0, '', '       더 있는 설명'),
    'a heading in two rows': good.toSpliced(1, 0, '  이어진 머리줄'),
    'a heading cut off': good.with(0, '  Ask  때   장소   이'),
    'marks on some lines': good.with(3, '  ❯ 1. [ ] 지금'),
    'a name that is only an emoji': good.with(3, '  ❯ 1. \ufffd'),
    'a list with numbers in the question': ['  Ask · 때', '', '  언제 할까요?', '    1. 먼저 이것', '    2. 다음 저것', '    1. 지금', '       바로 합니다', '    2. 나중', '  ❯ 3. Type something else'],
    'a window too low for the words': null,
  };
  delete odd['a window too low for the words'];
  for (const [name, l] of Object.entries(odd)) {
    const ask = lines(...l);
    assert.equal(ask.page, undefined, name);
    const d = dialog([Q('언제 할까요?', ['지금', '나중'])]);
    assert.deepEqual([(await d.answer(ask, pick('지금'))).done, d.keys()], [false, []], name);
  }
  assert.equal(tells(read(good.slice(2))), null);
  // Words that would scroll out of the window are not begun.
  const low = dialog([Q('언제 할까요?', ['지금', '나중'])], { rows: 14 });
  const tall = await low.answer(low.card(), { own: '가'.repeat(290) });
  assert.deepEqual([tall.done, tall.spent, low.keys()], [false, false, []]);
  assert.match(tall.reason, /다 보이지 않습니다/);
  // One row is there already, also when the question fills the window.
  const full = dialog([Q('언제 할까요?', ['지금', '나중'])], { rows: 11 });
  assert.deepEqual(await full.answer(full.card(), { own: '모레' }), ok);
  // Permissions and impossible answers never touch the prompt.
  const shapes = require('./fixtures/prompts.json');
  const d = dialog([Q('언제 할까요?', ['지금', '나중'])]);
  for (const [ask, choice] of [[tells(read(shapes['multi 140'])), pick('Yes')], [d.card(), pick()], [d.card(), pick('지금', '나중')], [d.card(), pick('없는 답')], [d.card(), undefined], [d.card(), { own: '\x1b\x03' }], [d.card(), { own: '가'.repeat(301) }]]) {
    const r = await d.answer(ask, choice);
    assert(!r.done && r.reason);
  }
  assert.deepEqual(d.keys(), []);
  // Another prompt opened since, or it was answered there.
  assert.equal((await d.answer(d.card(), pick('지금'), { since: 6 })).done, false);
  const ask = d.card();
  d.other = [' Bash command', ' 설명', '╌'.repeat(90), ' p4 submit', '╌'.repeat(90), ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No'];
  d.paint();
  assert.deepEqual([(await d.answer(ask, pick('지금'))).done, d.hit], [false, undefined]);
});
