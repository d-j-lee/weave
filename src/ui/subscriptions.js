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
  // The project keeps its own editor. Codex also needs a conversation:
  // starting a new one can reuse the same textarea and send button.
  let visit = 0, edit = Symbol();
  const edited = () => { edit = Symbol(); };
  $('demoInput').addEventListener('input', edited);
  function insert(text) {
    if (text) draftPlaced($('demoInput'), $('demoSubmit'));
    $('demoInput').value = text;
    edited();
  }
  function leave(s = state) {
    visit++;
    const field = $('demoInput');
    if (document.activeElement === field) {
      field.blur();
      document.getSelection()?.removeAllRanges();
    }
    const saved = drafts.get(api) || {};
    if (field.value) {
      saved[s.provider] = {
        text: field.value,
        edit,
        selection: [field.selectionStart, field.selectionEnd, field.selectionDirection],
        scope: tabletUI.draftScope(s),
        boundary: tabletUI.draftScope(s, null),
        login: s.account?.state,
        session: s.session,
      };
    } else delete saved[s.provider];
    drafts.set(api, saved);
    insert('');
  }
  function previous() {
    const prior = drafts.get(api)?.prior;
    return isCodex() && prior?.boundary === tabletUI.draftScope(state, null) ? prior : null;
  }
  function syncInput(last) {
    const changed = last && (last.provider !== state.provider ||
      (isCodex() && tabletUI.draftScope(last) !== tabletUI.draftScope()));
    if (changed) leave(last);
    if (!last || changed) {
      const field = $('demoInput'), saved = drafts.get(api) || {};
      let entry = saved[provider()];
      delete saved[provider()];
      insert('');
      if (isCodex()) {
        const scope = tabletUI.draftScope();
        // A transient routing change hides the input. Only an exact
        // return can restore it without a separate review.
        if (entry?.scope !== scope && saved.prior?.scope === scope) {
          [entry, saved.prior] = [saved.prior, entry];
        } else if (entry && entry.scope !== scope) {
          saved.prior = entry;
          entry = null;
        }
        if (saved.prior && saved.prior.login !== state.account?.state) delete saved.prior;
      }
      if (entry) {
        insert(entry.text);
        edit = entry.edit;
        field.setSelectionRange(...entry.selection);
      }
    }
    if (!last || last.active !== state.active) visit++;
    show($('priorInput'), !!previous() && state.active);
  }
  on('priorInput', () => {
    const prior = previous();
    if (!prior || !state.active) return;
    const field = $('demoInput'), revision = visit, owner = api;
    const review = node('textarea');
    review.readOnly = true;
    review.rows = 6;
    review.value = prior.text;
    review.setAttribute('aria-label', '이전 대화에 쓰던 글');
    const use = button('이 대화에서 쓰기', () => {
      if (owner !== api || revision !== visit || !review.isConnected || !$('dialog').open ||
          previous() !== prior || !state.active || !state.session || state.phase !== 'ready' ||
          state.inputBlocked || !routingUI.direct() || submitting.has(owner))
        throw Error('대상이나 입력이 바뀌었습니다. 다시 확인하세요.');
      if (field.value) throw Error('작성 중인 입력을 먼저 정리하세요.');
      insert(prior.text);
      field.setSelectionRange(...prior.selection);
      delete drafts.get(api).prior;
      show($('priorInput'), false);
      leaveDialog();
      field.focus();
    }, 'primary');
    const id = (s) => s?.slice(0, 8) || '시작 전';
    modal('이전 Codex 입력 확인', [
      node('p', '', '이전 ' + id(prior.session) + ' → 현재 ' + id(state.session) +
        ' · 원문을 확인하세요. 지금 대화의 빈 입력칸에만 옮깁니다. 전송은 별도입니다.'),
      review,
    ], [use]);
    detailGuard.track(review);
  });
  // An acknowledgement belongs to a particular edit. Two requests can
  // have identical text, including while a Korean syllable is composing.
  function submission() {
    const owner = api, token = edit, field = $('demoInput'), text = field.value;
    return () => {
      const saved = drafts.get(owner);
      for (const key of ['codex', 'prior', 'claude']) {
        if (saved?.[key]?.edit === token && saved[key].text === text) delete saved[key];
      }
      if (owner !== api || !state) return;
      if (!previous()) show($('priorInput'), false);
      if (token !== edit || field.value !== text) return;
      insert('');
      if (!$('dialog').open && tab === 'term' && state.active) field.focus();
    };
  }
  // Bind when the editor opens. The same controls may outlive a response,
  // a conversation change or even a stop and resume of the same session.
  function prepareDraft() {
    const owner = api, revision = visit, scope = tabletUI.draftScope(), seq = state.seq;
    const check = () => {
      if (owner !== api || !state || revision !== visit || scope !== tabletUI.draftScope() ||
          seq !== state.seq || !state.active || state.inputBlocked || state.phase !== 'ready')
        throw Error('세션 상태가 바뀌었습니다. 전달 대상을 다시 확인하세요.');
      if (isCodex() ? !routingUI.direct() : !routingUI.privateClaude())
        throw Error(isCodex() ? '개인 업무에서만 Codex를 직접 사용합니다.' : routingUI.privateHint());
      if ((isCodex() || example) && $('demoInput').value.trim())
        throw Error('작성 중인 입력을 먼저 정리하세요.');
    };
    return async (message) => {
      const opened = dialogVersion;
      check();
      const result = await owner.draft(message);
      if (opened !== dialogVersion || !$('dialog').open) return false;
      if ((isCodex() || example) && typeof result === 'string') {
        check();
        insert(result);
      }
      return !!result;
    };
  }
  function sync(last) {
    routingUI.sync();
    const codex = isCodex(),
      name = names[provider()];
    syncInput(last);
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
    insert('');
    visit++;
    show($('priorInput'), false);
  }
  return { sync, open, prepareDraft, leave, insert, submission, clearDrafts, quota, holdText };
})();
