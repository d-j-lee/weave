'use strict';
const { createHash, randomUUID } = require('node:crypto');
const { promisify } = require('node:util');
const { execFile } = require('node:child_process');
const { check } = require('./policy.cjs');
const { propose } = require('./flow.js');
const { fingerprint } = require('./batch.cjs');
const { isTest, runCopy, compare } = require('./test-runner.cjs');
const { next } = require('./journal.cjs');
const O = require('./oversight.js');

async function runtime(node) {
  check(node, 'Node.js를 설치하세요. 최신 LTS를 권장합니다.');
  const env = process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {};
  const result = await promisify(execFile)(node, ['--version'], {
    env,
    timeout: 4000,
    windowsHide: true,
  });
  const version = result.stdout.trim();
  check(
    version.startsWith('v') && O.nodeRelease(version.slice(1)),
    '복사본 검증은 Node.js 24 이상이 필요합니다. 현재 ' + version.slice(0, 40) + '입니다.'
  );
}
function candidate(base, r) {
  const output = propose(r.files, r.proposal.edits);
  const files = base.files.map((f) => {
    const i = r.names.indexOf(f.name);
    if (i < 0) return f;
    check(
      f.hash === r.files[i]?.hash && f.index === r.files[i].index,
      '검토 시점과 파일이 다릅니다.'
    );
    const content = output[i].content;
    const hash = createHash('sha256')
      .update(f.crlf ? content.replace(/\n/g, '\r\n') : content)
      .digest('hex');
    check(hash === r.expected[i], '검토한 변경안과 실행 대상이 다릅니다.');
    return { ...f, content, hash };
  });
  return { files, revision: fingerprint(base, files) };
}
class Validation {
  constructor(ws, runner = runCopy) {
    this.ws = ws;
    this.runner = runner;
    this.reset();
  }
  reset() {
    this.match = '';
    this.panel = { phase: '', rows: [], detail: '' };
  }
  get busy() {
    return !!this.controller;
  }
  cancel() {
    this.controller?.abort();
  }
  notify(phase) {
    this.panel.phase = phase;
    this.ws.update();
  }
  save(item, kind, era) {
    const j = this.ws.journal;
    const checks = [item, ...j.data.checks.filter((x) => x.id !== item.id)].slice(0, 8);
    const learning =
      kind === 'CheckFinished' && !j.learningReason && era === j.data.learning.era
        ? require('./adapt.js').testResult(j.data.learning, item)
        : j.data.learning;
    j.set({ ...next(j.data, { kind }), checks, learning });
  }
  acknowledge({ id, status } = {}) {
    const x = this.ws.journal.data.checks[0];
    check(
      !this.busy && x?.id === id && x?.status === status && O.attention(this.ws.journal.data),
      '현재 검증 기록을 다시 확인하세요.'
    );
    this.save({ ...x, reviewed: true }, 'CheckReviewed');
    this.ws.update();
    return true;
  }
  async execute(input, approve, front = () => true, authorized) {
    const w = this.ws;
    check(!w.disposed && !w.batch.active && !this.busy, '다른 검증이나 위임이 진행 중입니다.');
    const { entry, names, runId } = input || {};
    check(
      isTest(entry) && Array.isArray(names) && names.includes(entry),
      'Node 테스트 진입 파일을 확인하세요.'
    );
    const r = runId ? w.batch.match(runId) : null;
    if (r) {
      check(
        r.status === 'ready' &&
          !r.stale &&
          !r.applied &&
          r.patchOK &&
          r.rehearsal?.forward &&
          r.rehearsal?.reverse &&
          r.names.every((n) => names.includes(n)),
        '최신 변경안과 검토한 파일 전체를 선택하세요.'
      );
      check(
        !r.diffs.some((f) => isTest(f.name) || f.name === entry),
        '테스트 자체를 바꾼 변경안은 동일 조건으로 비교할 수 없습니다.'
      );
    }
    const controller = (this.controller = new AbortController());
    const { signal } = controller;
    const guard = () => {
      signal.throwIfAborted();
      check(
        !w.disposed && !w.batch.active && (!r || r === w.batch.run),
        '작업 상태가 바뀌었습니다.'
      );
    };
    let item,
      drifted = false,
      started = false;
    let learningEra;
    try {
      await runtime(w.bin.node);
      const base = await w.batch.snapshot(names);
      guard();
      if (r)
        check(
          fingerprint(
            base,
            r.names.map((n) => base.files.find((f) => f.name === n))
          ) === r.revision,
          '원본 기준이 바뀌었습니다.'
        );
      if (r?.reference) {
        const testFile = await require('node:fs/promises').readFile(
          require('node:path').join(__dirname, '../pilot/once.test.cjs.txt'),
          'utf8'
        );
        check(
          entry === 'once.test.cjs' &&
            base.files.find((f) => f.name === entry).content === testFile.replace(/\r\n/g, '\n'),
          '실습 비교에는 원본 once.test.cjs가 필요합니다.'
        );
      }
      const trial = r ? candidate(base, r) : base;
      const unchanged = async () => {
        const fresh = await w.batch.snapshot(names);
        guard();
        if (fresh.revision !== base.revision) return false;
        if (!authorized || !r) return true;
        // A changed or no longer applicable edit invalidates both legs and
        // the final comparison, even when the original files are unchanged.
        try {
          return candidate(fresh, r).revision === trial.revision;
        } catch {
          return false;
        }
      };
      guard();
      check(front(), '현재 프로젝트에서 다시 요청하세요.');
      if (
        (await approve({
          entry,
          names,
          bytes: base.bytes,
          revision: base.revision,
          target: trial.revision,
          runId: r?.id,
        })) !== true
      )
        return false;
      check((await unchanged()) && front(), '승인 중 작업 범위가 달라졌습니다. 다시 확인하세요.');
      item = {
        id: randomUUID(),
        entry,
        names: [...names],
        time: Date.now(),
        runId: r?.id || '',
        revision: base.revision,
        target: trial.revision,
        status: 'running',
      };
      learningEra = w.journal.data.learning.era;
      this.save(item, 'CheckStarted');
      started = true;
      this.reset();
      this.panel.id = item.id;
      if (r) {
        r.checkId = item.id;
        w.batch.engine.emit();
      }
      this.notify(r ? '원본 실행' : '현재 코드 실행');
      // Copying the approved bytes is asynchronous. A remote grant can expire
      // or be revoked during setup, including between two comparison runs.
      const gate = authorized && {
        unchanged,
        authorize(same) {
          guard();
          drifted = !same;
          if (authorized(item.id) !== true || drifted) controller.abort();
        },
      };
      const run = (files) => this.runner(w.bin.node, files, entry, signal, undefined, gate);
      const first = await run(base.files);
      guard();
      if (r) {
        item = { ...item, before: first.meta };
        this.notify('변경안 실행');
        const second = await run(trial.files);
        guard();
        const result = compare(first, second);
        this.panel.rows = result.rows;
        item = {
          ...item,
          result: second.meta,
          delta: result.counts,
          status: result.passed ? 'passed' : second.meta.failed ? 'failed' : 'incomplete',
        };
      } else {
        this.panel.rows = first.cases;
        item = {
          ...item,
          result: first.meta,
          status: first.meta.failed ? 'failed' : first.meta.skipped ? 'incomplete' : 'passed',
        };
      }
      this.notify('파일 재대조');
      if (!(await unchanged())) item.status = 'stale';
      else this.match = item.target === item.revision ? 'target' : 'original';
    } catch (e) {
      if (!started) throw e;
      item = { ...item, status: drifted ? 'stale' : signal.aborted ? 'cancelled' : 'error' };
      this.panel.detail = signal.aborted
        ? '검증 중단'
        : String(e.detail || e.message).slice(0, 1800);
    } finally {
      this.controller = null;
      if (started && !w.disposed) {
        this.panel.phase = '';
        try {
          this.save(item, 'CheckFinished', learningEra);
        } catch {
          item.status = 'error';
          w.journal.data = { ...w.journal.data, checks: [item, ...w.journal.data.checks.slice(1)] };
          w.problem = '검증 결과 저장 실패 · 디스크를 확인하세요.';
        }
        if (item.status !== 'passed' && item.status !== 'cancelled') {
          w.coach.clear('테스트 결과 확인 필요 · AI 브리핑 예약을 해제했습니다.');
          if (!r && item.status === 'failed') w.invalidateCriteria((c) => (c.proof ? 'test' : ''));
        }
        w.update();
        if (r) w.batch.engine.emit();
      }
    }
    return true;
  }
  async canApply(r) {
    const s = this.ws.journal.data;
    const reason = O.gate(s, r);
    check(!reason && !this.busy, reason || '검증 중입니다.');
    if (!r.checkId) return;
    const record = s.checks.find((x) => x.id === r.checkId);
    check(
      (await this.ws.batch.snapshot(record.names)).revision === record.revision,
      '검증 파일이나 코드가 바뀌었습니다. 다시 비교하세요.'
    );
  }
  async refresh(afterWrite = false) {
    const w = this.ws;
    const row = w.journal.data.checks[0];
    if (
      !row ||
      this.busy ||
      w.disposed ||
      (w.batch.locked && !afterWrite) ||
      !['passed', 'failed', 'incomplete'].includes(row.status)
    )
      return;
    let current = '';
    try {
      current = (await w.batch.snapshot(row.names)).revision;
    } catch {}
    if (
      w.disposed ||
      this.busy ||
      (w.batch.locked && !afterWrite) ||
      w.journal.data.checks[0] !== row
    )
      return;
    const previous = this.match;
    this.match = current === row.target ? 'target' : current === row.revision ? 'original' : '';
    if (!this.match) {
      try {
        this.save({ ...row, status: 'stale', reviewed: false }, 'CheckChanged');
      } catch {
        w.journal.data = {
          ...w.journal.data,
          checks: [{ ...row, status: 'stale', reviewed: false }, ...w.journal.data.checks.slice(1)],
        };
        w.problem = '검증 기준 변경을 저장할 수 없습니다.';
      }
      w.coach.clear('검증 범위가 바뀌어 이전 예약을 해제했습니다.');
      w.update();
    } else if (previous !== this.match) w.update();
  }
  async proof(id) {
    const w = this.ws;
    const r = w.journal.data.checks[0];
    check(!this.busy && r?.id === id && r.status === 'passed', '최근의 통과 기록을 선택하세요.');
    const current = await w.batch.snapshot(r.names);
    check(
      current.revision === r.target && w.journal.data.checks[0] === r,
      '작업 트리가 테스트 통과본과 다릅니다. 현재 코드를 다시 검증하세요.'
    );
    return { id: r.id, names: r.names, revision: r.target, total: r.result.total, time: r.time };
  }
}
module.exports = { Validation, runtime, candidate };
