'use strict';
// Session contents and permission details stay in their owning views. The desk
// consumes only the same bounded roster projection as the project switcher.
const sessionUI = (() => {
  const phases = {
    idle: '대기',
    started: '시작 중',
    checking: '연결 확인',
    held: '계정 재확인',
    ready: '입력 대기',
    busy: '작업 중',
    approval: '승인 대기',
    failed: '오류',
    ending: '종료 중',
    unknown: '상태 미확인',
  };
  const flights = {
    armed: '예약',
    active: '진행',
    confirming: '요청 출력 확인 중',
    cooldown: '대기 전환 중',
    wakeHeld: '복귀 보류 · 협업 보호분',
    wakeChanged: '복귀 보류 · 조건 변경',
    parking: '저장 중',
    parked: '한도 회복 대기',
    waking: '복귀 중',
    hold: '보류',
    saved: '저장됨',
    error: '오류',
  };
  let roster, nameFor, desk, timer, ticket;
  function sync(list, displayName) {
    roster = list;
    nameFor = displayName;
    if (desk?.live()) desk.update();
  }
  function permission(s) {
    const id = s.inputBlocked ? null : s.pendingPermissionId;
    if (ticket === id) return;
    // Chromium remembers the pre-dialog focus even while a modal is open.
    // Bind each ticket to its own element so a replacement cannot inherit it.
    const buttons = [$('reviewPermission'), $('tabletPermission')].map((previous) => {
      const review = previous.cloneNode(false);
      previous.replaceWith(review);
      show(review, !!(s.pendingPermission && id));
      review.disabled = false;
      return review;
    });
    ticket = id;
    clearInterval(timer);
    const until = s.pendingPermissionUntil;
    const tick = () => {
      const seconds = Math.max(0, Math.ceil((until - Date.now()) / 1000));
      for (const review of buttons) {
        review.textContent = seconds ? '권한 검토 · ' + seconds + '초' : '시간 만료';
        if (!seconds) review.disabled = true;
      }
      if (!seconds) clearInterval(timer);
    };
    if (id && Number.isFinite(until)) {
      // Focus can return from a modal before a suspended timer has run.
      for (const review of buttons) review.onfocus = tick;
      timer = setInterval(tick, 1000);
      tick();
    } else for (const review of buttons) review.textContent = '권한 검토';
    if (id)
      for (const review of buttons)
        review.onclick = safe(() => {
          if (ticket !== id || !review.isConnected) return;
          if (Number.isFinite(until) && Date.now() >= until) return tick();
          return api.reviewPermission({ id });
        });
  }
  const pilotText = (p) =>
    [
      '오토파일럿 ' + WeaveWork.pilotLabel(p.stage),
      (p.returning ? '미사용 ' : '잔여 ') + p.left + '회',
      p.until && time(p.until) + '까지',
      p.handback &&
        (p.returning ? '자동 후속 없음' : WeaveDirector.handbacks[p.handback] + ' 관측 시 턴 뒤 인계'),
    ]
      .filter(Boolean)
      .join(' · ');
  const activity = (p, directed) => {
    const out = [];
    if (p.helpers) out.push('보조 ' + p.helpers);
    if (p.team !== 'none')
      out.push(
        p.team === 'assignment' ? '배정 검토' : (p.team === 'team' ? '협업 ' : '위임 ') + p.workers
      );
    if (p.checking) out.push('검증 중');
    if (flights[p.flight] && !directed)
      out.push(
        '자동 ' +
          flights[p.flight] +
          (p.remaining ? ' · ' + p.remaining + '턴' : '') +
          (p.wakesLeft ? ' · 복귀 ' + p.wakesLeft + '회' : '') +
          (p.wakeAt
            ? ' · ' +
              new Date(p.wakeAt).toLocaleString('ko-KR', {
                month: 'numeric',
                day: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
                hour12: false,
              }) +
              ' 재확인 예정'
            : '')
      );
    return out.join('  /  ');
  };
  const errorText = (e) =>
    String(e?.message || e).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
  function open() {
    if (!roster?.items.length) return;
    const owner = api,
      box = node('section'),
      totals = node('div', 'sessionTotals'),
      priority = node('div', 'sessionPriority'),
      rows = node('div', 'sessionRows'),
      result = node('div', 'sessionCompare'),
      create = node('div', 'sessionCreate'),
      keys = new Map();
    box.id = 'sessionDesk';
    result.setAttribute('role', 'status');
    result.hidden = true;
    let comparison,
      priorityKey,
      pending = false,
      creating = false;
    const live = () => $('dialog').open && box.isConnected && owner === api;
    const leave = async (action) => {
      if (!live()) return;
      leaveDialog();
      try {
        await action();
      } catch (error) {
        // The host may reject an issue that expired while it was visible.
        // Refresh its source before the next visit. Never retry the action.
        if (owner === api) safe(workUI.fetchList)();
        throw error;
      }
    };
    // Reuse the desk's one-second timer. Never make the host rebroadcast
    // every second, and never infer permission from the countdown.
    function deadline(container, until) {
      const label = node('span', 'sessionDeadline mono');
      label.dataset.until = String(until);
      container.append(label);
    }
    function resetComparison() {
      comparison = null;
      result.replaceChildren();
      result.hidden = true;
    }
    async function compare(peer) {
      if (!live() || pending) return;
      pending = true;
      comparison = peer.id;
      result.hidden = false;
      result.dataset.tone = 'plain';
      result.textContent = '공통 커밋 이후의 변경 경로를 확인하고 있습니다.';
      for (const b of rows.querySelectorAll('.sessionDiff')) b.disabled = true;
      try {
        const c = example
          ? { local: 4, peer: 3, ahead: 2, behind: 1, overlap: 1 }
          : await owner.compareWork({ id: peer.id });
        if (!live() || comparison !== peer.id) return;
        const header = node('div', 'sessionCompareHead');
        header.append(
          node(
            'strong',
            '',
            example
              ? '같은 저장소의 두 세션 · 비교 예시'
              : nameFor(peer) + '와 비교 · ' + time(Date.now()) + ' 기준'
          ),
          button('닫기', resetComparison, 'tiny')
        );
        const counts = node('div', 'sessionCounts');
        for (const [label, value] of [
          ['현재', c.local],
          ['상대', c.peer],
          ['공통 경로', c.overlap],
        ]) {
          const cell = node('span', '', label + ' ');
          cell.append(node('b', '', value + '개'));
          counts.append(cell);
        }
        result.dataset.tone = c.overlap ? 'warn' : 'clean';
        result.replaceChildren(
          header,
          counts,
          node(
            'div',
            'sessionMeta',
            '공통 기준 이후 고유 커밋은 현재 ' +
              c.ahead +
              '개, 상대 ' +
              c.behind +
              '개입니다. ' +
              (c.overlap ? '겹치는 파일을 먼저 검토하세요.' : '변경 경로가 겹치지 않습니다.') +
              ' 병합 가능 여부는 별도로 확인하세요.'
          )
        );
      } catch (e) {
        if (live() && comparison === peer.id) {
          result.dataset.tone = 'warn';
          result.textContent = errorText(e);
        }
      } finally {
        pending = false;
        if (live()) {
          for (const b of rows.querySelectorAll('.sessionDiff')) b.disabled = false;
          if (!result.hidden) result.scrollIntoView({ block: 'nearest' });
        }
      }
    }
    function draw(p, row) {
      const here = p.id === roster.self,
        outside = p.id === roster.detached,
        x = p.pulse;
      const label = nameFor(p),
        title = node('div', 'sessionTitle'),
        who = node('div', 'sessionWho'),
        facts = node('div', 'sessionFacts'),
        controls = node('div', 'sessionActions');
      const act = (title, fn, kind = '') => {
        const b = button(title, fn, 'tiny ' + kind);
        b.setAttribute('aria-label', label + ' · ' + title);
        b.dataset.action = title;
        controls.append(b);
        return b;
      };
      row.className = 'sessionRow' + (here ? ' current' : '');
      row.dataset.phase = x.phase;
      const name = node('strong', '', label);
      name.title = label;
      title.append(name);
      if (here) title.append(node('span', '', '현재'));
      if (outside) title.append(node('span', '', '별도 창'));
      if (roster.related?.includes(p.id)) {
        const linked = node('span', '', '병렬 작업');
        linked.title =
          '현재 프로젝트와 함께 만든 작업 폴더입니다. 변경 비교 시 Git 저장소를 다시 확인합니다.';
        title.append(linked);
      }
      const phase = node(
        'div',
        'sessionPhase',
        (routingUI.label(p.scope, p.actor, p.provider) || 'Claude Code') +
          ' · ' +
          (p.active ? phases[x.phase] : x.phase === 'failed' ? '오류' : '연결 전')
      );
      who.append(title, phase);
      if (p.permissionUntil) deadline(who, p.permissionUntil);
      if (p.pilot) who.append(node('div', 'sessionPilot', pilotText(p.pilot)));
      const summary = node('div', 'sessionStats');
      for (const [key, value] of [
        ['턴 종료', x.turns],
        ['편집 도구', x.edits],
        ['실패', x.failures],
        ['검토', x.reviews],
      ]) {
        const field = node('span', key === '실패' && value ? 'hasError' : '', key + ' ');
        field.append(node('b', '', String(value)));
        summary.append(field);
      }
      const last = x.lastAt ? new Date(x.lastAt) : null;
      const stamp = last
        ? (last.toDateString() === new Date().toDateString()
            ? ''
            : last.getMonth() + 1 + '/' + last.getDate() + ' ') + time(x.lastAt)
        : '';
      const sub = [
        stamp && '최근 ' + stamp,
        x.partial && '기록 일부',
        activity(x, !!p.pilot),
        !p.pilot && p.reserved && !x.remaining && '예약 ' + p.reserved + '회',
      ].filter(Boolean);
      facts.append(summary, node('div', 'sessionMeta', sub.join(' · ') || '최근 기록 없음'));
      const issues = WeaveWork.queue([p]);
      const issue = issues[0];
      if (issue) {
        const jump = act(
          issue.title,
          () => leave(() => owner.switchWork({ id: p.id, signal: issue.id })),
          'sessionSignal'
        );
        jump.title = issue.detail;
        if (issues.length > 1) {
          const more = act(
            '외 ' + (issues.length - 1) + '건',
            () => {
              if (live()) deskUI.inbox(true, p.id);
            },
            'sessionMore'
          );
          more.title = label + '의 확인할 일 ' + issues.length + '건 모두 보기';
          more.setAttribute('aria-label', more.title);
        }
      } else if (p.pilot && p.target === 'director')
        act(
          '개입 관리',
          () => leave(() => owner.switchWork({ id: p.id, attention: true })),
          'sessionManage'
        );
      if (!here) {
        act(
          '전환',
          () => leave(() => owner.switchWork({ id: p.id, attention: false })),
          'sessionSwitch'
        );
        act(example ? '비교 예시' : '변경 비교', () => compare(p), 'sessionDiff').disabled = pending;
      }
      if (!example && p.id !== roster.root && (!roster.detached || outside))
        act(
          outside ? '창 합치기' : '별도 창',
          () => leave(() => owner.floatWork({ id: p.id })),
          'sessionFloat'
        );
      row.replaceChildren(who, facts, controls);
    }
    const fork = button(
      '병렬 세션 만들기',
      async () => {
        if (!live() || fork.disabled) return;
        const args = { label: input.value.trim(), provider: service.value };
        if (!/^[가-힣A-Za-z0-9 _-]{0,32}$/.test(args.label)) {
          note.textContent = '이름은 한글, 영문, 숫자, 공백, -와 _만 사용할 수 있습니다.';
          input.focus();
          return;
        }
        creating = true;
        update();
        try {
          if (example) $('dialog').close();
          const created = await owner.forkWork(args);
          if (created && live()) $('dialog').close();
        } catch (e) {
          if (live()) note.textContent = errorText(e);
          else tell(errorText(e));
        } finally {
          creating = false;
          if (live()) update();
        }
      },
      'primary'
    );
    const input = node('input'),
      service = node('select'),
      note = node('div', 'sessionMeta'),
      form = node('div', 'sessionForm');
    input.placeholder = '새 세션 이름 (선택)';
    input.maxLength = 32;
    input.setAttribute('aria-label', '새 세션 이름');
    service.setAttribute('aria-label', '새 세션 서비스');
    service.append(new Option('Claude Code', 'claude'), new Option('Codex', 'codex'));
    service.value = state.provider === 'codex' ? 'codex' : 'claude';
    note.setAttribute('role', 'status');
    const guidance =
      '마지막 커밋에서 새 브랜치와 작업 폴더를 만듭니다. 미커밋 변경은 제외되며, 창을 닫아도 폴더와 브랜치는 유지됩니다. 같은 계정의 한도는 공유됩니다.';
    form.append(input, service, fork);
    if (example) {
      note.textContent =
        '선택한 서비스로 연습하고 전환해 보세요. 비교 수치는 가상이며 실제 파일 변경이나 모델 호출은 없습니다. 새로고침하면 초기화됩니다.';
      create.append(node('strong', '', '병렬 작업 연습 · 오프라인'), form, note);
    } else {
      note.textContent = guidance;
      create.append(node('strong', '', '현재 저장소에서 병렬 작업'), form, note);
    }
    if (!routingUI.direct()) {
      note.textContent +=
        ' 업무 범위와 계정 설정을 이어받습니다. 직접 Codex 대화는 개인 업무로 확인한 폴더에서만 열립니다.';
    }
    const initialNote = note.textContent;
    input.oninput = () => (note.textContent = initialNote);
    const metricValues = [];
    function update() {
      const list = roster.items;
      const inbox = WeaveWork.queue(list);
      const metrics = [
        ['연결 세션', list.filter((p) => p.active).length + ' / ' + list.length],
        ['실행 중인 보조·위임', list.reduce((n, p) => n + p.pulse.helpers + p.pulse.workers, 0)],
        [
          '내 차례 / 전체 상태',
          inbox.filter((r) => WeaveWork.lane(r) === 'decide').length + ' / ' + inbox.length,
        ],
        ['자동 예약', list.reduce((n, p) => n + p.reserved, 0) + '회'],
      ];
      for (const [i, [key, value]] of metrics.entries()) {
        if (!metricValues[i]) {
          const cell = node('div', '', key);
          const metric = node('b');
          metricValues.push(metric);
          cell.append(metric);
          totals.append(cell);
        }
        putText(metricValues[i], value);
      }
      const issue = inbox[0];
      const first = issue && list.find((p) => p.id === issue.projectId);
      const hash = first
        ? JSON.stringify([
            first.id,
            nameFor(first),
            issue.id,
            first.permissionUntil,
            first.scope,
            first.actor,
            first.provider,
          ])
        : '';
      if (hash !== priorityKey) {
        priorityKey = hash;
        const hadFocus = priority.contains(document.activeElement);
        priority.replaceChildren();
        if (first) {
          const jump = button(
            '',
            () => leave(() => owner.switchWork({ id: first.id, signal: issue.id })),
            'sessionFirst'
          );
          jump.append(
            node('small', '', WeaveWork.lanes[WeaveWork.lane(issue)]),
            node('strong', '', nameFor(first) + ' · ' + issue.title),
            node(
              'span',
              'sessionMeta',
              routingUI.label(first.scope, first.actor, first.provider) || 'Claude Code'
            )
          );
          if (first.permissionUntil) deadline(jump, first.permissionUntil);
          jump.append(icon('right'));
          jump.title = issue.detail;
          priority.append(jump);
        } else priority.append(node('span', 'sessionHint', '현재 확인을 기다리는 항목이 없습니다.'));
        const all = button(
          '전체 보기',
          () => {
            if (live()) deskUI.inbox(true);
          },
          'tiny sessionAll'
        );
        all.setAttribute('aria-label', '전체 프로젝트 확인할 일 보기');
        priority.append(all);
        // An intervening request must never inherit the keyboard focus of
        // a different project. Keep focus on the stable overview action.
        if (hadFocus) all.focus({ preventScroll: true });
      }
      for (const [id, item] of keys)
        if (!list.some((p) => p.id === id)) {
          item.row.remove();
          keys.delete(id);
          if (id === comparison) resetComparison();
        }
      list.forEach((p, index) => {
        const hash = JSON.stringify([
          p,
          roster.self,
          roster.root,
          roster.detached,
          roster.related,
          nameFor(p),
        ]);
        const cached = keys.get(p.id);
        if (cached?.hash === hash) return;
        const row = cached?.row || node('article');
        const focus = row.contains(document.activeElement)
          ? document.activeElement.dataset.action
          : null;
        draw(p, row);
        if (!cached) rows.insertBefore(row, rows.children[index] || null);
        if (focus)
          Array.from(row.querySelectorAll('button'))
            .find((b) => b.dataset.action === focus)
            ?.focus({ preventScroll: true });
        keys.set(p.id, { row, hash });
      });
      if (live() && box.querySelector('[data-until]')) deskUI.tick();
      const unavailable = creating || list.length >= WeaveWork.limit;
      if (fork.disabled !== unavailable)
        input.disabled = service.disabled = fork.disabled = unavailable;
      putText(
        fork,
        creating
          ? '준비 중…'
          : fork.disabled
            ? '세션 ' + WeaveWork.limit + '개 사용 중'
            : example
              ? '예시 세션 만들기'
              : '병렬 세션 만들기'
      );
    }
    box.append(
      totals,
      priority,
      rows,
      node(
        'div',
        'sessionHint',
        '마지막 확인 또는 전환 이후의 턴 종료, 편집, 실패와 검토입니다. 항목을 열어도 실행 권한은 바뀌지 않습니다.'
      ),
      result,
      create
    );
    desk = { live, update };
    update();
    modal('병렬 세션', [box]);
    if (document.activeElement === document.body) $('close').focus({ preventScroll: true });
    deskUI.tick();
  }
  on('openSessions', open);
  $('dialog').addEventListener('close', () => {
    if (!desk?.live()) desk = null;
  });
  return { sync, open, permission, pilotText };
})();
