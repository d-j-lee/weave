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

function store(value) {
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
  for (const id of ['summary', 'headline', 'selection', 'impact', 'advice', 'phase']) setText(id, '');
  for (const id of ['reply', 'notice', 'deadline']) message(id);
  byId('desk').hidden = byId('dock').hidden = byId('logout').hidden = true;
  byId('pair').hidden = false;
  byId('connection').classList.remove('live');
  setText('connection', 'PC 연결 대기');
  message('error', messageText);
  byId('code').focus();
}

function deadline() {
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
    say(i + 1 + '번', () => {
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

  view = next;
  deadline();
  if (changed) {
    lastReply = null;
    message('reply');
    if (byId('chat').open && next.revision !== handoffRevision) stalePrompt();
  }
}

function checkError(err) {
  if (err.status === 401 || err.status === 403) {
    exit('연결을 다시 확인해야 해요. PC에서 새 코드를 받으세요.');
    return;
  }
  const id = byId('chat').open ? 'feedback' : 'error';
  if (!err.status || err.status >= 500) {
    setText('connection', '연결 확인 필요');
    byId('connection').classList.remove('live');
    stopSpeech();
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

async function action(route, body, onResult) {
  if (busy) {
    if (view) byId('watch').value = view.watch;
    message(
      byId('chat').open ? 'feedback' : 'error',
      '직전 요청을 확인 중이에요. 응답이 오면 다시 선택하세요.'
    );
    return;
  }
  busy = true;
  document.body.setAttribute('aria-busy', 'true');
  let stale = false;
  try {
    if (refreshing) await refreshing;
    if (route !== 'pair' && !token) return;
    message('error');
    if (route === 'import') message('feedback');
    onResult(await post(route, body));
  } catch (err) {
    if (route === 'logout') {
      exit('이 탭에서 나갔어요. 연결 해제를 확인하려면 PC에서 비서를 꺼 주세요.');
      return;
    }
    if (view) byId('watch').value = view.watch;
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
  return action('say', { text, revision }, (next) => {
    render(next);
    lastReply = next.spoken;
    message('reply', next.spoken);
    onReply?.(next);
  });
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
byId('confirm').onclick = () => say('확정');
byId('cancel').onclick = () => say('취소');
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

// Stop pending playback, late recognition events and follow-up listening together.
function stopSpeech() {
  speechGeneration++;
  if (recognizer) {
    const old = recognizer;
    recognizer = null;
    old.abort();
    message('reply');
  }
  if (utterance) {
    utterance = null;
    synth.cancel();
  }
  byId('read').querySelector('span').textContent = '듣기';
  byId('mic').setAttribute('aria-label', '음성으로 묻기');
  byId('mic').setAttribute('aria-pressed', 'false');
}

function speak(text, followUp = false) {
  if (!synth || document.hidden) return;
  const item = new SpeechSynthesisUtterance(text);
  utterance = item;
  item.lang = 'ko-KR';
  byId('read').querySelector('span').textContent = '멈춤';
  item.onend = () => {
    if (utterance !== item) return;
    stopSpeech();
    if (followUp && !document.hidden) listen(false);
  };
  item.onerror = () => {
    if (utterance !== item) return;
    stopSpeech();
    message('error', '읽어 주지 못했어요. 기기의 한국어 음성 설정을 확인하세요.');
  };
  synth.speak(item);
}

function listen(mayContinue) {
  const capture = new Speech();
  recognizer = capture;
  const revision = view.revision;
  capture.lang = 'ko-KR';
  capture.continuous = false;
  capture.interimResults = false;
  byId('mic').setAttribute('aria-pressed', 'true');
  byId('mic').setAttribute('aria-label', '듣기 중지');
  message('reply', '듣고 있어요. 중지하려면 마이크를 다시 누르세요.');
  capture.onresult = (event) => {
    if (recognizer !== capture) return;
    if (document.hidden) return stopSpeech();
    const text = event.results[event.resultIndex][0].transcript.trim();
    stopSpeech();
    if (!text || text.length > 300) {
      message('error', '한 문장으로 다시 말씀해 주세요.');
      return;
    }
    const current = speechGeneration;
    command(text, revision, (next) => {
      if (current === speechGeneration) speak(next.spoken, mayContinue && next.listen);
    });
  };
  capture.onend = capture.onerror = () => {
    if (recognizer !== capture) return;
    stopSpeech();
    message('error', '소리를 받지 못했어요. 마이크 권한을 확인하거나 글로 입력하세요.');
  };
  try {
    capture.start();
  } catch {
    capture.onerror();
  }
}

function voice(mic) {
  if (mic ? recognizer : utterance) return stopSpeech();
  if (document.hidden || !view) return;
  if (busy) return;
  stopSpeech();
  message('error');
  if (mic ? !micConsent : !readConsent) {
    pendingConsent = mic;
    byId('micNote').hidden = !mic;
    byId('consent').showModal();
    return;
  }
  if (mic) listen(true);
  else speak(lastReply || view.spoken);
}
byId('read').hidden = !synth;
byId('mic').hidden = !Speech;
byId('mic').onclick = () => voice(true);
byId('read').onclick = () => voice(false);
byId('decline').onclick = () => byId('consent').close();
byId('allow').onclick = () => {
  byId('consent').close();
  readConsent = true;
  if (pendingConsent) micConsent = true;
  voice(pendingConsent);
};

document.addEventListener('visibilitychange', () => {
  if (document.hidden) stopSpeech();
  else refresh();
});
window.addEventListener('pagehide', stopSpeech);
setInterval(() => refresh(), 8000);
setInterval(deadline, 1000);
if (!window.isSecureContext) {
  byId('connect').disabled = true;
  message('error', '안전한 연결이 필요해요. 휴대폰에서 개인망의 HTTPS 주소를 사용하세요.');
} else {
  try {
    token = sessionStorage.getItem(storageKey) || '';
  } catch {
    /* No tab storage. */
  }
  if (token) refresh();
}
