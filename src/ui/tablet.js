'use strict';

// One more way into this workspace. Keys never write to a PTY, send a
// prompt or infer an approval from terminal text. Those belong to each view.
const tabletUI = (() => {
  const bar = $('tabletKeys');
  let enabled = !window.desk &&
    (location.hash === '#tablet' || document.body.hasAttribute('data-tablet-preview'));
  let latest, link;
  const drafts = new WeakMap();
  const cells = new Map();
  const tabButton = $('openTower');
  const towerCount = $('towerCount');
  function tower(info) {
    link = info;
    const live = enabled && !!link && !example;
    show(tabButton, live);
    document.body.classList.toggle('inTower', !!link?.visible);
    tabButton.setAttribute('aria-pressed', String(!!link?.visible));
    show(towerCount, live && (link.status === 'failed' || link.status === 'loading' || link.waiting > 0));
    putText(towerCount, !live ? '' : link.status === 'failed' ? '!' : link.status === 'loading' ? '…' :
      link.waiting > 99 ? '99+' : (link.waiting || ''));
    tabButton.title = !link?.connected ? 'Centaur Tower 연결' : link.status === 'failed'
      ? '관제탑 연결 확인 필요' : link.visible ? '작업실로 돌아가기' : '관제탑 열기';
    $('towerManage')?.refresh?.();
  }
  function pair() {
    const input = node('input');
    input.type = 'password';
    input.id = 'towerLink';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.maxLength = 220;
    input.placeholder = 'http://127.0.0.1:…/#ticket=…';
    input.setAttribute('aria-label', '관제탑 일회용 링크');
    const source = api;
    const join = button('관제탑 열기', async () => {
      if (source !== api || !input.isConnected || !$('dialog').open || join.disabled) return;
      const value = input.value.trim();
      if (!value) return tell('이 PC의 관제탑에서 새 링크를 복사해 붙여넣으세요.');
      join.disabled = true;
      input.value = '';
      try {
        const opened = await source.tower({ op: 'connect', value });
        if (opened && source === api && input.isConnected) leaveDialog();
      } finally {
        join.disabled = false;
      }
    }, 'primary');
    join.id = 'towerJoin';
    modal('Centaur Tower 연결', [
      node('p', '', '이 PC에서 실행한 관제탑의 보기 → 태블릿 관제 → 위브 연결에서 일회용 링크를 만드세요. 다른 사람이 보낸 주소는 열지 마세요.'),
      input,
      node('small', 'muted', '관제탑의 세션과 지시·승인 권한을 가진 화면이 열립니다. 화면을 오갈 때 초안을 유지합니다. 연결을 끊거나 위브를 종료하면 이 화면의 초안도 사라집니다.'),
    ], [join]);
    input.focus();
  }
  // The offline file has no native host or ticket input.
  if (!window.desk) tabButton.remove();
  else on('openTower', () => {
    if (!enabled || !link || example) return;
    if (!link.connected) return pair();
    return api.tower({ op: link.visible ? 'hide' : 'show' });
  });
  function enable(next) {
    if (enabled === next) return;
    enabled = next;
    tower(link);
    document.body.classList.toggle('tablet', next);
    if (latest) sync(...latest);
    if (!next && api) drafts.delete(api);
    requestFit();
  }
  function key(id, symbol, label, run) {
    const b = button('', () => {
      if (!enabled || !state || $('dialog').open || link?.visible) return;
      workUI.cancelJump();
      return run();
    });
    b.id = 'tablet' + id;
    const heading = node('span', 'tabletName', label);
    heading.prepend(icon(symbol));
    const hint = node('small');
    cells.set(id, hint);
    b.append(heading, hint);
    bar.append(b);
    return b;
  }
  function count(b) {
    const n = node('b');
    b.firstElementChild.append(n);
    return n;
  }
  const decisions = count(key('Decide', 'review', '내 차례', () => deskUI.inbox(true, '', 'decide')));
  const projects = count(key('Sessions', 'stack', '작업', () => sessionUI.open()));
  key('Git', 'branch', '변경', () => switchTab('git'));
  key('Verify', 'test', '검증', () => switchTab('validation'));
  key('Handoff', 'route', '인계', () => handoff());
  key('Terminal', 'terminal', '터미널', () => switchTab('term'));
  key('Write', 'pen', '지시 초안', () => monitor.draft('', { instruction: true }));
  const review = node('button');
  review.id = 'tabletPermission';
  review.hidden = true;
  bar.append(review);
  document.body.classList.toggle('tablet', enabled);

  // Read the same ordered list that this key opens. Session changes can
  // arrive separately from the project roster and its terminal signals.
  function mine(n, first) {
    signal('Decide', first?.title || '검토 없음');
    putText(decisions, n > 99 ? '99+' : String(n));
    decisions.parentElement.parentElement.classList.toggle('waiting', n > 0);
  }

  function sync(list, name) {
    latest = [list, name];
    show(bar, enabled && !!state);
    if (!enabled) return;
    const active = list.items.filter((p) => p.active).length;
    signal('Sessions', active ? active + '개 연결' : '연결 없음');
    update();
    putText(projects, String(list.items.length));
  }

  function signal(id, text) {
    const tip = cells.get(id);
    putText(tip, text);
    if (tip.title !== text) tip.title = text;
  }

  // A comparison can pass while the working files are still the original.
  // Use the same assessment on the key and in the compose dialog.
  function assessment() {
    const check = state.checks?.[0];
    if (!check) return { label: '위브 기록 없음' };
    const unapplied = check.status === 'passed' && state.testMatch === 'original';
    const stale = check.status === 'stale' ||
      (check.status === 'passed' && state.testMatch !== 'target');
    const summary = (check.runId ? '비교 · ' : '') + WeaveChecks.summary(check);
    const label = unapplied ? '변경안 미적용' : stale ? '근거 재확인' : summary;
    return { check, label, summary, stale, unapplied };
  }

  function update() {
    if (!enabled || !state) return;
    const { check, label, stale } = assessment();
    const proof = WeaveCriteria.summary(state);
    const statuses = {
      ready: '입력 대기', busy: '작업 중', approval: '승인 대기',
      started: '시작 중', ending: '종료 중', failed: '오류', checking: '확인 중', held: '보류',
    };
    const target = isCodex() ? 'Codex' : 'Claude';
    signal('Git', repo.branch || repo.files.length ? '파일 ' + repo.files.length + '개' : 'Git 확인');
    signal('Verify', label);
    $('tabletVerify').classList.toggle('waiting',
      !!stale || (!!check && !['passed', 'running'].includes(check.status)));
    signal('Handoff', proof.total ? '기준 ' + proof.verified + '/' + proof.total : '인계문 검토');
    signal('Terminal', !state.active ? '연결 전' : state.inputBlocked ? '입력 제한' :
      statuses[state.phase] || '상태 확인');
    signal('Write', readDraft() ? '작성 중 · ' + target : target);
  }

  function settings() {
    const open = button(enabled ? '태블릿 모드 · 배치와 해제' : '태블릿 모드 · 켜기와 배치', async () => {
      const source = api;
      const displays = example ? [] : await source.tablet({ op: 'list' });
      if (source !== api || !$('dialog').open || !open.isConnected) return;
      const panel = node('div');
      panel.id = 'tabletLayout';
      const select = node('select');
      select.setAttribute('aria-label', 'Windows 확장 화면');
      const choose = (id, label, op, place = false) => {
        const action = button(label, async () => {
          if (action.disabled || !panel.isConnected || !$('dialog').open || source !== api) return;
          if (example) enable(op !== 'off');
          else await source.tablet(place ? { op, target: select.value } : { op });
          if (source === api && panel.isConnected) leaveDialog();
        });
        action.id = 'tablet' + id;
        return action;
      };
      panel.append(node('p', '', example
        ? '예시에서는 터치 키와 지시 초안을 체험할 수 있습니다. 창은 이동하지 않습니다.'
        : '탭을 Windows 확장 화면으로 연결한 뒤 화면 채우기를 선택하세요. 위브 상단에서 관제탑과 작업실을 오갈 수 있습니다. 모드를 끄면 처음 위치로 돌아갑니다.'));
      if (displays.length) {
        displays.forEach((d, i) => {
          const title = [d.label || '화면 ' + (i + 1), d.width + ' × ' + d.height, d.scale && d.scale + '%', d.current && '현재 창']
            .filter(Boolean).join(' · ');
          select.add(new Option(title, d.target, false, d.current));
        });
        const left = choose('Left', '왼쪽에 위브', 'left', true);
        const right = choose('Right', '오른쪽에 위브', 'right', true);
        const whole = choose('Whole', '화면 채우기', 'whole', true);
        const hint = node('small', 'muted');
        const size = () => {
          const d = displays[select.selectedIndex];
          left.disabled = right.disabled = !d?.split;
          whole.disabled = !d?.whole;
          hint.textContent = d?.split
            ? '나머지 공간에 관제탑 브라우저를 놓으세요. 다른 앱은 옮기지 않습니다.'
            : d?.whole ? '나란히 쓰려면 Windows 배율을 낮춰 작업 영역을 1204 × 600 이상으로 확보하세요.'
              : '작업 영역이 780 × 600보다 작습니다. Windows 배율 또는 해상도를 조정하세요.';
        };
        select.onchange = size;
        size();
        whole.classList.add('primary');
        panel.append(select, whole, left, right, hint);
      }
      const here = choose('Here', '현재 위치에서 켜기', 'here');
      const off = choose('Off', '태블릿 모드 끄기', 'off');
      if (!example && enabled && link) {
        const manage = button('', async () => {
          if (source !== api || !panel.isConnected || !$('dialog').open) return;
          if (!link?.connected) return pair();
          await source.tower({ op: 'close' });
        });
        manage.id = 'towerManage';
        const notice = node('small', 'muted', '모드를 끄려면 먼저 관제탑 연결을 끊으세요.');
        manage.refresh = () => {
          putText(manage, link?.connected ? '관제탑 연결 끊기' : '관제탑 연결');
          off.disabled = !!link?.connected;
          show(notice, off.disabled);
        };
        manage.refresh();
        panel.append(manage, notice);
      }
      modal('태블릿 모드', [panel], [enabled ? off : here]);
    });
    open.id = 'tabletSettings';
    return open;
  }

  // Scope a manually composed draft to the project's renderer, provider,
  // routing epoch and session. It is never in a saved display preference.
  function draftScope(s = state, session = s.session) {
    return JSON.stringify([s.cwd, session, s.provider, s.routing?.scope,
      s.routing?.kind, s.routing?.epoch, s.account?.state]);
  }
  function readDraft() {
    const draft = drafts.get(api);
    if (!draft) return '';
    if (draft.scope === draftScope()) return draft.text;
    drafts.delete(api);
    return '';
  }

  function suggestion(proof, { check, stale, unapplied }) {
    if (proof.blocked)
      return ['막힌 기준 ' + proof.blocked + '개', '막힌 완료 기준을 먼저 확인해 주세요. 기대값과 관측값이 어긋나는 최소 조건을 재현한 뒤, 수정과 재검증에 필요한 판단을 구분해 주세요.'];
    if (check?.status === 'failed')
      return ['테스트 실패', '첫 실패의 입력과 실제 결과를 분리하고 재현해 주세요. 원인을 좁힌 뒤 같은 검사로 완료 기준을 다시 확인해 주세요.'];
    if (unapplied)
      return ['변경안 미적용', '현재 원본과 검증에 통과한 변경안의 차이와 남은 위험을 정리해 주세요. 적용은 보류해 주세요.'];
    if (stale || proof.stale)
      return ['근거 재확인', '검증 대상과 현재 파일을 대조하고, 바뀐 부분이 영향을 주는 완료 기준과 다시 필요한 검사를 짚어 주세요.'];
    if (check?.status === 'running')
      return ['검증 중', '진행 중인 검사가 끝난 뒤 확인한 결과와 남은 판단을 구분해 주세요.'];
    if (check && check.status !== 'passed')
      return [WeaveChecks.labels[check.status], '검증을 마치지 못한 원인과 남아 있는 근거를 구분하고 재검증에 필요한 조건을 정리해 주세요.'];
    if (proof.complete)
      return ['기준 확인 완료', '완료 기준 밖에 남은 위험과 미실행 검사를 짚고, 다음 사람이 확인할 근거를 짧게 정리해 주세요.'];
    return ['완료 조건', '아직 확인하지 못한 완료 기준을 먼저 정리하고 다음 한 단계와 검증 방법을 제시해 주세요.'];
  }

  // A touch keyboard can shrink the dialog after focus. Keep just the
  // active editor visible without moving the caret or stealing focus.
  (window.visualViewport ?? window).addEventListener('resize', () => {
    const input = document.activeElement;
    if (enabled && input?.id === 'tabletDraft' && $('dialog').open)
      input.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });

  function prompts(input, { instruction, limit }) {
    if (!enabled) return null;
    const target = node('strong', 'tabletTarget');
    const owner = api;
    const scope = draftScope();
    const own = instruction && !input.value;
    if (own) input.value = readDraft();
    input.oninput = () => {
      if (!own || owner !== api || !state || draftScope() !== scope) return;
      if (input.value) drafts.set(owner, { scope, text: input.value });
      else drafts.delete(owner);
      update();
    };
    input.accepted = () => {
      if (own && drafts.get(owner)?.scope === scope && drafts.get(owner).text === input.value) {
        drafts.delete(owner);
        update();
      }
    };
    const [list, name] = latest || [];
    const project = list?.items.find((p) => p.id === list.self);
    target.textContent = [project ? name(project) : state.name, $('currentProvider').textContent,
      state.phase === 'ready' ? '입력 대기' : '세션 상태 확인 필요'].join('  ·  ');
    const keys = node('div', 'tabletPrompts');
    input.id = 'tabletDraft';
    input.setAttribute('aria-label', instruction ? '지시 초안' : '검토 메모');
    input.placeholder = '작업과 완료 조건을 적거나 위 문장을 조합하세요.';
    // Insert at the caret, preserving selected text.
    const insert = (prompt) => {
      if (!input.isConnected || owner !== api || !state || draftScope() !== scope)
        return tell('전달 대상이 바뀌었습니다. 초안을 다시 여세요.');
      const pos = input.selectionEnd;
      const text = (pos && !/\s$/.test(input.value.slice(0, pos)) ? ' ' : '') + prompt +
        (input.value[pos] && !/\s/.test(input.value[pos]) ? ' ' : '');
      if (input.value.length + text.length > limit) return tell('초안 길이를 줄인 뒤 추가하세요.');
      input.setRangeText(text, pos, pos, 'end');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.focus();
    };
    for (const [label, prompt] of [
      ['현황', '목표와 실제 변경을 대조해 완료한 일, 남은 판단, 다음 한 단계를 근거와 함께 요약해 주세요.'],
      ['설계', '구현 전에 대안과 실패 시 영향, 복구 방법을 비교하고 추천안을 제시해 주세요.'],
      ['재현', '수정 전에 최소 재현 절차와 실패하는 검사를 만들고 관측과 가설을 구분해 주세요.'],
      ['구현', '합의한 범위에서 구현하고 변경한 경로와 동작을 확인할 수 있는 근거를 남겨 주세요.'],
      ['반례', '현재 변경에서 놓친 반례와 권한 경계, 동시성 문제를 찾아 영향 순으로 검토해 주세요.'],
      ['검증', '관련 검사와 실제 사용자 동선을 확인하고 실행한 명령, 결과와 미확인 조건을 구분해 주세요.'],
    ]) {
      keys.append(button(label, () => insert(prompt)));
    }
    const proof = WeaveCriteria.summary(state);
    const result = assessment();
    const basis = node('div', 'tabletBasis');
    basis.id = 'tabletBasis';
    const first = proof.first;
    const row = (label, text) => basis.append(node('b', '', label), node('span', '', text));
    if (first) {
      row(WeaveCriteria.labels[first.status], first.title);
      if (first.note) row('기록', first.note);
    } else if (proof.total) row('기준', proof.text);
    row('검사 기록', result.check
      ? [result.summary, WeaveChecks.scope(state)].filter(Boolean).join(' · ')
      : result.label);
    // The text above is local evidence. Only a fixed suggestion enters the draft.
    const situation = suggestion(proof, result);
    const context = button(situation[0] + ' · 맞춤 문장 추가', () => insert(situation[1]));
    context.id = 'tabletContext';
    const line = node('div', 'tabletScope');
    line.append(target, context);
    const count = node('small');
    count.id = 'tabletDraftCount';
    count.setAttribute('role', 'status');
    count.setAttribute('aria-atomic', 'true');
    input.setAttribute('aria-describedby', count.id);
    const measure = () => {
      // The host and DOM both count UTF-16 code units, including whitespace.
      const n = input.value.length;
      const extra = n > limit ? ' · ' + (n - limit) + '자 초과' : '';
      putText(count, n + ' / ' + limit + '자' + extra);
      count.classList.toggle('negative', n > limit);
      input.setAttribute('aria-invalid', String(n > limit));
    };
    return { controls: [line, basis, keys], count, measure };
  }
  return { enable, tower, settings, sync, mine, update, prompts, draftScope };
})();
