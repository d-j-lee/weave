'use strict';

// A connection is owned by one live workspace, never by the foreground window.
const { createAssistantServer } = require('./assistant-server.cjs');
const { create } = require('./assistant-dialog.js');
const { project } = require('./assistant-facts.js');
const { check } = require('./policy.cjs');

const deny = () => {
  throw Object.assign(
    Error('개인 프로젝트와 현재 계정을 확인하세요. Codex는 구독과 사용량도 확인하세요.'),
    { status: 403 }
  );
};

function eligible(ws, s) {
  if (
    ws.disposed ||
    ws.routing.broken ||
    ws.routing.busy ||
    s.resumeBlocked ||
    s.routing?.scope !== 'personal'
  )
    return false;
  return s.provider === 'codex'
    ? s.account?.state === 'connected' && !!ws.meters.codex.owner && !ws.meters.codex.unverified
    : s.provider === 'claude' && s.routing.kind === 'personal' && s.routing.privateClaude;
}

function assistantHost({ port = 43152, notify = () => {}, server = createAssistantServer } = {}) {
  const channels = new WeakMap();
  let owner;

  function release(ws) {
    const ch = channels.get(ws);
    if (!ch) return;
    channels.delete(ws);
    if (owner === ch) owner = undefined;
    if (ch.server) void ch.server.close();
    notify(ws, false);
  }

  function validate(ws, s) {
    const ch = channels.get(ws);
    if (!ch) return;
    if (
      !eligible(ws, s) ||
      s.provider !== ch.provider ||
      s.routing.epoch !== ch.epoch ||
      (s.provider === 'codex' && ws.meters.codex.owner !== ch.account)
    )
      release(ws);
  }

  // Observe each state transition, including changes between two device polls.
  function sync(ws, s) {
    const ch = channels.get(ws);
    if (!ch) return;
    try {
      s ??= ws.snapshot();
      validate(ws, s);
      if (channels.get(ws) === ch) ch.respond('view', {}, 'desktop', s);
    } catch {
      release(ws);
    }
  }

  function open(ws, s) {
    const dialog = create();
    const ch = {
      pending: false,
      provider: s.provider,
      epoch: s.routing.epoch,
      account: s.provider === 'codex' ? ws.meters.codex.owner : null,
      dispatch(op, body, client) {
        const state = ws.snapshot();
        validate(ws, state);
        if (channels.get(ws) !== ch) deny();
        return ch.respond(op, body, client, state);
      },
      respond(op, body, client, state) {
        const facts = project(state, ws.batch.run);
        let result;
        try {
          result = dialog.dispatch(op, body, facts, client);
          return result;
        } finally {
          // A stale request can itself reveal that a draft was invalidated.
          if (!result || op === 'export') result = dialog.dispatch('view', {}, facts);

          if (ch.pending !== !!result.draft?.confirmed) {
            ch.pending = !!result.draft?.confirmed;
            notify(ws, ch.pending);
          }
        }
      },
    };
    channels.set(ws, ch);
    return ch;
  }

  async function handle(ws, arg, ask, front) {
    check(arg && typeof arg.op === 'string' && front());
    const { op, ...body } = arg;
    if (op === 'disconnect') {
      release(ws);
      return { disconnected: true };
    }
    const s = ws.snapshot();
    validate(ws, s);
    if (!eligible(ws, s)) deny();
    const ch = channels.get(ws) || open(ws, s);
    let pairing;
    if (op === 'pair') {
      check(!owner || owner === ch, '다른 프로젝트의 비서 연결을 먼저 해제하세요.');
      check(!ch.starting, '연결 준비 중입니다.');
      const detail = [
        ws.cwd,
        '이 프로젝트의 상태, 검증 수치와 선택지를 연결된 기기에서 읽고 검토 초안을 주고받습니다.',
        '프로젝트명, 경로, 원문은 보내지 않습니다. 기기에서 음성 서비스나 ChatGPT로 요약을 공유할 수 있습니다.',
        '로컬 주소 127.0.0.1:' +
          port +
          '만 열립니다. 외부 기기는 신뢰하는 사설 HTTPS 경로만 사용하세요.',
        '코드는 한 번만 쓸 수 있고 3분 뒤 만료됩니다. 연결은 최대 8시간입니다.',
      ].join('\n\n');
      if (!ask('위브 비서 연결 코드를 발급할까요?', detail, '코드 발급')) return null;
      sync(ws, ws.snapshot());
      check(front() && channels.get(ws) === ch && (!owner || owner === ch));
      if (!ch.server) {
        owner = ch;
        ch.starting = true;
        try {
          ch.server = server({ port, dispatch: ch.dispatch });
          await ch.server.start();
          sync(ws, ws.snapshot());
          check(front() && channels.get(ws) === ch);
        } catch {
          if (channels.get(ws) === ch) release(ws);
          throw Error(
            '비서 연결을 열 수 없습니다. 프로젝트와 로컬 포트 ' + port + ' 사용 상태를 확인하세요.'
          );
        } finally {
          ch.starting = false;
        }
      }
      pairing = ch.server.pair();
    }
    if (op === 'export') return ch.dispatch(op, body, 'desktop');
    const view = op === 'pair' ? ch.dispatch('view', {}, 'desktop') : ch.dispatch(op, body, 'desktop');
    return { view, pairing, enabled: !!ch.server, count: ch.server?.count() || 0 };
  }
  return { handle, release, sync };
}

module.exports = { assistantHost };
