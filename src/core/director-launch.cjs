'use strict';
const { randomUUID } = require('node:crypto');
const { check, uuid, size } = require('./policy.cjs');
const { directorPrompt } = require('./hook.cjs');
const { abstain } = require('./lens.js');
const R = require('./runway.js');

const expired = '승인한 방향이나 프로젝트 상태가 바뀌었습니다. 다시 확인하세요.';
const day = 24 * 60 * 60 * 1000;

// Keep the long direction in the live grant only. A normal Flight checkpoint
// is not bound to a DirectorStore account scope and must not replay it.
function directorOptions(input) {
  const { direction, level } = require('./director.js').options(input);
  check(direction && level >= 3, '자동 진행을 허용한 방향과 개입 정도를 확인하세요.');
  const guide = R.options({ ...R.defaults(), ...input, direction: 'Weave', wake: false });
  check(guide.max <= 10 && !input.wake, '오토파일럿은 한 번에 최대 10회까지 승인할 수 있습니다.');
  guide.direction = direction;
  check(!abstain(guide), '개입 금지 지시를 확인하세요.');
  return {
    level,
    guide: {
      ...guide,
      investigate: input.investigate === true,
      ...(input.single === true ? { single: true } : {}),
    },
    config: { ...guide, direction: '', fallback: '' },
  };
}

function deadline(until, now) {
  check(Number.isSafeInteger(until) && until > now, expired);
  return Math.min(until, now + day);
}

async function launchDirector(w, input) {
  const { authority, resume = false, until, valid, onDispatch, cols = 110, rows = 32 } = input;
  const dims = size({ cols, rows });
  const { level, guide, config } = directorOptions(input);
  const { flight, generation } = w;
  const owner = w.director?.grant;
  const { goal, session } = w.journal.data;
  const end = deadline(until, flight.clock());
  check(typeof valid === 'function' && typeof onDispatch === 'function', expired);
  check(typeof resume === 'boolean' && (!resume || uuid(session)), '이어갈 세션이 없습니다.');
  check(resume || level === 4, '새 세션을 시작하려면 완전 자율을 선택하세요.');
  check(goal, '작업 목표를 먼저 설정하세요.');
  check(
    authority?.unit === 'private' && authority.pin && w.routing,
    '오토파일럿을 시작하려면 프로젝트와 Claude 로그인 계정을 확인하세요.'
  );
  function verify() {
    check(
      w.flight === flight &&
        w.provider === 'claude' &&
        !w.disposed &&
        !w.pty &&
        !w.probe &&
        !w.batch.locked &&
        !flight.armed &&
        !w.coach.arm &&
        !w.auto.armed &&
        w.phase === 'idle' &&
        generation === w.generation &&
        session === w.journal.data.session &&
        goal === w.journal.data.goal &&
        flight.clock() < end &&
        valid() === true,
      expired
    );
    w.routing.assert(authority);
    const blocked = require('./claude-owner.cjs').issue(w, true);
    check(!blocked, blocked);
    check(w.bin.claude && w.bin.node && w.cap.hooks, 'Claude Code와 Hooks 연결을 확인하세요.');
    check(flight.cipher?.isEncryptionAvailable(), 'Windows 로컬 암호화를 확인하세요.');
  }
  verify();
  await w.verifyClaude(authority);
  verify();

  // No await from here to the native spawn. Book the full first turn even
  // if the CLI fails to start or the hook never arrives. Never type into a PTY.
  const saved = flight.config;
  flight.config = config;
  try {
    const reason = flight.eligibility();
    check(!reason, reason);
    const view = flight.view();
    check(view.level === 'normal', view.why);
    const id = resume ? session : randomUUID();
    const nonce = randomUUID();
    flight.prepareGrant({
      authority,
      id,
      goal,
      guide,
      initial: { nonce, expires: Math.min(end, flight.clock() + 120000), valid: owner ? null : valid },
      until: end,
    });
    const grant = flight.grant;
    flight.save('active', '오토파일럿 시작 · 첫 요청 확인 중', 'arm', view);
    check(flight.reserveTurn('normal') && flight.grant === grant, '시작 한도 예약 실패');
    onDispatch();
    // The pre-launch valid() includes "no session yet". After dispatch the
    // same Director grant must instead own the live Flight and terminal.
    check(
      flight.grant === grant &&
        flight.clock() < end &&
        generation === w.generation &&
        (owner ? owner === grant.owner && w.director?.valid(owner) : valid() === true),
      expired
    );
    w.start({ ...dims, observer: true, protect: true, resume }, directorPrompt(nonce), authority, id);
    return true;
  } catch (error) {
    flight.cancel('오토파일럿 시작 실패 · 직접 확인하세요.', 'session');
    flight.config = saved;
    throw error;
  }
}

module.exports = { launchDirector, directorOptions, deadline };
