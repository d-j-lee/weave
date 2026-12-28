// The demo exercises the same state machine and edit validator using scripted model answers.
window.attachScenario = function (api) {
  const { Flow, view } = WeaveFlow;
  const file = 'src/payments/authorize.ts',
    test = 'tests/authorize.spec.ts';
  const files = [
    {
      name: file,
      content: [
        'import { gateway, payments } from "./gateway";',
        '',
        'export async function authorize(input: Payment) {',
        '  const key = input.idempotencyKey;',
        '  return gateway.charge(input);',
        '}',
        '',
      ].join('\n'),
    },
    {
      name: test,
      content: ['describe("authorize", () => {', '  beforeEach(resetGateway);', '});', ''].join('\n'),
    },
  ];
  const initial = {
    goal: '결제 재시도 시 중복 승인 방지',
    rules: '외부 API 유지 · 동일 키 24시간 보관 · 동시 요청에서도 승인 1회',
    names: [file, test],
    repair: false,
    cap: 1,
  };
  const data = (key, fixed) => {
    const answer = (summary, verdict, where, line, evidence, action) => ({
      summary,
      verdict,
      file: where,
      line,
      evidence,
      action,
    });
    switch (key) {
      case 'plan':
        return {
          summary: '요청 키를 결제 단위로 고정하고 재시도 경로와 동시성을 분리해 검토합니다.',
          steps: [
            '기존 승인 API와 키의 유효 범위를 확인한다.',
            '동일한 요청은 기존 승인 결과를 돌려준다.',
            '순차 재시도와 동시 요청을 각각 검토한다.',
          ],
          criteria: ['키 유효기간 24시간', '기존 외부 API 유지', '동일 키의 승인 호출은 1회'],
        };
      case 'build':
        return {
          summary: fixed
            ? '원자적으로 키를 확보하는 기존 결제 저장소를 사용하도록 수정했습니다.'
            : '기존 결과 조회와 재시도 테스트를 추가했습니다.',
          edits: [
            {
              file,
              before: '  return gateway.charge(input);',
              after: fixed
                ? [
                    '  return payments.runOnce(key, { ttlHours: 24 },',
                    '    () => gateway.charge(input, { idempotencyKey: key })',
                    '  );',
                  ].join('\n')
                : [
                    '  const saved = await payments.get(key);',
                    '  if (saved) return saved;',
                    '  const result = await gateway.charge(input);',
                    '  await payments.set(key, result, { ttlHours: 24 });',
                    '  return result;',
                  ].join('\n'),
            },
            {
              file: test,
              before: '  beforeEach(resetGateway);',
              after: [
                '  beforeEach(resetGateway);',
                '  it("charges only once", async () => {',
                fixed
                  ? '    await Promise.all([authorize(input), authorize(input)]);'
                  : '    await authorize(input); await authorize(input);',
                '    expect(gateway.charge).toHaveBeenCalledTimes(1);',
                '  });',
              ].join('\n'),
            },
          ],
        };
      case 'audit':
        return fixed
          ? answer(
              '키 선점으로 경합 구간을 줄였습니다.',
              'clear',
              file,
              5,
              '승인 호출이 runOnce 안에 있고 결제사에도 동일한 키가 전달됩니다.',
              '실제 저장소의 원자성과 장애 시 재시도를 통합 환경에서 확인하세요.'
            )
          : answer(
              '동시 요청에서 중복 승인 가능',
              'block',
              file,
              7,
              '두 요청이 같은 키를 동시에 조회하면 둘 다 빈 결과를 받을 수 있습니다. 첫 번째 요청이 저장하기 전에 두 번째 승인도 실행됩니다.',
              '승인 전에 키를 원자적으로 선점하고 결제사에도 같은 키를 전달하세요.'
            );
      case 'verify':
        return fixed
          ? answer(
              '동시 요청 테스트를 추가했습니다.',
              'clear',
              test,
              4,
              '두 요청을 동시에 시작하고 승인 호출 수를 검증하는 코드가 있습니다. 테스트는 아직 실행하지 않았습니다.',
              '두 인스턴스에서 동일한 키로 통합 테스트를 실행하세요.'
            )
          : answer(
              '순차 테스트로는 경합을 재현할 수 없습니다.',
              'check',
              test,
              4,
              '앞선 요청이 끝난 후 다음 요청을 보내므로 동시 승인 경로를 검증하지 못합니다.',
              '같은 키를 가진 두 요청을 동시에 보내고 승인 횟수를 검증하세요.'
            );
      default:
        return fixed
          ? answer(
              '변경안을 확인하고 적용할 수 있습니다.',
              'clear',
              file,
              5,
              '두 검토 모두 기존 차단 사유가 반영됐다고 판단했습니다. 실제 결제 연동과 원자성은 별도로 검증해야 합니다.',
              '스테이징 환경에서 동시 요청을 재현하고 승인 횟수를 확인하세요.'
            )
          : answer(
              '동시 요청에서 중복 승인 가능',
              'block',
              file,
              7,
              '먼저 승인한 뒤에 키를 저장합니다. 요청이 겹치면 두 결제가 모두 승인될 수 있습니다.',
              '키를 먼저 선점하고 동시 요청 테스트를 추가한 뒤 다시 검토하세요.'
            );
    }
  };
  let step = 0,
    quick = false,
    cb = () => {},
    saved = null;
  const engine = new Flow({
    screen: (payload) => WeaveClearance.checkPayload(payload, api.inspect().routing?.domain),
    now: () => (quick ? 1700000000000 + (step += 1700) : Date.now()),
    call: async (key, p, s, signal, cap, ctx) => {
      ctx.dispatched?.();
      if (!quick)
        await new Promise((r) =>
          setTimeout(r, { plan: 650, build: 950, audit: 800, verify: 1200, decide: 640 }[key])
        );
      signal.throwIfAborted();
      const fixed = key === 'build' ? !!ctx.feedback : !!ctx.files[0].content.includes('runOnce');
      const value = data(key, fixed);
      if (ctx.team) {
        if (key === 'plan')
          Object.assign(value, {
            assignments:
              engine.current.maxBuilders === 1
                ? [
                    {
                      slot: 1,
                      files: [file, test],
                      task: '키 선점과 동시 요청 회귀 테스트를 함께 구현하세요. 외부 API와 24시간 유효기간을 유지하세요.',
                    },
                  ]
                : [
                    {
                      slot: 1,
                      files: [file],
                      task: '승인 요청 전에 키를 선점합니다. 외부 API와 24시간 유효기간을 유지하세요.',
                    },
                    {
                      slot: 2,
                      files: [test],
                      task: '중복 키를 가진 동시 요청에서도 결제 승인 호출이 한 번인지 검증할 테스트를 설계하세요.',
                    },
                  ],
            audit: '조회와 저장 사이에 중복 결제가 가능한지 검토하세요.',
            verify: '동시 요청을 실제로 재현하는 반례가 있는지 판단하세요.',
          });
        if (key === 'build') {
          value.edits = value.edits.filter((e) => ctx.assignment.files.includes(e.file));
          if (ctx.assignment.files.length === 1)
            value.summary =
              ctx.assignment.slot === 1
                ? fixed
                  ? '승인 전 키 선점으로 변경했습니다.'
                  : '저장된 승인 결과를 먼저 조회합니다.'
                : fixed
                  ? '병렬 재시도 사례를 추가했습니다.'
                  : '순차 재시도 검증을 추가했습니다.';
        }
        if (key === 'decide') value.next = fixed ? 'accept' : 'revise';
      }
      return {
        data: value,
        cost:
          ctx.team && !['plan', 'decide'].includes(key)
            ? undefined
            : { plan: 0.07, build: 0.18, audit: 0.09, verify: 0.06, decide: 0.04 }[key],
      };
    },
    inspect: async () => ({ ok: true, stale: false }),
    notify: (r) => {
      if (!quick) cb(r);
    },
  });
  const id = () => Math.random().toString(16).slice(2, 10);
  api.onflow = (f) => (cb = f);
  api.prepare = async () => {
    if (engine.current) return view(engine.current);
    quick = true;
    await engine.execute({ ...initial, id: '8a42bc17', revision: '7d9c3e198c03', files });
    quick = false;
    const r = engine.current;
    const delta = Date.now() - r.end - 45000;
    r.started += delta;
    r.end += delta;
    for (const n of Object.values(r.nodes)) {
      n.begin += delta;
      n.end += delta;
    }
    return view(r);
  };
  api.listScope = async () => initial.names;
  let running = null;
  api.stopValidation = () => {
    if (running) running.stop = true;
  };
  api.validate = async ({ runId, names, entry }) => {
    if (running || engine.running) throw Error('기존 실행을 먼저 마치세요.');
    const r = engine.current,
      mode = !!runId;
    if (mode && r?.id !== runId) throw Error('최신 검토를 다시 선택하세요.');
    const task = (running = {});
    const success = mode ? r.verdict === 'clear' : !!r?.applied;
    const item = {
      id: crypto.randomUUID(),
      runId,
      names,
      entry,
      time: Date.now(),
      revision: (!mode && success ? 'b' : 'a').repeat(64),
      target: (mode || success ? 'b' : 'a').repeat(64),
      status: 'running',
    };
    if (mode) {
      r.checkId = item.id;
      engine.emit();
    }
    const panel = { id: item.id, phase: mode ? '원본 실행' : '현재 코드 실행', rows: [] };
    api.testEvent(item, panel, 'CheckStarted');
    await new Promise((r) => setTimeout(r, 560));
    if (!task.stop && mode) {
      panel.phase = '변경안 실행';
      api.testEvent(item, panel);
      await new Promise((r) => setTimeout(r, 560));
    }
    panel.phase = '';
    if (task.stop) item.status = 'cancelled';
    else {
      const meta = (ok) => ({
        total: 5,
        passed: ok ? 5 : 3,
        failed: ok ? 0 : 2,
        skipped: 0,
        node: '24.24.0',
        elapsed: ok ? 136 : 154,
        code: ok ? 0 : 1,
      });
      if (mode) {
        item.before = meta(false);
        item.delta = { fixed: success ? 2 : 0, regressed: 0, missing: 0, added: 0 };
      }
      item.result = meta(success);
      item.status = success ? 'passed' : 'failed';
      panel.rows = [
        '동일 키 동시 요청의 승인 횟수',
        '실패 결과 공유와 재시도',
        '순차 재호출',
        '서로 다른 키 처리',
        '기존 승인값 보존',
      ].map((name, i) => ({
        name,
        line: 42 + i * 5,
        ms: 20 + i,
        prior: mode ? (i < 2 ? 'fail' : 'pass') : '',
        state: success || i >= 2 ? 'pass' : 'fail',
        reason: !success && i < 2 ? '기대 1회 · 실제 4회' : '',
        oldReason: mode && i < 2 ? '기대 1회 · 실제 4회' : '',
      }));
    }
    running = null;
    api.testEvent(item, panel, 'CheckFinished');
    engine.emit();
    return true;
  };
  let permit;
  api.unitPreview = async ({ names, brief }) => {
    const r = api.inspect().routing;
    if (
      r.scope !== 'work' ||
      r.kind === 'unknown' ||
      !brief.trim() ||
      brief.length > 600 ||
      JSON.stringify(names) !== JSON.stringify(initial.names)
    )
      throw Error('예시 파일과 공유 지시를 확인하세요.');
    WeaveClearance.checkUnit({ brief, files, domain: r.domain });
    const ticket = crypto.randomUUID();
    permit = { ticket, brief, route: JSON.stringify(r) };
    return {
      ticket,
      files: structuredClone(files),
      bytes: files.reduce((n, f) => n + new TextEncoder().encode(f.content).length, 0),
    };
  };
  function delegationRoute() {
    const { director, routing, provider } = api.inspect();
    if (director?.armed || director?.busy) throw Error('프로젝트 오토파일럿을 먼저 중지하세요.');
    if (provider !== 'claude') throw Error('핵심 세션을 Claude Code로 전환하세요.');
    return routing;
  }
  api.delegate = async (req) => {
    const route = delegationRoute();
    if (!req.team && !route.privateClaude) throw Error('업무에 맞는 Claude 프로필을 확인하세요.');
    if (req.team && route.scope !== 'personal') {
      if (
        req.unit !== 'shared' ||
        route.scope !== 'work' ||
        !permit ||
        permit.ticket !== req.ticket ||
        req.brief !== permit.brief ||
        permit.route !== JSON.stringify(route) ||
        !req.checkpoint ||
        req.repair ||
        req.previous ||
        req.feedback
      )
        throw Error('공유할 작업을 다시 검토하세요.');
      permit = null;
      if (route.kind === 'personal') req = { ...req, goal: req.brief, rules: '' };
    }
    if (running || engine.running) throw Error('다른 작업이 진행 중입니다.');
    const prior = req.previous ? engine.current : null;
    engine
      .execute({ ...initial, ...req, id: id(), revision: '7d9c3e198c03', files, prior })
      .catch((e) => console.error(e.message));
    return true;
  };
  api.continueTeam = (id) => {
    delegationRoute();
    return engine.release(id);
  };
  api.halt = () => engine.stop();
  api.recheck = async () => true;
  api.merge = async ({ reverse }) => {
    const r = engine.current;
    if (!r || r.status !== 'ready' || r.verdict !== 'clear' || r.stale || r.applied !== reverse)
      return false;
    if (running || (!reverse && WeaveChecks.gate(api.inspect(), r))) return false;
    r.applied = !reverse;
    api.changed(r.applied);
    engine.emit();
    api.note(
      reverse
        ? '예시 적용을 되돌렸습니다.'
        : '예시 패치를 적용했습니다. 실제 파일은 변경하지 않았습니다.'
    );
    return true;
  };
  api.saveRun = async () => {
    saved = { ...view(engine.current), archived: true };
    return true;
  };
  api.recall = async () => saved;
  const forget = api.forget;
  api.forget = () => {
    engine.stop();
    engine.current = null;
    saved = null;
    cb(null);
    return forget();
  };
  api.draft = async (s) => {
    document.getElementById('demoInput').value = typeof s === 'string'
      ? '검토 메모 · ' + s
      : '작업 지시 · ' + s.instruction.replace(/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/g, ' ').trim();
    return true;
  };
  return api;
};

// Standalone, intentionally local example. Executes two fixed functions, never evaluates generated code.
window.raceLab = async function (count) {
  const tick = () => new Promise((r) => setTimeout(r, 12));
  async function measure(reserve) {
    const records = new Map(),
      trace = [],
      start = performance.now();
    let calls = 0;
    const log = (i, key) => trace.push({ i, key, at: performance.now() - start });
    async function authorize(i) {
      log(i, 'read');
      const key = 'same-order';
      if (records.has(key)) {
        log(i, 'shared');
        return records.get(key);
      }
      const charge = async () => {
        log(i, 'call');
        calls++;
        await tick();
        log(i, 'done');
        return i;
      };
      if (reserve) {
        const pending = charge();
        records.set(key, pending);
        return pending;
      }
      const result = await charge();
      records.set(key, result);
      return result;
    }
    const values = await Promise.all(Array.from({ length: count }, (_, n) => authorize(n)));
    return { calls, unique: new Set(values).size, trace };
  }
  return Promise.all([measure(false), measure(true)]);
};
