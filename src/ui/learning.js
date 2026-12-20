'use strict';
const learningUI = (() => {
  const A = WeaveAdapt;
  const profile = () => A.profile(state?.learning);
  const wrap = (css, ...kids) => {
    const el = node('div', css);
    el.append(...kids);
    return el;
  };
  const line = (...kids) => wrap('learnLine', ...kids);
  const space = () => node('span', 'space');
  const close = () => $('dialog').close();
  const rules = {
    cost: ['pulse', '구독 사용량', '다음 일반 턴의 예상량', '가벼운 턴 · 5%p', '큰 턴 · 14%p'],
    check: ['test', '검증 순서', '변경 전에 실패 재현', '검증 통과', '검증 실패'],
    flow: ['route', '도구 사용', '실행 전 조건 확인', '실패 없음', '도구 실패'],
    role: [
      'review',
      '보조 에이전트',
      '독립 검토의 첫 선택',
      '테스트 설계 · 아쉬움',
      '테스트 설계 · 유용',
    ],
    view: ['stack', '터미널 요약', '새 세션의 기본 보기', '전체 보기', '핵심만'],
  };
  const practice = {
    cost: '겹친 작업과 초기화를 제외하고 관측한 턴의 사용률 변화입니다. 직전 3~6건의 상위 25% 경곗값으로 다음 턴을 예측합니다.',
    check:
      '서로 다른 코드와 검증 범위의 결과를 집계합니다. 같은 기준을 다시 실행하면 최근 결과만 남깁니다. 중단과 실행 오류는 제외합니다.',
    flow: '턴마다 첫 실패 뒤 같은 도구의 다음 호출을 한 번 대조합니다. 중간에 조회만 한 경우를 따로 셉니다. 명령 내용은 저장하지 않아 같은 작업인지, 조회 덕에 성공했는지는 알 수 없습니다.',
    role: '독립 검토에서 직접 남긴 평가를 역할별로 대조합니다. 한 결과의 평가는 수정할 수 있습니다. 자동 호출과 도구 권한은 그대로 유지합니다.',
    view: '한 요청에서 마지막에 직접 선택한 보기만 기록합니다. 다음 세션부터 기본 보기를 바꿉니다. 검색 중에는 모든 일치 항목을 보여 줍니다.',
  };
  const labels = {
    cost: ['5시간', '7일'],
    check: ['통과', '실패·누락'],
    flow: ['실패 없음', '도구 실패'],
    role: ['아쉬움', '유용'],
    view: ['전체', '핵심만'],
  };
  const status = (p, k) =>
    p.m.mode === 'off'
      ? '꺼짐'
      : p.m.muted.includes(k)
        ? '기본값 고정'
        : p.applied[k]
          ? '적용 중'
          : p.qualified[k]
            ? '적용 후보'
            : '관찰 중';
  const guide = (p) => (p.applied.check ? '실패 재현 우선' : '실행 전 조건 확인');
  const percent = (x) => Number(x.toFixed(2)) + '%p';
  const when = (t) =>
    new Date(t).toLocaleString('ko-KR', {
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  function sync() {
    const p = profile(),
      btn = $('learning');
    const stamp = [p.m.mode, p.active, p.samples, state?.learningReason].join('/');
    if (btn.dataset.progress !== stamp) {
      btn.dataset.progress = stamp;
      btn.replaceChildren(
        icon('pulse'),
        node(
          'span',
          '',
          state?.learningReason
            ? '학습 보류'
            : p.m.mode === 'off'
              ? '학습 꺼짐'
              : p.m.mode === 'observe'
                ? '관찰 중'
                : '학습' + (p.active ? ' 적용 ' + p.active : '')
        )
      );
      btn.dataset.live = String(p.active > 0);
      btn.title =
        state?.learningReason ||
        `프로젝트 학습 · 관측 ${p.samples}건 · ${p.active}/${A.keys.length}개 항목 적용`;
    }
    if ($('dialog').open && $('learnPanel') && rerender) rerender();
  }
  function rating(h) {
    const box = wrap('learnRate');
    const active = profile().rows.role.find((x) => x.id === h.id);
    const owner = api;
    const era = state.learning?.era;
    for (const [i, name] of labels.role.entries()) {
      const b = button(
        name,
        async () => {
          if (owner !== api) return;
          await api.learn({ op: 'rate', era, id: h.id, helpful: !!i });
        },
        'tiny'
      );
      b.setAttribute('aria-pressed', String(active?.a === i));
      b.title = '이 검토 결과가 ' + (i ? '유용했어요' : '아쉬웠어요') + ' · 역할 추천에 반영';
      box.append(b);
    }
    return box;
  }
  function suggestion() {
    const p = profile();
    const b = button('', () => open(p.applied.check ? 'check' : 'flow'), 'learnSuggest');
    b.append(icon('pulse'), node('span', '', '학습 제안 · ' + guide(p)), space(), icon('right'));
    b.title = p.guide;
    return b;
  }
  function insert(area, field = 'guide') {
    const value = profile()[field];
    const b = button(
      field === 'guide' ? '학습 제안 추가' : '대처에 추가',
      () => {
        if (value !== profile()[field]) throw Error('학습 판단이 바뀌었습니다. 창을 다시 여세요.');
        if (area.value.includes(value)) return;
        const next = [area.value.trim(), value].filter(Boolean).join('\n');
        if (next.length > area.maxLength) throw Error('기존 지시를 줄인 뒤 다시 시도하세요.');
        area.value = next;
        area.dispatchEvent(new Event('input', { bubbles: true }));
        area.focus();
        b.textContent = field === 'guide' ? '방향에 추가됨' : '대처에 추가됨';
        b.disabled = true;
      },
      'tiny'
    );
    return wrap('learnInsert', node('small', '', value), b);
  }
  let rerender;
  function open(key = 'cost') {
    const panel = wrap('');
    panel.id = 'learnPanel';
    const current = detailGuard.track(panel);
    const list = wrap('learnList'),
      detail = wrap('learnDetail');
    const mode = node('select');
    mode.id = 'learnMode';
    mode.setAttribute('aria-label', '프로젝트 학습 방식');
    mode.setAttribute('aria-describedby', 'learnPolicy');
    for (const [value, label] of [
      ['auto', '자동 적용'],
      ['observe', '관찰만'],
      ['off', '학습 중지'],
    ])
      mode.add(new Option(label, value));
    const header = node('div', 'learnHead');
    const statusText = node('small');
    header.append(
      icon('stack'),
      node('strong', '', state.name + (example ? ' · 예시' : '')),
      statusText,
      space(),
      mode
    );
    const policy = node('small', 'learnLine');
    policy.id = 'learnPolicy';
    policy.style.marginBottom = '12px';
    const retention = node(
      'p',
      'learnPolicy',
      (isCodex() ? '' : '학습 기록을 삭제해도 과거 판단과 개입 결과는 남고 이후 학습에서 제외됩니다. ') +
        `위 항목별로 30일 이내 최근 ${A.limit}건 집계 · 터미널 원문과 코드 저장 없음` +
        (example
          ? ' · 실험은 메모리에서만 진행됩니다.'
          : ' · 확인한 계정의 기록만 사용하고 삭제합니다. 계정이 불명확한 이전 표본은 보존하되 적용하지 않습니다.')
    );
    panel.append(header, policy, wrap('learnLayout', list, detail), retention);
    let version = -1,
      era,
      axis = 0,
      cutoff = null,
      sig = '';
    const send = async (cmd) => {
      if (!current()) return;
      if (state.learning?.revision !== version || state.learning?.era !== era)
        throw Error('새로운 관측이 있습니다. 갱신 후 다시 선택하세요.');
      if (await api.learn({ ...cmd, revision: version, era })) {
        cutoff = null;
        sig = '';
        render();
      }
    };
    mode.onchange = safe(async () => {
      try {
        await send({ op: 'mode', mode: mode.value });
      } finally {
        if (current()) mode.value = profile().m.mode;
      }
    });
    function render() {
      if (!current()) return;
      const p = profile();
      const paused = state.director?.adaptation?.paused;
      const hash = JSON.stringify([
        p.m.era, p.m.revision, p.samples, key, paused, state.learningReason,
      ]);
      if (sig === hash) return;
      sig = hash;
      version = p.m.revision;
      era = p.m.era;
      mode.value = p.m.mode;
      mode.disabled = reset.disabled = !!state.learningReason;
      const providerName = isCodex() ? 'Codex' : 'Claude';
      statusText.textContent = `${providerName} · 관측 ${p.samples}건 · ${p.active}/${A.keys.length}개 항목 적용`;
      list.replaceChildren();
      for (const k of A.keys) {
        const [symbol, title] = rules[k];
        const b = button(
          '',
          () => {
            key = k;
            axis = 0;
            cutoff = null;
            render();
          },
          'learnItem'
        );
        b.dataset.key = k;
        b.setAttribute('aria-pressed', String(key === k));
        b.append(
          icon(symbol),
          wrap(
            '',
            node('strong', '', title),
            node(
              'small',
              p.applied[k] ? 'live' : '',
              status(p, k) + ' · ' + p.rows[k].length + '건'
            )
          ),
          icon('right')
        );
        list.append(b);
      }
      const guidance = {
        auto: isCodex()
          ? '근거가 충분하면 아래 항목에 적용합니다.'
          : paused
            ? '오토파일럿 개입 결과는 관찰하되 개입 조정은 보류 중입니다.'
            : '오토파일럿 개입 결과를 관찰해 근거가 충분하면 시점·방향·강도를 조정합니다.',
        observe: isCodex()
          ? '아래 항목을 관찰만 하고 적용하지 않습니다.'
          : '오토파일럿 개입 결과도 관찰만 하고 적용하지 않습니다.',
        off: '학습을 위한 관측과 적용을 중지했습니다.',
      };
      const canceled = isCodex() ? '자동 진행' : '자동 진행과 위임';
      policy.textContent =
        state.learningReason ||
        `${guidance[p.m.mode]} 설정 변경·학습 기록 삭제 시 ${canceled}을 해제합니다. 시작한 턴은 계속됩니다.`;
      draw(p);
    }
    function draw(p, reuse) {
      const rows = p.rows[key];
      const n = Math.min(cutoff ?? rows.length, rows.length);
      const past = A.profile({ ...p.m, rows: { ...p.rows, [key]: rows.slice(0, n) } });
      const title = rules[key][2],
        cost = key === 'cost',
        ready = past.qualified[key];
      const head = line(node('h3', '', title), space());
      if (cost) {
        const selector = wrap('learnAxes');
        for (const [i, name] of (isCodex() && !example
          ? state.flight.view.rows.map((r) => r.label)
          : labels.cost
        ).entries()) {
          const b = button(
            name,
            () => {
              axis = i;
              draw(p);
            },
            'tiny'
          );
          b.setAttribute('aria-pressed', String(axis === i));
          selector.append(b);
        }
        head.append(selector);
      }
      const est = past.estimates[axis];
      const values = past.rows[key];
      const last = values.slice(-6);
      const hits = last.filter((x) => x.a).length;
      const name = {
        check: '실패·누락',
        flow: '도구 실패',
        view: '핵심만 선택',
        role: '유용 평가',
      }[key];
      const effect = {
        check: '검증 순서 제안',
        flow: '전제 확인 제안',
        role: A.roles[past.winner?.role || 'review'],
        view: '핵심만',
      }[key];
      const prev = { check: '기본 안내', flow: '기본 안내', role: '코드 검토', view: '전체 보기' }[
        key
      ];
      const big = line(
        node('strong', 'learnOld', cost ? percent(est.floor) : prev),
        icon('right'),
        node('strong', 'learnNew', cost ? percent(est.value) : ready ? effect : prev),
        node(
          'small',
          'learnFlag',
          n !== rows.length
            ? '과거 판단'
            : cost && !est.accepted && p.applied.cost
              ? '기본값'
              : status(p, key)
        )
      );
      const body = wrap('learnReadout', head, big);
      const evidence = wrap('learnEvidence');
      if (rows.length) {
        const chart = wrap('learnChart');
        chart.id = 'learnChart';
        chart.setAttribute('role', 'img');
        const raw = rows.map((x) => (axis ? x.b : x.a));
        const height = cost ? Math.max(...raw, est.floor) * 1.24 : 1;
        const summary = [];
        rows.forEach((x, i) => {
          const cell = wrap('learnBar');
          cell.dataset.future = String(i >= n);
          const value = cost ? raw[i] : x.a;
          const label = cost ? String(Number(value.toFixed(1))) : labels[key][value];
          const bar = node('b');
          bar.style.height = (cost ? Math.max(2, (100 * value) / height) : value ? 75 : 30) + '%';
          cell.dataset.hi = String(cost ? value > est.floor : !!value);
          const msg =
            when(x.t) +
            ' · ' +
            (key === 'role' ? A.roles[x.b] + ' · ' : '') +
            label +
            (cost ? '%p' : '');
          cell.title = msg;
          summary.push(msg);
          const text = cost ? label : String(i + 1);
          cell.append(node('span', 'mono', text), bar);
          chart.append(cell);
        });
        chart.setAttribute('aria-label', summary.join(', '));
        if (cost) {
          const guide = node('i');
          guide.style.bottom = (100 * est.floor) / height + '%';
          chart.append(guide);
        }
        const track = node('input');
        track.type = 'range';
        track.min = '0';
        track.max = rows.length;
        track.value = n;
        track.id = 'learnScrub';
        track.setAttribute('aria-label', '관측 시점 되감기');
        const frozen = line(
          node('small', '', '기록 되감기'),
          space(),
          node('small', 'mono', n + ' / ' + rows.length + '건')
        );
        const label = line(
          node(
            'small',
            '',
            cost
              ? '점선은 기본 예상량 · 단위 %p'
              : '높은 막대는 ' + name + ' · 낮은 막대는 ' + labels[key][0]
          ),
          space(),
          node('small', '', n ? when(rows[n - 1].t) : '시작 전')
        );
        evidence.append(chart, label, frozen, track);
        track.oninput = () => {
          cutoff = +track.value;
          const original = track;
          draw(p, original);
        };
      } else
        evidence.append(
          node(
            'p',
            'learnEmpty',
            '아직 관측이 없습니다. ' +
              (cost
                ? '구독 한도 보호를 켜고 작업하세요.'
                : key === 'role'
                  ? '독립 검토 결과에서 유용 여부를 알려 주세요.'
                  : '작업 결과가 쌓이면 변화가 표시됩니다.')
          )
        );
      let why, impact;
      if (cost) {
        const trials = est.ahead.slice(-6).length;
        why = trials
          ? '과거 ' + trials + '턴 예측 오차 평균  ' + percent(est.old) + ' → ' + percent(est.next)
          : '다음 턴 예측을 대조하려면 먼저 3건이 필요합니다.';
        impact = est.accepted
          ? '일반 진행에 필요한 여유를 늘립니다. 안전 여유와 승인 범위는 그대로입니다.'
          : '최소 5건 중 최근 4건에서 3번 이상 기본량을 넘고 예측 오차가 줄면 예상량을 높입니다.';
      } else {
        const voted = past.winner;
        why =
          key === 'role' && voted
            ? A.roles[voted.role] + ' · 최근 ' + voted.count + '건 중 ' + voted.yes + '건 유용'
            : name + ' · 최근 ' + last.length + '건 중 ' + hits + '건';
        impact = ready
          ? {
              check:
                '실패 재현과 수정 후 대조를 브리핑에 제안합니다. 방향에 직접 추가할 수 있습니다.',
              flow: '같은 호출의 반복을 줄이도록 실행 전 확인할 항목을 제안합니다.',
              role:
                '새 보조 작업에서 ' + effect + ' 역할을 먼저 표시합니다. 요청은 직접 검토합니다.',
              view: '다음 핵심 세션을 열 때 반복 탐색을 접어 둡니다.',
            }[key]
          : '최근 6건 안에서 4건 이상을 관측하고 3분의 2 이상 일치하면 제안합니다. 두 번 연속 반대 결과가 나오면 기본값으로 돌아갑니다.';
      }
      const preview =
        n < rows.length
          ? '해당 시점의 판단을 보고 있습니다. 실제 설정은 유지됩니다.'
          : !p.applied[key] && ready
            ? '적용을 멈춘 상태입니다. 위 값은 학습 후보입니다.'
            : impact;
      const outcome = wrap('learnOutcome', node('strong', '', why), node('p', '', preview));
      if (key === 'flow' && past.pattern) {
        const x = past.pattern;
        outcome.append(
          node('strong', 'learnDiscovery', '발견한 순서 · ' + x.name),
          node(
            'small',
            '',
            '이후 실패 ' +
              x.hits +
              '/' +
              x.size +
              '턴 · 다른 순서 ' +
              x.contrast +
              '/' +
              x.others +
              '턴 · 따로 남긴 최근 3턴 중 같은 순서 ' +
              x.confirmed +
              '건 모두 실패'
          )
        );
      }
      if (key === 'flow' && past.comparison) {
        const v = past.comparison;
        const score = (arr) => arr.filter(Boolean).length + '/' + arr.length;
        outcome.append(
          node(
            'small',
            '',
            v.tool +
              ' 다음 호출 성공 · 바로 재시도 ' +
              score(v.direct) +
              ' · 조회 후 재시도 ' +
              score(v.look)
          ),
          node(
            'small',
            '',
            past.fallback ||
              '양쪽 각 3건 이상, 조회 후 성공률 차이 33%p 이상일 때 대처를 제안합니다.'
          )
        );
      }
      if (cost && axis === 0 && est.accepted) {
        const room = Math.min(100, 15 + Math.min(est.value, 11));
        if (room > 23)
          outcome.append(
            node(
              'small',
              '',
              '예시 · 5시간 잔여 ' +
                room +
                '%, 안전 여유 15%, 주간 여유 충분 시 일반 진행 → 짧은 검증'
            )
          );
      }
      const muted = p.m.muted.includes(key);
      const toggle = button(
        muted ? '학습 다시 허용' : '이 항목 기본값 사용',
        () => send({ op: 'switch', key, enabled: muted }),
        'tiny'
      );
      toggle.id = 'learnToggle';
      toggle.disabled = p.m.mode === 'off' || !!state.learningReason;
      const bottom = line(toggle, space());
      if (example) {
        for (const [i, label] of rules[key].slice(3).entries()) {
          const b = button(
            label,
            () => send({ op: 'simulate', key, high: !!i }),
            'tiny learnExperiment'
          );
          b.disabled = p.m.mode === 'off';
          b.dataset.high = i;
          bottom.append(b);
        }
      }
      if (reuse) {
        // Keep the input attached so keyboard focus and pointer capture survive every frame.
        const mounted = detail.querySelector('.learnEvidence');
        mounted.querySelector('.learnChart').replaceWith(evidence.querySelector('.learnChart'));
        const oldLabels = mounted.querySelectorAll('.learnLine');
        evidence.querySelectorAll('.learnLine').forEach((el, i) => oldLabels[i].replaceWith(el));
        detail.querySelector('.learnReadout').replaceWith(body);
        detail.querySelector('.learnOutcome').replaceWith(outcome);
        return;
      }
      detail.replaceChildren(
        body,
        evidence,
        outcome,
        node('p', 'learnExplain', practice[key]),
        bottom
      );
    }
    const reset = button('학습 기록 삭제', () => send({ op: 'reset' }), 'tiny');
    reset.id = 'learnReset';
    rerender = render;
    modal('프로젝트 학습', [panel], [reset, button('닫기', close, 'primary')]);
    render();
  }
  on('learning', () => open());
  return { sync, profile, open, suggestion, rating, insert };
})();
