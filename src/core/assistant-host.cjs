'use strict';

// A connection is owned by one live workspace, never by the foreground window.
const { createAssistantServer } = require('./assistant-server.cjs');
const { create } = require('./assistant-dialog.js');
const { project } = require('./assistant-facts.js');
const voice = require('./assistant-voice.js');
const { check } = require('./policy.cjs');
const codexOwner = require('./codex-owner.cjs');
const { accountEpoch } = require('./codex-usage.cjs');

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
    ? s.account?.state === 'connected' &&
        !!ws.meters.codex.owner &&
        !ws.meters.codex.unverified &&
        (!codexOwner.required(ws) || codexOwner.verified(ws))
    : s.provider === 'claude' && s.routing.kind === 'personal' && s.routing.privateClaude;
}

const prepareScope = (ws, action) =>
  action === 'verify'
    ? require('./assistant-validation.cjs').prepare(ws)
    : require('./assistant-director.cjs').prepare(ws, action);

function assistantHost({
  port = 43152,
  notify = () => {},
  server = createAssistantServer,
  prepare = prepareScope,
} = {}) {
  const channels = new WeakMap();
  let owner;

  function release(ws) {
    const ch = channels.get(ws);
    if (!ch) return;
    channels.delete(ws);
    if (owner === ch) owner = undefined;
    revoke(ch);
    if (ch.server) void ch.server.close();
    notify(ws, false);
  }

  function revoke(ch) {
    ch.preparing = null;
    // End ownership before a subscriber can synchronously refresh the channel.
    const { grant } = ch;
    ch.grant = null;
    grant?.dialog.revoke();
  }

  function devices(ch) {
    const active = ch.server?.devices() || [];
    if (ch.grant && !active.includes(ch.grant.device)) revoke(ch);
    return active;
  }

  async function delegate(ws, ch, body, ask, front) {
    const { device, actions, limit, minutes } = body;
    check(
      Object.keys(body).length === 4 &&
        Array.isArray(actions) &&
        actions.length > 0 &&
        actions.length <= 3 &&
        new Set(actions).size === actions.length &&
        Array.from(actions).every((key) => typeof key === 'string' && Object.hasOwn(voice.menu, key)) &&
        [1, 3, 5].includes(limit) &&
        [15, 30, 60].includes(minutes),
      '기기와 위임 범위를 다시 확인하세요.'
    );
    const target = devices(ch).find((d) => d.id === device);
    check(target && !ch.grant && !ch.preparing, '현재 연결과 위임을 다시 확인하세요.');
    const request = Symbol();
    const current = () => {
      if (channels.get(ws) !== ch || !devices(ch).includes(target)) return false;
      const state = ws.snapshot(false);
      validate(ws, state);
      return channels.get(ws) === ch;
    };
    const available = () =>
      ch.preparing === request &&
      front() &&
      current() &&
      !ch.grant &&
      !ws.snapshot(false).pendingPermission &&
      ws.phase !== 'approval';
    ch.preparing = request;
    try {
      const plans = [];
      for (const action of actions) {
        check(available(), '권한 요청이나 연결 상태를 먼저 확인하세요.');
        const scope = await prepare(ws, action);
        plans.push({ action, scope, limit: action === 'verify' ? limit : 1 });
      }
      const ready = () => available() && plans.every((p) => p.scope.valid());
      check(ready(), '대상이나 계정이 바뀌었습니다. 위임 범위를 다시 확인하세요.');
      const until = Math.min(target.until, Date.now() + minutes * 60000);
      const deviceName = {
        assist: 'Home Assistant',
        android: 'Android 브라우저',
        chatgpt: 'ChatGPT / Codex MCP',
      }[target.client];
      const detail = [
        ws.cwd,
        deviceName + ' · ' + target.id + ' · ' + new Date(until).toLocaleString('ko-KR') + '까지',
        '이 식별표를 실제 기기와 대조하세요. 위임 범위 안에서 실행 확정을 받으면 추가 PC 확인 없이 실행합니다. 실행을 접수할 때 1회를 사용합니다.',
        '음성은 본인 인증이 아닙니다. 잠금 화면 주변 사람과 이 연결을 사용하는 앱도 요청할 수 있습니다.' +
          (target.client === 'chatgpt'
            ? ' 모델이 도구를 호출할 수 있습니다. 도구 승인 설정을 유지하세요.'
            : ''),
        ...(actions.some((key) => key !== 'verify')
          ? [
              'AI 작업에는 10분 이내에 확인한 사용량과 기존 위임 조건이 필요합니다. 판단 근거가 바뀌면 다른 선택도 만료됩니다. AI 브리핑 뒤에 한 번 시작을 이어서 실행하려면 새 위임이 필요합니다.',
            ]
          : []),
        ...plans.map(
          (p) => '[ ' + voice.menu[p.action][0] + ' · 최대 ' + p.limit + '회 ]\n' + p.scope.detail
        ),
        '철회해도 이미 전달한 작업은 진행될 수 있습니다. 다른 기기에는 실행 권한을 주지 않습니다.',
      ].join('\n\n');
      if ((await ask('이 기기에 음성 실행을 미리 허용할까요?', detail, '사전 위임')) !== true)
        return false;
      check(ready() && Date.now() < until, '위임 조건이 바뀌었습니다.');
      const grant = { device: target };
      grant.dialog = voice.create({ plans, until, authorized: () => ch.grant === grant && current() });
      ch.grant = grant;
      return true;
    } finally {
      if (ch.preparing === request) ch.preparing = null;
    }
  }

  // A Claude login can change the routing epoch without changing the project
  // settings or the independently authenticated personal Codex connection.
  const scope = (ws, s) =>
    s.provider === 'codex' ? (ws.routing.settings ?? s.routing.epoch) : s.routing.epoch;

  function validate(ws, s) {
    const ch = channels.get(ws);
    if (!ch) return;
    if (
      !eligible(ws, s) ||
      s.provider !== ch.provider ||
      scope(ws, s) !== ch.scope ||
      (s.provider === 'codex' &&
        (ws.meters.codex.owner !== ch.account || accountEpoch(ws.meters.codex) !== ch.accountEpoch))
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
      scope: scope(ws, s),
      account: s.provider === 'codex' ? ws.meters.codex.owner : null,
      accountEpoch: s.provider === 'codex' ? accountEpoch(ws.meters.codex) : null,
      dispatch(op, body, client, device) {
        const state = ws.snapshot();
        validate(ws, state);
        if (channels.get(ws) !== ch) deny();
        return ch.respond(op, body, client, state, device);
      },
      respond(op, body, client, state, device) {
        const facts = project(state, ws.batch.run);
        let result;
        try {
          const { turn, ...data } = body;
          const fallback = (input, followUp) => dialog.dispatch(op, input, facts, client, followUp);
          if (ch.grant) devices(ch);
          if (device && ch.grant?.device === device) {
            const base = dialog.dispatch('view', {}, facts, client);
            result = ch.grant.dialog.dispatch(op, data, base, fallback, client, turn);
          } else {
            result = fallback(data);
          }
          return result;
        } finally {
          // A stale request can itself reveal that a draft was invalidated.
          if (!result || op === 'export') result = dialog.dispatch('view', {}, facts);

          if (!result.voice) ch.grant?.dialog.observe(result);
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
        '이 프로젝트의 상태, 검증 수치와 선택지를 연결된 기기에서 읽고 검토 초안을 주고받습니다. 실행에는 별도 사전 위임이 필요합니다.',
        '프로젝트명, 경로, 원문은 보내지 않습니다. 기기에서 음성 서비스나 ChatGPT로 요약을 공유할 수 있습니다.',
        '로컬 주소 127.0.0.1:' +
          port +
          '만 열립니다. 외부 기기는 신뢰하는 사설 HTTPS 경로만 사용하세요.',
        '코드는 한 번만 쓸 수 있고 3분 뒤 만료됩니다. 연결은 최대 8시간입니다.',
      ].join('\n\n');
      if ((await ask('위브 비서 연결 코드를 발급할까요?', detail, '코드 발급')) !== true) return null;
      sync(ws, ws.snapshot());
      check(front() && channels.get(ws) === ch && (!owner || owner === ch));
      if (!ch.server) {
        owner = ch;
        ch.starting = true;
        try {
          const onDisconnect = (device) => {
            if (device && ch.grant?.device === device) revoke(ch);
          };
          ch.server = server({ port, dispatch: ch.dispatch, onDisconnect });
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
    if (op === 'delegate' && !(await delegate(ws, ch, body, ask, front))) return null;
    if (op === 'revoke') revoke(ch);
    if (op === 'export') return ch.dispatch(op, body, 'desktop');
    const view = ['pair', 'delegate', 'revoke'].includes(op)
      ? ch.dispatch('view', {}, 'desktop')
      : ch.dispatch(op, body, 'desktop');
    const list = devices(ch);
    return {
      view,
      pairing,
      enabled: !!ch.server,
      count: list.length,
      devices: list,
      delegate: ch.grant ? { device: ch.grant.device.id, voice: ch.grant.dialog.snapshot() } : null,
    };
  }
  return { handle, release, sync };
}

module.exports = { assistantHost };
