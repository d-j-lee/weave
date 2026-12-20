'use strict';
const { createHash, randomBytes, randomInt } = require('node:crypto');
const A = require('./adapt.js');
const { check } = require('./policy.cjs');
const { RecordPair } = require('./record-pair.cjs');
const { scope } = require('./flight-history.cjs');
const { proof, protectedRecord } = require('./record-scope.cjs');
const { secure } = require('./session-owner.cjs');
const Codex = require('./codex-owner.cjs');

const other = (provider) => (provider === 'codex' ? 'claude' : 'codex');
const held = { ...A.empty(), mode: 'off' };
const unavailable =
  '학습 기록을 열 수 없습니다. 로컬 암호화와 저장 공간을 확인한 뒤 프로젝트를 다시 여세요.';
const failed =
  '학습 기록 저장에 실패해 이전 예측을 유지하고 자동 진행을 해제했습니다. 저장 공간과 암호화를 확인한 뒤 프로젝트를 다시 여세요.';
const maxOwners = 12;
const pairFor = (file, provider) => new RecordPair(file + '.' + provider + '.learning', 256 * 1024);

function open(cipher, pair, era) {
  check(secure(cipher));
  const bytes = pair.read();
  if (!bytes) return { salt: randomBytes(16).toString('hex'), rows: [] };
  const clear = cipher.decryptString(bytes);
  check(!bytes.equals(Buffer.from(clear)));
  const data = JSON.parse(clear);
  check(data.v === 1);
  if (!(era > 0 && data.era === era))
    return { reason: '프로젝트와 학습 기록의 초기화 시점이 다릅니다. 이전 기록을 보존하고 학습을 보류합니다.' };
  const { salt, rows } = data;
  check(typeof salt === 'string' && /^[a-f0-9]{32}$/.test(salt));
  check(Array.isArray(rows) && rows.length <= maxOwners);
  check(rows.every((r) => typeof r.tag === 'string' && /^[a-f0-9]{64}$/.test(r.tag)));
  check(new Set(rows.map((r) => r.tag)).size === rows.length);
  return { salt, rows };
}
function seal(cipher, value) {
  check(secure(cipher));
  const clear = JSON.stringify(value);
  const bytes = cipher.encryptString(clear);
  check(Buffer.isBuffer(bytes) && bytes.length);
  check(!bytes.equals(Buffer.from(clear)) && cipher.decryptString(bytes) === clear);
  return bytes;
}
// Preserve legacy opt-outs without attributing any samples or decisions to
// the first account that signs in.
function fresh(legacy) {
  const prior = A.restore(legacy);
  return { ...A.reset(prior), muted: prior.muted, revision: 0 };
}
function load(ws, legacy) {
  const key = createHash('sha256').update('weave:learning:v1:' + scope(ws)).digest('hex');
  const pair = pairFor(ws.journal.file, ws.provider);
  const data = open(ws.seal, pair, legacy?.era);
  if (data.reason) return data;
  const { rows, salt } = data;
  const tag = proof(ws, key, salt);
  check(tag);
  const entry = rows.find((row) => row.tag === tag);
  if (!entry && rows.length >= maxOwners)
    return { reason: '이 서비스의 학습 계정 수가 한도에 도달했습니다. 기존 기록을 보존합니다.' };
  const memory = entry ? A.restore(entry.memory) : fresh(legacy);
  check(!entry || memory.era === entry.memory?.era);
  // The director also links completed decisions to this era. Persist it on
  // the first journal write even if the first usage sample has yet to arrive.
  const dirty =
    !entry || A.keys.some((k) => memory.rows[k].length !== entry.memory.rows[k].length);
  return { pair, rows, salt, key, tag, memory, dirty };
}

// Only the active account's projection belongs to journal.data. Keep the
// original v1 fields readable by earlier builds, even after a rollback.
class LearningStore {
  constructor(ws, raw) {
    this.ws = ws;
    const provider = raw?.provider || 'claude';
    this.legacy = { [provider]: raw?.learning, [other(provider)]: raw?.alternate?.learning };
  }
  clear() {
    for (const provider of ['claude', 'codex']) pairFor(this.ws.journal.file, provider).clear();
    this.legacy = {};
    this.cache = null;
  }
  current() {
    const w = this.ws;
    const route = w.routing;
    const codex = w.provider === 'codex';
    const actor =
      !w.disposed &&
      !route.broken &&
      protectedRecord(w) &&
      (codex
        ? Codex.verified(w) && w.meters.codex.owner
        : route.privateClaude && route.actor);
    if (!actor) {
      this.cache = null;
      return {
        memory: held,
        reason: codex
          ? '개인 프로젝트에서 Codex 구독을 확인하면 이 계정의 학습 기록을 사용합니다.'
          : '업무 범위와 Claude 계정을 확인하면 이 계정의 학습 기록을 사용합니다.',
      };
    }
    const c = this.cache;
    if (
      c?.provider === w.provider &&
      c.settings === route.settings &&
      c.folder === route.folder &&
      c.profile === route.profileFolder &&
      c.cipher === w.seal &&
      (codex ? c.actor === actor : route.same(c.actor, actor))
    )
      return c;
    const state = {
      provider: w.provider,
      actor,
      settings: route.settings,
      folder: route.folder,
      profile: route.profileFolder,
      cipher: w.seal,
      memory: held,
    };
    try {
      Object.assign(state, load(w, this.legacy[w.provider]));
    } catch {
      state.reason = unavailable;
    }
    this.cache = state;
    return state;
  }
  project(data) {
    data.alternate = { ...data.alternate, learning: held };
    return Object.defineProperty(data, 'learning', {
      enumerable: true,
      configurable: true,
      get: () => this.current().memory,
    });
  }
  prepare(data) {
    const { provider, learning } = data;
    const wire = {
      ...data,
      learning: this.legacy[provider],
      alternate: { ...data.alternate, learning: this.legacy[other(provider)] },
    };
    if (provider !== this.ws.provider) return { wire };
    const c = this.current();
    if (c.reason || (!c.dirty && learning === c.memory)) return { wire };
    // An older build preserves the v1 era on ordinary writes. Its reset or
    // project deletion must not relink a leftover account store to new work.
    const legacy = wire.learning ?? A.empty();
    if (!legacy.era) wire.learning = { ...legacy, era: randomInt(1, 2 ** 46) };
    return {
      wire,
      commit: () => {
        this.legacy[provider] = wire.learning;
        try {
          const rows = c.rows.filter((r) => r.tag !== c.tag);
          rows.push({ tag: c.tag, memory: learning });
          const bytes = seal(c.cipher, { v: 1, era: wire.learning.era, salt: c.salt, rows });
          check(this.current() === c && proof(this.ws, c.key, c.salt) === c.tag);
          c.pair.write(bytes);
          Object.assign(c, { memory: learning, rows, dirty: false });
        } catch {
          // The journal is already committed. Retain the last verified
          // estimate and revoke any pending actions before reporting failure.
          if (this.cache === c) c.reason = failed;
          this.ws.learningFailed(failed);
        }
      },
    };
  }
}
module.exports = { LearningStore };
