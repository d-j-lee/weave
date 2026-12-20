// The issuing PC supplies closed actions. Neither speech nor a model supplies execution parameters.
(function (root, build) {
  if (typeof module === 'object') module.exports = build(require('./assistant-dialog.js'));
  else root.WeaveVoice = build(root.WeaveAssistant);
})(globalThis, function (dialog) {
  'use strict';
  const menu = {
    verify: ['테스트 재실행', '승인된 사본에서 같은 테스트를 실행해요. 네트워크는 격리되지 않아요.'],
    brief: [
      'AI 브리핑',
      '클로드 제한 모드에 프로젝트 요약을 보내 의견을 받아요. 모델 사용량이 발생해요.',
    ],
    start: [
      '한 번 시작',
      '승인한 목표로 클로드 한 턴을 시작해요. 기존 권한으로 파일을 바꾸거나 명령을 실행할 수 있어요.',
    ],
  };
  const id = () => globalThis.crypto.randomUUID();
  const stale = () => {
    throw Object.assign(Error('안건이 바뀌었어요. 다시 들어 주세요.'), { status: 409 });
  };
  const direct = [
    [
      'verify',
      /^(?:테스트|검증|시험)(?:를|을)?(?:다시)?(?:재실행|재검증|실행|돌려|돌려봐|해|시작|진행)(?:해)?(?:줘|주세요|해줘|해봐)?$/,
    ],
    ['brief', /^(?:ai|에이아이|클로드)브리핑(?:해줘|해줘요|해주세요|요청)?$/i],
    [
      'start',
      /^(?:(?:위임|오토파일럿|클로드|작업)(?:을)?)?(?:한번|한턴)(?:만)?(?:시작|진행|실행)(?:해줘|해주세요)?$/,
    ],
  ];
  function create({ plans, until, authorized, now = Date.now }) {
    const controller = new AbortController();
    let stamp = id(),
      baseStamp,
      job,
      pending,
      menuTurn,
      menuUntil,
      timer,
      revoked = false;
    const entries = plans.map(({ action, limit, scope }) => ({
      id: action,
      title: menu[action][0],
      detail: menu[action][1],
      left: limit,
      scope,
    }));
    const change = () => {
      stamp = id();
    };
    const reset = () => {
      if (pending || menuTurn) change();
      pending = null;
      menuTurn = null;
    };
    const running = () => job?.status === 'running';
    const revoke = () => {
      if (revoked) return;
      revoked = true;
      clearTimeout(timer);
      reset();
      for (const entry of entries) entry.left = 0;
      if (running())
        job = {
          ...job,
          status: 'held',
          summary: '위임이 끝나 결과 확인을 멈췄어요. 이미 전달한 작업은 계속될 수 있어요. PC에서 확인하세요.',
          updatedAt: now(),
        };
      change();
      controller.abort();
    };
    // The timer also ends a quiet grant. Check wall time on access in case
    // the PC resumed from sleep before its timers ran.
    function expire() {
      const remaining = until - now();
      if (!(remaining > 0)) return revoke();
      timer = setTimeout(expire, Math.min(remaining, 2147483647));
      timer.unref?.();
    }
    if (Number.isSafeInteger(until)) expire();
    else revoke();
    const live = () => {
      if (!revoked && !(now() < until)) revoke();
      return !revoked;
    };
    const allowed = () => live() && authorized() === true && live();
    const safe = (entry) => {
      try {
        return entry.scope.valid() === true;
      } catch {
        return false;
      }
    };
    function observe(base) {
      if (!live()) return;
      if (baseStamp !== base.revision) {
        reset();
        baseStamp = base.revision;
      }
      if (menuTurn && now() >= menuUntil) reset();
      for (const entry of entries) {
        if (entry.left && !running() && !safe(entry)) {
          entry.left = 0;
          reset();
          change();
        }
      }
    }
    function snapshot() {
      live();
      return {
        until,
        actions: entries.map(({ id, title, detail, left }) => ({ id, title, detail, left })),
        pending: pending ? { id: pending.id, title: pending.title, until: menuUntil } : null,
        job: job ? { ...job } : null,
      };
    }
    function run(entry) {
      // Consume and invalidate the spoken choice synchronously, before any asynchronous preflight.
      reset();
      entry.left--;
      job = {
        id: id(),
        title: entry.title,
        status: 'running',
        summary: entry.title + ' 요청을 접수했어요. 실행 조건을 확인하고 있어요.',
        updatedAt: now(),
      };
      change();
      const finish = (status, summary) => {
        if (!live()) return;
        job = { ...job, status, summary, updatedAt: now() };
        change();
      };
      Promise.resolve()
        .then(async () => {
          if (!safe(entry) || !allowed())
            return finish('held', '실행 직전 위임 조건이 달라져 보류했어요.');
          const outcome = await entry.scope.run(allowed, { signal: controller.signal, until });
          finish(outcome.ok ? 'succeeded' : outcome.held ? 'held' : 'failed', outcome.summary);
        })
        .catch(() =>
          finish('held', '실행 결과를 확인하지 못했어요. 자동으로 다시 시도하지 않아요. PC에서 확인하세요.')
        );
    }
    function dispatch(op, body, base, fallback, client, turn) {
      observe(base);
      const revision = () => base.revision + '.' + stamp;
      if (op !== 'view' && body.revision !== revision()) stale();
      const reply = (spoken, listen = false) => ({
        ...base,
        voice: snapshot(),
        revision: revision(),
        spoken,
        listen,
      });
      const pass = (text, followUp) => {
        const next = fallback(
          {
            ...body,
            revision: base.revision,
            ...(text === undefined ? {} : { text }),
          },
          followUp
        );
        if (op === 'export') return next;
        base = next;
        observe(next);
        return reply(next.spoken, next.listen);
      };
      if (op === 'view') return reply(base.spoken);
      if (op !== 'say') return pass();
      const text = body.text;
      if (typeof text !== 'string' || !text.trim() || text.length > 300) stale();
      const line = text
        .normalize('NFKC')
        .replace(/\s/g, '')
        .replace(/^위브(?:야|비서)?[,!]?/, '');
      const words = line.replace(/[.!?]+$/, '');
      const who = client === 'assist' ? turn : client;
      const intent = dialog.intent(text, entries);
      const result =
        /^(?:방금|최근|마지막)?(?:실행|작업|테스트|검증)?결과(?:를|가)?(?:어때|어떻게됐어|알려줘|읽어줘|다시알려줘|브리핑|말해줘)?$/.test(
          words
        );
      if (result) {
        reset();
        return reply(job?.summary || '이 위임에서 아직 실행한 일이 없어요.');
      }
      if (/^검토(?:[1-3]번|확정|취소|선택지)$/.test(words) && !line.includes('?')) {
        reset();
        return pass(words.slice(2));
      }
      const list =
        /^(?:위임(?:목록|한일|범위)|실행(?:목록|선택지|할수있는일|가능한(?:작업|일))|뭘할수있어)(?:말해줘|알려줘|읽어줘)?$/.test(
          words
        );
      const match = direct.find(([, pattern]) =>
        pattern.test(words.replace(/^(?:아니야|아니|정정),?/, ''))
      );
      const confirm = /^실행확정[.!]*$/.test(line);
      const cancel = /^실행취소$/.test(words) || (menuTurn && ['cancel', 'stop'].includes(intent.name));
      if (cancel && !line.includes('?')) {
        reset();
        return reply(
          running()
            ? '이미 접수한 작업은 진행 중이에요.'
            : '실행 선택을 비웠어요. 위임 횟수는 그대로예요.'
        );
      }
      const selecting = menuTurn && intent.name === 'pick';
      if (running() && (list || match || confirm || selecting || intent.name === 'brief'))
        return reply(job.summary);
      if (confirm || match || list || selecting) {
        if (!who) return reply('이 대화에서는 위임을 사용할 수 없어요. 위브 비서를 다시 불러 주세요.');
        if (!allowed() || !entries.some((e) => e.left)) {
          reset();
          return reply('지금 쓸 수 있는 위임이 없어요. 기한이나 남은 횟수, 작업 조건을 확인하세요.');
        }
        if (confirm) {
          if (!pending || menuTurn !== who || !pending.left || !safe(pending)) {
            reset();
            return reply('먼저 실행할 일을 고르고 조건을 들어 주세요. 위임 목록을 들을까요?', true);
          }
          run(pending);
          return reply(job.summary);
        }
        if (list) {
          reset();
          menuTurn = who;
          menuUntil = Math.min(until, now() + 90000);
          change();
          return reply(
            entries
              .map((e, i) => i + 1 + '번 ' + e.title + ' ' + (e.left ? e.left + '회' : '사용 불가'))
              .join(', ') + '. 어떤 걸 할까요?',
            true
          );
        }
        const candidate = match
          ? entries.find((e) => e.id === match[0])
          : menuTurn === who
            ? entries[intent.index]
            : null;
        if (line.includes('?')) {
          reset();
          return reply(candidate?.detail || '위임 목록을 확인해 주세요.', true);
        }
        if (!candidate?.left) {
          reset();
          return reply('그 작업은 현재 허용된 범위에 없어요. 위임 목록을 들을까요?', true);
        }
        pending = candidate;
        menuTurn = who;
        menuUntil = Math.min(until, now() + 90000);
        change();
        return reply(
          candidate.title +
            '. ' +
            candidate.detail +
            ' 남은 ' +
            candidate.left +
            '회 중 1회를 써요. 동의하면 실행 확정, 바꾸려면 다른 작업을 말씀해 주세요.',
          true
        );
      }
      if (['brief', 'evidence', 'why', 'delta'].includes(intent.name)) {
        reset();
        const info = entries
          .filter((e) => e.left)
          .map((e) => e.title)
          .join(', ');
        if (!info) {
          const next = pass(text);
          return intent.name === 'brief'
            ? reply(
                base.headline +
                  ' ' +
                  base.summary +
                  ' ' +
                  (job?.summary || '지금 사용할 수 있는 위임이 없어요.')
              )
            : next;
        }
        return pass(
          text,
          intent.name === 'brief'
            ? ' 위임한 일은 ' + info + '입니다. 위임 목록이나 근거를 들을까요?'
            : ' 실행은 위임 목록, 검토만 하려면 검토 선택지라고 말씀해 주세요.'
        );
      }
      if (
        pending &&
        menuTurn === who &&
        ['confirm', 'current'].includes(intent.name) &&
        !line.includes('?')
      )
        return reply(pending.title + '을 선택했어요. 실행하려면 실행 확정이라고 말씀해 주세요.', true);
      if (menuTurn && ['compare', 'detail'].includes(intent.name)) {
        if (pending) {
          pending = null;
          change();
        }
        return reply(
          intent.name === 'compare'
            ? entries.map((e) => e.title + '. ' + e.detail).join(' ')
            : entries[intent.index]?.detail || '해당 번호가 없어요.',
          true
        );
      }
      // A new or ambiguous utterance must not leave a latent commitment behind.
      reset();
      return pass(text);
    }
    return { observe, snapshot, dispatch, revoke };
  }
  return { create, menu };
});
