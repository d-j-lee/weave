'use strict';
// A routing decision belongs to one host workspace. Only the preview ticket
// crosses IPC. The live identity and the authority to dispatch never do.
const fs = require('node:fs/promises');
const { realpathSync, statSync } = require('node:fs');
const paths = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const identity = require('./identity.cjs');
const { check, text } = require('./policy.cjs');
const { replace } = require('./replace.cjs');
const changed = 'Claude 계정 또는 업무 범위가 달라져 요청을 중지했습니다. 계정을 다시 확인하세요.';
const again = '공유 내용이나 계정이 바뀌었거나 확인 시간이 지났습니다. 다시 미리 보세요.';
const initial = () => ({ scope: 'unset', domain: '', profile: '' });
const unknown = (reason = 'unchecked') => Object.freeze({ kind: 'unknown', reason });
const lifetime = 5 * 60 * 1000;
const lower = (str) => (process.platform === 'win32' ? str.toLowerCase() : str);
const key = (str) => createHash('sha256').update(str).digest('hex');
const local = (dir) =>
  typeof dir === 'string' &&
  paths.isAbsolute(dir) &&
  !/^[\\/]{2}|[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(dir);
function options({ scope, domain, profile }) {
  check(['personal', 'work', 'unset'].includes(scope), '업무 범위를 선택하세요.');
  check(profile === '' || local(profile), '로컬 Claude 설정 폴더를 선택하세요.');
  return Object.freeze({ scope, domain: identity.normalizeDomain(domain), profile });
}
function folderKey(real, info) {
  check(info.isDirectory() && local(real), '프로젝트 경로를 확인하세요.');
  return key(JSON.stringify([lower(real), String(info.dev), String(info.ino)]));
}
async function bindFolder(cwd, exact = false) {
  const real = await fs.realpath(cwd);
  if (exact) check(!paths.relative(real, cwd));
  return folderKey(real, await fs.stat(real, { bigint: true }));
}
async function crypt(cipher, input) {
  check(await cipher?.isAsyncEncryptionAvailable?.(), 'Windows 로컬 암호화를 사용할 수 없습니다.');
  if (process.platform === 'linux' && cipher.getSelectedStorageBackend)
    check(!['unknown', 'basic_text'].includes(cipher.getSelectedStorageBackend()));
  return typeof input === 'string'
    ? cipher.encryptStringAsync(input)
    : (await cipher.decryptStringAsync(input)).result;
}

// A session in a folder can read the folders inside it. No model request opens
// in a folder that holds a classified folder of another work scope.
const nestedHold =
  '이 폴더 안에 업무 범위가 다른 프로젝트가 있습니다. 바깥 폴더의 세션은 그 프로젝트도 읽을 수 있어 모델 요청을 열지 않습니다. 안쪽 프로젝트를 이 폴더 밖으로 옮기거나 각 폴더를 따로 여세요.';
class Routing {
  constructor({
    base,
    cwd,
    exe,
    cipher,
    clock = Date.now,
    probe = identity.probe,
    same = identity.same,
  }) {
    this.base = base;
    this.cwd = cwd;
    this.exe = exe;
    this.cipher = cipher;
    this.probe = probe;
    this.same = same;
    this.clock = clock;
    this.settings = options(initial());
    this.actor = unknown();
    this.epoch = 0;
    this.serial = 0;
    this.previewVersion = 0;
    this.busy = false;
    this.pending = null;
    this.grants = new WeakSet();
    // Classified folders of another work scope inside this folder.
    this.nested = 0;
  }
  // Each classified folder's encrypted record also keeps its real path. Count
  // the records of another scope inside this folder; each one must still be
  // the same folder. A record that cannot be read is skipped, never rewritten.
  async place() {
    let nested = 0;
    const { scope } = this.settings;
    try {
      if (scope === 'unset' || this.broken) return;
      const real = await fs.realpath(this.cwd);
      const dir = paths.dirname(this.file);
      for (const name of await fs.readdir(dir).catch(() => [])) {
        if (!/^[0-9a-f]{64}\.enc$/.test(name) || name === paths.basename(this.file)) continue;
        try {
          const file = paths.join(dir, name);
          const stat = await fs.lstat(file);
          if (!stat.isFile() || stat.size > 262144) continue;
          const saved = JSON.parse(await crypt(this.cipher, await fs.readFile(file)));
          if (saved.v !== 1 || saved.folder + '.enc' !== name || !local(saved.path)) continue;
          if (!['personal', 'work'].includes(saved.scope) || saved.scope === scope) continue;
          const rel = paths.relative(real, saved.path);
          if (!rel || rel === '..' || rel.startsWith('..' + paths.sep) || paths.isAbsolute(rel))
            continue;
          const inner = await fs.realpath(saved.path);
          if (folderKey(inner, await fs.stat(inner, { bigint: true })) === saved.folder) nested++;
        } catch {}
      }
    } catch {
      // A folder that cannot be resolved fails its own checks elsewhere.
    } finally {
      this.nested = nested;
    }
  }
  async load(source) {
    this.folder = await bindFolder(this.cwd);
    this.file = paths.join(this.base, 'routes', this.folder + '.enc');
    const stat = await fs.lstat(this.file).catch((e) => {
      if (e.code !== 'ENOENT') throw Error('계정 설정 파일을 확인하세요.');
    });
    if (source) {
      const setting = source.settings;
      check(
        !stat && (await source.bound(setting)) && !source.busy && !source.broken,
        '원본 설정이 바뀌었습니다. 작업 폴더를 다시 확인하세요.'
      );
      if (setting.scope !== 'unset' || setting.profile || setting.domain) await this.save(setting);
    } else if (stat) {
      try {
        check(stat.isFile() && stat.size > 0 && stat.size <= 262144);
        const saved = JSON.parse(await crypt(this.cipher, await fs.readFile(this.file)));
        check(saved.v === 1 && saved.folder === this.folder);
        const restored = options(saved);
        if (restored.profile) this.profileFolder = await bindFolder(restored.profile, true);
        this.settings = restored;
        // A record saved before paths were kept lets outer folders find it once rewritten.
        if (saved.path !== (await fs.realpath(this.cwd)) && restored.scope !== 'unset')
          await this.record(restored).catch(() => {});
      } catch {
        // Do not silently reopen a configured work project with the default account.
        this.broken = true;
      }
    }
    await this.place();
    return this;
  }
  async save(raw) {
    const setting = options(raw);
    check(this.file && this.folder === (await bindFolder(this.cwd)), '프로젝트 폴더가 바뀌었습니다.');
    let profileFolder;
    if (setting.profile) {
      profileFolder = await bindFolder(setting.profile, true).catch(() => null);
      check(profileFolder, '선택한 Claude 설정 폴더의 위치를 확인하세요.');
      const root = await fs.realpath(this.cwd);
      const rel = paths.relative(root, setting.profile);
      check(
        rel === '..' || rel.startsWith('..' + paths.sep) || paths.isAbsolute(rel),
        '프로젝트 밖에 있는 Claude 설정 폴더를 사용하세요.'
      );
    }
    try {
      await this.record(setting);
    } catch {
      throw Error('계정 설정을 암호화해 저장할 수 없습니다. 기존 설정을 유지했습니다.');
    }
    this.reset(setting, profileFolder);
    await this.place();
  }
  async record(setting) {
    const path = await fs.realpath(this.cwd);
    const bytes = JSON.stringify({ v: 1, folder: this.folder, path, ...setting });
    const tmp = this.file + '.' + randomUUID() + '.tmp';
    try {
      const encrypted = await crypt(this.cipher, bytes);
      check(
        Buffer.isBuffer(encrypted) &&
          encrypted.length > 0 &&
          encrypted.length <= 262144 &&
          !encrypted.equals(Buffer.from(bytes)) &&
          (await crypt(this.cipher, encrypted)) === bytes
      );
      await fs.mkdir(paths.dirname(this.file), { recursive: true, mode: 0o700 });
      await fs.writeFile(tmp, encrypted, { flag: 'wx', mode: 0o600, flush: true });
      await replace(tmp, this.file);
    } catch (err) {
      await fs.rm(tmp, { force: true }).catch(() => {});
      throw err;
    }
  }
  reset(next, profileFolder = next.profile === this.settings.profile ? this.profileFolder : undefined) {
    this.revokeClaude();
    this.settings = next;
    this.profileFolder = profileFolder;
    this.broken = false;
    // The workspace reloads what depends on the work scope, e.g. its direction.
    this.onReset?.();
  }
  async forget() {
    await fs.rm(this.file, { force: true });
    this.reset(options(initial()));
    await this.place();
  }
  snapshot(locked = false) {
    const { scope, domain, profile } = this.settings;
    return {
      scope,
      domain,
      custom: !!profile,
      kind: this.actor.kind,
      epoch: this.epoch,
      privateClaude: this.privateClaude,
      reason: this.broken ? 'profile' : this.nested ? 'nested' : this.actor.reason,
      locked: locked || this.busy,
    };
  }
  env(base = process.env) {
    check(
      !this.broken,
      '암호화된 계정 설정을 복원하지 못했습니다. 업무 범위와 계정을 다시 지정하세요.'
    );
    return identity.workerEnv(base, this.settings.profile);
  }
  get configDir() {
    return (
      this.settings.profile ||
      process.env.CLAUDE_CONFIG_DIR ||
      paths.join(require('node:os').homedir(), '.claude')
    );
  }
  meterKey() {
    return key(lower(paths.resolve(this.configDir)));
  }
  assertDirect() {
    check(
      !this.busy && !this.broken && this.settings.scope === 'personal',
      '개인 프로젝트에서만 Codex 직접 대화를 열 수 있습니다. 회사 업무는 Claude 지휘 아래 공유 가능한 작업만 따로 지정하세요.'
    );
    check(!this.nested, nestedHold);
  }
  // Keep the last check and the Codex dispatch in the same main-process turn.
  // A Claude profile is independent of the project that owns this classification.
  assertDirectProject() {
    this.assertDirect();
    try {
      const real = realpathSync.native(this.cwd);
      if (this.folder === folderKey(real, statSync(real, { bigint: true }))) return;
    } catch {}
    throw Error('프로젝트 폴더를 확인할 수 없습니다. 폴더를 다시 열고 업무 범위를 확인하세요.');
  }
  get privateClaude() {
    const { scope } = this.settings;
    return (
      !this.broken &&
      !this.nested &&
      ((scope === 'personal' && this.actor.kind === 'personal') ||
        (scope === 'work' && this.actor.kind === 'company'))
    );
  }
  // Opening a folder permits local work. Every Claude grant binds a verified login.
  pinClaude() {
    check(!this.broken && !this.busy, '계정 설정을 먼저 확인하세요.');
    check(!this.nested, nestedHold);
    const { scope } = this.settings;
    check(scope !== 'unset', '계정과 업무 범위에서 개인 또는 회사 업무를 선택하고 계정을 확인하세요.');
    check(
      this.privateClaude,
      scope === 'work'
        ? '회사 내부 업무에는 확인된 회사 Claude 계정이 필요합니다. 개인 계정에서는 공유를 검토한 별도 작업만 위임하세요.'
        : '개인 업무에 사용할 Claude 개인 계정을 확인하세요.'
    );
    const grant = Object.freeze({ unit: 'private', scope, pin: this.actor, epoch: this.epoch });
    this.grants.add(grant);
    this.assert(grant);
    return grant;
  }
  // Check the actual folders, not only the strings supplied to the CLI. A
  // junction or a replacement at the same path cannot inherit a live grant.
  async bound(settings) {
    try {
      if (settings.profile && this.profileFolder !== (await bindFolder(settings.profile, true)))
        return false;
      if (this.folder && this.folder !== (await bindFolder(this.cwd))) return false;
      return settings === this.settings;
    } catch {
      return false;
    }
  }
  async readActor(settings) {
    try {
      if (!(await this.bound(settings))) return unknown('profile');
      const actor = await this.probe(this.exe, settings.domain, settings.profile);
      if (!(await this.bound(settings))) return unknown('profile');
      return ['personal', 'company', 'unknown'].includes(actor?.kind) ? actor : unknown();
    } catch {
      // Never keep an old login or report raw process errors on probe failure.
      return unknown();
    }
  }
  conflicts(actor, observed) {
    return identity.contradicts(actor, observed) ?? !this.same(actor, observed);
  }
  revokeClaude(reason) {
    // Never restore a terminal, preview or in-flight probe, even if the same
    // account signs back in before a pending operation completes.
    this.actor = unknown(reason);
    this.pending = null;
    this.epoch++;
    this.serial++;
  }
  observePeer(account) {
    if (this.actor.kind === 'unknown') {
      const read = this.reading;
      if (read) {
        if (read.peer && this.conflicts(read.peer, account)) this.serial++;
        read.peer = account;
      }
      return false;
    }
    if (!this.conflicts(this.actor, account)) return false;
    this.revokeClaude();
    return true;
  }
  async refresh() {
    const before = this.settings;
    check(!this.broken, '계정 설정을 복원할 수 없습니다. 다시 지정하세요.');
    const sequence = ++this.serial;
    const reading = (this.reading = {});
    const next = await this.readActor(before);
    if (this.reading === reading) this.reading = null;
    // An opening tab has no pinned actor yet. Do not let its older reply
    // override a conflicting login observed while that read was pending.
    check(
      this.settings === before &&
        sequence === this.serial &&
        (!reading.peer || !this.conflicts(next, reading.peer)),
      changed
    );
    const replaced = !this.same(this.actor, next);
    const revoked = replaced && this.actor.kind !== 'unknown';
    if (replaced) this.revokeClaude();
    // Drop old work while no new account can claim its records.
    this.observed?.(next, revoked);
    this.actor = next;
    return next;
  }
  known() {
    check(
      !this.busy && !this.broken && this.actor.kind !== 'unknown' && this.settings.scope !== 'unset',
      '구독 설정에서 프로젝트 범위와 Claude 로그인 계정을 먼저 확인하세요.'
    );
    // Team runs, shared-unit previews and every grant check pass through here.
    check(!this.nested, nestedHold);
  }
  async preview({ names, brief }, capture) {
    this.known();
    check(this.settings.scope === 'work', '회사 프로젝트에서 공유 단위를 지정하세요.');
    this.pending = null;
    const actor = this.actor,
      epoch = this.epoch,
      version = ++this.previewVersion;
    const snap = await capture(names);
    check(
      version === this.previewVersion && epoch === this.epoch && this.same(actor, this.actor),
      again
    );
    const instruction = text(brief, 600);
    require('./clearance.cjs').checkUnit({
      brief: instruction,
      files: snap.files,
      domain: this.settings.domain,
    });
    const ticket = randomUUID();
    this.pending = { ticket, epoch, revision: snap.revision, brief: instruction, at: this.clock() };
    return {
      ticket,
      bytes: snap.bytes,
      files: snap.files.map(({ name, content }) => ({ name, content })),
    };
  }
  async authorize(req, snap, prior) {
    const { unit } = req;
    check(!this.broken && !this.busy, '계정 설정을 먼저 확인하세요.');
    if (!req.team) {
      check(unit === undefined || unit === 'private', 'Claude 단독 작업은 비공개로 시작하세요.');
      const grant = this.pinClaude();
      await this.verify(grant);
      return grant;
    }
    this.known();
    const { scope, domain } = this.settings;
    const pin = this.actor,
      epoch = this.epoch;
    let brief;
    if (scope === 'work') {
      this.previewVersion++;
      const grant = this.pending;
      this.pending = null;
      check(
        unit === 'shared' && req.checkpoint === true && req.repair === false && !prior && !req.feedback,
        '회사 업무에서 Codex는 공유를 확인한 독립 작업만 맡습니다. 재시도는 새 작업으로 검토하세요.'
      );
      brief = text(req.brief, 600);
      check(
        grant &&
          grant.ticket === req.ticket &&
          grant.epoch === epoch &&
          grant.revision === snap.revision &&
          grant.brief === brief &&
          this.clock() >= grant.at &&
          this.clock() - grant.at < lifetime,
        again
      );
      require('./clearance.cjs').checkUnit({ brief, files: snap.files, domain });
    } else {
      check(
        scope === 'personal' &&
          unit === 'personal' &&
          (!prior || prior.unit === 'personal') &&
          !req.ticket &&
          !req.brief,
        '개인 협업으로 확인한 작업만 보낼 수 있습니다.'
      );
      const screen = require('./clearance.cjs');
      screen.checkUnit({ brief: '일반 협업', files: snap.files, domain });
      screen.checkPayload({ goal: req.goal, rules: req.rules, feedback: req.feedback }, domain);
      check(
        pin.kind === 'personal',
        '회사 Claude 계정은 회사 프로젝트에서 공유 범위를 확인한 뒤 사용하세요.'
      );
    }
    const authority = Object.freeze({ unit, brief, pin, epoch, scope, revision: snap.revision });
    this.grants.add(authority);
    await this.verify(authority);
    return authority;
  }
  assert(grant) {
    check(
      !this.broken &&
        !this.busy &&
        this.grants.has(grant) &&
        this.epoch === grant.epoch &&
        this.settings.scope === grant.scope,
      changed
    );
    if (grant.unit === 'private') check(this.privateClaude, changed);
    this.known();
    check(this.same(grant.pin, this.actor), changed);
  }
  async verify(grant) {
    this.assert(grant);
    // Parallel builders may probe concurrently. A single mismatch invalidates
    // the entire run, even if a different probe later sees the old account.
    const account = await this.readActor(this.settings);
    if (!this.same(grant.pin, account) && grant.epoch === this.epoch) {
      this.revokeClaude(account.reason === 'profile' ? 'profile' : 'unchecked');
      this.observed?.(account, true);
    }
    this.assert(grant);
  }
}
module.exports = { Routing };
