'use strict';
const isCodex = () => state?.provider === 'codex';
const subscriptions = (() => {
  const names = { claude: 'Claude Code', codex: 'Codex' };
  const provider = () => (isCodex() ? 'codex' : 'claude');
  const fmt = (ms) =>
    new Date(ms).toLocaleString('ko-KR', {
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  const drafts = new WeakMap();
  const group = (cls, ...els) => {
    const n = node('div', cls);
    n.append(...els);
    return n;
  };
  const hide = () => $('dialog').close();
  function account() {
    if (!info.codex) return 'codex.exe 설치 필요';
    if (state.checking) return '로그인 확인 중';
    const a = state.account;
    if (a?.state === 'connected')
      return !a.plan || a.plan === 'ChatGPT' ? 'ChatGPT · 로그인됨' : 'ChatGPT · ' + a.plan;
    return (
      { login: 'ChatGPT 로그인 필요', unsupported: '개인 ChatGPT 계정 확인', changed: '계정 변경됨' }[
        a?.state
      ] || 'ChatGPT · 확인 전'
    );
  }
  function quota(k, now = Date.now()) {
    // Dashboard, team planner and project autopilot share one pair of readings.
    const measured = k === provider() ? state.flight?.view : state.otherQuota;
    return measured || WeaveRunway.project({ provider: k }, 15, now);
  }
  const directing = () => state.director?.armed || state.director?.busy;
  // The displayed balance has already deducted the undispatched stages.
  // Keep this separate from requests already sent but not yet observed.
  function holdText(view) {
    const held = view.rows
      .filter((r) => r.held > 0)
      .map((r) => r.label + ' ' + Number(r.held.toFixed(2)) + '%p');
    if (!held.length) return '';
    return '협업 보호분 ' + held.join(' · ') + ' 차감 · 안전 여유 ' + view.reserve + '%';
  }
  function meter(r) {
    const fresh = r.status === 'fresh' && Date.now() < r.reset && Date.now() - r.at < 600000;
    const b = node('b');
    b.style.width = (fresh ? r.left : 0) + '%';
    const status = fresh
      ? Math.floor(r.left * 10) / 10 + '%'
      : r.status === 'unknown'
        ? '미수신'
        : '재확인';
    return group(
      'subMeter',
      group('subLine', node('span', '', r.label + ' 잔여'), node('strong', '', status)),
      group('subTrack', b),
      node(
        'small',
        '',
        fresh
          ? fmt(r.reset) +
              ' 초기화 예정' +
              (r.pending ? ' · 미반영 ' + Number(r.pending.toFixed(2)) + '%p 차감' : '')
          : '새 관측값 대기'
      )
    );
  }
  function card(k) {
    const codex = k === 'codex',
      current = k === provider(),
      restricted = codex ? !routingUI.direct() : !routingUI.privateClaude();
    const title = group(
      'subLine',
      node('strong', '', names[k]),
      node(
        'span',
        'subTag',
        restricted
          ? '핵심 세션 차단'
          : current
            ? '선택됨'
            : state.otherSession
              ? '이어가기 가능'
              : '새 대화'
      )
    );
    const selected = node('section', 'subCard');
    selected.dataset.selected = current;
    const status = codex
      ? account()
      : info.claude
        ? example
          ? 'ConPTY · 예시'
          : 'CLI · ConPTY'
        : 'claude.exe 설치 필요';
    const view = quota(k);
    selected.append(title, node('span', 'subStatus', status), ...view.rows.map(meter));
    const held = holdText(view);
    if (held) selected.append(node('small', 'subFoot', held));
    const actions = group('subActions');
    if (!current) {
      const pick = button(names[k] + ' 선택', async () => {
        const owner = api;
        await owner.provider(k);
        if (owner === api && $('subPanel')) render();
      });
      pick.id = 'choose-' + k;
      pick.disabled = !!(
        state.active ||
        state.checking ||
        state.flight?.armed ||
        directing() ||
        state.coach?.status === 'working'
      );
      actions.append(pick);
    } else {
      const widget = codex
        ? button('구독 확인', async () => {
            await api.refreshAccount();
            tell(example ? '예시 한도를 갱신했습니다.' : 'ChatGPT 구독 상태를 확인했습니다.');
          })
        : button('한도와 자동 진행', () => {
            hide();
            flightUI.open();
          });
      widget.id = 'checkSubscription';
      widget.disabled =
        codex &&
        (!info.codex ||
          state.checking ||
          state.flight?.armed ||
          (state.active && state.phase !== 'ready'));
      actions.append(widget);
    }
    selected.append(actions);
    return selected;
  }
  function render() {
    const panel = $('subPanel');
    if (!panel) return;
    const old = document.activeElement.id;
    const block = directing() || state.flight?.armed || state.active;
    const intro = group(
      'subHead',
      node('strong', '', state.name),
      node('span', '', example ? '오프라인 예시 · 모의 사용량' : '이 프로젝트의 핵심 세션')
    );
    const guide = group(
      'subGuide',
      icon('lock'),
      group(
        '',
        node(
          'strong',
          '',
          directing()
            ? '자동 개입을 중지하고 세션을 종료하면 구독을 바꿀 수 있습니다.'
            : block
              ? '세션을 종료하면 구독을 바꿀 수 있습니다.'
              : '목표와 검증 근거는 프로젝트에 남습니다.'
        ),
        node(
          'p',
          '',
          '대화, 자동 복귀 지점과 학습은 구독별로 분리합니다. 다른 구독으로 대화나 요청을 자동 전송하지 않습니다.'
        )
      )
    );
    panel.replaceChildren(
      intro,
      routingUI.summary(),
      group('subGrid', card('claude'), card('codex')),
      guide
    );
    if (isCodex()) {
      const text = !routingUI.direct()
        ? '핵심 세션은 개인 업무에서만 가능합니다. 회사 업무에서는 Claude Code를 선택하고 위임 검토에서 공유할 단위를 확인하세요.'
        : state.account?.state === 'connected'
          ? 'Codex는 ChatGPT 로그인으로 실행됩니다. 모델과 계정 설정에 따라 크레딧을 사용할 수 있습니다. 협업을 지휘하려면 Claude Code를 선택하고 위임 검토에서 새 작업을 여세요.'
          : 'PowerShell에서 codex login을 실행하고 ChatGPT로 로그인한 뒤 구독 확인을 누르세요. CLI를 새로 설치했다면 Weave를 다시 시작하세요.';
      panel.append(node('p', 'subFoot', text));
      if (state.problem) panel.append(node('p', 'subError', state.problem));
    } else
      panel.append(
        node(
          'p',
          'subFoot',
          routingUI.privateClaude()
            ? '한도 보호를 켠 Claude 세션에서 사용량을 확인하세요. 위임 검토에서 협업을 시작합니다. 내부용 작업은 승인된 회사 Claude로만 진행하세요.'
            : routingUI.privateHint() +
                (state.routing?.scope === 'work' && state.routing?.kind === 'personal'
                  ? ' 개인 계정으로는 위임 검토에서 공유 승인한 단위만 진행할 수 있습니다.'
                  : '')
        )
      );
    const actions = [];
    if (state.otherSession)
      actions.push(
        button('인계문 검토', () => {
          hide();
          handoff();
        })
      );
    if (directing())
      actions.push(
        button('자동 개입 중지', () => api.director({ op: 'stop', revision: state.director.revision }))
      );
    else if (state.flight?.armed) actions.push(button('자동 진행 해제', () => api.autopilot(false)));
    else if (state.active) actions.push(button('세션 종료', () => api.stop()));
    if (!block) {
      for (const resume of state.session ? [true, false] : [false]) {
        const go = button(
          resume ? '최근 대화 이어가기' : '새 세션 시작',
          () => {
            hide();
            switchTab('term');
            return begin(resume);
          },
          resume || !state.session ? 'primary' : ''
        );
        go.disabled =
          !!state.checking ||
          !info[provider()] ||
          (isCodex() ? !routingUI.direct() : !routingUI.privateClaude());
        actions.push(go);
      }
    } else actions.push(button('작업실로 돌아가기', hide, 'primary'));
    $('actions').replaceChildren(...actions);
    if (old && $(old) && panel.contains($(old))) $(old).focus({ preventScroll: true });
  }
  function open() {
    if (!state) return;
    const panel = node('div');
    panel.id = 'subPanel';
    modal('구독과 사용량', [panel]);
    render();
  }
  async function draft(message) {
    if (!isCodex() && !routingUI.privateClaude()) throw Error(routingUI.privateHint());
    const owner = api, codex = isCodex(), session = state.session, field = $('demoInput');
    const check = () => {
      if (owner !== api || session !== state?.session || codex !== isCodex())
        throw Error('세션이 바뀌었습니다. 전달 대상을 다시 확인하세요.');
      if ((codex || example) && field.value.trim()) throw Error('작성 중인 입력을 먼저 정리하세요.');
    };
    check();
    const result = await owner.draft(message);
    if (codex && typeof result === 'string') {
      check();
      field.value = result;
    }
    return !!result;
  }
  function sync(last) {
    routingUI.sync();
    const codex = isCodex(),
      name = names[provider()];
    if (last && last.provider !== state.provider) {
      const saved = drafts.get(api) || {};
      saved[last.provider] = $('demoInput').value;
      drafts.set(api, saved);
      $('demoInput').value = saved[provider()] || '';
    }
    document.body.classList.toggle('codex-mode', codex);
    show($('subscriptions'));
    $('currentProvider').textContent = codex
      ? name
      : { personal: 'Claude · Gmail', company: 'Claude · 회사' }[state.routing?.kind] || name;
    $('subscriptions').dataset.scope = state.routing?.scope || 'unset';
    $('terminalProvider').textContent = name;
    $('term').setAttribute('aria-label', name + ' 터미널');
    $('cli').textContent = codex ? account() : info.version || 'CLI 미연결';
    $('demoSubmit').disabled =
      codex && (state.inputBlocked || state.phase !== 'ready' || !routingUI.direct());
    $('demoSubmit').title = codex ? 'Codex에 보내기' : '예시 명령 실행';
    $('demoInput').placeholder = codex
      ? 'Codex에 요청  ·  Enter 전송  /  Shift+Enter 줄바꿈'
      : '예시 명령 입력  ·  /help';
    const restricted = !routingUI.privateClaude();
    $('newHelper').disabled = codex || restricted;
    $('newHelper').title = codex
      ? '독립 검토는 Claude Code 전용입니다.'
      : restricted
        ? routingUI.privateHint()
        : '독립 검토 요청';
    if (codex) {
      show($('prompt'), state.active);
      const restricted = !routingUI.direct();
      $('start').disabled = restricted || !info.codex || state.checking;
      show($('resume'), !!state.session && info.codex);
      $('resume').disabled = restricted || !!state.checking;
      $('runTitle').textContent = 'Codex · ' + account();
      $('runText').textContent = restricted
        ? '개인 업무에서만 Codex 핵심 세션을 시작할 수 있습니다. 구독 선택에서 계정과 업무 범위를 확인하세요.'
        : !info.codex
          ? 'Windows용 Codex CLI 설치 후 다시 여세요.'
          : state.problem ||
            'ChatGPT로 로그인한 Codex CLI에 연결합니다. 한도 보호가 자동으로 적용됩니다.';
      $('via').textContent = example ? 'ChatGPT · 예시' : state.active ? account() : '연결 전';
      $('signalText').textContent = example
        ? '로컬 시뮬레이션 · 실제 실행 없음'
        : !state.active
          ? '로컬 프로젝트'
          : state.phase === 'checking'
            ? '한도 확인 중'
            : state.seen
              ? 'Codex 이벤트 수신 중'
              : 'Codex 연결 중';
      $('signal').textContent = example ? '예시' : state.active ? 'Codex' : '로컬';
      $('interrupt').title = '현재 Codex 요청 중단';
    } else {
      $('resume').disabled = restricted;
      if (restricted) {
        $('start').disabled = true;
        $('runTitle').textContent = 'Claude 계정 확인 필요';
        $('runText').textContent = routingUI.privateHint();
      }
      $('interrupt').title = 'Esc 전송';
    }
    const needsSetup = codex ? !routingUI.direct() : restricted;
    show($('setupRouting'), needsSetup);
    show($('start'), !needsSetup);
    if (needsSetup) show($('resume'), false);
    if (state.routing?.scope === 'unset') {
      $('runTitle').textContent = '로컬 작업 · 미분류';
      $('runText').textContent = routingUI.privateHint();
    }
    if ($('dialog').open && $('subPanel')) render();
  }
  on('subscriptions', open);
  on('changeProvider', open);
  on('setupRouting', () => routingUI.open());
  function clearDrafts() {
    drafts.delete(api);
    $('demoInput').value = '';
    if (example) api.unsent = '';
  }
  return { sync, open, draft, clearDrafts, quota, holdText };
})();
