// Build from structured facts only. Never redact, interpolate or serialize the private handoff.
(function (root, build) {
  if (typeof module === 'object')
    module.exports = build(require('./runway.js'), require('./oversight.js'));
  else root.WeaveShare = build(root.WeaveRunway, root.WeaveChecks);
})(globalThis, function (R, O) {
  'use strict';
  const count = (n, limit) => Number.isSafeInteger(n) && n >= 0 && n <= limit;
  const fraction = (m) => m.passed + '/' + m.total;
  const parts = (...values) => values.filter(Boolean).join(' · ');

  const units = (n, unit) => n + ' ' + unit + (n === 1 ? '' : 's');

  function activity(s, t) {
    if (!Array.isArray(s.events) || !count(s.seq, Number.MAX_SAFE_INTEGER) || !count(s.read, s.seq))
      return t('집계할 수 없음', 'Counts unavailable');
    if (s.seq === s.read) return t('새 기록 없음', 'No new events');
    const seen = new Set();
    let turns = 0,
      edits = 0,
      failures = 0,
      reviews = 0;
    for (const e of s.events.slice(-300)) {
      if (!count(e?.seq, s.seq) || e.seq <= s.read || seen.has(e.seq)) continue;
      seen.add(e.seq);
      if (e.nested) continue;
      if (e.kind === 'Stop') turns++;
      if (e.kind === 'ReviewDone') reviews++;
      if (['PostToolUseFailure', 'StopFailure', 'ReviewFailed'].includes(e.kind)) failures++;
      if (e.kind === 'PostToolUse' && ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(e.tool))
        edits++;
    }
    return parts(
      seen.size < s.seq - s.read && t('일부 기록만 집계', 'Partial history'),
      t('턴 종료 ' + turns + '회', units(turns, 'turn') + ' ended'),
      t('편집 ' + edits + '회', units(edits, 'edit')),
      t('실패 기록 ' + failures + '건', units(failures, 'failure') + ' recorded'),
      t('검토 완료 ' + reviews + '건', units(reviews, 'review') + ' completed')
    );
  }

  function goals(rows, t) {
    if (!Array.isArray(rows) || rows.length > 8)
      return { text: t('집계할 수 없음', 'Counts unavailable') };
    if (!rows.length)
      return {
        text: t('등록 전', 'None defined'),
        next: t(
          '완료 기준과 확인할 근거를 정하세요.',
          'Define acceptance criteria and the evidence needed to verify them.'
        ),
      };
    const n = { verified: 0, blocked: 0, stale: 0, pending: 0 };
    for (const row of rows) {
      if (typeof row?.status !== 'string' || !Object.hasOwn(n, row.status))
        return { text: t('집계할 수 없음', 'Counts unavailable') };
      n[row.status]++;
    }
    return {
      text: parts(
        t('확인 ' + n.verified + '/' + rows.length, n.verified + '/' + rows.length + ' verified'),
        n.blocked && t('막힘 ' + n.blocked, n.blocked + ' blocked'),
        n.stale && t('재확인 ' + n.stale, n.stale + ' to recheck'),
        n.pending && t('미확인 ' + n.pending, n.pending + ' pending')
      ),
      next: n.blocked
        ? t('막힌 완료 기준의 선행 조건을 확인하세요.', 'Check the prerequisites for blocked criteria.')
        : n.stale
          ? t(
              '변경 전 근거가 여전히 유효한지 확인하세요.',
              'Check whether the earlier evidence still holds after the changes.'
            )
          : n.pending
            ? t('남은 완료 기준에 확인 근거를 연결하세요.', 'Link evidence to the remaining criteria.')
            : '',
    };
  }

  // A green terminal line, a verdict or even an unsubstantiated status is never a test pass.
  function valid(m) {
    return (
      m &&
      [m.total, m.passed, m.failed, m.skipped].every((v) => count(v, 500)) &&
      m.total > 0 &&
      m.passed + m.failed + m.skipped === m.total &&
      m.code === (m.failed ? 1 : 0) &&
      O.nodeRelease(m.node)
    );
  }
  function verification(s, t, lastKnown = false) {
    const x = Array.isArray(s.checks) && s.checks[0];
    if (!x)
      return {
        text: t('기록 없음', 'No run recorded'),
        next: t(
          '대상 범위를 정해 테스트를 실행하세요.',
          'Select the files to test and run the checks.'
        ),
      };
    const statuses = {
      running: t('검증 중', 'Running'),
      cancelled: t('취소', 'Cancelled'),
      interrupted: t('중단', 'Interrupted'),
      error: t('실행 오류', 'Execution error'),
      stale: t('코드 변경으로 재검증 필요', 'Code changed, rerun required'),
      incomplete: t('검증 불충분', 'Incomplete'),
      failed: t('실패', 'Failed'),
      passed: t('통과', 'Passed'),
    };
    const unknown = {
      text: t('판정 근거 미확인', 'Insufficient evidence'),
      next: t('검증 기록의 범위와 결과를 확인하세요.', 'Check the recorded test scope and results.'),
    };
    if (typeof x.status !== 'string' || !Object.hasOwn(statuses, x.status)) return unknown;
    const state = statuses[x.status];
    const mode = x.runId
      ? t('변경안 비교', 'Patch comparison')
      : t('작업 파일 검증', 'Working tree test');
    if (!['passed', 'failed', 'incomplete'].includes(x.status))
      return {
        text: parts(mode, state),
        next:
          x.status === 'running'
            ? t(
                '검증이 끝나면 결과와 실행 범위를 확인하세요.',
                'Review the results and scope when the run finishes.'
              )
            : t(
                '검증 상태와 대상 파일을 다시 확인하세요.',
                'Recheck the test status and selected files.'
              ),
      };
    const { before, result, delta } = x;
    if (!valid(result) || !Array.isArray(x.names) || !count(x.names.length, 8) || !x.names.length)
      return unknown;
    if (x.runId) {
      if (
        typeof x.runId !== 'string' ||
        !valid(before) ||
        !delta ||
        ![delta.fixed, delta.regressed, delta.missing, delta.added].every((n) => count(n, 500)) ||
        before.total - delta.missing + delta.added !== result.total ||
        delta.fixed > before.failed ||
        delta.regressed > before.passed
      )
        return unknown;
      if (
        x.status === 'passed' &&
        (delta.added ||
          delta.missing ||
          delta.regressed ||
          delta.fixed !== before.failed ||
          before.skipped ||
          before.node !== result.node)
      )
        return unknown;
    } else if (before || delta) return unknown;
    const failed = result.failed > 0;
    if ((x.status === 'passed' && result.passed !== result.total) || (x.status === 'failed') !== failed)
      return unknown;

    const scope =
      s.testMatch === 'target'
        ? t(
            lastKnown ? '마지막 대조 당시 작업 파일과 일치' : '작업 파일과 일치',
            'Working files match the tested copy'
          )
        : x.runId && s.testMatch === 'original'
          ? t(
              lastKnown ? '마지막 대조 당시 원본과 일치' : '현재 원본 유지',
              'Working files still match the original'
            )
          : t('작업 파일 대조 전', 'Working files not yet compared');
    const score = x.runId
      ? t('원본 ', 'Baseline ') + fraction(before) + t(' → 변경안 ', ' → proposed ') + fraction(result)
      : fraction(result);
    return {
      text: parts(
        mode,
        t('선택한 파일 ' + x.names.length + '개', units(x.names.length, 'file') + ' selected'),
        state,
        score,
        result.skipped && t('건너뜀 ' + result.skipped, result.skipped + ' skipped'),
        delta?.fixed && t('해소 ' + delta.fixed, delta.fixed + ' fixed'),
        delta?.missing && t('누락 ' + delta.missing, delta.missing + ' missing'),
        delta?.added && t('추가 ' + delta.added, delta.added + ' added'),
        delta?.regressed && t('회귀 ' + delta.regressed, units(delta.regressed, 'regression')),
        scope
      ),
      next:
        x.status === 'failed'
          ? t(
              '실패한 테스트를 재현하고 수정 전후를 비교하세요.',
              'Reproduce the failing tests and compare results before and after the fix.'
            )
          : x.status === 'incomplete'
            ? t(
                '누락되거나 건너뛴 테스트와 실행 환경을 확인하세요.',
                'Check for missing or skipped tests and review the test environment.'
              )
            : s.testMatch !== 'target'
              ? t(
                  '검증한 사본과 현재 작업 파일의 차이를 확인하세요.',
                  'Compare the tested copy with the current working files.'
                )
              : '',
    };
  }

  function delegation(r, t) {
    if (!r || r.archived) return {};
    const kind = r.reference
      ? t('실습', 'Practice project')
      : r.team
        ? t('멀티 세션 협업', 'Multi-session team')
        : t('위임', 'Delegated work');
    const row = (status, next) => ({ text: parts(kind, status), next });
    if (r.status === 'running')
      return r.awaiting
        ? row(
            t('배정 확인 대기', 'Awaiting assignment review'),
            t(
              '배정 범위와 검토 조건을 확인하세요.',
              'Check the scope of each assignment and the review criteria.'
            )
          )
        : row(t('진행 중', 'In progress'));
    if (r.status === 'cancelled') return row(t('취소', 'Cancelled'));
    if (r.status === 'failed')
      return row(
        t('중단', 'Interrupted'),
        t('위임 작업의 중단 원인을 확인하세요.', 'Investigate why the delegated work stopped.')
      );
    if (r.status !== 'ready') return row(t('상태 미확인', 'Status unknown'));
    if (r.stale)
      return row(
        t('원본 변경 감지', 'Source files changed'),
        t(
          '원본이 바뀐 범위와 검토 기준을 대조하세요.',
          'Compare the source changes against the review criteria.'
        )
      );
    if (r.applied === true) return row(t('적용 기록 있음', 'Patch application recorded'));
    if (r.verdict === 'block' || r.patchOK === false)
      return row(
        t('적용 차단', 'Patch blocked'),
        t('위임 검토에서 차단 근거를 확인하세요.', 'Review the reasons for blocking the patch.')
      );
    return row(t('변경안 검토 필요', 'Patch review needed'));
  }

  function phase(s, t) {
    if (s.active === false) return t('연결 안 됨', 'Disconnected');
    if (s.active !== true || !s.seen || s.observerMuted) return t('상태 미확인', 'Status unknown');
    if (s.phase === 'busy') return t('작업 중', 'Working');
    if (s.phase === 'ready') return t('입력 대기', 'Waiting for input');
    return t('연결됨', 'Connected');
  }

  function guard(f, d, t) {
    // Only scheduling facts are shareable. The private policy, advice and
    // decision trace never participate in this projection.
    if (d?.interruption) return t('이전 위임 중단', 'Previous delegation interrupted');
    if (d?.busy === true) return t('프로젝트 판단 중', 'Project assessment in progress');
    if (d?.armed === true && !f?.armed) return t('프로젝트 위임 중', 'Project delegation active');
    if (f?.wakeReview)
      return t(
        '자동 복귀 해제 · 자동 진행은 재승인 필요',
        'Automatic return cancelled · New approval required for automatic continuation'
      );
    if (f?.armed === false) return t('자동 진행 예약 없음', 'No automatic continuation scheduled');
    if (f?.armed !== true) return '';
    if (f.confirming === true) return t('요청 출력 확인 중', 'Checking local request output');
    const hold = R.cooldownHold(f);
    if (hold === 'wakeHeld')
      return t('복귀 보류 · 협업 보호분', 'Automatic return on hold for shared capacity');
    if (hold === 'wakeChanged')
      return t('복귀 보류 · 조건 변경', 'Automatic return on hold pending a usage check');
    if (['cooldown', 'parking', 'parked'].includes(f.status))
      return t('자동 복귀 대기', 'Waiting to resume automatically');
    if (f.status === 'waking') return t('복귀 확인 중', 'Checking whether work can resume');
    return t('자동 진행 예약 중', 'Automatic continuation scheduled');
  }

  function report(s, run, opts = {}) {
    s ??= {};
    // Only select between trusted phrases. The language setting never enters the report.
    const t = opts?.lang === 'en' ? (_, en) => en : (ko) => ko;
    const example = opts?.example === true;
    const heading = parts(
      t('## 팀 공유용 요약', '## Team update'),
      example && t('오프라인 예시', 'Offline demo'),
      !example && s.pilot && t('실습', 'Practice project')
    );
    const lines = [heading];
    if (count(opts?.now, 253402300799999))
      lines.push(
        '',
        new Date(opts.now).toISOString().slice(0, 16).replace('T', ' ') + t(' UTC 기준', ' UTC')
      );
    const criteria = goals(s.criteria, t),
      check = verification(s, t);
    const provider = s.provider === 'claude' ? 'Claude Code' : s.provider === 'codex' ? 'Codex' : '';
    const issue = s.phase === 'failed' || !!s.problem;
    const approval = s.active === true && (s.phase === 'approval' || s.pendingPermission === true);
    const session = approval
      ? t('권한 확인 대기', 'Awaiting permission review')
      : issue
        ? t('세션 점검 필요', 'Session needs attention')
        : phase(s, t);
    const quota =
      (s.flight?.enabled === true || s.director?.armed === true) &&
      ['limited', 'wait'].includes(s.flight?.view?.level);
    const review = delegation(run, t);
    let next;
    if (approval)
      next = t(
        '터미널에서 권한 요청의 대상과 범위를 직접 확인하세요.',
        'Check the target and scope of the permission request in the terminal.'
      );
    else if (issue)
      next = t(
        '세션 연결과 마지막 오류를 점검하세요.',
        'Check the session connection and the latest error.'
      );
    else if (s.director?.interruption)
      next = t(
        '중복 실행을 피하려면 중단 시점의 결과와 현재 파일을 대조하세요.',
        'Compare the last recorded outcome with the current files before repeating any work.'
      );
    else if (quota)
      next = t(
        '구독 여유와 진행 지점을 확인하세요.',
        'Check the remaining subscription allowance and the saved checkpoint.'
      );
    else if (review.next) next = review.next;
    else if (s.director?.needsReview === true)
      next = t(
        '최근 개입 결과와 남은 완료 기준을 확인하세요.',
        'Review the last intervention and the remaining acceptance criteria.'
      );
    else if (criteria.next && !s.checks?.length) next = criteria.next;
    else
      next =
        check.next ||
        criteria.next ||
        t('검증 범위와 남은 위험을 대조하세요.', 'Check which remaining risks the tests cover.');
    lines.push('', t('**다음 확인** · ', '**Next step** · ') + next, '');
    const add = (label, value) => {
      if (value) lines.push('- **' + label + '** ' + value);
    };
    add(
      t('핵심 세션', 'Primary session'),
      parts(
        provider,
        session,
        guard(s.flight, s.director, t),
        quota && t('한도 확인 필요', 'Check usage limits')
      )
    );
    add(t('마지막 확인 이후', 'Since the last review'), activity(s, t));
    add(t('완료 기준', 'Acceptance criteria'), criteria.text);
    if (
      Array.isArray(s.tasks) &&
      count(s.tasks.length, 24) &&
      s.tasks.every((t) => typeof t?.waiting === 'boolean')
    ) {
      const waiting = s.tasks.filter((t) => t.waiting).length;
      add(
        t('남은 업무', 'Open tasks'),
        t(
          '진행 가능 ' + (s.tasks.length - waiting) + '건 · 응답 대기 ' + waiting + '건',
          s.tasks.length - waiting + ' actionable · ' + waiting + ' awaiting a response'
        )
      );
    }
    add(
      t('검토', 'Review'),
      parts(review.text, s.policy?.strict === true && t('비교 검증 필수', 'Patch comparison required'))
    );
    add(t('최근 검증', 'Latest test run'), check.text);
    lines.push(
      '',
      example
        ? t('> 예시 데이터로 만든 요약입니다.', '> This update uses simulated data.')
        : t(
            '> 로컬 기록과 선택한 검증 범위만 반영합니다. 배포 여부는 별도로 판단하세요.',
            '> This summary covers local records and selected tests only. Deployment requires a separate decision.'
          )
    );
    return lines.join('\n');
  }
  return { report, testSummary: (s) => verification(s, (ko) => ko, true).text };
});
