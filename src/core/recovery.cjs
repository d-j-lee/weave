'use strict';
// One opt-in, encrypted recovery point. Never restore an executable patch from disk.
// Rebuild a new reverse patch from strictly checked originals and the current Git snapshot.
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { check } = require('./policy.cjs');
const { replaceSync } = require('./replace.cjs');
const { allowed, capture, fingerprint, createPatch, apply, rehearse } = require('./batch.cjs');
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

class Recovery {
  constructor(w, cipher) {
    this.w = w;
    this.cipher = cipher;
    this.file = w.journal.file + '.undo';
    this.reload();
  }
  get available() {
    return !!this.cipher?.isEncryptionAvailable();
  }
  read() {
    check(
      this.available && fs.statSync(this.file).size < 1024 * 1024,
      '암호화된 복구본을 읽을 수 없습니다.'
    );
    const d = JSON.parse(this.cipher.decryptString(fs.readFileSync(this.file)));
    check(
      d.v === 1 &&
        d.cwd === this.w.cwd &&
        Number.isSafeInteger(d.time) &&
        Array.isArray(d.files) &&
        d.files.length > 0 &&
        d.files.length <= 8 &&
        d.files.every(
          (f) =>
            allowed(f.name) &&
            typeof f.content === 'string' &&
            typeof f.crlf === 'boolean' &&
            !/[\r\0\x1b\ufeff]/.test(f.content)
        ),
      '복구본의 프로젝트 또는 파일을 확인하세요.'
    );
    return d;
  }
  reload() {
    this.info = null;
    if (fs.existsSync(this.file))
      try {
        const d = this.read();
        this.info = {
          names: d.files.map((x) => x.name),
          time: d.time,
          revision: d.revision,
          target: d.target,
        };
      } catch {
        this.info = { error: true };
      }
  }
  save(r, current) {
    check(
      this.available && r.id && r.revision === current.revision,
      '로컬 암호화 또는 원본 기준을 확인하세요.'
    );
    const target = fingerprint(
      current,
      current.files.map((f, i) => ({ ...f, hash: r.expected[i] }))
    );
    const record = {
      v: 1,
      cwd: this.w.cwd,
      time: Date.now(),
      revision: r.revision,
      target,
      files: current.files.map(({ name, content, crlf }) => ({ name, content, crlf })),
    };
    const bytes = this.cipher.encryptString(JSON.stringify(record));
    check(bytes.length < 1024 * 1024, '복구본 크기 초과');
    fs.writeFileSync(this.file + '.tmp', bytes, { mode: 0o600 });
    replaceSync(this.file + '.tmp', this.file);
    this.reload();
    check(this.info?.target === target, '복구본 검증에 실패했습니다.');
    this.w.update();
  }
  remove() {
    for (const file of [this.file, this.file + '.tmp']) fs.rmSync(file, { force: true });
    this.info = null;
  }
  async restore(ask, front = () => true) {
    const w = this.w;
    check(!w.active && !w.disposed, '세션과 진행 중인 작업을 종료한 뒤 복원하세요.');
    const d = this.read(),
      names = d.files.map((f) => f.name);
    const git = w.bin.git;
    w.batch.locked = true;
    try {
      const verify = async () => {
        const s = await capture(git, w.cwd, names);
        check(s.revision !== d.revision, '이미 적용 전 원본과 같습니다.');
        check(s.revision === d.target, '적용 후 파일이나 Git 기준이 바뀌어 복원을 중단했습니다.');
        check(!w.disposed && front() && !w.pty, '현재 프로젝트에서 다시 요청하세요.');
        return s;
      };
      const s = await verify();
      const output = d.files.map((f, i) => {
        check(f.crlf === s.files[i].crlf, '개행 조건이 변경됐습니다.');
        const bytes = Buffer.from(f.crlf ? f.content.replace(/\n/g, '\r\n') : f.content);
        check(bytes.length <= 65536);
        const digest = hash(bytes);
        return {
          ...s.files[i],
          content: f.content,
          hash: digest,
          changes: digest === s.files[i].hash ? [] : [1],
        };
      });
      check(fingerprint(s, output) === d.revision, '복구본 해시가 일치하지 않습니다.');
      const patch = await createPatch(git, s.files, output);
      const test = await rehearse(
        git,
        s.files,
        patch,
        output.map((x) => x.hash)
      );
      check(test.forward && test.reverse, '복구 사본 검사 실패');
      await apply(git, w.cwd, patch);
      if (!front() || (await ask(names)) !== true) return false;
      await verify();
      await apply(git, w.cwd, patch, false, false);
      w.invalidateCriteria('patch');
      if (w.batch.run) {
        w.batch.run.stale = true;
        w.batch.engine.emit();
      }
      check(
        (await capture(git, w.cwd, names)).revision === d.revision,
        '복원 후 원본이 일치하지 않습니다. Git을 확인하세요.'
      );
      await w.validation.refresh(true);
      this.remove();
      w.record('Restored');
      return true;
    } finally {
      w.batch.locked = false;
      w.update();
    }
  }
}
module.exports = { Recovery };
