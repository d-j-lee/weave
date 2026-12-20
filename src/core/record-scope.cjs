'use strict';
const { createHash, createHmac, randomBytes, timingSafeEqual } = require('node:crypto');
const identity = require('./identity.cjs');
const { check } = require('./policy.cjs');

// File names depend exclusively on project and profile settings. Classified
// records containing an owner proof never reuse pre-upgrade file names.
function profileBinding(ws) {
  const route = ws.routing;
  const fields = [
    ws.journal.file,
    route?.folder,
    ws.provider,
    route?.meterKey?.(),
    route?.profileFolder,
    route?.settings?.scope,
    route?.settings?.domain,
  ];
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex');
}
function protectedRecord(ws) {
  const route = ws.routing;
  if (!route || typeof route.same !== 'function') return false;
  if (ws.provider === 'codex') return require('./codex-owner.cjs').required(ws);
  // A manual unclassified workspace is never authorized to run an unattended session.
  return ws.provider === 'claude' && route.settings.scope !== 'unset';
}
function binding(ws, previous = profileBinding(ws)) {
  if (!protectedRecord(ws)) return previous;
  return createHash('sha256')
    .update('weave:profile:v2:' + previous)
    .digest('hex');
}
const ephemeral = new WeakMap();
function proof(ws, key, salt) {
  const challenge = 'weave:record:v1:' + key + ':' + salt;
  if (ws.provider === 'codex') return require('./codex-owner.cjs').proof(ws, challenge);
  const { routing } = ws;
  const actor = routing.actor;
  if (!routing.privateClaude || !actor || actor.kind === 'unknown' || !routing.same(actor, actor))
    return null;
  const tag = identity.recordProof(actor, challenge);
  if (tag || routing.same === identity.same) return tag;
  // A custom adapter with only object equality cannot attest to the same login
  // after a restart. Its approvals and record keys live for one actor only.
  if (!ephemeral.has(actor)) ephemeral.set(actor, randomBytes(32));
  return createHmac('sha256', ephemeral.get(actor)).update(challenge).digest('hex');
}
const valid = (value, len) =>
  typeof value === 'string' && value.length === len && /^[0-9a-f]+$/.test(value);
const owners = new Map();
// The proof is unique to the record salt, independent of subscription tier.
// Nothing derived from the login can appear in the renderer or the path.
function ownerFields(ws, key) {
  if (!protectedRecord(ws)) return {};
  const salt = randomBytes(16).toString('hex');
  const tag = proof(ws, key, salt);
  check(valid(tag, 64), '기록을 저장할 로그인 계정을 확인하세요.');
  return { owner: { salt, tag } };
}
function matches(ws, key, owner) {
  const tag = proof(ws, key, owner.salt);
  return valid(tag, 64) && timingSafeEqual(Buffer.from(tag, 'hex'), Buffer.from(owner.tag, 'hex'));
}
function acceptOwner(ws, key, owner) {
  if (!protectedRecord(ws)) return owner === undefined;
  check(
    valid(owner?.salt, 32) && valid(owner?.tag, 64),
    '기록에 저장한 계정 정보가 올바르지 않습니다.'
  );
  // Withhold the companion store as well, even if only one of the two files
  // exists. A different user cannot bind an empty store to this occupied scope.
  if (!owners.has(key))
    owners.set(key, { project: ws.journal.file, owner: { salt: owner.salt, tag: owner.tag } });
  return matches(ws, key, owner) && sameOwner(ws, key);
}
function sameOwner(ws, key) {
  if (!protectedRecord(ws)) return true;
  if (ws.routing.broken) return false;
  const prior = owners.get(key);
  if (prior) return matches(ws, key, prior.owner);
  // Refuse a new record until the verified provider can answer a challenge.
  return valid(proof(ws, key, '0'.repeat(32)), 64);
}
function forgetOwners(ws) {
  for (const [key, owner] of owners) if (owner.project === ws.journal.file) owners.delete(key);
}

module.exports = {
  profileBinding,
  binding,
  protectedRecord,
  sameOwner,
  ownerFields,
  acceptOwner,
  forgetOwners,
  proof,
};
