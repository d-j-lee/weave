'use strict';

const { createHash, createHmac } = require('node:crypto');
const { accountEpoch } = require('./codex-usage.cjs');

// Host-only proof. Neither identity fields, the proof key nor an account-wide
// identifier belong in the journal, UI, or files used for automatic recovery.
const keys = new WeakMap();
const unknown =
  '이전 Codex 대화의 계정을 확인할 수 없습니다. 원래 개인 계정으로 확인하거나 새 대화를 시작하세요.';
const required = (w) => w.provider === 'codex' && typeof w.routing?.same === 'function';
const file = (w) => w.journal.file + '.codex.session.enc';
const verified = (w) => {
  const key = keys.get(w);
  return !!(
    key &&
    !w.disposed &&
    !w.routing?.broken &&
    w.routing?.settings.scope === 'personal' &&
    w.account?.state === 'connected' &&
    key.owner &&
    key.owner === w.meters.codex.owner &&
    key.epoch === accountEpoch(w.meters.codex)
  );
};
// Called only after the full account read and meter-owner comparison succeed.
// Upgrading a personal plan between app launches does not change the owner.
function bind(w, raw, limits) {
  if (!required(w) || w.routing.settings.scope !== 'personal') return false;
  const first = !verified(w);
  const identity = raw.userId == null ? ['email', raw.account.email] : ['user', raw.userId];
  const key = createHash('sha256')
    .update(JSON.stringify([identity, raw.account.workspaceName, limits.accountId]))
    .digest();
  keys.set(w, { key, owner: w.meters.codex.owner, epoch: accountEpoch(w.meters.codex) });
  return first;
}
function proof(w, challenge) {
  if (!required(w) || !verified(w) || typeof challenge !== 'string') return null;
  return createHmac('sha256', keys.get(w).key).update(challenge).digest('hex');
}
function tag(w, session, salt) {
  return proof(
    w,
    JSON.stringify(['weave:codex-resume:v1', w.journal.file, w.routing.folder, session, salt])
  );
}
const store = require('./session-owner.cjs').sessionOwner({
  provider: 'Codex',
  required,
  file,
  verified,
  tag,
  unknown,
});
// This hint is safe to cache between state projections. The actual resume
// always checks its on-disk proof directly, including after the RPC response.
function issue(w) {
  if (!required(w) || !w.journal.data.session) return '';
  if (w.routing.settings.scope !== 'personal')
    return 'Codex 대화는 개인 업무에서만 이어갈 수 있습니다.';
  if (!verified(w)) return '이전 Codex 대화를 이어가려면 구독과 사용량에서 구독 확인을 눌러 주세요.';
  const key = keys.get(w);
  const id = w.journal.data.session;
  if (key.hint?.id === id) return key.hint.reason;
  const hint = { id, reason: '' };
  try {
    store.checkResume(w, id);
  } catch {
    hint.reason = unknown;
  }
  key.hint = hint;
  return hint.reason;
}
function remember(w, id) {
  const key = keys.get(w);
  if (key) delete key.hint;
  return store.remember(w, id);
}
function forget(w) {
  keys.delete(w);
  store.forget(w);
}
module.exports = {
  required,
  verified,
  bind,
  proof,
  issue,
  remember,
  checkResume: store.checkResume,
  forget,
};
