// Timed, in-memory hook and terminal fixtures. A Stop can request continuation
// only through the owning project's controller. No command is interpreted.
(function (root, build) {
  if (typeof module === 'object') module.exports = build(() => require('../core/clearance.cjs'));
  else root.WeavePreviewTurns = build(() => root.WeaveClearance);
})(globalThis, function (getClearance) {
  'use strict';
  const docs = [
    [
      ['Read', 'docs/guide.md', '예시 안내서의 링크 5개 중 내부 경로 4개를 찾았습니다.'],
      ['Grep', 'docs/guide.md', '시작 안내, 설정, 문제 해결, 단축키 문서를 가리킵니다.'],
      '내부 링크 4개를 분리했습니다. 다음은 대상 파일 확인입니다.',
    ],
    [
      ['Glob', 'docs/*.md', '예시 문서 목록과 내부 링크 4개를 대조했습니다.'],
      ['Read', 'docs/setup.md', '설정 문서의 설치 항목으로 연결되는지 확인했습니다.'],
      '대상 파일 4개를 찾았습니다. 외부 링크 1개는 별도 확인이 필요합니다.',
    ],
    [
      ['Read', 'docs/guide.md', '외부 주소 1개를 확인 목록에 남겼습니다.'],
      '예시 내부 링크 4개 확인 · 외부 링크 1개 미검증. 외부 사이트에 접속하지 않았습니다.',
    ],
  ];
  const review = [
    [
      ['Read', 'example/plan.md', '예시 계획에서 검토할 항목 두 개를 골랐습니다.'],
      ['Grep', 'example/plan.md', '정상 입력과 경계 입력의 기대 결과를 구분했습니다.'],
      '검토 범위를 정했습니다. 다음은 각 입력과 예시 결과의 대조입니다.',
    ],
    [
      ['Glob', 'example/cases/*', '정상 입력과 경계 입력의 예시 두 건을 찾았습니다.'],
      ['Read', 'example/cases/normal.json', '정상 입력의 기대값과 기록값이 일치합니다.'],
      '정상 입력 예시를 확인했습니다. 경계 입력 검토가 남았습니다.',
    ],
    [
      ['Read', 'example/cases/boundary.json', '경계 입력에는 기대값만 있고 기록값이 없습니다.'],
      '예시 두 건 중 정상 입력 한 건을 확인했습니다. 경계 입력은 실행 근거가 더 필요합니다.',
    ],
  ];
  const editing = [
    [
      ['Read', 'docs/guide.md', '설치 안내의 링크가 이전 경로를 가리킵니다.'],
      '예시 문서에서 경로가 다른 링크를 하나 찾았습니다.',
    ],
    [
      ['Edit', 'docs/guide.md', '설치 링크의 경로를 예시에서 수정했습니다.'],
      '편집 도구가 응답했습니다. 링크가 실제로 열리는지는 아직 확인하지 않았습니다.',
    ],
    [
      ['Read', 'docs/setup.md', '예시 문서의 설치 항목을 찾았습니다.'],
      '예시에서 설치 항목과 링크를 대조했습니다. 실제 파일은 변경하지 않았습니다.',
    ],
  ];
  const failure = [
    [
      ['Read', 'example/check.json', 'FAIL  예시 결과 파일을 찾을 수 없습니다.', 'PostToolUseFailure'],
      '검증을 중단했습니다. 다음에 확인할 사항은 결과 파일의 이름입니다.',
    ],
    [
      ['Glob', 'example/*.json', '예시 폴더에는 check.sample.json만 있습니다.'],
      '검증 결과가 비어 있습니다. 원본 결과를 확인할 때까지 재시도하지 않습니다.',
    ],
  ];
  const permission = [
    [
      [
        'Read',
        'example/private.json',
        '권한 요청 예시 · 읽기 전에 범위를 확인하세요. 거절하려면 /deny 를 입력하세요.',
        'PermissionRequest',
      ],
    ],
  ];
  const stalled = [['새 도구 실행 근거가 없습니다. 작업 범위를 확인해 주세요.']];

  function scenario(mode, goal) {
    if (mode === 'approval') return permission;
    if (mode === 'editing') return editing;
    if (mode === 'failure') return failure;
    if (mode === 'stalled') return stalled;
    return /링크|안내|문서|\b(?:docs?|links?|guide|readme)\b/i.test(goal) ? docs : review;
  }
  function echo(prompt) {
    const clearance = getClearance();
    const text = prompt.trim().replace(/[\r\n\t]+/g, ' ');
    if (
      !text ||
      /[<>\p{Bidi_Control}\x00-\x1f\x7f-\x9f]/u.test(text) ||
      !clearance ||
      clearance.hasCredential(text)
    )
      return '직접 요청 · 내용 생략';
    return text.length <= 180 ? text : text.slice(0, 179).toWellFormed() + '…';
  }
  function create({ state, write, emit, push, onEvent, delivery }) {
    let run;
    function finish() {
      clearTimeout(run?.timer);
      run = undefined;
    }
    function live(job) {
      if (!job || job !== run) return false;
      if (
        !state.active ||
        state.provider !== 'claude' ||
        state.session !== job.session ||
        state.routing?.epoch !== job.epoch
      ) {
        finish();
        return false;
      }
      return true;
    }
    function interrupted() {
      return state.pendingPermission || ['approval', 'failed', 'ending'].includes(state.phase);
    }
    function source(job) {
      return { session: job.session, automatic: job.automatic || job.turn > 0 };
    }
    function event(job, kind, tool = '', flags = {}) {
      push(kind, '', tool);
      return live(job) && onEvent({ kind, tool, ...source(job), ...flags }) === true;
    }
    function announce(job) {
      const style = delivery?.();
      let caption = job.turn ? '다음 단계 진행' : '';
      if (job.turn && job.plan === failure) caption = '실패 원인 한 가지 확인';
      else if (style === 'inspect') caption = '변경 없이 한 가지 확인 후 인계';
      else if (style === 'single') caption = '한 단위만 진행하고 인계';
      if (caption) write('  오토파일럿 · ' + caption + '\r\n');
    }
    function schedule(job) {
      // Each turn takes the same time regardless of how many tools are shown.
      const delay = 3600 / job.plan[job.turn].length;
      job.timer = setTimeout(() => {
        if (live(job)) step();
      }, delay);
    }
    function start({ automatic = false, prompt = '', mode = 'normal', resume = false } = {}) {
      if (live(run) || !state.active || state.provider !== 'claude' || interrupted() || !state.session)
        return false;
      const job = (run = {
        session: state.session,
        epoch: state.routing?.epoch,
        automatic,
        turn: 0,
        index: 0,
        plan: scenario(mode, state.goal || (automatic ? '' : prompt)),
      });
      state.phase = 'busy';
      const title = automatic ? (resume ? '승인한 작업 재개' : '승인한 작업 시작') : echo(prompt);
      write('\r\n❯ ' + title + '\r\n  오프라인 예시 · 실제 파일 접근이나 모델 호출 없음\r\n');
      event(job, 'UserPromptSubmit');
      if (live(job)) {
        if (automatic) announce(job);
        schedule(job);
      }
      return true;
    }
    function step() {
      const job = run;
      if (!live(job)) return false;
      if (interrupted()) {
        finish();
        emit();
        return false;
      }
      clearTimeout(job.timer);
      const turn = job.plan[job.turn];
      const item = turn[job.index++];
      if (typeof item === 'string') {
        write('● ' + item + '\r\n');
        state.phase = 'ready';
        const done = job.turn + 1 === job.plan.length && job.plan !== stalled;
        const next = event(job, 'Stop', '', {
          summary: item,
          done,
          halt: done,
          idle: true,
          chain: job.turn > 0,
          progress: turn.length > 1,
          failed: job.plan === failure && job.turn === 0,
        });
        if (!live(job)) return true;
        if (next && !interrupted() && job.turn + 1 < job.plan.length) {
          job.turn++;
          job.index = 0;
          state.phase = 'busy';
          announce(job);
        } else finish();
      } else {
        const [tool, path, result, kind = 'PostToolUse'] = item;
        write('● ' + tool + '(' + path + ')\r\n  └  ' + result + '\r\n');
        if (kind === 'PermissionRequest') state.phase = 'approval';
        event(job, kind, tool, { summary: result });
        if (!live(job)) return true;
        if (kind === 'PermissionRequest') finish();
      }
      if (live(job)) schedule(job);
      emit();
      return true;
    }
    function cancel() {
      if (!live(run)) return false;
      const job = run;
      finish();
      if (interrupted()) {
        emit();
        return false;
      }
      state.phase = 'ready';
      write('  Esc · 예시 턴을 중지했습니다.\r\n');
      push('Interrupt', '', '');
      onEvent({ kind: 'Interrupt', tool: '', ...source(job) });
      emit();
      return true;
    }
    return {
      start,
      step,
      cancel,
      get running() {
        return live(run);
      },
    };
  }
  return { create };
});
