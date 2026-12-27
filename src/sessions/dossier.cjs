'use strict';
// What a reader needs to say where a session stands. The session can be days
// long and the reader sees only this, so nothing it depends on may be missing:
// every word of the person from the first on, what came of each, the last board,
// and what happened since in more detail. When there is too much, lines get
// shorter before any is left out, and what is left out is said.
// Every line carries a short number, so an answer can point back at its source.
const { line, ends } = require('./tools.cjs');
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

const own = (s) => s.kind === 'me' || s.kind === 'ask' || s.kind === 'stop';
const size = (rows) => rows.reduce((n, r) => n + r.length + 1, 0);
// The person's words, all of them, each with what the session had reached when
// they went on. Their width is what gives way: [words, outcome]. The last few
// keep their outcome at any width.
const WIDTHS = [[600, 420], [420, 300], [300, 200], [200, 120], [140, 0], [80, 0]];
const near = 12;
// A session of hundreds of requests does not fit at any width. An answer that
// was chosen and words that set a rule stay before others, however old: they are
// what the session still has to keep to. This only says which to leave out last.
const RULE = /언제나|항상|앞으로|나중에|절대|말고|말아|하지 ?마|금지|먼저|always|never|from now on|do not|don't|later|first/i;
const ruling = (s) => s.kind === 'ask' || (s.kind === 'me' && RULE.test(s.full || s.said || s.text));

function words(s, w) {
  if (s.kind === 'stop') return '사람이 멈춤';
  if (s.kind === 'compact') return '(여기서 대화가 압축됨)';
  if (s.kind === 'report') return '세션의 중간 보고: ' + ends(s.full || s.text, w);
  return (s.kind === 'ask' ? '사람이 고른 답: ' : '사람: ') + ends(s.full || (s.about ? s.about + ' -> ' : '') + (s.said || s.text), w);
}
// before: what the reader sees in detail begins there, so it is not told twice.
function outcome(s, w, before) {
  if (!w || !s.end || s.end.off >= before) return '';
  // The last words can be a short answer to a notice. The report before them says more.
  return s.report && s.report.off !== s.end.off ? ends(s.report.text, w) + ' / 끝말: ' + ends(s.end.text, 120) : ends(s.end.text, w);
}
function course(steps, pages, { room, before }) {
  const useful = steps.filter((s) => s.via !== 'command' && (own(s) || s.kind === 'report' || s.kind === 'compact'));
  let list = useful.filter((s) => s.kind !== 'report');
  const draw = (w) => list.map((s, k) => [words(s, w[0]), outcome(s, w[1] || (k >= list.length - near ? 200 : 0), before)]);
  const cost = (rows) => rows.reduce((n, [a, b]) => n + a.length + 18 + (b ? b.length + 16 : 0), 0);
  let rows;
  for (const w of WIDTHS) if (cost((rows = draw(w))) <= room) break;
  let cut = 0;
  if (cost(rows) > room) {
    const each = cost(rows) / list.length;
    const spare = Math.ceil((cost(rows) - room) / each);
    const inner = list.slice(near, -near);
    const others = inner.filter((s) => !ruling(s));
    const pool = others.length >= spare ? others : inner;
    // Evenly, so that no stretch of the session goes missing as a whole.
    const out = new Set(Array.from({ length: Math.min(spare, pool.length) }, (_, k) => pool[Math.floor((k * pool.length) / spare)]));
    cut = out.size;
    list = list.filter((s) => !out.has(s));
    rows = draw(WIDTHS.at(-1));
  }
  // What is left goes to the outcomes that found no place, then to the reports in
  // between, the newest first. One that closed a request is its outcome already.
  let left = room - cost(rows);
  for (let k = list.length - 1; k >= 0; k--) {
    const got = rows[k][1] ? '' : outcome(list[k], 140, before);
    if (!got || left < got.length + 16) continue;
    rows[k][1] = got;
    left -= got.length + 16;
  }
  const told = new Set(steps.flatMap((s) => [s.end?.off, s.report?.off]));
  let skipped = 0;
  const more = [];
  for (const s of useful.filter((x) => x.kind === 'report' && !told.has(x.off)).toReversed()) {
    const row = words(s, 160);
    if (left < row.length + 18) skipped++;
    else {
      left -= row.length + 18;
      more.push([s, [row, '']]);
    }
  }
  const lines = [...list.map((s, k) => [s, rows[k]]), ...more]
    .sort((a, b) => a[0].off - b[0].off)
    .flatMap(([s, [a, b]]) => [pages.ref(s.off, s.at) + ' ' + stamp(s.at) + ' ' + a, ...(b ? ['    ' + pages.ref(s.end.off, s.end.at) + ' 그 결과: ' + b] : [])]);
  const gone = [cut && '사람의 말 ' + cut + '개', skipped && '중간 보고 ' + skipped + '개'].filter(Boolean).join(', ');
  return gone ? ['(자리가 모자라 ' + gone + '는 줄임)', ...lines] : lines;
}

// Claude Code's own summary of what it compacted away. Its parts about what was
// asked and what is open say more than the rest.
function digest(text, room) {
  const parts = text.split(/\n(?=(?:#{1,3} )?\*{0,2}\d+\. [^\n]{3,60}:?\*{0,2}:?\s*(?:\n|$))/);
  const wanted = parts.filter((p) => /request|intent|pending|current work|next step|decision|요청|의도|남은|결정|지금/i.test(p.split('\n')[0]) || /request|intent|pending|current work/i.test(p.slice(0, 80)));
  if (parts.length < 4 || !wanted.length) return ends(text, room);
  return wanted.map((p) => ends(p, Math.floor(room / wanted.length))).join('\n');
}

const offset = (item) => Number(String(item.id).split(':')[0]) || 0;
function told(item, short) {
  switch (item.kind) {
    case 'me':
      return stamp(item.at) + ' 사람' + (item.via === 'inserted' ? '(작업 중에 끼워 넣음)' : '') + ': ' + ends(item.text, 1800);
    case 'say':
      return '세션: ' + ends(item.text, short ? 200 : item.report ? 2400 : 900);
    case 'update':
      return '세션이 하는 일: ' + line(item.text, 300);
    case 'ask': {
      const all = (item.questions || []).map((q) => {
        const answer = q.own || (q.picked || []).join(', ');
        return ends(q.question, 400) + ' [' + q.options.map((o) => o.label + (o.about ? ' - ' + line(o.about, 120) : '')).join(' / ') + ']' + (answer ? ' -> 사람의 답: ' + ends(answer, 500) : ' -> 아직 답이 없음');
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
      if (item.mark === 'halt') return '멈춤: ' + line(item.text || item.why, 200);
      if (item.mark === 'compact') return '(여기서 대화가 압축됨)';
      return '';
    case 'tool': {
      const state = { failed: '실패', denied: item.by === 'user' ? '사람이 거절' : '거부됨', run: '도는 중', lost: '결과 없음', stopped: '멈춤' }[item.state] || '';
      const change = item.lines ? ' +' + item.lines.add + ' -' + item.lines.del : '';
      return '도구 ' + item.name + ' ' + line([item.target, item.detail].filter(Boolean).join(' · '), 160) + change + (state ? ' [' + state + ']' : '') + (item.result ? ' => ' + line(item.result, 200) : '');
    }
    default:
      return '';
  }
}

// When there is too much, reading and searching go first, then the tools that
// went well, then old words get short, and only then are old lines left out.
// The person's words stay, however old.
function events(items, pages, room) {
  let list = items.filter((i) => !i.dropped).map((i) => ({ i, text: told(i) })).filter((r) => r.text);
  let total = size(list.map((r) => r.text)) + list.length * 6;
  const gone = {};
  const drop = (name, which) => {
    list = list.filter((r) => {
      if (total <= room || !which(r.i)) return true;
      total -= r.text.length + 7;
      gone[name] = (gone[name] || 0) + 1;
      return false;
    });
  };
  const fine = (i) => i.kind === 'tool' && i.state === 'ok';
  if (total > room) {
    const quiet = (i) => i.kind === 'update' || (fine(i) && ['read', 'web', 'other'].includes(i.family));
    const before = list.length;
    list = list.filter((r) => !quiet(r.i));
    if (list.length < before) gone['읽기와 찾기'] = before - list.length;
    total = size(list.map((r) => r.text)) + list.length * 6;
  }
  drop('잘 끝난 도구', fine);
  for (const r of list) {
    if (total <= room) break;
    const text = ['say', 'agent', 'advisor', 'peer'].includes(r.i.kind) ? told(r.i, true) : r.text;
    total -= r.text.length - text.length;
    r.text = text;
  }
  drop('오래된 줄', (i) => i.kind !== 'me' && i.kind !== 'ask');
  const said = Object.entries(gone).map(([name, n]) => name + ' ' + n + '개');
  return { lines: [...(said.length ? ['(자리가 모자라 ' + said.join(', ') + '는 줄임)'] : []), ...list.map((r) => pages.ref(offset(r.i), r.i.at) + ' ' + r.text)], skipped: gone['오래된 줄'] || 0 };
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
// seen: the offset it had really seen. A tool that was still running then is
// told again, because its end is news.
function dossier({ steps, items, summary = null, since = 0, seen = since, seenAt = 0, now, name = '', cwd = '', wish = '', board = null, at = Date.now(), room = 24000 }) {
  const pages = new Pages();
  const fresh = items.filter((i) => offset(i) >= since);
  const from = since && fresh.length ? offset(fresh[0]) : Infinity;
  const known = steps.filter((s) => s.off < from);
  const said = steps.filter((s) => own(s) && s.kind !== 'stop' && s.via !== 'command').length;
  // A longer session gets more room, up to a point: the board is paid for each time.
  const story = course(known, pages, { before: from, room: Math.min(26000, (board ? 10000 : 14000) + Math.max(0, said - 60) * 60) });
  const { lines, skipped } = events(fresh, pages, room);
  const turn = { work: '세션이 일하는 중', wait: '세션이 사람의 답을 기다림', side: '턴은 끝났고 뒤에서 도는 일을 기다림', done: '턴이 끝남, 사람 차례', stopped: '사람이 멈춤, 사람 차례', halt: '한도나 오류로 멈춤', closed: '닫힌 세션' }[now?.state] || '상태를 모름';
  const packed = steps.filter((s) => s.kind === 'compact').length;
  const text = [
    '지금 ' + stamp(at) + ' · ' + turn + (name ? ' · 세션 이름 ' + name : '') + (cwd ? ' · 폴더 ' + cwd : ''),
    ...(steps.length ? ['세션은 ' + stamp(steps[0].at) + '에 시작 · 사람의 말과 답 ' + said + '개' + (packed ? ' · 압축 ' + packed + '번' : '')] : []),
    '사람의 한 줄: ' + (wish.trim() ? line(wish, 300) : '(없음)'),
    '',
    '# 뼈대 - 처음부터 사람이 한 말과 고른 답, 그때마다 세션이 이른 결과. @숫자는 자리',
    ...story,
    // A board that was there before the last compaction has not seen it.
    ...(summary?.text && (!board || summary.off >= since) ? ['', '# 압축 요약 - 세션이 앞 대화를 버리며 스스로 적은 것. 세션의 주장이다', pages.ref(summary.off, summary.at) + ' ' + digest(summary.text, 4500)] : []),
    ...(board ? ['', '# 지난 판 - ' + (seenAt ? stamp(seenAt) + '에 당신이 쓴 것' : '당신이 앞서 쓴 것'), ...former(board, pages)] : []),
    '',
    // What is at hand can begin long after the last board.
    since
      ? '# 새 흐름 - 지난 판 뒤에 일어난 일' + (items.length && offset(items[0]) > since ? '. ' + stamp(items[0].at) + '부터만 자세하고, 그 앞은 뼈대에만 있다' : '')
      : '# 최근 흐름 - 기록의 끝부분을 자세히',
    ...(lines.length ? lines : ['(새로 일어난 일 없음)']),
  ].join('\n');
  const running = items.find((i) => i.state === 'run' && !i.dropped);
  const end = items.length ? offset(items.at(-1)) + 1 : seen;
  return { text: veil(text), refs: pages.refs, until: running ? offset(running) : end, end, fresh: fresh.filter((i) => moves(i) && (offset(i) >= seen || (i.end || 0) > seenAt)).length, skipped };
}

module.exports = { dossier, veil };
