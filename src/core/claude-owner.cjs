'use strict';

const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { binding, protectedRecord, proof } = require('./record-scope.cjs');
const { sessionOwner } = require('./session-owner.cjs');
const file = (w) => w.journal.file + '.claude.session.enc';
const required = (w) => w.provider === 'claude' && protectedRecord(w);
const unknown =
  '이전 Claude 대화의 로그인 계정을 확인할 수 없습니다. 원래 계정과 설정 폴더를 확인하거나 직접 새 대화를 시작하세요.';
const store = sessionOwner({
  provider: 'Claude',
  required,
  file,
  unknown,
  verified: (w) => w.routing.privateClaude && !w.routing.broken,
  tag(w, id, salt) {
    const key = createHash('sha256')
      .update(JSON.stringify(['weave:claude-resume:v1', binding(w), id]))
      .digest('hex');
    return proof(w, key, salt);
  },
});

// A missing or unverifiable prior session is a handback, not a cold project.
// Only cache the renderer hint. Re-read the proof at each dispatch boundary.
const hints = new WeakMap();
function issue(w, refresh = false) {
  if (w.provider !== 'claude' || !w.routing) return '';
  const id = w.journal.data.session;
  if (w.routing.broken) return id ? unknown : '';
  const hint = hints.get(w);
  const route = w.routing;
  const key = binding(w);
  if (!refresh && hint && hint.id === id && hint.actor === route.actor && hint.key === key)
    return hint.reason;
  let reason = '';
  try {
    if (id) checkResume(w, id);
    else if (fs.existsSync(file(w))) reason = unknown;
  } catch {
    reason = unknown;
  }
  hints.set(w, { id, actor: route.actor, key, reason });
  return reason;
}
function checkResume(w, id) {
  if (w.routing && (w.routing.broken || w.routing.settings.scope === 'unset' ||
    (!required(w) && fs.existsSync(file(w))))) throw Error(unknown);
  store.checkResume(w, id);
}
function remember(w, id) {
  hints.delete(w);
  return store.remember(w, id);
}
function forget(w) {
  hints.delete(w);
  store.forget(w);
}
module.exports = { issue, remember, forget, checkResume };
