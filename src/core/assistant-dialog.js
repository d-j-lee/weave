// One dialogue per personal workspace. A decision here is only a navigation draft for PC review.
(function (root, build) {
  if (typeof module === 'object') module.exports = build();
  else root.WeaveAssistant = build();
})(globalThis, function () {
  'use strict';

  const invalid = () => {
    throw Object.assign(new Error('요청 형식을 확인하세요.'), { status: 400 });
  };
  const stale = () => {
    throw Object.assign(new Error('안건이 바뀌었거나 답의 유효 시간이 지났어요. 다시 확인하세요.'), {
      status: 409,
    });
  };
  const randomId = () =>
    Array.from(globalThis.crypto.getRandomValues(new Uint8Array(8)), (n) =>
      n.toString(16).padStart(2, '0')
    )
      .join('')
      .toUpperCase();

  // The host produces public labels from fixed vocabulary. Never spread its private key or metadata.
  function snapshot(f) {
    const { phase, tone, headline, summary, advice, deadline } = f;
    return {
      phase,
      tone,
      headline,
      summary,
      evidence: [...f.evidence],
      progress: { done: f.progress.done, total: f.progress.total },
      advice,
      choices: f.choices.map(({ id, title, detail }) => ({ id, title, detail })),
      deadline,
    };
  }

  function prompt(s, draft, code) {
    return [
      '위브 전용 비서로 한국어로 대화해 줘. 아래 내용은 내보낸 시점의 요약이야.',
      '지금 판단할 일 하나와 그 이유를 먼저 짧게 말해 줘. 실제 작업, 승인, 실시간 조회는 할 수 없어.',
      '내가 묻는 동안은 근거와 불확실성을 구별하고, 선택을 정정하면 바뀐 부분만 되짚어 줘.',
      '마지막 선택의 의미를 확인하고 내가 명시적으로 동의한 뒤에만 해당 반환 코드 한 줄만 답해 줘.',
      '코드에 서식이나 설명을 붙이지 마. 보류하거나 합의하지 않았으면 코드를 주지 마.',
      '처음 내보낸 뒤 10분 안에 같은 안건에서 한 번만 쓸 수 있고, 위브에서는 초안으로만 받아.',
      '',
      s.phase + ' · ' + s.headline,
      s.summary,
      ...s.evidence.map((text) => '근거 · ' + text),
      '권장 · ' + s.advice,
      draft ? '현재 선택 · ' + draft.title : '아직 선택하지 않았어요.',
      ...s.choices.map((c, i) =>
        [i + 1 + '번 · ' + c.title + ' — ' + c.detail, '반환 코드 WEAVE-' + code + '-' + (i + 1)].join(
          '\n'
        )
      ),
    ].join('\n');
  }

  // Korean recognizers vary on spacing, digits and punctuation. Only full utterances can change a draft.
  const ordinals = ['첫', '두', '세', '네', '다섯', '여섯', '일곱', '여덟', '아홉'];
  function number(text) {
    const n = text.match(/^([1-9일이삼사오육칠팔구])번(?:째)?$/)?.[1];
    if (n) return Number(n) || '일이삼사오육칠팔구'.indexOf(n) + 1;
    return ordinals.findIndex((word) => text === word + '번째' || text === word + '째') + 1;
  }

  const read = [
    [
      'delta',
      /^(?:아까|그때|이전|마지막브리핑)?(?:부터|이후로|이후|랑|와)?(?:뭐가|무엇이|뭐|어떻게)?(?:바뀌었어|바뀌었지|달라졌어|달라졌지|달라진점|바뀐거|변경사항)(?:알려줘)?$/,
    ],
    [
      'brief',
      /^(?:지금|지금은|아까그거)?(?:브리핑|요약|현황|상황|진행상황|현재상태|어디까지(?:했어|됐어)|어떻게(?:됐어|되고있어)|내가볼것만|(?:내가)?(?:결정|확인|판단)할일(?:있어)?)(?:해줘|알려줘|말해줘|보여줘)?$/,
    ],
    ['short', /^(?:짧게|한줄로|결론만|핵심만|간단히)(?:말해줘|알려줘|해줘)?$/],
    [
      'why',
      /^(?:왜|왜그래|왜그렇게판단했어|이유|추천|뭘추천해)(?:를|가뭐야)?(?:말해줘|알려줘|보여줘|설명해줘)?$/,
    ],
    ['evidence', /^(?:근거|상세|자세히)(?:를|가뭐야)?(?:말해줘|알려줘|보여줘|설명해줘)?$/],
    [
      'list',
      /^(?:다른)?(?:선택지|보기|대안|옵션|선택항목)(?:를|가뭐야|가있어)?(?:다시)?(?:읽어줘|말해줘|알려줘|보여줘)?$/,
    ],
    [
      'compare',
      /^(?:선택지|대안|두개|두가지|내용)?(?:를)?비교(?:해줘|해봐)?$|^차이(?:점)?(?:가뭐야|알려줘)$/,
    ],
    ['current', /^(?:지금|아까|내가)?(?:내선택|선택한거|선택한것|뭐골랐어|초안|뭘골랐지)(?:알려줘)?$/],
    ['stop', /^(?:잠깐|됐어|그만|여기까지|끝|대화종료)$/],
  ];
  const change = [
    ['confirm', /^(?:(?:초안|선택)(?:을)?)?확정(?:해줘|할게)?$|^(?:PC|피시|피씨)검토요청$/i],
    ['cancel', /^(?:(?:초안|선택)(?:을)?)?(?:취소|보류)(?:해줘|할게)?$/],
    [
      'changes',
      /^(?:(?:중요한)?(?:변화|변경)(?:가있으면|되면|를)?|바뀌면|달라지면)알려줘$|^(?:변화)?알림(?:켜기|켜줘|시작)$/,
    ],
    ['quiet', /^(?:조용히|무음|알림무음)$/],
    ['later', /^(?:30분|삼십분)(?:뒤|후)(?:에)?(?:다시)?알려줘$/],
    ['off', /^(?:변화)?알림(?:끄기|꺼줘|해제|중지)$/],
  ];

  function intent(text, choices) {
    if (typeof text !== 'string' || text.length > 300 || !text.trim() || !text.isWellFormed())
      invalid();
    const line = text
      .normalize('NFKC')
      .replace(/\s/g, '')
      .replace(/^위브(?:야|비서)?[,!]?/, '');
    const words = line.replace(/[.?!]+$/, '').replace(/(?:주세요|줘요)$/, '줘');
    for (const [name, pattern] of read) if (pattern.test(words)) return { name };
    const titles = choices.map((c) => c.title.normalize('NFKC').replace(/\s/g, ''));
    if (line.includes('?') && titles.includes(words))
      return { name: 'detail', index: titles.indexOf(words) };
    const ask = number(words.replace(/(?:은|는|가|이)?(?:뭐야|알려줘|설명해줘|읽어줘)$/, ''));
    if (ask && (line.includes('?') || !number(words))) return { name: 'detail', index: ask - 1 };
    if (!line.includes('?')) {
      for (const [name, pattern] of change) if (pattern.test(words)) return { name };
      const correction = words.split(/말고,?/);
      const target = correction.length === 2 && number(correction[0]) ? correction[1] : words;
      const select = target
        .replace(/^(?:아니야|아니|정정|그거말고),?/, '')
        .replace(
          /(?:으?로|을|를)?(?:선택해줘|선택할게|선택|할게|해줘|바꿔줘|바꿔|정정해줘|정정)?$/,
          ''
        );
      const choice = number(select);
      if (choice) return { name: 'pick', index: choice - 1 };
      const title = titles.includes(words) ? words : select;
      const index = titles.indexOf(title);
      if (index >= 0 && titles.lastIndexOf(title) === index) return { name: 'pick', index };
    }
    return { name: 'help' };
  }

  const speak = (text) => text.trim().replace(/([^.!?])$/, '$1.');
  const list = (s) => s.choices.map((c, i) => i + 1 + '번 ' + c.title).join(', ');
  const minute = 60_000;
  function delta(before, current) {
    if (!before) return '첫 브리핑이에요. ' + speak(current.headline);
    if (before.phase !== current.phase)
      return before.phase + '에서 ' + current.phase + ' 상태로 바뀌었어요. ' + speak(current.headline);
    const { done, total } = current.progress;
    if (total !== before.progress.total || done !== before.progress.done)
      return (
        '현재 완료 기준 ' + total + '건 중 ' + done + '건을 확인했어요. ' + speak(current.headline)
      );
    if (JSON.stringify(before) === JSON.stringify(current)) return '지난 브리핑과 같아요.';
    return '판단 자료가 바뀌었어요. ' + speak(current.headline) + ' ' + speak(current.summary);
  }

  function create({ random = randomId, now = Date.now } = {}) {
    let revision, updatedAt, lastKey, lastSnapshot;
    let draft = null,
      handoff = null,
      notice = null,
      watch = 'off';
    let lastBrief,
      resumeAt,
      pending = false,
      notifyAfter = 0;

    function advance(time) {
      revision = random();
      updatedAt = time;
      handoff = null;
    }

    function dispatch(op, body, facts, client = 'desktop', followUp) {
      if (!['desktop', 'assist', 'android', 'chatgpt'].includes(client)) invalid();
      if (!['view', 'say', 'export', 'import'].includes(op)) invalid();
      if (!body || typeof body !== 'object' || Array.isArray(body)) invalid();
      const fields = {
        view: [],
        say: ['revision', 'text'],
        export: ['revision'],
        import: ['revision', 'answer'],
      }[op];
      if (Object.keys(body).length !== fields.length || !fields.every((k) => Object.hasOwn(body, k)))
        invalid();
      const time = now();
      const s = snapshot(facts);
      const current = JSON.stringify(s);
      if (lastKey !== facts.key || lastSnapshot !== current) {
        if (watch === 'changes' && lastSnapshot !== current) pending = true;
        lastKey = facts.key;
        lastSnapshot = current;
        draft = null;
        advance(time);
      }
      // Emit at most once per minute, coalescing later changes for the next poll.
      const due = resumeAt !== undefined && time >= resumeAt;
      if (due) {
        watch = 'changes';
        resumeAt = undefined;
        advance(time);
      }
      if (due || (pending && time >= notifyAfter)) {
        pending = false;
        notifyAfter = time + minute;
        notice = {
          id: random(),
          text: due ? '위브를 다시 확인할 시간이에요.' : '위브에서 확인할 내용이 바뀌었어요.',
        };
      }
      if (notice && time >= notifyAfter) notice = null;
      if (handoff && (time < handoff.at || time >= handoff.at + 10 * minute)) handoff = null;
      if (op !== 'view' && body.revision !== revision) stale();

      function reply(spoken, listen = false) {
        return {
          ...s,
          revision,
          updatedAt,
          spoken,
          listen,
          watch,
          draft: draft && { ...draft },
          notice: notice && { ...notice },
        };
      }

      function choose(index) {
        const choice = s.choices[index];
        if (!choice) return reply('해당 번호가 없어요. ' + speak(list(s)), true);
        draft = { ...choice, confirmed: false };
        advance(time);
        return reply(
          speak(choice.title) +
            ' ' +
            speak(choice.detail) +
            ' PC에서 검토하려면 확정, 바꾸려면 다른 번호를 말씀해 주세요.',
          true
        );
      }

      const brief =
        speak(s.headline) +
        ' ' +
        speak(s.summary) +
        (s.deadline > time
          ? ' 조회 시점에 약 ' + Math.ceil((s.deadline - time) / 1000) + '초 남았어요.'
          : '');
      if (op === 'view') return reply(brief);
      if (op === 'export') {
        if (!s.choices.length || s.choices.length > 9) invalid();
        handoff ??= { at: time, code: random() };
        return { prompt: prompt(s, draft, handoff.code) };
      }
      if (op === 'import') {
        const { answer } = body;
        if (typeof answer !== 'string' || answer.length > 64) invalid();
        const match = /^WEAVE-([A-F0-9]{16})-([1-9])$/.exec(answer);
        if (!match || !s.choices[Number(match[2]) - 1]) invalid();
        if (!handoff || match[1] !== handoff.code) stale();
        return choose(Number(match[2]) - 1);
      }

      const question = followUp ?? ' 근거와 선택지 중 무엇을 들을까요?';
      const { name, index } = intent(body.text, s.choices);
      switch (name) {
        case 'delta': {
          const text = delta(lastBrief, s);
          lastBrief = snapshot(s);
          return reply(text + question, true);
        }
        case 'short':
          lastBrief = snapshot(s);
          return reply(speak(s.headline));
        case 'brief':
          lastBrief = snapshot(s);
          return reply(brief + question, true);
        case 'why':
          return reply(speak(s.headline) + ' ' + speak(s.advice) + question, true);
        case 'evidence':
          return reply(
            [...s.evidence, s.advice].map(speak).join(' ') +
              (followUp ?? ' 다음은 선택지 또는 그만이라고 말씀해 주세요.'),
            true
          );
        case 'list':
          return reply(speak(list(s)) + ' 어떤 번호가 좋을까요?', true);
        case 'compare':
          return reply(
            s.choices.map((c, i) => i + 1 + '번. ' + speak(c.detail)).join(' ') +
              ' 어떤 번호가 좋을까요?',
            true
          );
        case 'detail': {
          const item = s.choices[index];
          return reply(
            item ? speak(item.title) + ' ' + speak(item.detail) : '해당 번호가 없어요.',
            true
          );
        }
        case 'current':
          return reply(
            draft
              ? (draft.confirmed ? 'PC 검토 대기 중이에요. ' : '선택한 초안이에요. ') +
                  speak(draft.title)
              : '선택한 초안이 없어요.'
          );
        case 'stop':
          return reply('여기까지 들려드릴게요. 작업은 그대로예요.');
        case 'pick':
          return choose(index);
        case 'confirm':
          if (!draft) return reply('먼저 번호를 골라 주세요. ' + speak(list(s)), true);
          if (!draft.confirmed) {
            draft.confirmed = true;
            advance(time);
          }
          return reply(
            speak(draft.title) +
              ' PC 검토용으로 남겼어요. 근거가 바뀌면 해제돼요. 작업을 실행하거나 승인하지 않았어요.'
          );
        case 'cancel':
          if (!draft && !handoff) return reply('보류할 초안이 없어요.');
          draft = null;
          advance(time);
          return reply('선택을 비웠어요. 진행 중인 작업은 그대로예요.');
        case 'later':
          if (watch !== 'changes' && resumeAt === undefined)
            return reply('먼저 변화 알림을 켜 주세요. 변화 알려줘라고 말씀하시면 돼요.', true);
          watch = 'quiet';
          pending = false;
          notice = null;
          resumeAt = time + 30 * minute;
          advance(time);
          return reply('30분 뒤 연결된 기기에서 한 번 알리고 변화 알림을 다시 켤게요.');
        case 'changes':
        case 'quiet':
        case 'off':
          if (watch !== name || resumeAt !== undefined) {
            watch = name;
            notice = null;
            pending = false;
            resumeAt = undefined;
            notifyAfter = 0;
            advance(time);
          }
          return reply(
            {
              changes: '상태가 바뀌면 연결된 기기에 알림을 준비할게요.',
              quiet: '변화 알림을 잠시 멈췄어요. 다시 받으려면 변화 알려줘라고 말해 주세요.',
              off: '변화 알림을 껐어요.',
            }[name]
          );
        default:
          if (
            /^(?:위브(?:야|비서)?[,!]?)?(?:실행확정|위임목록|테스트재실행|AI브리핑|한번시작|실행결과|결과알려줘)[.!?]*$/i.test(
              body.text.normalize('NFKC').replace(/\s/g, '')
            )
          )
            return reply(
              '이 연결에 설정된 실행 위임이 없어요. 브리핑과 검토용 선택지는 들을 수 있어요.',
              true
            );
          return reply('브리핑, 근거, 선택지 또는 선택 번호를 말씀해 주세요.', true);
      }
    }
    return { dispatch };
  }

  return { create, intent };
});
