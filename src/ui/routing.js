'use strict';
// Only the host reads login status or chooses a local profile. These controls
// display classifications and predict the effect of edits without granting access.
const routingUI = (() => {
  const scopes = { unset: '미분류', personal: '개인 업무', work: '회사 업무' };
  const kinds = { personal: '개인 Gmail', company: '회사 도메인 일치', unknown: '계정 미확인' };
  const reasons = {
    gmail: '개인 요금제의 Gmail은 개인 계정으로 분류합니다.',
    organization:
      'Gmail 계정이 팀 또는 엔터프라이즈 요금제에 속해 있어 개인 계정으로 분류하지 않습니다. 개인 요금제로 로그인한 Claude 프로필을 선택하세요.',
    organizationWork:
      'Gmail 주소의 팀·엔터프라이즈 계정은 회사 계정으로 인정하지 않습니다. 등록한 회사 도메인으로 로그인한 Claude 프로필을 선택하세요.',
    domain: '저장한 회사 도메인과 로그인 도메인이 일치합니다.',
    unmatched: '로그인 도메인이 회사 도메인과 일치하지 않습니다.',
    credentials: '구독 인증을 확인할 수 없습니다. Claude에 로그인한 전용 프로필을 선택하세요.',
    unavailable: 'Claude Code 설치와 로그인 상태를 확인하세요.',
    invalid: 'Claude Code 로그인 정보를 확인할 수 없습니다.',
    signedOut: '해당 프로필로 Claude Code에 먼저 로그인하세요.',
    profile: '프로필을 확인할 수 없습니다. Claude 설정 폴더를 다시 지정하세요.',
    nested:
      '이 폴더 안에 업무 범위가 다른 프로젝트가 있어 모델 요청을 열지 않습니다. 안쪽 프로젝트를 밖으로 옮기거나 각 폴더를 따로 여세요.',
    unchecked: '현재 프로필로 로그인한 Claude 계정을 확인하세요.',
  };
  const scope = (r) => scopes[r?.scope] || scopes.unset;
  const kind = (r) => kinds[r?.kind] || kinds.unknown;
  const direct = () => state.routing?.scope === 'personal' || (example && !state.routing);
  // The host classifies the active login. These checks only guide the UI.
  const privateClaude = () => state.routing?.privateClaude === true;
  const automaticClaude = privateClaude;
  const privateHint = () =>
    state.routing?.scope === 'unset'
      ? '변경 내역과 테스트를 확인할 수 있습니다. AI를 사용하려면 개인 또는 회사 업무를 선택하고 계정을 확인하세요.'
      : state.routing?.scope === 'work'
        ? '계정과 업무 범위에서 회사 도메인과 Claude 프로필을 확인하세요.'
        : '계정과 업무 범위에서 개인 Claude 프로필을 확인하세요.';
  function teamText(s, k) {
    if (!['personal', 'work'].includes(s)) return '업무 구분 필요';
    if (!['personal', 'company'].includes(k)) return 'Claude 계정 확인 필요';
    if (s === 'work') return '공유 승인한 단위만';
    return k === 'company' ? '개인 Claude 필요' : '공유 가능한 작업';
  }
  const group = (cls, ...parts) => {
    const el = node('div', cls);
    el.append(...parts);
    return el;
  };
  const labelled = (name, id, control) => {
    control.id = id;
    const label = node('label', '', name);
    label.htmlFor = id;
    return group('routeField', label, control);
  };
  function summary() {
    const r = state.routing;
    const b = button('', () => open());
    b.id = 'openRouting';
    b.setAttribute('aria-haspopup', 'dialog');
    b.append(
      icon('lock'),
      group(
        'routeSummary',
        node('strong', '', scope(r) + ' · Claude ' + kind(r)),
        node(
          'span',
          '',
          (direct() ? 'Codex 개인 전용' : 'Codex 직접 연결 차단') +
            ' · 협업은 ' +
            teamText(r?.scope, r?.kind)
        )
      ),
      node('span', 'routeEdit', '계정과 범위'),
      icon('right')
    );
    return b;
  }
  function open(back) {
    if (!state) return;
    const owner = api;
    const panel = node('section');
    panel.id = 'routingDesk';
    const live = () => owner === api && panel.isConnected && $('dialog').open;
    const deskName = node('strong', '', state.name);
    deskName.title = state.name;
    const badge = node('span');
    const status = node('strong');
    status.id = 'routeIdentity';
    const why = node('small');
    const note = node('div');
    note.id = 'routeNote';
    note.setAttribute('role', 'status');
    const lock = node(
      'div',
      'routeLock',
      '세션과 예약, 진행 중인 작업을 종료한 후 설정을 바꿀 수 있습니다.'
    );
    const fields = node('div', 'routeFields');
    const type = node('select');
    for (const [key, text] of Object.entries(scopes)) type.add(new Option(text, key));
    const profile = node('select');
    profile.add(new Option('', 'keep'));
    profile.add(new Option('기본 프로필 사용', 'default'));
    profile.add(new Option('다른 프로필 폴더 선택…', 'choose'));
    const domain = node('input');
    domain.type = 'text';
    domain.placeholder = '예) example.com';
    domain.maxLength = 253;
    domain.autocomplete = 'off';
    domain.spellcheck = false;
    domain.autocapitalize = 'off';
    fields.append(
      labelled('프로젝트 업무 구분', 'routeScope', type),
      labelled('Claude 프로필', 'routeProfile', profile),
      labelled('회사 도메인 · 선택', 'routeDomain', domain)
    );
    const help = node('div', 'routeHelp');
    help.id = 'routeHelp';
    domain.setAttribute('aria-describedby', help.id);
    profile.setAttribute('aria-describedby', help.id);
    const preview = node('div', 'routeRules');
    const heading = node('strong');
    const directRule = node('b'),
      privateRule = node('b'),
      teamRule = node('b');
    preview.append(
      heading,
      group('', node('span', '', 'Claude 핵심 세션과 단독 위임'), privateRule),
      group('', node('span', '', 'Codex 핵심 세션'), directRule),
      group('', node('span', '', 'Claude 지휘 · Codex 협업'), teamRule),
      group('', node('span', '', '민감한 단위 작업'), node('b', '', 'Codex 배정 금지'))
    );
    const probe = button('계정 확인', () => apply('probe'));
    probe.id = 'routeProbe';
    probe.prepend(icon('refresh'));
    const save = button('설정 저장', () => apply('save'), 'primary');
    save.id = 'routeSave';
    const returnToBoard = typeof back === 'function';
    const cancel = button(returnToBoard ? '위임으로 돌아가기' : '구독으로 돌아가기', () => {
      if (returnToBoard) return back();
      subscriptions.open();
      $('openRouting')?.focus();
    });
    cancel.id = 'routeBack';

    let saved,
      pending = false,
      stale = false;
    const accountChanged = () =>
      domain.value.trim() !== (saved.domain || '') || profile.value !== 'keep';
    const edited = () => type.value !== saved.scope || accountChanged();
    function load(r) {
      saved = { ...r };
      type.value = r.scope;
      domain.value = r.domain || '';
      profile.value = 'keep';
      profile.options[0].text = r.custom ? '지정 프로필 유지' : '기본 프로필 유지';
    }
    function refresh() {
      const blocked = !!saved.locked || stale;
      const dirty = edited();
      const known = accountChanged() ? 'unknown' : saved.kind;
      profile.options[1].hidden = !saved.custom && saved.reason !== 'profile';
      const value = domain.value.trim();
      const invalid =
        value !== '' &&
        (!/^[a-z0-9.-]+\.[a-z0-9-]+$/i.test(value) || /^(?:gmail|googlemail)\.com$/i.test(value));
      putText(badge, (example ? '예시 · ' : '') + scope(saved));
      putText(status, 'Claude · ' + kind(saved));
      const reason =
        saved.reason === 'organization' && saved.scope === 'work' ? 'organizationWork' : saved.reason;
      putText(why, reasons[reason] || reasons.unchecked);
      putText(heading, dirty ? '저장 후 예상 범위' : '현재 범위');
      putText(
        privateRule,
        type.value === 'unset'
          ? '업무 구분 필요'
          : !dirty && saved.privateClaude
            ? '사용 가능'
            : dirty
              ? '저장 후 계정 확인'
              : type.value === 'work'
                ? '회사 Claude 필요'
                : '계정 확인 필요'
      );
      putText(directRule, type.value === 'personal' ? '개인 계정 확인 후 허용' : '차단');
      putText(teamRule, teamText(type.value, known));
      domain.setAttribute('aria-invalid', String(invalid));
      const guidance = invalid
        ? '회사 이메일에서 @ 뒤의 도메인만 입력하세요. Gmail은 개인 계정입니다.'
        : profile.value === 'choose'
          ? example
            ? '예시 프로필을 사용하며 실제 폴더를 열지 않습니다.'
            : '저장할 때 프로젝트 밖에서 해당 계정으로 로그인한 Claude 설정 폴더를 선택하세요.'
          : '회사 계정은 도메인이 정확히 일치할 때만 구분합니다. 이메일 주소는 입력하지 마세요.';
      const notice =
        example && dirty && !invalid
          ? ' 변경하면 이전 Claude 대화 이어가기가 해제되고 검토 결과와 학습이 초기화됩니다. 프로젝트 기록과 작성 중인 입력은 유지됩니다.'
          : '';
      const local = type.value === 'unset' && !invalid && profile.value !== 'choose';
      putText(help, (local ? '미분류 폴더에서는 로컬 탐색과 검증만 가능합니다.' : guidance) + notice);
      show(lock, !!saved.locked);
      probe.disabled = pending || dirty || stale || !owner.routeProbe;
      save.disabled = pending || blocked || invalid || !dirty || !owner.routeSave;
      type.disabled = profile.disabled = domain.disabled = pending || blocked;
      cancel.disabled = pending;
    }
    async function apply(action) {
      if (!live() || pending || (action === 'save' ? save : probe).disabled) return;
      const saving = action === 'save';
      pending = true;
      refresh();
      note.dataset.tone = '';
      note.textContent = saving
        ? '변경 내용을 확인하고 있습니다.'
        : '저장된 프로필의 계정을 확인하고 있습니다.';
      try {
        const result = saving
          ? await owner.routeSave({
              scope: type.value,
              profile: profile.value,
              domain: domain.value.trim(),
            })
          : await owner.routeProbe();
        if (!live()) return;
        if (!result) {
          note.textContent = '취소했습니다. 기존 설정을 유지합니다.';
          return;
        }
        load(result);
        note.textContent = saving ? '프로젝트 설정을 저장했습니다.' : 'Claude · ' + kind(saved);
      } catch (err) {
        if (!live()) return;
        note.dataset.tone = 'error';
        note.textContent = /^(?:Codex |Claude |Windows )?[가-힣][^@\\/]*$/.test(err.message)
          ? err.message
          : '계정 설정을 확인할 수 없습니다. 로그인 상태와 설정 폴더를 확인하세요.';
      } finally {
        pending = false;
        if (live()) {
          refresh();
          note.scrollIntoView({ block: 'nearest' });
        }
      }
    }
    // Keep the user's pending domain, profile selection and caret when the
    // terminal emits updates. Native save/cancel is resolved by apply().
    panel.refresh = (r) => {
      if (!live() || pending || !r) return;
      if (saved.scope !== r.scope || saved.domain !== r.domain || saved.custom !== r.custom) {
        if (edited()) {
          stale = true;
          note.dataset.tone = 'error';
          note.textContent =
            '다른 곳에서 설정이 바뀌었습니다. 계정과 업무 범위를 다시 열어 확인하세요.';
        } else load(r);
      } else saved = { ...r };
      refresh();
    };
    fields.oninput = () => {
      note.textContent = '';
      refresh();
    };
    load(
      (example ? owner.inspect().routing : state.routing) || {
        scope: 'unset',
        kind: 'unknown',
        reason: 'unchecked',
        locked: true,
      }
    );
    refresh();
    panel.append(
      group('routeHeader', deskName, badge),
      group('routeAccount', group('', status, why), probe),
      fields,
      help,
      preview,
      lock,
      note
    );
    modal('계정과 업무 범위', [panel], [cancel, save]);
    $('body').scrollTop = 0;
    if (!type.disabled) type.focus({ preventScroll: true });
    else probe.focus({ preventScroll: true });
  }
  function sync() {
    $('routingDesk')?.refresh(state.routing);
    $('subscriptions').title =
      '구독과 사용량 · ' + scope(state.routing) + ' · Claude ' + kind(state.routing);
  }
  function label(scope, actor, provider) {
    const user =
      provider === 'codex'
        ? '개인 Codex'
        : { company: '회사 Claude', personal: 'Gmail Claude', unknown: 'Claude 계정 미확인' }[actor];
    return [scopes[scope], user].filter(Boolean).join(' · ');
  }
  return { summary, open, sync, direct, label, privateClaude, automaticClaude, privateHint };
})();
