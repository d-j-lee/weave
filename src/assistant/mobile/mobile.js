'use strict';

const byId = (id) => document.getElementById(id);
const setText = (id, text) => {
  const el = byId(id);
  if (el.textContent !== text) el.textContent = text;
};
function message(id, text = '') {
  setText(id, text);
  byId(id).hidden = !text;
}

const storageKey = 'weave.assistant.android';
const receiptKey = storageKey + '.previousJob';
const unknownReceipt =
  '이번 실행 요청의 접수를 확인하지 못했어요. 다시 실행하기 전에 남은 횟수와 진행 상태를 확인하세요.';
let previousJobId = null;
const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
const synth = window.speechSynthesis;
let token = '';
let view;
let busy = false;
let refreshing = null;
let lastNotice;
let lastReply;
let draftRevision;
let handoffRevision;
let utterance;
let recognizer;
let speechGeneration = 0;
let micConsent = false;
let readConsent = false;
let pendingConsent;
let reviewed;
let conversation;
let audioTimeout;
const canRead = !!(synth && window.SpeechSynthesisUtterance);

// Preserve only the preceding opaque ID across a reload. Empty means no prior job, null no uncertainty.
function rememberPreviousJob(id) {
  previousJobId = id;
  try {
    if (id === null) sessionStorage.removeItem(receiptKey);
    else sessionStorage.setItem(receiptKey, id);
  } catch {
    // As with the connection, use memory if tab storage is unavailable.
  }
}

function store(value) {
  rememberPreviousJob(null);
  token = value;
  try {
    if (token) sessionStorage.setItem(storageKey, token);
    else sessionStorage.removeItem(storageKey);
  } catch {
    // Private browsing may limit storage. Keep this connection in memory only.
  }
}

async function post(method, data) {
  const headers = { 'Content-Type': 'application/json' };
  if (method !== 'pair') headers.Authorization = 'Bearer ' + token;
  const response = await fetch('/api/' + method, {
    method: 'POST',
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(10000),
    headers,
    body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error || '요청을 처리할 수 없어요.');
    error.status = response.status;
    throw error;
  }
  return result;
}

function exit(messageText) {
  stopSpeech();
  reviewed = null;
  store('');
  view = null;
  lastNotice = null;
  lastReply = null;
  draftRevision = null;
  readConsent = micConsent = false;
  pendingConsent = null;
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  for (const id of ['message', 'answer', 'prompt', 'code']) byId(id).value = '';
  byId('choices').replaceChildren();
  byId('evidence').replaceChildren();
  byId('allowed').replaceChildren();
  for (const id of ['device', 'access', 'readback', 'jobTitle', 'jobSummary']) setText(id, '');
  for (const id of ['summary', 'headline', 'selection', 'impact', 'advice', 'phase']) setText(id, '');
  for (const id of ['reply', 'notice', 'deadline']) message(id);
  byId('desk').hidden = byId('dock').hidden = byId('logout').hidden = true;
  byId('pair').hidden = false;
  byId('connection').classList.remove('live');
  setText('connection', 'PC 연결 대기');
  message('error', messageText);
  byId('code').focus();
}

function renderVoice(next) {
  byId('deviceLine').hidden = !next.device;
  setText('device', next.device || '');
  const grant = next.voice;
  byId('grant').hidden = !grant;
  if (!grant) return setText('access', '브리핑 · 검토');

  const { actions, pending, job } = grant;
  if (JSON.stringify(view?.voice?.actions) !== JSON.stringify(actions)) {
    byId('allowed').replaceChildren(
      ...actions.map(({ title, detail, left }, index) => {
        const button = document.createElement('button');
        button.type = 'button';
        const limit = document.createElement('b');
        const info = document.createElement('small');
        limit.textContent = left ? ' · 남은 ' + left + '회' : ' · 사용 불가';
        info.textContent = detail;
        button.append(index + 1 + '. ' + title, limit, info);
        button.onclick = () =>
          say(title, () => byId('pending').scrollIntoView({ block: 'nearest' }));
        return button;
      })
    );
  }
  actions.forEach(({ id }, i) => {
    byId('allowed').children[i].setAttribute('aria-pressed', String(pending?.id === id));
  });
  byId('pending').hidden = !pending;
  if (pending) setText('readback', pending.title + ' · 확정하면 지금 1회 실행해요.');
  byId('job').hidden = !job && previousJobId === null;
  if (previousJobId !== null) {
    setText('jobTitle', '이번 실행 요청');
    setText('jobStatus', '접수 미확인');
    byId('jobStatus').dataset.status = 'held';
    setText('jobSummary', unknownReceipt);
    byId('repeat').hidden = true;
  } else if (job) {
    const status = { running: '진행 중', succeeded: '완료', failed: '실패', held: '보류' };
    setText('jobStatus', status[job.status]);
    byId('jobStatus').dataset.status = job.status;
    setText('jobTitle', (pending ? '지난 실행 · ' : '') + job.title);
    setText('jobSummary', job.summary);
    byId('repeat').hidden = !canRead || job.status === 'running';
    setText('repeat', pending ? '지난 결과 듣기' : '결과 듣기');
  }
}

function grantDeadline() {
  if (!view?.voice) return;
  const { until, actions, pending, job } = view.voice;
  const now = Date.now();
  const valid = now < until && actions.some((entry) => entry.left);
  const ready = valid && job?.status !== 'running' && byId('connection').classList.contains('live');
  const time = new Date(until).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
  setText('access', valid ? '사전 위임 기기' : '브리핑 · 검토');
  setText('remaining', valid ? time + '까지' : '위임 사용 불가');
  let hint = '“위임 목록”으로 시작하세요. 실행 전에는 다른 동작을 골라 정정할 수 있어요.';
  if (!valid) hint = '기한이나 횟수가 끝났거나 위임 조건이 바뀌었어요.';
  if (job?.status === 'running') hint = '대화를 종료해도 PC가 이미 접수한 작업은 계속돼요.';
  setText('grantHint', hint);
  actions.forEach(({ left }, i) => {
    byId('allowed').children[i].disabled = !ready || !left;
  });
  if (!pending) return;
  const seconds = Math.ceil((Math.min(until, pending.until) - now) / 1000);
  const readHere = reviewed === view.revision;
  byId('run').disabled = !ready || seconds <= 0 || !readHere;
  let prompt = '실행하려면 위에서 동작을 다시 선택하세요.';
  if (seconds > 0 && conversation?.readback === view.revision) prompt = '실행 조건을 읽고 있어요.';
  if (seconds > 0 && readHere) prompt = '“실행 확정” 또는 “실행 취소” · ' + seconds + '초 남음';
  setText('expires', prompt);
}

function deadline() {
  grantDeadline();
  if (!view?.deadline) return message('deadline');
  const seconds = Math.ceil((view.deadline - Date.now()) / 1000);
  message(
    'deadline',
    seconds > 0 ? '기한까지 약 ' + seconds + '초' : '기한이 지났어요. PC 상태를 확인하세요.'
  );
}

function makeChoice({ title, detail }, i) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'choice';
  const number = document.createElement('b');
  const name = document.createElement('span');
  const info = document.createElement('small');
  number.textContent = String(i + 1);
  name.textContent = title;
  info.textContent = detail;
  button.append(number, name, info);
  button.addEventListener('click', () =>
    review(i + 1 + '번', () => {
      byId('draft').scrollIntoView({ block: 'nearest' });
    })
  );
  return button;
}

function render(next) {
  const changed = view && next.revision !== view.revision;
  byId('pair').hidden = true;
  byId('desk').hidden = byId('dock').hidden = byId('logout').hidden = false;
  byId('connection').classList.add('live');
  setText('connection', 'PC 연결됨');
  setText(
    'time',
    new Date(next.updatedAt).toLocaleTimeString('ko-KR', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }) + ' 기준'
  );
  for (const id of ['phase', 'headline', 'summary', 'advice']) setText(id, next[id]);
  byId('phase').dataset.tone = next.tone;
  const { done, total } = next.progress;
  byId('progress').hidden = !total;
  byId('progress').max = Math.max(1, total);
  byId('progress').value = done;
  setText('count', total ? done + ' / ' + total : '기준 없음');
  if (JSON.stringify(view?.evidence) !== JSON.stringify(next.evidence)) {
    byId('proof').hidden = !next.evidence.length;
    byId('evidence').replaceChildren(
      ...next.evidence.map((text) => {
        const li = document.createElement('li');
        li.textContent = text;
        return li;
      })
    );
  }

  // Preserve the focused control during polling and when only the selection changes.
  if (JSON.stringify(view?.choices) !== JSON.stringify(next.choices))
    byId('choices').replaceChildren(...next.choices.map(makeChoice));
  for (const [i, option] of next.choices.entries()) {
    byId('choices').children[i].setAttribute('aria-pressed', String(next.draft?.id === option.id));
  }
  byId('draft').hidden = !next.draft;
  if (next.draft) {
    setText('draftState', next.draft.confirmed ? 'PC 검토 대기 중' : '선택 초안');
    setText('selection', next.draft.title);
    setText('impact', next.draft.detail);
    byId('confirm').hidden = next.draft.confirmed;
  }
  byId('watch').value = next.watch;
  byId('later').hidden = next.watch !== 'changes';
  byId('gpt').disabled = next.choices.length === 0;
  if (next.notice && next.notice.id !== lastNotice) {
    message('notice', next.notice.text);
    lastNotice = next.notice.id;
  } else if (!next.notice) message('notice');

  if (previousJobId !== null) {
    const job = next.voice?.job;
    if (!next.voice || (job && job.id !== previousJobId)) rememberPreviousJob(null);
    else if (job && next.spoken.includes(job.summary)) next.spoken = unknownReceipt;
  }
  renderVoice(next);
  view = next;
  deadline();
  if (changed) {
    lastReply = null;
    message('reply');
    if (byId('chat').open && next.revision !== handoffRevision) stalePrompt();
  }
}

function checkError(err) {
  reviewed = null;
  stopSpeech();
  if (err.status === 401 || err.status === 403) {
    exit('연결을 다시 확인해야 해요. PC에서 새 코드를 받으세요.');
    return;
  }
  if (previousJobId !== null && view) {
    renderVoice(view);
    lastReply = unknownReceipt;
    message('reply', unknownReceipt);
  }
  const id = byId('chat').open ? 'feedback' : 'error';
  if (!err.status || err.status >= 500) {
    setText('connection', '연결 확인 필요');
    byId('connection').classList.remove('live');
    grantDeadline();
    if (byId('chat').open) for (const id of ['share', 'copy', 'import']) byId(id).disabled = true;
  }
  message(
    id,
    err.status ? err.message : '응답을 받지 못했어요. 다시 요청하기 전에 최신 상태를 확인하세요.'
  );
}

// A command keeps the revision on which the user acted, even if a read just completed.
async function refresh(manual = false) {
  if (refreshing) return refreshing;
  if (!token || busy || document.hidden || (!manual && (recognizer || utterance))) return;
  if (manual) message('error');
  refreshing = post('view', {})
    .then((next) => {
      const wasOffline = !byId('connection').classList.contains('live');
      render(next);
      reportResult();
      if (wasOffline) {
        message('error');
        if (byId('chat').open) stalePrompt();
      }
    })
    .catch(checkError)
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

async function action(route, body, onResult, execution = false) {
  if (busy) {
    if (view) byId('watch').value = view.watch;
    message(
      byId('chat').open ? 'feedback' : 'error',
      '직전 요청을 확인 중이에요. 응답이 오면 다시 선택하세요.'
    );
    return;
  }
  const generation = speechGeneration;
  busy = true;
  document.body.setAttribute('aria-busy', 'true');
  let stale = false;
  const alreadyUncertain = previousJobId !== null;
  try {
    if (refreshing) await refreshing;
    if (route !== 'pair' && !token) return;
    if (route === 'say' && (document.hidden || generation !== speechGeneration)) return;
    message('error');
    if (route === 'import') message('feedback');
    if (execution) rememberPreviousJob(view.voice?.job?.id || '');
    onResult(await post(route, body));
  } catch (err) {
    if (route === 'logout') {
      exit('이 탭에서 나갔어요. 연결 해제를 확인하려면 PC에서 비서를 꺼 주세요.');
      return;
    }
    if (view) byId('watch').value = view.watch;
    if (execution && !alreadyUncertain && [400, 401, 403, 409, 429].includes(err.status))
      rememberPreviousJob(null);
    stale = err.status === 409;
    checkError(err);
  } finally {
    busy = false;
    document.body.removeAttribute('aria-busy');
    if (stale) {
      if (byId('chat').open) stalePrompt();
      await refresh();
    }
  }
}

function command(text, revision, onReply) {
  // A resumed tab may display a pending selection, but cannot inherit its confirmation.
  const generation = speechGeneration;
  const line = text.normalize('NFKC').replace(/\s/g, '').replace(/^위브(?:야|비서)?[,!]?/, '');
  const confirm = /^실행확정[.!]*$/.test(line);
  if (confirm && (!view.voice?.pending || reviewed !== revision || byId('run').disabled)) {
    const hint = '실행하려면 먼저 위임받은 동작을 다시 선택하세요.';
    message('reply', hint);
    if (conversation) speak(hint, listen);
    return;
  }
  // An unacknowledged command may already have changed the revision. Ask only for current state.
  const lookup = previousJobId !== null && line.includes('결과');
  const receive = (next) => {
    if (lookup) {
      const job = next.voice?.job;
      next.spoken = job && job.id !== previousJobId ? job.summary : unknownReceipt;
      next.listen = false;
    }
    if (!lookup && next.voice?.pending && next.revision !== revision && generation === speechGeneration) {
      if (conversation) conversation.readback = next.revision;
      else reviewed = next.revision;
    }
    render(next);
    lastReply = next.spoken;
    message('reply', next.spoken);
    onReply?.(next);
  };
  return lookup ? action('view', {}, receive) : action('say', { text, revision }, receive, confirm);
}

function review(text, onReply) {
  say((view.voice ? '검토 ' : '') + text, onReply);
}

function say(text, onReply) {
  stopSpeech();
  command(text, view.revision, onReply);
}

byId('code').oninput = (event) => {
  const field = event.target;
  field.value = field.value.replace(/\s/g, '');
};
byId('pairForm').onsubmit = (event) => {
  event.preventDefault();
  const code = byId('code').value;
  byId('code').value = '';
  action('pair', { client: 'android', code }, (result) => {
    store(result.token);
    render(result.view);
    byId('refresh').focus();
  });
};
byId('logout').onclick = () => {
  stopSpeech();
  byId('exit').showModal();
};
byId('stay').onclick = () => byId('exit').close();
byId('leave').onclick = () => action('logout', {}, () => exit());
byId('refresh').onclick = () => {
  stopSpeech();
  refresh(true);
};
byId('delta').onclick = () => say('아까 이후로 뭐가 바뀌었어');
byId('later').onclick = () => say('30분 뒤에 알려줘');
byId('confirm').onclick = () => review('확정');
byId('cancel').onclick = () => review('취소');
byId('withdraw').onclick = () => say('실행 취소');
byId('run').onclick = () =>
  say('실행 확정', () => byId('job').scrollIntoView({ block: 'nearest' }));
byId('watch').onchange = (event) => say(event.target.selectedOptions[0].textContent);
byId('message').oninput = (event) => {
  if (!event.target.value) draftRevision = null;
  else draftRevision ??= view.revision;
};
byId('ask').onsubmit = (event) => {
  event.preventDefault();
  stopSpeech();
  const field = byId('message');
  const text = field.value.trim();
  if (!text) return;
  if (draftRevision && draftRevision !== view.revision) {
    message('error', '작성 중 안건이 바뀌었어요. 최신 브리핑과 입력한 내용을 확인한 뒤 다시 보내세요.');
    draftRevision = view.revision;
    return;
  }
  command(text, view.revision, () => {
    if (field.value.trim() === text) {
      field.value = '';
      draftRevision = null;
    }
  });
};

// ChatGPT gets only the visible, host-issued briefing via an explicit share or copy.
function stalePrompt() {
  for (const id of ['share', 'copy', 'import']) byId(id).disabled = true;
  message('feedback', '안건이 바뀌었거나 코드가 만료됐어요. 창을 닫고 새 브리핑으로 다시 상의하세요.');
}
byId('gpt').onclick = () => {
  stopSpeech();
  const revision = view.revision;
  action('export', { revision }, ({ prompt }) => {
    handoffRevision = revision;
    message('feedback');
    byId('prompt').value = prompt;
    byId('prompt').scrollTop = 0;
    byId('answer').value = '';
    byId('share').hidden = !navigator.share;
    for (const id of ['share', 'copy', 'import']) byId(id).disabled = false;
    byId('chat').showModal();
  });
};
byId('chat').onclose = () => {
  byId('prompt').value = byId('answer').value = '';
  handoffRevision = null;
};
byId('close').onclick = () => byId('chat').close();
byId('share').onclick = async () => {
  try {
    await navigator.share({ text: byId('prompt').value });
  } catch (err) {
    if (err.name !== 'AbortError') message('feedback', '공유할 수 없어요. 복사해서 전달하세요.');
  }
};
byId('copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(byId('prompt').value);
    message('feedback', '복사했어요. ChatGPT 대화에 붙여 넣으세요.');
  } catch {
    byId('prompt').select();
    message('feedback', '선택한 브리핑을 직접 복사하세요.');
  }
};
byId('returnChoice').onsubmit = (event) => {
  event.preventDefault();
  const answer = byId('answer').value.trim();
  if (!/^WEAVE-[A-F0-9]{16}-[1-9]$/.test(answer)) {
    message('feedback', '설명 없이 WEAVE-로 시작하는 선택 코드 한 줄만 넣어 주세요.');
    return;
  }
  action('import', { revision: handoffRevision, answer }, (next) => {
    byId('chat').close();
    render(next);
    lastReply = next.spoken;
    message('reply', next.spoken);
    byId('draft').scrollIntoView({ block: 'center' });
  });
};

// Only one visible, user-started conversation owns the microphone and result playback.
function audioState(label) {
  byId('voiceSession').hidden = !label;
  setText('audioState', label || '');
}

async function keepAwake(session) {
  const hint = () => {
    if (session === conversation) message('voiceHelp', '대화가 끝날 때까지 화면을 켜 두세요.');
  };
  try {
    const lock = await navigator.wakeLock.request('screen');
    if (session !== conversation) return lock.release();
    session.lock = lock;
    lock.onrelease = hint;
  } catch {
    hint();
  }
}

function releaseMic() {
  const old = recognizer;
  recognizer = null;
  old?.abort();
  byId('mic').setAttribute('aria-label', '음성으로 묻기');
  byId('mic').setAttribute('aria-pressed', 'false');
}

function stopSpeech(error) {
  speechGeneration++;
  clearTimeout(audioTimeout);
  if (conversation) {
    conversation.lock?.release();
    conversation = null;
    message('voiceHelp');
  }
  releaseMic();
  if (utterance) {
    utterance = null;
    synth.cancel();
  }
  byId('read').querySelector('span').textContent = '듣기';
  audioState();
  if (error) {
    reviewed = null;
    grantDeadline();
    message('error', error);
  }
}

function speak(text, after) {
  if (!text || !canRead || document.hidden) return stopSpeech();
  const failed = () => stopSpeech('읽어 주지 못했어요. 기기의 한국어 음성 설정을 확인하세요.');
  try {
    const item = new SpeechSynthesisUtterance(text);
    utterance = item;
    item.lang = 'ko-KR';
    byId('read').querySelector('span').textContent = '멈춤';
    audioState('읽고 있어요');
    item.onend = () => {
      if (utterance !== item) return;
      clearTimeout(audioTimeout);
      utterance = null;
      byId('read').querySelector('span').textContent = '듣기';
      if (!after || document.hidden) return stopSpeech();
      after();
    };
    item.onerror = () => {
      if (utterance === item) failed();
    };
    audioTimeout = setTimeout(failed, 45000);
    synth.speak(item);
  } catch {
    failed();
  }
}

function reportResult() {
  if (!conversation?.job) return;
  const job = view.voice?.job;
  if (document.hidden || job?.id !== conversation.job || Date.now() >= conversation.until)
    return stopSpeech('결과 대기를 마쳤어요. 최신 실행 결과를 확인하세요.');
  if (job.status === 'running') return;
  clearTimeout(audioTimeout);
  conversation.job = null;
  lastReply = job.summary;
  message('reply', job.summary);
  speak(job.summary);
}

function respond(next, previousJob) {
  const job = next.voice?.job;
  if (conversation.readback === next.revision) {
    speak(next.spoken, () => {
      reviewed = conversation.readback;
      conversation.readback = null;
      grantDeadline();
      if (next.listen) listen();
      else stopSpeech();
    });
  } else if (job && job.id !== previousJob) {
    if (job.status !== 'running') return speak(job.summary);
    speak(next.spoken, () => {
      conversation.job = job.id;
      conversation.until = Date.now() + 600000;
      audioState('결과 대기 중 · 마이크 꺼짐');
      audioTimeout = setTimeout(() => stopSpeech('대기 시간이 지났어요. 실행 결과를 확인하세요.'), 600000);
      refresh();
    });
  } else {
    speak(next.spoken, next.listen ? listen : null);
  }
}

function listen() {
  if (!conversation || document.hidden) return stopSpeech();
  const remaining = conversation.until - Date.now();
  if (remaining <= 0 || conversation.turns >= 8)
    return stopSpeech('대화 시간이 끝났어요. 계속하려면 마이크를 누르세요.');
  conversation.turns++;
  const failed = () =>
    stopSpeech('소리를 받지 못했어요. 마이크 권한을 확인하거나 글로 입력하세요.');
  try {
    const capture = new Speech();
    recognizer = capture;
    const revision = view.revision;
    const previousJob = view.voice?.job?.id;
    const generation = speechGeneration;
    capture.lang = 'ko-KR';
    capture.continuous = false;
    capture.interimResults = false;
    byId('mic').setAttribute('aria-pressed', 'true');
    byId('mic').setAttribute('aria-label', '듣기 중지');
    audioState('듣고 있어요 · ' + conversation.turns + ' / 8');
    capture.onresult = (event) => {
      if (recognizer !== capture) return;
      if (document.hidden || Date.now() >= conversation.until) return endConversation();
      const results = Array.from(event.results);
      if (results.some((part) => !part.isFinal)) return;
      clearTimeout(audioTimeout);
      releaseMic();
      const text = results.map((part) => part[0].transcript).join(' ').trim();
      if (!text || text.length > 300) return stopSpeech('한 문장으로 다시 말씀해 주세요.');
      if (/^(?:대화|듣기)\s*(?:종료|그만|끝)[.!]*$/.test(text)) return endConversation();
      audioState('답변을 기다리고 있어요');
      command(text, revision, (next) => {
        if (generation === speechGeneration) respond(next, previousJob);
      });
    };
    capture.onend = capture.onerror = () => {
      if (recognizer === capture) failed();
    };
    audioTimeout = setTimeout(failed, Math.min(remaining, 20000));
    capture.start();
  } catch {
    failed();
  }
}

function voice(mode) {
  const mic = mode === 'mic';
  if (mic ? conversation : utterance) return endConversation();
  if (document.hidden || !view || busy) return;
  stopSpeech();
  message('error');
  if (mic ? !micConsent : !readConsent) {
    pendingConsent = mode;
    byId('micNote').hidden = byId('grantNote').hidden = !mic;
    byId('consent').showModal();
    return;
  }
  if (mic) {
    reviewed = null;
    grantDeadline();
    conversation = { turns: 0, until: Date.now() + 120000 };
    keepAwake(conversation);
    listen();
  } else if (mode === 'repeat') {
    const summary = view.voice?.job?.summary;
    if (!summary || previousJobId !== null) return speak(unknownReceipt);
    speak((view.voice.pending ? '지난 실행 결과예요. ' : '') + summary);
  } else speak(lastReply || (previousJobId !== null ? unknownReceipt : view.spoken));
}
byId('read').hidden = !canRead;
byId('mic').hidden = !Speech || !canRead;
if (byId('mic').hidden)
  message('voiceHelp', '이 브라우저에서는 음성 대화를 지원하지 않아요. 글이나 버튼으로 선택하세요.');
byId('mic').onclick = () => voice('mic');
byId('read').onclick = () => voice('read');
byId('repeat').onclick = () => voice('repeat');
byId('end').onclick = endConversation;
byId('decline').onclick = () => byId('consent').close();
byId('allow').onclick = () => {
  byId('consent').close();
  readConsent = true;
  if (pendingConsent === 'mic') micConsent = true;
  voice(pendingConsent);
};

function endConversation() {
  reviewed = null;
  stopSpeech();
  grantDeadline();
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) endConversation();
  else refresh();
});
window.addEventListener('pagehide', endConversation);
window.addEventListener('offline', () => {
  if (token) checkError(new Error());
});
window.addEventListener('online', () => refresh());
// Shorten the normal 8-second refresh only while a submitted action is running.
let tick = 0;
setInterval(() => {
  if (++tick % 4 === 0 || view?.voice?.job?.status === 'running') refresh();
}, 2000);
setInterval(deadline, 1000);
if (!window.isSecureContext) {
  byId('connect').disabled = true;
  message('error', '안전한 연결이 필요해요. 휴대폰에서 개인망의 HTTPS 주소를 사용하세요.');
} else {
  try {
    token = sessionStorage.getItem(storageKey) || '';
    if (token) previousJobId = sessionStorage.getItem(receiptKey);
  } catch {
    /* No tab storage. */
  }
  if (token) refresh();
}
