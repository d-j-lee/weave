'use strict';
// What a reader needs to say where a session stands: its whole course in the
// person's own steps, and in more detail what happened since the last board.
// Every line carries a short number, so an answer can point back at its source.
const { line } = require('./tools.cjs');

const two = (n) => String(n).padStart(2, '0');
const stamp = (at) => {
  const d = new Date(at);
  return at ? d.getMonth() + 1 + '/' + d.getDate() + ' ' + two(d.getHours()) + ':' + two(d.getMinutes()) : '';
};
// Looks like a secret. Better a gap in the material than a key in a prompt.
const SECRETS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(?:sk|pk|rk|ghp|gho|ghs|ghu|glpat|xox[abposr])[-_][A-Za-z0-9_-]{16,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /(?<=\bBearer\s+)[A-Za-z0-9._~+/=-]{12,}/g,
  /(?<=:\/\/[^\s:/@]{1,80}:)[^\s@/]{3,}(?=@)/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]*/g,
];
const NAMED = /((?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|비밀번호|암호)["']?\s*[:=]\s*["']?)([^\s"',;&]{6,})/gi;
const veil = (text) => SECRETS.reduce((t, r) => t.replace(r, '[가린 값]'), String(text)).replace(NAMED, '$1[가린 값]');

const WHO = { me: '사람', ask: '질문 답', report: '보고', compact: '압축', away: '자리 비운 사이 요약', stop: '사람이 멈춤' };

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

// The first steps say what it is for, the last ones where it is.
function course(steps, pages, { first = 4, last = 36, width = 260 } = {}) {
  const list = steps.filter((s) => WHO[s.kind] && (s.text || s.kind === 'compact' || s.kind === 'stop') && s.via !== 'command');
  const cut = list.length > first + last ? list.length - first - last : 0;
  const show = (s) => pages.ref(s.off, s.at) + ' ' + stamp(s.at) + ' ' + WHO[s.kind] + ': ' + (s.about ? line(s.about, 120) + ' -> ' : '') + line(s.said || s.text, width);
  return [...list.slice(0, first).map(show), ...(cut ? ['(가운데 ' + cut + '걸음은 줄임)'] : []), ...list.slice(cut ? -last : first).map(show)];
}

const offset = (item) => Number(String(item.id).split(':')[0]) || 0;
function told(item, pages) {
  const at = pages.ref(offset(item), item.at) + ' ';
  switch (item.kind) {
    case 'me':
      return at + '사람' + (item.via === 'inserted' ? '(작업 중에 끼워 넣음)' : '') + ': ' + line(item.text, 1500);
    case 'say':
      return at + '세션: ' + line(item.text, item.report ? 2400 : 900);
    case 'update':
      return at + '세션이 하는 일: ' + line(item.text, 300);
    case 'ask': {
      const all = (item.questions || []).map((q) => {
        const answer = q.own || (q.picked || []).join(', ');
        return line(q.question, 300) + ' [' + q.options.map((o) => o.label + (o.about ? ' - ' + line(o.about, 80) : '')).join(' / ') + ']' + (answer ? ' -> 사람의 답: ' + line(answer, 400) : ' -> 아직 답이 없음');
      });
      return at + '세션이 물음: ' + all.join(' | ');
    }
    case 'agent':
    case 'advisor':
      return at + '곁 작업 ' + (item.title || item.kind) + ' ' + (item.state || '') + (item.answer ? ': ' + line(item.answer, 700) : '');
    case 'peer':
      return at + '다른 세션의 말: ' + line(item.text, 500);
    case 'mark':
      if (item.mark === 'end') return at + '턴 끝';
      if (item.mark === 'stop') return at + '사람이 멈춤';
      if (item.mark === 'halt') return at + '멈춤: ' + line(item.text || item.why, 200);
      if (item.mark === 'compact') return at + '압축' + (item.text ? '. 요약: ' + line(item.text, 1200) + (item.text.length > 2400 ? ' … ' + line(item.text.slice(-1200), 1200) : '') : '');
      return '';
    case 'tool': {
      const state = { failed: '실패', denied: item.by === 'user' ? '사람이 거절' : '거부됨', run: '도는 중', lost: '결과 없음', stopped: '멈춤' }[item.state] || '';
      const change = item.lines ? ' +' + item.lines.add + ' -' + item.lines.del : '';
      return at + '도구 ' + item.name + ' ' + line([item.target, item.detail].filter(Boolean).join(' · '), 160) + change + (state ? ' [' + state + ']' : '') + (item.result ? ' => ' + line(item.result, 200) : '');
    }
    default:
      return '';
  }
}

// Reading and searching matter less than words and changes. When there is too
// much, they go first, and then the oldest lines.
function events(items, pages, room) {
  const rows = items.filter((i) => !i.dropped).map((i) => ({ i, text: '' }));
  const quiet = ({ i }) => i.kind === 'update' || i.kind === 'tool' && ['read', 'web', 'other'].includes(i.family) && i.state === 'ok';
  const size = (list) => list.reduce((n, r) => n + r.text.length + 1, 0);
  const draw = (list) => list.map((r) => ({ ...r, text: told(r.i, pages) })).filter((r) => r.text);
  let list = draw(rows);
  let left = '';
  if (size(list) > room) {
    const kept = list.filter((r) => !quiet(r));
    if (kept.length < list.length) left = '(읽기와 찾기 ' + (list.length - kept.length) + '번은 줄임)';
    list = kept;
  }
  let skipped = 0;
  // The person's words stay, however old.
  for (let k = 0; size(list) > room && k < list.length; ) {
    if (list[k].i.kind === 'me' || list[k].i.kind === 'ask') k++;
    else {
      list.splice(k, 1);
      skipped++;
    }
  }
  return { lines: [...(left ? [left] : []), ...(skipped ? ['(오래된 ' + skipped + '줄은 줄임)'] : []), ...list.map((r) => r.text)], skipped };
}

// Something happened. Summaries, names and other notes about the session are
// not work, and a board is not worth its cost for them.
const moves = (i) => (i.kind === 'mark' ? ['stop', 'halt', 'compact'].includes(i.mark) : ['me', 'say', 'ask', 'agent', 'advisor', 'peer', 'tool'].includes(i.kind));

// since: the offset the last board had read to. 0 means everything at hand.
// The last board in the same short form. Its lines keep their places.
const STEP = { done: '끝남', now: '지금', next: '남음', wait: '기다림', block: '막힘' };
const BEST = { choose: '고를 것', caution: '주의', care: '챙길 것' };
function former(board, pages) {
  const at = (ref) => (ref ? ' ' + pages.ref(ref.off, ref.at) : '');
  return [
    '목적: ' + board.purpose,
    ...board.flow.map((f) => '- [' + STEP[f.st] + '] ' + f.t + at(f.ref)),
    '지금: ' + board.now.t + at(board.now.ref),
    ...board.best.map((b) => '- [' + BEST[b.k] + '] ' + b.t + ' (' + b.why + ')' + at(b.ref)),
    ...board.unseen.map((u) => '- [못 본 것] ' + u),
  ];
}

// seen: the offset it had really seen. A tool that was still running then is
// told again, because its end is news.
function dossier({ steps, items, since = 0, seen = since, seenAt = 0, now, name = '', cwd = '', wish = '', board = null, at = Date.now(), room = 24000 }) {
  const pages = new Pages();
  const fresh = items.filter((i) => offset(i) >= since);
  const known = steps.filter((s) => !fresh.length || s.off < offset(fresh[0]) || !since);
  const { lines, skipped } = events(fresh, pages, room);
  const turn = { work: '세션이 일하는 중', wait: '세션이 사람의 답을 기다림', side: '턴은 끝났고 뒤에서 도는 일을 기다림', done: '턴이 끝남, 사람 차례', stopped: '사람이 멈춤, 사람 차례', halt: '한도나 오류로 멈춤', closed: '닫힌 세션' }[now?.state] || '상태를 모름';
  const text = [
    '지금 ' + stamp(at) + ' · ' + turn + (name ? ' · 세션 이름 ' + name : '') + (cwd ? ' · 폴더 ' + cwd : ''),
    '사람의 한 줄: ' + (wish.trim() ? line(wish, 300) : '(없음)'),
    '',
    '# 뼈대 - 세션 전체의 큰 걸음. @숫자는 자리',
    ...course(known, pages),
    ...(board ? ['', '# 지난 판 - 아직 맞는 것만 이어받는다', ...former(board, pages)] : []),
    '',
    since ? '# 새 흐름 - 지난 판 뒤에 일어난 일' : '# 최근 흐름',
    ...(lines.length ? lines : ['(새로 일어난 일 없음)']),
  ].join('\n');
  const running = items.find((i) => i.state === 'run' && !i.dropped);
  const end = items.length ? offset(items.at(-1)) + 1 : seen;
  return { text: veil(text), refs: pages.refs, until: running ? offset(running) : end, end, fresh: fresh.filter((i) => moves(i) && (offset(i) >= seen || (i.end || 0) > seenAt)).length, skipped };
}

module.exports = { dossier, veil };
