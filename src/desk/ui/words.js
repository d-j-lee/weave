'use strict';
// Every label the desk uses, in the words a person would use for it.
(function (root, make) {
  const api = make();
  if (typeof module === 'object') module.exports = api;
  else root.Words = api;
})(this, function () {
  const two = (n) => String(n).padStart(2, '0');
  function clock(at, seconds) {
    if (!at) return '';
    const d = new Date(at);
    return two(d.getHours()) + ':' + two(d.getMinutes()) + (seconds ? ':' + two(d.getSeconds()) : '');
  }
  function day(at) {
    const d = new Date(at);
    return d.getMonth() + 1 + '/' + d.getDate() + '(' + '일월화수목금토'[d.getDay()] + ')';
  }
  const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
  const when = (at, now = Date.now()) => (at ? (sameDay(at, now) ? clock(at) : day(at) + ' ' + clock(at)) : '');
  function span(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return s + '초';
    if (s < 3600) return Math.floor(s / 60) + '분' + (s < 600 && s % 60 ? ' ' + (s % 60) + '초' : '');
    return Math.floor(s / 3600) + '시간' + (Math.floor((s % 3600) / 60) ? ' ' + Math.floor((s % 3600) / 60) + '분' : '');
  }
  const ago = (at, now = Date.now()) => (at ? span(now - at) + ' 전' : '');
  // Time left, short enough for the top bar.
  function left(ms) {
    const m = Math.max(0, Math.round(ms / 60000));
    if (m < 60) return m + '분';
    if (m < 1440) return Math.floor(m / 60) + '시간' + (m % 60 ? ' ' + (m % 60) + '분' : '');
    return Math.floor(m / 1440) + '일 ' + Math.floor((m % 1440) / 60) + '시간';
  }
  const tokens = (n) => (n >= 10000 ? (n / 10000).toFixed(1).replace(/\.0$/, '') + '만' : String(n));

  const WAITING = {
    'permission prompt': '허락을 기다립니다',
    'input needed': '질문에 답을 기다립니다',
    'dialog open': '열린 메뉴에서 고르기를 기다립니다',
    'sandbox request': '샌드박스 밖 접근 허락을 기다립니다',
    'worker request': '하위 작업의 요청에 답을 기다립니다',
  };
  const HALT = { limit: '사용 한도에 닿아 멈췄습니다', login: '로그인이 풀려 멈췄습니다', api: 'API 오류로 멈췄습니다', guard: '모델의 안전장치가 이 말에 답하기를 막아 멈췄습니다' };
  // tone: wait | work | done | rest | halt | off. Colour always comes with words.
  function state(now, unseen) {
    switch (now?.state) {
      case 'wait':
        return { tone: 'wait', mark: '!', short: '답 필요', long: WAITING[now.waiting] || '답을 기다립니다' };
      case 'work':
        return { tone: 'work', mark: '●', short: '작업 중', long: '작업 중' };
      case 'side':
        return { tone: 'work', mark: '◌', short: '뒤에서 도는 중', long: '턴은 끝났고 뒤에서 도는 일을 기다립니다' };
      case 'done':
        return unseen ? { tone: 'done', mark: '✓', short: '끝남', long: '턴이 끝났습니다. 다음 지시를 기다립니다' } : { tone: 'rest', mark: '✓', short: '쉬는 중', long: '다음 지시를 기다립니다' };
      case 'stopped':
        return { tone: unseen ? 'done' : 'rest', mark: '■', short: '멈춤', long: '사람이 멈췄습니다. 다음 지시를 기다립니다' };
      case 'halt':
        return { tone: 'halt', mark: '✕', short: { limit: '한도', login: '로그인', api: '오류', guard: '막힘' }[now.why] || '멈춤', long: HALT[now.why] || '멈췄습니다' };
      case 'closed':
        return { tone: 'off', mark: '○', short: '닫힘', long: '닫힌 세션입니다' };
      default:
        return { tone: 'off', mark: '?', short: '확인 중', long: '상태를 아직 읽지 못했습니다' };
    }
  }
  // What kind of waiting it is, next to what waits in the projects.
  const kind = (q) => ({ wait: 'ask', halt: 'stuck' })[q.kind] || 'done';
  // The same for the rail of the workspace: its name, and its state in our words.
  // What the session asks or says stays on this screen.
  function outside(q) {
    const s = state({ state: q.kind, waiting: q.why, why: q.why }, true);
    return { id: 's:' + q.sid, session: q.sid, kind: kind(q), mark: s.mark, name: q.name, text: s.long, since: q.since };
  }
  // One line for something that waits in another session.
  function waits(q) {
    const s = state({ state: q.kind, waiting: q.why, why: q.why }, true);
    return { mark: s.mark, text: q.text || s.long };
  }
  const HANDS = {
    on: { text: '', act: '' },
    left: { text: '터미널이 세션 목록 화면으로 나가 있습니다. 지금은 여기서 보내지 않습니다.', act: '세션으로 돌아가기' },
    starting: { text: '세션을 여는 중입니다…', act: '' },
    trust: { text: '처음 여는 폴더입니다. 터미널에서 신뢰 여부를 고르면 이어서 시작합니다.', act: '' },
    attach: { text: '뒤에서 도는 세션입니다. 연결하면 여기서 바로 말할 수 있습니다.', act: '연결' },
    closed: { text: '닫힌 세션입니다. 같은 대화를 여기서 이어 갑니다.', act: '이어하기' },
    reach: { text: '', act: '' },
    elsewhere: { text: '닿을 수 없는 터미널에 열려 있어 읽기만 합니다. 그 창에서 /exit 하면 여기서 이어 갈 수 있습니다.', act: '' },
    work: { text: '작업실의 프로젝트에서 도는 세션입니다. 여기서는 읽고, 말과 답은 작업실에서 합니다.', act: '작업실로' },
    unknown: { text: '세션 상태를 확인하는 중입니다.', act: '' },
  };
  const MODES = { default: '승인 모드', acceptEdits: '수정 자동', plan: '계획', auto: 'auto', dontAsk: '묻지 않음', bypassPermissions: '확인 건너뜀' };
  // The number has one or two digits a part. More of them are the date in the id.
  const model = (id) => id.replace(/^claude-/, '').replace(/^([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?!\d).*$/, (_, family, a, b) => family + ' ' + a + (b ? '.' + b : '')).replace(/^\w/, (c) => c.toUpperCase());

  // The shortest name that tells each file from the others in a list: its own,
  // or with as many of its folders as it takes.
  function names(files) {
    const parts = files.map((f) => String(f).split(/[\\/]+/));
    const end = (p, n) => p.slice(-n).join('/').toLowerCase();
    return parts.map((p, i) => {
      for (let n = 1; n < p.length; n++) if (!parts.some((q, j) => j !== i && end(q, n) === end(p, n))) return p.slice(-n).join('/');
      return p.join('/');
    });
  }
  const FAMILIES = { edit: '수정', shell: '셸', read: '읽기', web: '연결', other: '기타' };
  // A folded run says what changed first, then how much was looked at.
  function run(items) {
    const files = new Map();
    const counts = {};
    let failed = 0;
    let think = 0;
    const about = [];
    for (const i of items) {
      if (i.kind === 'think') {
        think += i.ms || 0;
        continue;
      }
      if (i.kind === 'notice' || i.kind === 'update') continue;
      if (i.state === 'failed') failed++;
      if (i.family === 'shell' && i.target) about.push(i.target);
      if (i.family === 'edit' && i.target && i.state !== 'failed') {
        const f = files.get(i.target) || { add: 0, del: 0 };
        f.add += i.lines?.add || 0;
        f.del += i.lines?.del || 0;
        files.set(i.target, f);
      } else counts[i.family] = (counts[i.family] || 0) + 1;
    }
    return {
      files: [...files].map(([name, f]) => ({ name, ...f })),
      counts: ['shell', 'web', 'read', 'other'].filter((k) => counts[k]).map((k) => FAMILIES[k] + ' ' + counts[k]),
      failed,
      think,
      // What the commands were for says more than how many there were.
      about: about.slice(-3).join(' · '),
    };
  }
  // A whole stretch of work in a few words.
  function work(items) {
    const r = run(items.filter((i) => i.kind === 'tool'));
    let from = Infinity;
    let to = 0;
    for (const i of items) {
      if (i.at) from = Math.min(from, i.at);
      to = Math.max(to, i.at || 0, i.end || 0);
    }
    const agents = items.filter((i) => i.kind === 'agent').length;
    const failed = r.failed + items.filter((i) => (i.kind === 'agent' && i.state === 'failed') || (i.kind === 'notice' && i.status === 'failed')).length;
    const denied = items.filter((i) => i.state === 'denied').length;
    return { ms: to > from ? to - from : 0, files: r.files.map((f) => f.name), agents, failed, denied };
  }
  return { work, left, clock, day, sameDay, when, names, span, ago, tokens, state, kind, outside, waits, HANDS, MODES, model, run, WAITING, HALT, FAMILIES };
});
