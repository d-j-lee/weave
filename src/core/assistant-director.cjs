'use strict';

const { check } = require('./policy.cjs');
const { abstain } = require('./lens.js');
const { capacity } = require('./mission.js');

const changed = '위임할 프로젝트의 목표와 방향, 계정, 실행 상태와 한도를 확인하세요.';
const hold = (summary) => ({ ok: false, held: true, summary });

// Neither model text nor terminal output belongs in a phone receipt.
function report(op, monitor) {
  const { advice, stop, interrupted, delivered } = monitor;
  if (op === 'brief') {
    if (!advice) return hold('새 브리핑 결과를 확인하지 못했어요. PC에서 확인하세요.');
    const action = {
      continue: '한 단계 진행',
      investigate: '근거 보강',
      ask: '사용자 판단',
      hold: '진행 보류',
      complete: '완료 검토',
    }[advice.action];
    const impact = { low: '낮음', medium: '보통', high: '높음' }[advice.impact];
    return {
      ok: true,
      summary:
        '클로드 의견은 ' +
        action +
        ', 영향도는 ' +
        impact +
        '입니다. ' +
        (advice.consensus ? '추가 합의가 필요해요. ' : '') +
        '실행 요청은 보내지 않았어요.',
    };
  }
  if (interrupted === 'PermissionRequest')
    return hold('권한 요청으로 위임을 멈췄어요. 권한은 승인하지 않았어요.');
  if (interrupted === 'PermissionDenied')
    return hold('자동 모드가 거부한 동작이 있어 위임을 멈췄어요. PC에서 확인하세요.');
  if (interrupted === 'StopFailure')
    return { ok: false, summary: '클로드에서 오류 신호를 받아 위임을 멈췄어요.' };
  if (interrupted === 'Interrupt' || interrupted === 'SessionEnd')
    return hold('중단 또는 세션 종료 신호를 받았어요. 턴 완료 여부는 PC에서 확인하세요.');
  if (stop) {
    const { steps, edits, failures, halt, inspect } = stop;
    if (inspect && edits)
      return hold('확인 전용 요청 중 편집 도구 사용을 감지했어요. 변경 여부를 확인하세요.');
    return {
      ok: !failures && !halt,
      ...(halt && !failures && { held: true }),
      summary:
        '클로드 한 턴이 끝났어요. 주 세션에서 확인한 도구 ' +
        steps +
        '회, 편집 도구 ' +
        edits +
        '회, 실패 ' +
        failures +
        '회. ' +
        (halt ? '완료 또는 판단 요청 신호가 있어요. ' : '') +
        '목표 달성 여부는 확인되지 않았어요.',
    };
  }
  return hold(
    delivered
      ? '첫 요청을 전달했지만 위임이 끝나 턴 종료를 확인하지 못했어요. PC에서 확인하세요.'
      : '첫 요청의 전달을 확인하지 못했어요. PC에서 확인하세요.'
  );
}

// Capture the desktop consent as data. No pending approval, reservation or
// running command survives the preparation step.
async function prepare(ws, op) {
  check(op === 'brief' || op === 'start');
  ws.drain();
  const { director, generation, cwd, routing, journal, flight, pty } = ws;
  const { meter } = flight;
  const { claude, node } = ws.bin;
  const { revision } = director;
  const authority = ws.privateGrant(true);
  check(authority?.scope === 'personal' && authority.pin?.kind === 'personal', changed);
  const policy = () =>
    JSON.stringify([
      director.policy,
      ws.coach.current,
      flight.config.reserve,
      journal.data.policy.limit,
      journal.data.policy.strict,
    ]);
  const original = policy();
  const scope = () => {
    routing.assert(authority);
    return (
      !ws.disposed &&
      !(ws.closing && ws.pty) &&
      ws.director === director &&
      ws.generation === generation &&
      ws.cwd === cwd &&
      ws.routing === routing &&
      ws.journal === journal &&
      ws.provider === 'claude' &&
      ws.flight === flight &&
      ws.meters.claude === meter &&
      flight.meter === meter &&
      ws.bin.claude === claude &&
      ws.bin.node === node &&
      ws.cap.hooks &&
      ws.cap.batch &&
      policy() === original
    );
  };
  const initial = director.facts();
  const key = director.key(initial);
  const { seq, phase, session, active } = initial;
  const current = () =>
    scope() &&
    ws.pty === pty &&
    director.revision === revision &&
    key === director.key(director.facts());
  await ws.verifyClaude(authority);
  ws.drain();
  check(current(), changed);

  function terms(s) {
    return director.consent(op, 1, (...args) => args, op === 'start' ? director.adaptation(s) : null);
  }
  const consent = terms(director.facts());
  const matches = (args) => JSON.stringify(args) === JSON.stringify(consent);
  let used = false;
  function valid() {
    try {
      if (
        used ||
        !current() ||
        director.active ||
        director.pendingApproval ||
        ws.auto.armed ||
        flight.armed ||
        ws.batch.active ||
        ws.batch.locked ||
        ws.coach.arm ||
        ws.coach.busy ||
        ws.validation.busy
      )
        return false;
      const s = director.facts();
      const d = director.snapshot(s);
      if (
        !d.enabled ||
        !d.level ||
        !d.direction ||
        !s.goal ||
        s.pendingPermission ||
        s.checking ||
        s.problem ||
        !['idle', 'ready'].includes(s.phase) ||
        capacity(s, d, director.now).constrained ||
        s.helpers.some((h) => h.status === 'running') ||
        abstain(d) ||
        abstain(ws.coach.current) ||
        ws.coach.current.mode === 'watch'
      )
        return false;
      if (
        op === 'start' &&
        (s.active ||
          d.interruption ||
          d.level !== 4 ||
          !['start', 'resume'].includes(d.decision.action))
      )
        return false;
      return matches(terms(s));
    } catch {
      return false;
    }
  }
  check(valid(), changed);

  async function run(stillAuthorized, { signal, until } = {}) {
    const ready = valid();
    used = true;
    if (!ready || signal?.aborted || (until !== undefined && !Number.isSafeInteger(until)))
      return hold('위임 범위나 작업 상태가 달라져 요청을 보류했어요.');
    const closed = Promise.withResolvers();
    let revoked = false;
    // Once dispatched, the work key and revision will advance. Keep the
    // original account and authorization live through Flight's last relay.
    const sameWork = () => {
      if (monitor.delivered) return true;
      const s = director.facts();
      // Starting the protected PTY changes these fields before the actual
      // instruction is sent. All other inputs must still match at the hook.
      if (op === 'start' && ws.pty && ws.pty !== pty)
        return key === director.key({ ...s, seq, phase, session, active });
      return key === director.key(s);
    };
    function authorized() {
      try {
        if (
          !revoked &&
          stillAuthorized() === true &&
          scope() &&
          sameWork() &&
          !signal?.aborted &&
          (until === undefined || director.now < until)
        )
          return true;
      } catch {}
      revoked = true;
      return false;
    }
    const monitor = { authorized, end: closed.resolve, until };
    function revoke() {
      revoked = true;
      if (director.grant?.monitor === monitor)
        director.cancel('음성 위임 종료 · 이미 전달한 작업은 PC에서 확인하세요.', 'pilot');
    }
    const front = () => authorized() && current();
    signal?.addEventListener('abort', revoke, { once: true });
    try {
      ws.drain();
      await director.command({ op, revision }, (...args) => matches(args) && front(), front, monitor);
      if (director.grant?.monitor === monitor) await closed.promise;
    } catch {
      if (director.grant?.monitor === monitor) director.cancel('위임 조건 확인 실패', 'pilot');
    } finally {
      signal?.removeEventListener('abort', revoke);
    }
    return report(op, monitor);
  }
  return { detail: consent.join('\n\n'), valid, run };
}

module.exports = { prepare };
