'use strict';
// What a reader needs to say where a session stands. The session can be days
// long and the reader sees only this, so nothing it depends on may be missing:
// every word of the person from the first on, what came of each, the last board,
// and what happened since in more detail. When there is too much, lines get
// shorter before any is left out, and what is left out is said.
// Every line carries a short number, so an answer can point back at its source.
const { line, ends, middle } = require('./tools.cjs');
const { veil } = require('./veil.cjs');

const two = (n) => String(n).padStart(2, '0');
const stamp = (at) => {
  const d = new Date(at);
  return at ? d.getMonth() + 1 + '/' + d.getDate() + ' ' + two(d.getHours()) + ':' + two(d.getMinutes()) : '';
};
class Pages {
  constructor() {
    this.refs = []; // number - 1 -> { off, at }
  }
  ref(off, at) {
    const had = this.refs.findIndex((r) => r.off === off);
    if (had >= 0) return '@' + (had + 1);
    this.refs.push({ off, at });
    return '@' + this.refs.length;
  }
}

const local = (s) => s.via === 'command' && s.local === true;
const own = (s) => (s.kind === 'me' && !local(s)) || s.kind === 'ask';
const mark = (s) => s.kind === 'stop' || s.kind === 'compact';
const size = (rows) => rows.reduce((n, r) => n + r.length + 1, 0);
// The person's words, all of them, each with what the session had reached when
// they went on. Their width is what gives way: [words, outcome]. The last few
// keep their outcome at any width.
const WIDTHS = [[600, 420], [420, 300], [300, 200], [200, 120], [140, 0], [80, 0]];
const near = 12;
// A session of hundreds of requests does not fit at any width. An answer that
// was chosen and words that set a rule are the last to go, however old: they are
// what the session still has to keep to.
const RULE = /언제나|항상|앞으로|나중에|절대|말고|말아|하지 ?마|금지|먼저|always|never|from now on|do not|don't|later|first/i;
const tier = (s) => (mark(s) ? 0 : s.kind === 'ask' ? 3 : RULE.test(s.full || s.said || s.text) ? 2 : 1);

// `full` is one clean line already. A step without it is made so here.
const clean = (s) => s.full ?? ends((s.about ? s.about + ' -> ' : '') + (s.said || s.text), 1200);
function words(s, w) {
  if (s.kind === 'stop') return '사람이 멈춤';
  if (s.kind === 'compact') return '(여기서 대화가 압축됨)';
  if (s.kind === 'report') return '세션의 중간 보고: ' + middle(clean(s), w);
  const how = s.kind === 'ask' ? '사람이 고른 답: ' : s.via === 'refused' ? '사람이 도구를 거절하며: ' : '사람: ';
  return how + middle(clean(s), w);
}
// seen(off): the reader gets that place in detail, so it is not told twice.
// The last words can be a short answer to a notice. The report before them says more.
function outcome(s, w, seen) {
  if (!w) return [];
  const { end, report } = s;
  const got = [];
  if (report && report.off !== end?.off && !seen(report.off)) got.push(['그 결과: ', report, w]);
  if (end && !seen(end.off)) got.push([got.length ? '끝말: ' : '그 결과: ', end, got.length ? 120 : w]);
  return got.map(([name, at, n]) => ({ off: at.off, at: at.at, text: name + middle(at.text, n) }));
}
const cost = ([a, b]) => a.length + 18 + b.reduce((n, x) => n + x.text.length + 12, 0);
const total = (rows) => rows.reduce((n, r) => n + cost(r), 0);
// Evenly, so that no stretch of the session goes missing as a whole.
const evenly = (list, n) => new Set(n >= list.length ? list : Array.from({ length: n }, (_, k) => list[Math.floor(((k + 0.5) * list.length) / n)]));

function course(steps, pages, { room, seen }) {
  let list = steps.filter((s) => own(s) || mark(s));
  const draw = (w) => list.map((s, k) => [words(s, w[0]), outcome(s, w[1] || (k >= list.length - near ? 200 : 0), seen)]);
  let rows;
  for (const w of WIDTHS) if (total((rows = draw(w))) <= room) break;
  let gone = [0, 0];
  for (let level = 0; level <= 3 && total(rows) > room; level++) {
    // The first and the last ones stay in any case.
    let pool = list.slice(near, -near).filter((s) => tier(s) === level);
    while (pool.length && total(rows) > room) {
      const out = evenly(pool, Math.ceil((total(rows) - room) / (total(rows) / list.length)));
      gone[level ? 0 : 1] += out.size;
      list = list.filter((s) => !out.has(s));
      pool = pool.filter((s) => !out.has(s));
      rows = draw(WIDTHS.at(-1));
    }
  }
  // What is left goes to the outcomes that found no place, then to the reports in
  // between, the newest first. One that closed a request is its outcome already.
  let left = room - total(rows);
  let blank = 0;
  const closing = new Set(steps.flatMap((s) => [s.end?.off, s.report?.off]));
  for (let k = list.length - 1; k >= 0; k--) {
    if (!rows[k][1].length) {
      const got = outcome(list[k], 140, seen);
      const more = cost(['', got]) - 18;
      if (got.length && left < more) blank++;
      else {
        rows[k][1] = got;
        left -= more;
      }
    }
  }
  let skipped = 0;
  const more = [];
  for (const s of steps.filter((x) => x.kind === 'report' && !closing.has(x.off) && !seen(x.off)).toReversed()) {
    const row = [words(s, 160), []];
    if (left < cost(row)) skipped++;
    else {
      left -= cost(row);
      more.push([s, row]);
    }
  }
  const lines = [...list.map((s, k) => [s, rows[k]]), ...more]
    .sort((a, b) => a[0].off - b[0].off)
    .flatMap(([s, [a, b]]) => [pages.ref(s.off, s.at) + ' ' + stamp(s.at) + ' ' + a, ...b.map((x) => '    ' + pages.ref(x.off, x.at) + ' ' + x.text)]);
  const cut = [
    gone[0] && '사람의 말과 답 ' + gone[0] + '개',
    gone[1] && '멈춤과 압축 표시 ' + gone[1] + '개',
    blank && '말에 붙을 결과 ' + blank + '개',
    skipped && '중간 보고 ' + skipped + '개',
  ].filter(Boolean);
  return cut.length ? ['(자리가 모자라 ' + cut.join(', ') + '는 줄임)', ...lines] : lines;
}

// Claude Code's own summary of what it compacted away, in numbered parts. The
// parts about what was asked, corrected and left open say more than the rest.
const PART = /\n(?=(?:#{1,4} \*{0,2}\d{1,2}[.)] [^\n]{2,80}|\*{0,2}\d{1,2}\. [^\n:]{3,60}:\*{0,2})[ \t]*(?:\n|$))/;
function digest(text, room) {
  const parts = ('\n' + text).split(PART).slice(1);
  const wanted = parts.filter((p) => /request|intent|pending|current work|next step|decision|error|fix|요청|의도|남은|결정|지금|오류/i.test(p.split('\n')[0]));
  if (parts.length < 3 || !wanted.length) return { rest: 0, text: ends(text, room) };
  // A short part leaves its room to the others.
  const texts = new Map();
  let left = room;
  for (const [k, p] of wanted.toSorted((a, b) => a.length - b.length).entries()) {
    texts.set(p, ends(p, Math.floor(left / (wanted.length - k))));
    left -= texts.get(p).length;
  }
  return { rest: parts.length - wanted.length, text: wanted.map((p) => texts.get(p)).join('\n') };
}

const offset = (item) => Number(String(item.id).split(':')[0]) || 0;
// What was shortened for the screen can end within a word, and that word can be a
// part of a secret. Without it little is lost. An address keeps its host.
const brief = (s, n) => line(veil(s ?? ''), n).replace(/\S{4,}…(?=\s|$)/g, (word) => (word.match(/^(?:https?:\/\/)?([a-z0-9-]+(?:\.[a-z0-9-]+)+)\//i)?.[1] ?? '') + '…');
function told(item, short) {
  switch (item.kind) {
    case 'me':
      return stamp(item.at) + ' 사람' + (item.via === 'inserted' ? '(작업 중에 끼워 넣음)' : '') + ': ' + ends(item.text, 1800);
    case 'say':
      return '세션: ' + ends(item.text, short ? 200 : item.report ? 2400 : 900);
    case 'update':
      return '세션이 하는 일: ' + brief(item.text, 300);
    case 'ask': {
      const all = (item.questions || []).map((q) => {
        const answer = q.own || (q.picked || []).join(', ');
        return ends(q.question, 400) + ' [' + q.options.map((o) => o.label + (o.about ? ' - ' + brief(o.about, 120) : '')).join(' / ') + ']' + (answer ? ' -> 사람의 답: ' + ends(answer, 500) + (q.note ? ' (덧붙인 말: ' + ends(q.note, 400) + ')' : '') : ' -> 아직 답이 없음');
      });
      return '세션이 물음: ' + all.join(' | ');
    }
    case 'agent':
    case 'advisor':
      return '곁 작업 ' + (item.title || item.kind) + ' ' + (item.state || '') + (item.answer ? ': ' + ends(item.answer, short ? 200 : 900) : '');
    case 'peer':
      return '다른 세션의 말: ' + ends(item.text, short ? 200 : 700);
    case 'mark':
      if (item.mark === 'end') return '턴 끝 ' + stamp(item.at);
      if (item.mark === 'stop') return '사람이 멈춤';
      if (item.mark === 'halt') return '멈춤: ' + brief(item.text || item.why, 200);
      if (item.mark === 'compact') return '(여기서 대화가 압축됨)';
      return '';
    case 'tool': {
      const state = { failed: '실패', denied: item.by === 'user' ? '사람이 거절' : '거부됨', run: '도는 중', lost: '결과 없음', stopped: '멈춤' }[item.state] || '';
      const change = item.lines ? ' +' + item.lines.add + ' -' + item.lines.del : '';
      return '도구 ' + item.name + ' ' + brief([item.target, item.detail].filter(Boolean).join(' · '), 160) + change + (state ? ' [' + state + ']' : '') + (item.result ? ' => ' + brief(item.result, 240) : '');
    }
    default:
      return '';
  }
}

// What just happened, in detail. When there is too much, reading and searching go
// first, then the tools that went well, then old words get short, and only then
// are old lines left out. The words of the person go last, and those that go are
// in the skeleton instead.
function events(items, room) {
  let list = items.filter((i) => !i.dropped).map((i) => ({ i, off: offset(i), text: told(i) })).filter((r) => r.text);
  const weigh = () => size(list.map((r) => r.text)) + list.length * 6;
  let used = weigh();
  const gone = {};
  const drop = (name, which) => {
    list = list.filter((r) => {
      if (used <= room || !which(r.i)) return true;
      used -= r.text.length + 7;
      gone[name] = (gone[name] || 0) + 1;
      return false;
    });
  };
  const fine = (i) => i.kind === 'tool' && i.state === 'ok';
  const said = (i) => i.kind === 'me' || i.kind === 'ask';
  if (used > room) {
    const quiet = (i) => i.kind === 'update' || (fine(i) && ['read', 'web', 'other'].includes(i.family));
    const before = list.length;
    list = list.filter((r) => !quiet(r.i));
    if (list.length < before) gone['읽기와 찾기'] = before - list.length;
    used = weigh();
  }
  drop('잘 끝난 도구', fine);
  for (const r of list) {
    if (used <= room) break;
    const text = ['say', 'agent', 'advisor', 'peer'].includes(r.i.kind) ? told(r.i, true) : r.text;
    used -= r.text.length - text.length;
    r.text = text;
  }
  drop('오래된 줄', (i) => !said(i));
  drop('오래된 줄', said);
  return { list, gone };
}

// Something happened. Summaries, names and other notes about the session are
// not work, and a board is not worth its cost for them.
const moves = (i) => (i.kind === 'mark' ? ['stop', 'halt', 'compact'].includes(i.mark) : ['me', 'say', 'ask', 'agent', 'advisor', 'peer', 'tool'].includes(i.kind));

// The last board in the same short form, whole: what it leaves out is forgotten
// for good. Its lines keep their places.
const STEP = { done: '끝남', now: '지금', next: '남음', wait: '기다림', block: '막힘' };
const BEST = { choose: '고를 것', caution: '주의', care: '챙길 것' };
const AIM = { align: '맞음', drift: '흔들림', off: '벗어남' };
const SURE = { measured: '실측', derived: '도출', guess: '추정', unknown: '미확인' };
function former(board, pages) {
  const at = (ref) => (ref ? ' ' + pages.ref(ref.off, ref.at) : '');
  return [
    '목적: ' + board.purpose,
    ...(board.kept || []).map((k) => '- [정해 둔 것] ' + k.t + at(k.ref)),
    ...board.flow.map((f) => '- [' + STEP[f.st] + '] ' + f.t + at(f.ref)),
    '지금: ' + board.now.t + at(board.now.ref),
    ...(board.aim?.t ? ['방향: ' + AIM[board.aim.k] + '. ' + board.aim.t] : []),
    ...board.best.map((b) => '- [' + BEST[b.k] + '] ' + b.t + ' (' + b.why + ')' + at(b.ref) + (b.says?.length > 1 ? ' 갈래: ' + b.says.map((x) => x.label || line(x.t, 40)).join(' / ') : '')),
    ...(board.sure || []).map((x) => '- [' + SURE[x.g] + '] ' + x.t + (x.close ? ' (확인하려면: ' + x.close + ')' : '') + at(x.ref)),
    ...board.unseen.map((u) => '- [못 본 것] ' + u),
  ];
}

// since: the offset the last board had read to. 0 means everything at hand.
// seen: the offset it had really read. A tool that was still running then is
// told again, because its end is news.
function dossier({ steps, items, summary = null, since = 0, seen: read = since, seenAt = 0, now, name = '', cwd = '', wish = '', board = null, at = Date.now(), room = 24000 }) {
  const pages = new Pages();
  const fresh = items.filter((i) => offset(i) >= since);
  const { list, gone } = events(fresh, room);
  // After a board, a step is told once: in detail below, or in the skeleton. The
  // first board has all of them in the skeleton.
  const detailed = new Set(since ? list.map((r) => r.off) : []);
  const seen = (off) => detailed.has(off);
  // An answer and a refusal stand where the question and the call began. The rows
  // that brought them share only the time. A refusal that was cut there is told whole here.
  const whole = (i) => i.kind === 'ask' || (i.state === 'denied' && !String(i.result).endsWith('…'));
  const settled = new Set(since ? list.filter((r) => whole(r.i)).map((r) => r.i.end) : []);
  const shown = (s) => seen(s.off) || ((s.kind === 'ask' || s.via === 'refused') && settled.has(s.at));
  const said = steps.filter(own).length;
  // A longer session gets more room, up to a point: the board is paid for each time.
  const story = course(steps.filter((s) => !shown(s)), pages, { seen, room: Math.min(26000, (board ? 10000 : 14000) + Math.max(0, said - 60) * 60) });
  const cut = Object.entries(gone).map(([name, n]) => name + ' ' + n + '개');
  const lines = [...(cut.length ? ['(자리가 모자라 ' + cut.join(', ') + '는 줄임)'] : []), ...list.map((r) => pages.ref(r.off, r.i.at) + ' ' + r.text)];
  const turn = { work: '세션이 일하는 중', wait: '세션이 사람의 답을 기다림', side: '턴은 끝났고 뒤에서 도는 일을 기다림', done: '턴이 끝남, 사람 차례', stopped: '사람이 멈춤, 사람 차례', halt: '한도나 오류로 멈춤', closed: '닫힌 세션' }[now?.state] || '상태를 모름';
  const packed = steps.filter((s) => s.kind === 'compact').length;
  const gist = summary?.text && (!board || summary.off >= since) ? digest(summary.text, 4500) : null;
  const text = [
    '지금 ' + stamp(at) + ' · ' + turn + (name ? ' · 세션 이름 ' + name : '') + (cwd ? ' · 폴더 ' + cwd : ''),
    ...(steps.length ? ['세션은 ' + stamp(steps[0].at) + '에 시작 · 사람의 말과 답 ' + said + '개' + (packed ? ' · 압축 ' + packed + '번' : '')] : []),
    '사람의 한 줄: ' + (wish.trim() ? line(wish, 300) : '(없음)'),
    '',
    '# 뼈대 - 처음부터 사람이 한 말과 고른 답, 그때마다 세션이 이른 결과. @숫자는 자리',
    ...story,
    // A board that was there before the last compaction has not seen it.
...(gist
      ? ['', '# 압축 요약 - 세션이 앞 대화를 버리며 스스로 적은 것. 세션의 주장이다', ...(gist.rest ? ['(자리가 모자라 요약의 다른 절 ' + gist.rest + '개는 줄임)'] : []), pages.ref(summary.off, summary.at) + ' ' + gist.text]
      : []),
    ...(board ? ['', '# 지난 판 - ' + (seenAt ? stamp(seenAt) + '에 당신이 쓴 것' : '당신이 앞서 쓴 것'), ...former(board, pages)] : []),
    '',
    // What is at hand can begin long after the last board.
    since
      ? '# 새 흐름 - 지난 판 뒤에 일어난 일' + (items.length && offset(items[0]) > since ? '. ' + stamp(items[0].at) + '부터만 자세하고, 그 앞은 뼈대에만 있다' : '')
      : '# 최근 흐름 - 기록의 끝부분을 자세히',
    ...(lines.length ? lines : ['(새로 일어난 일 없음)']),
  ].join('\n');
  const running = items.find((i) => i.state === 'run' && !i.dropped);
  const end = items.length ? offset(items.at(-1)) + 1 : read;
  return {
    // Line by line: each is a thing of its own, and one that quotes how a key begins
    // must not take the lines after it along.
    text: text.split('\n').map(veil).join('\n'),
    refs: pages.refs,
    until: running ? offset(running) : end,
    end,
    fresh: fresh.filter((i) => moves(i) && (offset(i) >= read || (i.end || 0) > seenAt)).length,
    skipped: gone['오래된 줄'] || 0,
  };
}

module.exports = { dossier, veil };
