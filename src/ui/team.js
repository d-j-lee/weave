'use strict';
const teamUI = (() => {
  // UI hints only. The host independently checks the active account, route
  // and reviewed bytes before accepting a delegation.
  function route() {
    const r = state.routing || {};
    const personal = r.scope === 'personal',
      work = r.scope === 'work',
      known = ['personal', 'company'].includes(r.kind);
    return {
      personal,
      work,
      solo: routingUI.privateClaude(),
      publicOnly: work && r.kind === 'personal',
      // The host refuses every model request in a folder holding another work scope.
      ready: r.reason !== 'nested' && ((personal && r.kind === 'personal') || (work && known)),
      mismatch: personal && r.kind === 'company',
      stamp: JSON.stringify([r.scope, r.kind, r.domain, r.custom, r.privateClaude, r.epoch]),
      scope: work ? '회사 업무' : personal ? '개인 업무' : '업무 미분류',
      account: known
        ? r.kind === 'personal'
          ? '개인 Claude · Gmail'
          : '회사 Claude'
        : 'Claude 계정 미확인',
    };
  }
  function mode(initial, change, policy, configure) {
    const el = elem('div', 'teamChoice'),
      line = elem('div', 'teamSwitch'),
      description = node('small', 'muted');
    el.id = 'teamChoice';
    const box = node('input');
    box.type = 'checkbox';
    box.checked = true;
    box.id = 'teamGate';
    const gate = elem('label', 'teamGate', box, 'Claude 배정안을 확인한 뒤 Codex에 전송');
    let team = initial,
      original = '';
    const solo = button('Claude 단독', () => pick(false));
    solo.id = 'soloMode';
    solo.disabled = !policy.solo;
    if (solo.disabled) solo.title = routingUI.privateHint();
    const multi = button('멀티 세션 협업', () => pick(true));
    multi.id = 'teamMode';
    multi.prepend(icon('route'));
    line.append(solo, multi);
    const usage = elem('div', 'teamUsage');
    usage.title =
      '미반영 요청과 진행 중인 협업의 보호분을 뺀 예상 잔여량입니다. 전송 직전에 다시 확인합니다.';
    let selectedPlan;
    function report(plan) {
      selectedPlan = plan;
      if (!team) return;
      const descriptions = [];
      const now = Date.now();
      for (const [service, name] of [
        ['claude', 'Claude'],
        ['codex', 'Codex'],
      ]) {
        // Keep sample observations on the same clock tick as this report.
        const view = subscriptions.quota(service, now);
        const fresh =
          view.rows.length &&
          view.rows.every(
            (x) => x.status === 'fresh' && x.reset > now && now >= x.at && now - x.at < 600000
          );
        const label = fresh
          ? view.rows.map((x) => x.label + ' ' + Math.floor(x.left) + '%').join(' · ')
          : '';
        let note = '',
          low = false;
        if (!fresh || view.unverified) {
          note =
            service === 'claude'
              ? policy.publicOnly
                ? '같은 Gmail 프로필로 개인 프로젝트에서 한도 보호를 켜고 사용량을 확인하세요.'
                : '최근 한도 확인 필요'
              : '시작 시 한도 확인';
        } else if (plan) {
          const initial = service === 'claude' ? 2 : plan.builders + 2;
          if (!WeaveRunway.fitsDelegation(view, initial)) {
            low = true;
            note =
              service === 'codex' && initial === 4 && WeaveRunway.fitsDelegation(view, 3)
                ? '구현 1세션분 예상'
                : '첫 검토 여유 부족';
          } else if (plan.extra && !WeaveRunway.fitsDelegation(view, plan[service])) {
            low = true;
            note = '재검토 여유 부족';
          } else note = plan.extra ? '재검토까지 여유 예상' : '첫 검토 여유 예상';
        }
        const held = subscriptions.holdText(view);
        descriptions.push({ name, label, note, low, held });
      }
      const stamp = JSON.stringify(descriptions);
      if (usage.dataset.stamp === stamp) return;
      usage.dataset.stamp = stamp;
      usage.replaceChildren();
      for (const { name, label, note, low, held } of descriptions) {
        const status = node('span', low ? 'amber' : '', note);
        const row = elem('div', 'quotaAdvice', node('b', '', name), node('span', '', label), status);
        if (held) row.append(node('small', 'quotaHold', held));
        usage.append(row);
      }
    }
    const settings = button('계정·업무 설정', configure, 'tiny');
    settings.id = 'unitRouting';
    const destination = node('span');
    const context = elem(
      'div',
      'unitContext',
      node('strong', '', policy.scope),
      node('span', '', policy.account),
      destination,
      settings
    );
    let lastRoute = policy.stamp;
    el.updateQuota = () => {
      const stamp = route().stamp;
      if (lastRoute !== stamp || el.previewExpired?.()) {
        lastRoute = stamp;
        change();
      } else report(selectedPlan);
    };
    el.append(context, line, gate, usage);
    function paint() {
      multi.setAttribute('aria-pressed', String(team));
      solo.setAttribute('aria-pressed', String(!team));
      show(gate, team && policy.ready);
      show(usage, team && policy.ready);
      box.disabled = policy.work;
      if (policy.work) box.checked = true;
      destination.textContent = !team
        ? 'Codex 전송 없음'
        : !policy.ready
          ? '협업 보류'
          : policy.work
            ? '개인 Codex · 검토한 범위만'
            : '개인 Codex';
      description.className = 'muted';
      if (!team && !policy.solo) {
        description.className = 'amber';
        description.textContent = routingUI.privateHint();
        return;
      }
      if (team && !policy.ready) {
        description.className = 'amber';
        description.textContent = policy.mismatch
          ? '회사 Claude로 협업하려면 회사 업무로 설정하고 공유할 범위를 따로 확인하세요.'
          : '협업하려면 계정·업무 설정에서 업무 구분과 Claude 계정을 먼저 확인하세요.';
        return;
      }
      if (policy.publicOnly) {
        description.textContent =
          '개인 Claude와 개인 Codex에 모두 공유해도 되는 자료만 선택하세요. 내부 작업에는 회사 Claude가 필요합니다.';
        return;
      }
      if (policy.work) {
        description.textContent = team
          ? '목표와 제약은 회사 Claude에만 보냅니다. 선택한 파일과 공개 지시는 개인 Codex에도 전달됩니다.'
          : '목표, 제약과 파일을 현재 Claude 계정에 보내도 되는지 확인하세요. 외부 공유가 허용된 작업만 멀티 세션 협업을 선택하세요.';
        return;
      }
      description.textContent = team
        ? example
          ? 'Claude가 배정과 종합을, Codex가 구현과 두 독립 검토를 맡는 예시입니다.'
          : 'Claude가 배정과 종합을, Codex가 구현과 두 독립 검토를 맡습니다. 목표, 제약, 선택한 파일과 변경안이 두 서비스에 전달됩니다.'
        : original;
    }
    function pick(on) {
      if (on === team) return;
      team = on;
      paint();
      change();
    }
    return {
      el,
      report,
      hint(s) {
        original = s;
        paint();
        return description;
      },
      get team() {
        return team;
      },
      get checkpoint() {
        return team && (policy.work || box.checked);
      },
      get shared() {
        return team && policy.work;
      },
      get unit() {
        return !team ? 'private' : policy.work ? 'shared' : 'personal';
      },
    };
  }
  // A ticket belongs to one foreground form. Never persist it, put it in
  // the DOM, reuse it across projects, or display a late preview response.
  function clearance(owner, selection, current, change, publicOnly) {
    const el = node('section', 'unitClearance'),
      share = node('input'),
      brief = node('textarea'),
      manifest = node('section'),
      approval = node('input'),
      warning = node('small', 'amber');
    el.id = 'unitClearance';
    share.type = approval.type = 'checkbox';
    share.id = 'unitShare';
    brief.id = 'unitBrief';
    brief.maxLength = 600;
    brief.rows = 2;
    brief.placeholder = '예) 중복 요청이 들어와도 결과가 한 번만 저장되는지 검증해 주세요.';
    manifest.id = 'unitManifest';
    approval.id = 'unitApprove';
    warning.setAttribute('role', 'alert');
    const recipients = publicOnly ? '개인 Claude와 개인 Codex' : '개인 Codex';
    const approve = elem(
      'label',
      'teamGate',
      approval,
      '지시와 파일의 이름·내용을 검토했습니다. 민감 정보가 없고 ' + recipients + ' 전송이 허용됩니다.'
    );
    let epoch = 0,
      busy = false,
      ticket = null,
      expires = 0,
      signature = '';
    const request = () => ({ names: [...selection()], brief: brief.value.trim() });
    const expired = () => !!ticket && Date.now() >= expires;
    const matches = () =>
      !!ticket && !expired() && share.checked && signature === JSON.stringify(request());
    function reset() {
      epoch++;
      busy = false;
      ticket = null;
      signature = '';
      approval.checked = false;
      manifest.replaceChildren();
      show(manifest, false);
      warning.textContent = '';
    }
    function clear() {
      reset();
      share.checked = false;
    }
    const preview = button(
      '전송 범위 미리보기',
      async () => {
        if (!current() || preview.disabled || busy) return;
        reset();
        const id = epoch,
          req = request();
        busy = true;
        change();
        try {
          const result = await owner.unitPreview(req);
          if (id !== epoch || !current() || JSON.stringify(req) !== JSON.stringify(request())) return;
          if (
            !result?.ticket ||
            !Array.isArray(result.files) ||
            result.files.length !== req.names.length ||
            !req.names.every((n) =>
              result.files.some((f) => f.name === n && typeof f.content === 'string')
            )
          )
            throw Error('선택한 파일과 미리보기가 일치하지 않습니다. 다시 확인하세요.');
          // The host enforces its own deadline and rechecks the file bytes.
          expires = Date.now() + 5 * 60 * 1000;
          const timer = node('span', 'deadline mono', '남은 시간 5:00');
          timer.dataset.until = String(expires);
          manifest.append(
            node(
              'strong',
              '',
              recipients +
                ' · ' +
                result.files.length +
                '개 파일 · ' +
                result.bytes.toLocaleString('ko-KR') +
                ' B'
            ),
            timer,
            node('pre', 'unitBriefText', req.brief)
          );
          for (const f of result.files) {
            const text = node('pre', 'mono', f.content);
            text.tabIndex = 0;
            text.setAttribute('aria-label', f.name + ' 원문');
            const details = elem('details', '', node('summary', 'mono', f.name), text);
            details.open = true;
            manifest.append(details);
          }
          manifest.append(
            muted(
              (publicOnly
                ? '개인 Claude가 이 지시와 파일로 계획하고 변경안과 검토 결과를 종합합니다. '
                : '') +
                '각 Codex 구현자는 담당 파일만, 두 검토자는 선택 파일 전체의 변경 결과와 편집 내역을 받습니다. Claude의 계획 문장은 Codex에 전달하지 않습니다.'
            ),
            approve
          );
          ticket = result.ticket;
          signature = JSON.stringify(req);
          show(manifest);
          manifest.scrollIntoView({ block: 'start' });
        } catch (err) {
          if (id === epoch && current()) warning.textContent = err.message;
        } finally {
          if (id === epoch && current()) {
            busy = false;
            change();
          }
        }
      },
      'tiny'
    );
    preview.id = 'unitPreview';
    el.append(
      elem('label', 'teamGate', share, '회사에서 외부 공유를 허용한 독립 작업입니다.'),
      elem(
        'label',
        'setupLabel',
        node('b', '', publicOnly ? 'Claude · Codex 공통 공개 지시' : 'Codex 공개 지시'),
        brief
      ),
      muted(
        '회사명, 고객 정보, 내부 도메인, 비밀값을 제거하세요. 선택한 파일의 경로와 원문도 전송 대상입니다.'
      ),
      elem('div', 'unitPreviewRow', preview, muted('미리보기는 모델을 호출하지 않습니다.')),
      warning,
      manifest
    );
    share.onchange = brief.oninput = () => {
      reset();
      change();
    };
    approval.onchange = change;
    reset();
    return {
      el,
      reset,
      clear,
      expired,
      update(enabled, pending) {
        show(el, enabled);
        if (!enabled) return;
        if (expired()) {
          reset();
          warning.textContent = '전송 범위 확인이 만료됐습니다. 다시 미리 보세요.';
        } else if (ticket && !matches()) reset();
        share.disabled = pending;
        brief.disabled = !share.checked || pending;
        preview.disabled =
          pending || busy || !share.checked || !brief.value.trim() || !selection().size;
        preview.textContent = busy ? '확인 중…' : ticket ? '미리보기 갱신' : '전송 범위 미리보기';
        approval.disabled = pending;
      },
      approved: () => matches() && approval.checked && current(),
      next() {
        if (busy) return '전송 범위 확인 중';
        if (!selection().size) return '대상 파일 선택';
        if (!share.checked) return '외부 공유 허용 여부 확인';
        if (!brief.value.trim()) return '공개 지시 입력';
        if (!matches()) return '전송 범위 미리보기';
        return approval.checked ? '범위 확인 완료' : '전송 범위 확인 필요';
      },
      request: () => ({ brief: brief.value.trim(), ticket }),
    };
  }
  function rows(d) {
    return [
      ...d.assignments.map((a) => ['구현 ' + a.slot, a.task, a.files.join(' · ')]),
      ['코드 검토', d.audit],
      ['테스트 검토', d.verify],
    ];
  }
  function assignments(parent, r) {
    const d = r.nodes.plan.data;
    if (boardRun.unit === 'shared')
      parent.append(
        muted('Claude의 내부 배정안입니다. Codex에는 역할별 파일 범위와 확인한 공개 지시만 전달됩니다.')
      );
    const grid = elem('div', 'teamTasks');
    for (const [name, task, files] of rows(d)) {
      const card = elem('div', 'teamTask', node('b', '', name), node('span', '', task));
      if (files) card.append(node('small', 'mono', files));
      grid.append(card);
    }
    parent.append(grid);
  }
  function sessions(parent, n) {
    const box = elem('section', 'workerOutcomes');
    for (const s of n.sessions) {
      box.append(
        elem(
          'div',
          '',
          node('b', '', 'Codex ' + s.slot + ' · ' + stateLabels[s.state]),
          node('span', '', s.data?.summary || s.task),
          node('small', 'mono', s.files.join(' · '))
        )
      );
    }
    parent.append(box);
  }
  function review(box, content, b) {
    const d = b.nodes.plan.data;
    content.append(
      node('span', 'teamPill', '배정 승인 대기'),
      node('h2', '', '이 배정으로 진행할까요?'),
      node('p', '', d.summary),
      node('strong', 'review-title', '완료 기준')
    );
    const list = node('ul', 'teamCriteria');
    for (const s of d.criteria) list.append(node('li', '', s));
    content.append(list);
    if (b.unit === 'shared') {
      content.append(
        elem(
          'section',
          'unitReview',
          node('b', '', '개인 Codex · 공개 지시'),
          node('p', '', b.brief),
          node('small', 'mono', b.names.join(' · ')),
          muted(
            '구현은 담당 파일로, 검토는 선택한 전체 변경안으로 제한합니다. 내부 목표와 제약, Claude의 배정 문장은 제외합니다.'
          )
        )
      );
    }
    content.append(
      node(
        'p',
        '',
        example
          ? '오프라인 예시입니다. 승인하면 각 세션의 작업 과정을 재생합니다.'
          : 'Codex 전송 전입니다. 10분 안에 승인하면 원본과 계정을 다시 확인하고 이번 종합 판단까지 두 구독의 여유를 확보합니다.'
      )
    );
    const remain = node('span', 'deadline mono');
    remain.dataset.until = String(b.approveBy);
    content.append(remain);
    deskUI.tick();
    function canRelease() {
      const policy = route();
      return policy.ready && b.unit === (policy.work ? 'shared' : 'personal');
    }
    const go = glyphBtn(
      'play',
      '배정 승인 후 진행',
      () => {
        if (b.id === boardRun?.id && boardRun.awaiting && canRelease()) return api.continueTeam(b.id);
        drawBoard();
      },
      'primary wide'
    );
    go.id = 'releaseTeam';
    go.disabled = !canRelease();
    if (go.disabled)
      content.append(
        muted('현재 계정과 업무 범위에서 이 배정을 사용할 수 없습니다. 중단한 뒤 새 작업을 시작하세요.')
      );
    box.append(
      elem(
        'div',
        'judge-actions',
        go,
        glyphBtn('stop', '협업 중단', () => api.halt(b.id), 'wide')
      )
    );
  }
  function chart(r) {
    const run = boardRun,
      root = $('flowmap'),
      d = r.nodes.plan.data;
    const slots = d?.assignments || [{ slot: 1, files: [] }];
    const defs = [
      { k: 'plan', title: '작업 배정', x: 11, y: 50, lead: true },
      ...slots.map((a, i) => ({
        k: 'build',
        title: slots.length > 1 ? '구현 ' + (i + 1) : '구현',
        sub: a.files[0]?.split('/').pop(),
        x: 37,
        y: slots.length === 1 ? 50 : i ? 76 : 24,
        slot: i,
      })),
      { k: 'audit', title: '코드 검토', x: 63, y: 24 },
      { k: 'verify', title: '테스트 검토', x: 63, y: 76 },
      { k: 'decide', title: '종합 판단', x: 89, y: 50, lead: true },
    ];
    const svg = (tag) => document.createElementNS('http://www.w3.org/2000/svg', tag);
    const links = svg('svg');
    links.setAttribute('viewBox', '0 0 1000 200');
    links.setAttribute('preserveAspectRatio', 'none');
    links.setAttribute('aria-hidden', 'true');
    for (const a of defs)
      for (const b of defs) {
        if (b.x - a.x !== 26) continue;
        // The middle barrier joins both proposals before fanning out to the reviewers.
        const line = svg('path'),
          mid = (a.x + b.x) * 5;
        const from = a.x * 10,
          to = b.x * 10,
          ay = a.y * 2,
          by = b.y * 2;
        line.setAttribute(
          'd',
          'M ' +
            from +
            ' ' +
            ay +
            ' H ' +
            (mid - 38) +
            ' C ' +
            (mid + 9) +
            ' ' +
            ay +
            ' ' +
            (mid - 9) +
            ' ' +
            by +
            ' ' +
            (mid + 38) +
            ' ' +
            by +
            ' H ' +
            to
        );
        const status = r.nodes[b.k].state;
        line.setAttribute(
          'class',
          status === 'running' ? 'flowing' : status === 'done' ? 'done-line' : 'sleep'
        );
        links.append(line);
      }
    root.append(links);
    for (const a of defs) {
      const n = r.nodes[a.k].sessions?.[a.slot] || r.nodes[a.k];
      const flag = n.data?.verdict;
      const label = flag
        ? verdictLabels[flag]
        : run.awaiting && a.k === 'plan'
          ? '승인 대기'
          : stepStatus(r, n);
      const b = button(
        '',
        () => {
          if (a.k === 'build') {
            const own = slots[a.slot].files;
            const index = r.diffs.findIndex((d) => own.includes(d.name));
            if (index !== -1) chosenFile = index;
            else {
              chosenRole = a.k;
              boardPage = 'plan';
              drawBoard();
              return;
            }
          }
          tabDetails(a.k);
        },
        'teamNode'
      );
      b.style.left = a.x + '%';
      b.style.top = a.y + '%';
      b.dataset.step = a.k;
      b.dataset.state = flag || n.state;
      b.dataset.owner = a.lead ? 'claude' : 'codex';
      const focused =
        chosenRole === a.k &&
        (a.k !== 'build' || slots[a.slot].files.includes(r.diffs[chosenFile]?.name));
      b.setAttribute('aria-pressed', String(focused));
      b.title = n.data?.summary || n.task || flowLib.roles[a.k].task;
      b.append(
        elem('span', 'teamOwner', icon(roleIcon[a.k]), a.lead ? 'Claude' : 'Codex'),
        node('strong', '', a.title),
        node('span', 'teamStatus', label)
      );
      if (a.sub) b.append(node('small', 'mono', a.sub));
      root.append(b);
    }
    $('mapLegend').textContent =
      (example ? '예시 · ' : '') +
      (run.awaiting
        ? '코드 전송 전'
        : d
          ? 'v' + r.round + ' · Codex ' + (slots.length + 2) + '개 역할'
          : '담당 배정 중') +
      ' · Claude 지휘';
    const metrics = [
      ['clock', '경과', fmtDuration((run.end || Date.now()) - run.started)],
      ['route', 'Claude', run.counts.claude + '회'],
      ['code', 'Codex', run.counts.codex + '회'],
      [
        'bolt',
        example ? 'Claude 예시' : 'Claude 보고',
        money(run.spent) + (run.unpriced ? ' + 미보고' : ''),
      ],
    ];
    $('mapFoot').replaceChildren(
      ...metrics.map(([i, k, v]) =>
        elem('div', 'metric', icon(i), node('span', '', k), node('b', 'mono', v))
      )
    );
  }
  return { mode, chart, assignments, sessions, review, clearance, route };
})();
