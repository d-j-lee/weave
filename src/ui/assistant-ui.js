'use strict';

const assistantUI = (() => {
  const trigger = $('assistant');
  const demos = new WeakMap();
  let previous, scope;
  const mark = (pending) => {
    trigger.classList.toggle('pending', pending);
    trigger.title = pending ? '위브 비서 · 검토할 선택이 있습니다' : '위브 비서 · Android 및 ChatGPT';
  };
  window.desk?.onassistantNotice?.(mark);
  function sync() {
    const key = detailGuard.scope();
    if (previous === api && scope === key) return;
    previous = api;
    scope = key;
    mark(false);
    show(trigger);
  }

  const destinations = {
    reproduce: () =>
      monitor.draft(
        '코드를 수정하지 말고 최근 실패의 재현 조건과 확인한 근거, 미확인 가설을 구분해 주세요.'
      ),
    plan: () =>
      monitor.draft(
        '현재 목표와 남은 조건을 기준으로 다음 단계의 대안, 예상 영향, 검증 방법을 비교해 주세요. 변경은 보류하세요.'
      ),
    evidence: () => evidenceUI.open(),
    validation: () => studio.go('validation'),
    board: () => studio.go('board'),
    term: () => studio.go('term'),
    criteria: () => criteriaUI.list(),
    director: () => directorUI.open(),
    flight: () => flightUI.open(),
  };
  function demo(op, body) {
    let item = demos.get(api);
    const key = detailGuard.scope();
    if (item?.scope !== key) {
      item = { scope: key, dialog: WeaveAssistant.create() };
      demos.set(api, item);
    }
    const view = item.dialog.dispatch(op, body, WeaveAssistantFacts.project(state, latestRun));
    return op === 'export' ? view : { view };
  }

  // Device membership and execution receipts can change without a new review draft.
  // Keep operator input and focus intact across those updates.
  function voicePanel(request, devices) {
    const box = node('details', 'asVoice');
    const summary = node('summary', '', '음성 사전 위임');
    const badge = node('span');
    summary.append(badge);
    function reveal(panel) {
      panel.open = true;
      panel.querySelector('summary').focus();
      panel.scrollIntoView({ block: 'nearest' });
    }
    const link = button('기기 연결', () => reveal(devices));
    const manage = button('음성 사전 위임', () => reveal(box));
    show(manage, false);
    show(box, false);
    const empty = node('div', 'asLine');
    empty.append(node('p', '', '기기 한 대를 연결한 뒤 허용할 작업과 기한을 정하세요.'), link);
    const setup = node('div');
    const fields = node('div', 'asFields');
    function select(label, options) {
      const field = node('label', '', label);
      const input = node('select');
      for (const [value, name] of options) input.add(new Option(name, value));
      field.append(input);
      fields.append(field);
      return input;
    }
    const device = select('연결 기기', []);
    const minutes = select(
      '위임 기한',
      [15, 30, 60].map((n) => [n, n + '분'])
    );
    const limit = select(
      '테스트 한도',
      [1, 3, 5].map((n) => [n, n + '회'])
    );
    const aiAvailable =
      state.provider === 'claude' &&
      info.platform === 'win32' &&
      info.arch === 'x64' &&
      info.hooks &&
      info.batch;
    const actions = node('div', 'asScopes');
    const scope = (id, title, description) => {
      const row = node('label');
      const check = node('input');
      check.type = 'checkbox';
      check.value = id;
      row.append(check, node('b', '', title), node('span', '', description));
      actions.append(row);
      return check;
    };
    const tests = scope(
      'verify',
      '테스트 재실행',
      '최근 검증한 파일의 내용이 같을 때만 사본에서 다시 실행합니다.'
    );
    const ai = scope(
      'brief',
      'AI 브리핑 · 1회',
      'Claude 제한 모드로 프로젝트의 다음 행동을 검토합니다.'
    );
    const start = scope(
      'start',
      '한 번 시작 · 1회',
      'Claude가 기존 목표와 권한 안에서 파일을 바꾸거나 명령을 실행할 수 있습니다.'
    );
    const selected = () =>
      [tests, ai, start].filter((c) => c.checked && !c.disabled).map((c) => c.value);
    const confirm = button(
      '위임 내용 확인',
      () =>
        request('delegate', {
          device: device.value,
          actions: selected(),
          minutes: Number(minutes.value),
          limit: tests.checked ? Number(limit.value) : 1,
        }),
      'primary'
    );
    function resetScope() {
      for (const choice of [tests, ai, start]) choice.checked = false;
      limit.selectedIndex = minutes.selectedIndex = 0;
    }
    function update() {
      minutes.disabled = !device.value;
      tests.disabled = !device.value;
      start.disabled = ai.disabled = !device.value || !aiAvailable;
      limit.disabled = !tests.checked;
      confirm.disabled = !device.value || !selected().length;
    }
    device.onchange = resetScope;
    setup.onchange = update;
    setup.append(
      fields,
      node(
        'small',
        '',
        '기기에 표시된 ID를 대조하세요. 잠금 상태에서 주변 사람의 말로도 실행될 수 있습니다. 위임은 연결 종료 시 함께 끝납니다.'
      ),
      actions,
      node(
        'small',
        '',
        state.provider !== 'claude'
          ? 'Codex 프로젝트에서는 테스트 재실행만 위임할 수 있습니다.'
          : !aiAvailable
            ? 'AI 작업에는 Windows x64용 Claude Code와 Hooks, 제한 모드가 필요합니다.'
            : 'AI 작업에는 최근 10분 이내에 확인한 사용량이 필요합니다. AI 브리핑 후에는 판단이 바뀌므로 ‘한 번 시작’을 다시 위임하세요. 선택한 작업 중 하나라도 준비되지 않으면 위임을 만들지 않습니다.'
      ),
      confirm
    );

    const live = node('div', 'asVoiceLive');
    const status = node('b');
    const revoke = button('위임 철회', () => request('revoke'), 'red');
    const top = node('div', 'asLine');
    top.append(status, revoke);
    const remaining = node('div', 'asScopes');
    const pending = node('p', 'asWaiting');
    const result = node('p', 'asResult');
    result.setAttribute('role', 'status');
    live.append(
      top,
      remaining,
      pending,
      result,
      node(
        'small',
        '',
        '근거가 바뀌면 다른 작업도 잠길 수 있습니다. 철회하면 새 실행이 차단됩니다. 이미 접수한 작업은 계속될 수 있습니다.'
      )
    );
    const flow =
      '연결 기기에서 “위임 목록” → 작업 선택 → 조건을 듣고 “실행 확정” → “결과 알려줘”. “확정”만 말하면 실행되지 않습니다.';
    const guide = node('p', 'asGuide');
    box.append(summary, empty, setup, live, guide);
    let lastDevices, lastVoice;
    const clients = {
      assist: 'Home Assistant',
      android: 'Android 브라우저',
      chatgpt: 'ChatGPT / Codex MCP',
    };
    const states = { running: '진행 중', succeeded: '완료', failed: '실패', held: '보류' };
    function render({ devices: items = [], delegate }) {
      show(box);
      const list = JSON.stringify(items);
      if (lastDevices !== list) {
        lastDevices = list;
        const previous = device.value;
        device.replaceChildren(
          new Option('ID를 확인하고 선택', ''),
          ...items.map(
            (d) => new Option(clients[d.client] + ' · ' + d.id + ' · ' + time(d.until) + '까지', d.id)
          )
        );
        if (items.some((d) => d.id === previous)) device.value = previous;
        else resetScope();
        update();
      }
      const voice = delegate?.voice;
      show(manage, !!items.length);
      show(live, !!voice);
      show(empty, !voice && !items.length);
      show(setup, !voice && !!items.length);
      show(guide, !!voice || !!items.length);
      if (!voice) {
        putText(guide, flow);
        if (lastVoice) {
          device.value = '';
          resetScope();
          update();
        }
        lastVoice = null;
        putText(badge, items.length ? '꺼짐 · 기기와 작업 선택' : '꺼짐 · 기기 연결 필요');
        return;
      }
      const { job, pending: choice, until } = voice;
      const expired = until <= Date.now();
      const waiting = choice && !expired && choice.until > Date.now();
      const running = job?.status === 'running';
      const active = !expired && voice.actions.some((a) => a.left > 0);
      putText(
        guide,
        active || running ? flow : '다시 위임하려면 기존 위임을 철회한 뒤 기기와 작업을 선택하세요.'
      );
      const label = running
        ? '진행 중'
        : waiting
          ? '합의 대기'
          : expired
            ? '기한 만료'
            : active
              ? '허용 중'
              : '새 실행 불가';
      putText(
        badge,
        delegate.device + ' · ' + label + (job && !running ? ' · 최근 ' + states[job.status] : '')
      );
      putText(status, '기기 ' + delegate.device + ' · ' + time(until) + '까지');
      show(pending, !!waiting);
      if (waiting)
        putText(
          pending,
          choice.title +
            ' · 기기에서 “실행 확정” 대기 · ' +
            Math.ceil((choice.until - Date.now()) / 1000) +
            '초 남음'
        );
      const key = JSON.stringify([voice, expired]);
      if (key === lastVoice) return;
      lastVoice = key;
      remaining.replaceChildren(
        ...voice.actions.map((a) => {
          const item = node('div');
          item.append(
            node('b', '', a.title + ' · ' + (a.left && !expired ? a.left + '회 남음' : '사용 불가')),
            node('span', '', a.detail)
          );
          return item;
        })
      );
      show(result, !!job);
      if (job) {
        result.dataset.status = job.status;
        putText(
          result,
          time(job.updatedAt) + ' · ' + job.title + ' · ' + states[job.status] + ' — ' + job.summary
        );
      }
    }
    return { box, render, manage };
  }

  function open() {
    if (!state) return;
    const box = node('div');
    box.id = 'assistantPanel';
    const heading = node('div', 'asHeading');
    const title = node('strong');
    const phase = node('span');
    const count = node('b');
    const summary = node('p');
    const status = node('small');
    const progress = node('progress');
    const deadline = node('span');
    const facts = node('ul');
    const advice = node('p', 'asAdvice');
    const choices = node('div', 'asChoices');
    const feedback = node('p', 'asFeedback');
    const error = node('p', 'asError');
    const input = node('input');
    let writing;
    const send = button(
      '묻기',
      async () => {
        if (writing && writing !== view.revision) {
          writing = view.revision;
          fail('입력 중에 안건이 바뀌었습니다. 현재 선택과 근거를 확인한 뒤 다시 요청하세요.');
          return;
        }
        const text = input.value;
        if ((await say(text)) && input.value === text) {
          input.value = '';
          writing = null;
        }
      },
      'primary'
    );
    input.oninput = () => {
      if (!input.value) writing = null;
      else writing ??= view?.revision;
    };
    const label = node('label', '', '비서에게 요청');
    const controls = node('div', 'asControls');
    const entry = node('div', 'asEntry');
    const decision = node('div', 'asDecision');
    const card = node('div', 'asCard');
    const match = node('div', 'asMatch');
    const results = node('div');
    const strip = node('div', 'asStrip');
    const transfer = node('details', 'asTransfer');
    const devices = node('details', 'asDevices');
    const voice = example ? null : voicePanel(request, devices);
    const prompt = node('textarea');
    const answer = node('input');
    const code = node('output');
    const deviceInfo = node('span');
    const watch = node('span');
    let view,
      pairing,
      busy = false,
      shared,
      timer;
    const alive = () => valid();
    const fail = (text) => {
      putText(error, text);
      show(error, !!text);
    };
    const fetchHost = async (op, body = {}) =>
      example ? demo(op, body) : api.assistant({ op, ...body });

    function render(data, action) {
      const v = data.view;
      if (!v) return;
      voice?.render(data);
      if (shared && shared !== v.revision) {
        shared = null;
        prompt.value = '';
        answer.value = '';
        show(prompt, false);
        show(toClipboard, false);
      }
      deviceInfo.textContent = example
        ? '오프라인 예시'
        : data.enabled
          ? '연결 허용 중 · 기기 ' + data.count + '대'
          : '외부 연결 꺼짐';
      show(unpair, !!data.enabled);
      if (data.pairing) pairing = { ...data.pairing, count: data.count };
      if (pairing && (!data.enabled || pairing.until <= Date.now() || data.count > pairing.count))
        pairing = null;
      show(code, !!pairing);
      putText(
        code,
        pairing
          ? pairing.code.slice(0, 5) +
              ' ' +
              pairing.code.slice(5) +
              ' · ' +
              Math.ceil((pairing.until - Date.now()) / 1000) +
              '초 이내'
          : ''
      );
      if (v.deadline)
        putText(
          deadline,
          '권한 검토 ' + Math.max(0, Math.ceil((v.deadline - Date.now()) / 1000)) + '초 남음'
        );
      show(deadline, !!v.deadline);
      if (action === 'say' || action === 'import') putText(feedback, v.spoken);
      if (view?.revision === v.revision) return;
      if (!action && view) putText(feedback, '상태가 바뀌었습니다. 현재 근거와 선택을 확인하세요.');
      view = v;
      mark(!!v.draft?.confirmed);
      heading.dataset.tone = v.tone;
      putText(title, v.headline);
      putText(phase, v.phase);
      putText(
        count,
        v.progress.total ? v.progress.done + ' / ' + v.progress.total + ' 확인' : '기준 미등록'
      );
      show(progress, !!v.progress.total);
      progress.max = v.progress.total || 1;
      progress.value = v.progress.done;
      putText(summary, v.summary);
      putText(
        status,
        (example ? '오프라인 예시' : '현재 프로젝트') + ' · ' + time(v.updatedAt) + ' 기준'
      );
      putText(watch, { changes: '변화 알림 켜짐', quiet: '알림 보류', off: '알림 꺼짐' }[v.watch]);
      facts.replaceChildren(...v.evidence.map((t) => node('li', '', t)));
      putText(advice, v.advice);
      const buttons = v.choices.map((c, i) => {
        const b = button('', () => say(i + 1 + '번'));
        b.setAttribute('aria-pressed', String(v.draft?.id === c.id));
        b.append(node('span', '', String(i + 1)), node('b', '', c.title), node('small', '', c.detail));
        return b;
      });
      const ix = Array.from(choices.children).indexOf(document.activeElement);
      choices.replaceChildren(...buttons);
      if (ix >= 0) buttons[ix]?.focus({ preventScroll: true });
      decision.replaceChildren();
      if (v.draft) {
        const chosen = v.draft;
        const review = button(
          chosen.confirmed ? 'PC에서 검토' : '선택 확정',
          async () => {
            if (!chosen.confirmed) return say('확정');
            const fresh = await request('view');
            if (!fresh || fresh.view.revision !== v.revision || !alive()) {
              if (alive()) fail('선택이 바뀌었습니다. 새 안건을 확인하세요.');
              return;
            }
            leaveDialog();
            destinations[chosen.id]();
          },
          'primary'
        );
        decision.append(
          node('b', '', (chosen.confirmed ? '검토 대기 · ' : '초안 · ') + chosen.title),
          button('비우기', () => say('취소'), 'plain'),
          review
        );
      } else
        decision.append(
          node('small', '', '여기서 확정한 선택은 검토용입니다. 근거가 바뀌면 선택이 해제됩니다.')
        );
    }

    async function request(op, fields = {}, poll = false) {
      if (!alive()) return;
      if (busy) {
        if (!poll) fail('이전 요청을 확인 중입니다. 잠시 뒤 다시 시도하세요.');
        return;
      }
      busy = true;
      if (!poll) fail('');
      try {
        const revision = view?.revision;
        const body = ['say', 'import', 'export'].includes(op) ? { revision, ...fields } : fields;
        let data = await fetchHost(op, body);
        if (!alive() || !data) return;
        if (op === 'disconnect') {
          pairing = null;
          data = await fetchHost('view');
          if (!alive()) return;
        }
        if (op === 'export') {
          shared = revision;
          prompt.value = data.prompt;
          show(prompt);
          show(toClipboard);
        } else render(data, poll ? null : op);
        return data;
      } catch (err) {
        if (!alive()) return;
        fail(err.message);
        if (!poll) error.scrollIntoView({ block: 'nearest' });
        if (!view) {
          results.replaceChildren(
            node('p', '', '개인 업무로 분류하고 사용하는 계정의 로그인을 확인한 뒤 다시 열어 주세요.'),
            button('계정과 범위', () => routingUI.open()),
            button('구독과 사용량', () => subscriptions.open())
          );
          box.replaceChildren(error, results);
        }
      } finally {
        busy = false;
      }
    }
    async function say(text) {
      if (!text?.trim()) return;
      return request('say', { text: text.trim() });
    }

    const toClipboard = button('요약 복사', () => {
      if (shared === view.revision) return copy(prompt.value);
    });
    show(toClipboard, false);
    show(prompt, false);
    prompt.readOnly = true;
    prompt.rows = 6;
    prompt.setAttribute('aria-label', 'ChatGPT 공유 전 검토');
    answer.placeholder = 'WEAVE-… 답 한 줄 붙여넣기';
    answer.maxLength = 64;
    answer.setAttribute('aria-label', 'ChatGPT 반환 코드');
    const row = node('div', 'asEntry');
    row.append(
      answer,
      button('초안으로 받기', async () => {
        if (await request('import', { answer: answer.value.trim() })) answer.value = '';
      })
    );
    transfer.append(
      node('summary', '', 'ChatGPT Voice와 의논 · 검토용'),
      node(
        'p',
        '',
        '요약을 확인해 ChatGPT 앱에 붙여넣고 음성으로 의논하세요. 마지막 답은 10분 안에 같은 안건에 한 번만 쓸 수 있어요.'
      ),
      button('공유 내용 보기', () => request('export')),
      toClipboard,
      prompt,
      row
    );

    const unpair = button('모든 기기 해제', () => request('disconnect'));
    const deviceHead = node('summary');
    deviceHead.append(node('b', '', 'Android · 기기 연결'), deviceInfo);
    devices.append(deviceHead);
    if (example) {
      devices.append(
        node(
          'p',
          '',
          '실제 연결은 Windows 앱에서 개인 업무와 로그인을 확인한 뒤 사용할 수 있어요. 예시에서는 외부 연결을 열지 않습니다.'
        )
      );
    } else {
      devices.append(
        node(
          'p',
          '',
          'Windows ZIP의 ASSISTANT.ko.md를 따라 127.0.0.1:43152에 사설 HTTPS로 연결하세요. Android 브라우저, Home Assistant, Codex에 각각 다른 코드를 발급합니다.'
        ),
        node(
          'p',
          '',
          '새 코드는 이전 미사용 코드를 대체합니다. 기기별 최대 8시간, 프로젝트를 닫으면 해제됩니다.'
        ),
        button('연결 코드 발급', () => request('pair')),
        unpair,
        voice.manage,
        code
      );
    }
    const line = node('div', 'asLine');
    line.append(phase, deadline, status);
    heading.append(line, title, summary);
    progress.setAttribute('aria-label', '완료 기준 확인 수');
    strip.append(count, progress);
    card.append(strip, facts, advice);
    match.append(node('h3', '', '다음 판단 · 검토용'), choices, decision);
    const grid = node('div', 'asGrid');
    grid.append(card, match);
    input.id = 'assistantQuestion';
    input.maxLength = 300;
    input.autocomplete = 'off';
    label.htmlFor = input.id;
    input.placeholder = '지금 내가 결정할 일 있어?';
    input.onkeydown = (e) => {
      if (!e.isComposing && e.key === 'Enter') send.click();
    };
    entry.append(label, input, send);
    controls.append(
      ...['브리핑', '근거', '선택지', '변화 알려줘', '조용히', '알림 끄기'].map((t) =>
        button(t, () => say(t), 'tiny')
      ),
      watch
    );
    feedback.setAttribute('role', 'status');
    error.setAttribute('role', 'alert');
    show(error, false);
    const links = node('div', 'asLinks');
    links.append(transfer, devices);
    results.append(heading);
    if (voice) results.append(voice.box);
    results.append(grid, entry, controls, feedback, links);
    box.append(error, results);
    modal(
      '위브 비서',
      [box],
      [
        button('근거 지도', () => evidenceUI.open()),
        button('전체 프로젝트 확인할 일', () => deskUI.inbox(true)),
      ]
    );
    const valid = detailGuard.track(box);
    request('view').then(() => {
      if (!view || !alive()) return;
      timer = setInterval(() => {
        if (!alive()) return clearInterval(timer);
        if (document.hasFocus()) request('view', {}, true);
      }, 2000);
    });
  }
  on('assistant', open);
  return { open, sync };
})();
