'use strict';
const teamUI = (() => {
  function mode(initial, change) {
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
    const solo = button('Claude Code', () => pick(false));
    const multi = button('멀티 세션 협업', () => pick(true));
    multi.id = 'teamMode';
    multi.prepend(icon('route'));
    line.append(solo, multi);
    const usage = elem('div', 'teamUsage');
    usage.title =
      '최근 관측에서 미반영 예상 사용량과 안전 여유를 고려합니다. 실행 직전에 다시 확인합니다.';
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
          note = service === 'claude' ? '최근 한도 확인 필요' : '시작 시 한도 확인';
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
        descriptions.push({ name, label, note, low });
      }
      const stamp = JSON.stringify(descriptions);
      if (usage.dataset.stamp === stamp) return;
      usage.dataset.stamp = stamp;
      usage.replaceChildren();
      for (const { name, label, note, low } of descriptions) {
        const status = node('span', low ? 'amber' : '', note);
        usage.append(
          elem('div', 'quotaAdvice', node('b', '', name), node('span', '', label), status)
        );
      }
    }
    el.updateQuota = () => report(selectedPlan);
    el.append(line, gate, usage);
    function paint() {
      multi.setAttribute('aria-pressed', String(team));
      solo.setAttribute('aria-pressed', String(!team));
      show(gate, team);
      show(usage, team);
      description.textContent = team
        ? example
          ? 'Claude가 배정과 종합을, Codex가 구현과 두 독립 검토를 맡는 예시입니다.'
          : 'Claude가 배정과 종합을, Codex가 구현과 두 독립 검토를 맡습니다. 선택한 파일 전체와 변경안이 두 서비스에 전달됩니다.'
        : original;
    }
    function pick(on) {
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
        return team && box.checked;
      },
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
    content.append(
      list,
      node(
        'p',
        '',
        example
          ? '오프라인 예시입니다. 승인하면 각 세션의 작업 과정을 재생합니다.'
          : 'Codex에 선택한 파일을 보내기 전입니다. 10분 이내에 결정하세요. 한도와 원본을 다시 확인합니다.'
      )
    );
    const remain = node('span', 'deadline mono');
    remain.dataset.until = String(b.approveBy);
    content.append(remain);
    deskUI.tick();
    const go = glyphBtn('play', '배정 승인 후 진행', () => api.continueTeam(b.id), 'primary wide');
    go.id = 'releaseTeam';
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
          : stateLabels[n.state];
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
  return { mode, chart, assignments, sessions, review };
})();
