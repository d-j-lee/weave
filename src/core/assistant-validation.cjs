'use strict';

const { check } = require('./policy.cjs');

const finished = (row) => ['passed', 'failed', 'incomplete'].includes(row?.status) && !!row.result;
const repeatable = (row) => finished(row) && row.status !== 'incomplete';
const hold = () => ({
  ok: false,
  held: true,
  summary: '허용한 검증 범위나 실행 조건이 달라져 재검증을 보류했어요.',
});

function report(row) {
  if (row.status === 'cancelled') return { ok: false, held: true, summary: '재검증을 중단했어요.' };
  if (row.status === 'stale')
    return {
      ok: false,
      held: true,
      summary: '검증 중 파일이나 변경안이 바뀌었어요. 결과를 현재 코드에 적용할 수 없어요.',
    };
  if (!finished(row)) return { ok: false, summary: '재검증 결과를 확인하지 못했어요.' };
  const { passed, failed, total, skipped } = row.result;
  const outcome = { passed: '통과', failed: '실패', incomplete: '판정 보류' }[row.status];
  const summary = [
    '재검증 ' + outcome + '.',
    row.before && '원본 ' + row.before.total + '건 중 ' + row.before.passed + '건 통과. 변경안은',
    total + '건 중 ' + passed + '건 통과, ' + failed + '건 실패.',
    skipped > 0 && skipped + '건을 건너뛰었어요.',
    row.delta && '해소 ' + row.delta.fixed + '건, 회귀 ' + row.delta.regressed + '건.',
    row.delta?.missing > 0 && '기존 테스트 ' + row.delta.missing + '건이 빠졌어요.',
    row.delta?.added > 0 && '테스트 ' + row.delta.added + '건이 추가됐어요.',
    row.before?.skipped > 0 && '원본에서 ' + row.before.skipped + '건을 건너뛰었어요.',
    row.before && '작업 파일에 변경안을 적용하지 않았어요.',
  ];
  return { ok: row.status === 'passed', summary: summary.filter(Boolean).join(' ') };
}

// Only the PC can capture a scope. No device or model can supply a path,
// runtime, command or replacement test. The host owns the grant's TTL and count.
async function prepare(ws) {
  ws.drain();
  const { validation, batch, journal, cwd, provider, generation, routing, pty } = ws;
  const { node, git } = ws.bin;
  const latest = () => journal.data.checks[0];
  let prior = latest();
  check(
    repeatable(prior),
    '검증 화면에서 신뢰하는 파일을 선택해 테스트를 한 번 실행하고 통과 또는 실패를 확인하세요.'
  );
  const { entry, runId, revision, target } = prior;
  const names = [...prior.names];
  const input = { entry, runId, names };
  const proposal = runId ? batch.match(runId) : null;
  const matches = (row) =>
    row?.entry === entry &&
    (row.runId || '') === (runId || '') &&
    row.revision === revision &&
    row.target === target &&
    names.length === row.names.length &&
    names.every((name, i) => name === row.names[i]);
  const current = (row) =>
    !!row &&
    !ws.disposed &&
    !(ws.closing && ws.pty) &&
    ws.pty === pty &&
    ws.validation === validation &&
    ws.journal === journal &&
    ws.batch === batch &&
    ws.cwd === cwd &&
    ws.provider === provider &&
    ws.generation === generation &&
    ws.bin.node === node &&
    ws.bin.git === git &&
    ws.routing === routing &&
    !ws.routing?.busy &&
    !ws.routing?.broken &&
    !batch.active &&
    ['idle', 'ready'].includes(ws.phase) &&
    !ws.director?.pendingApproval &&
    !ws.pty?.pendingPermissionId &&
    latest() === row &&
    matches(row) &&
    (!proposal ||
      (batch.run === proposal &&
        proposal.checkId === row.id &&
        proposal.status === 'ready' &&
        !proposal.stale &&
        !proposal.applied &&
        !proposal.archived &&
        proposal.patchOK));

  // Reuse the exact desktop preflight, refusing launch while we capture
  // the terms of the native confirmation. No CheckStarted record is created.
  let bytes;
  await validation.execute(
    input,
    (scope) => {
      check(matches(scope), '최근 검증과 파일 또는 변경안이 다릅니다. 다시 검증하세요.');
      bytes = scope.bytes;
      return false;
    },
    () => current(prior)
  );
  let running = false;
  const valid = () => !running && !validation.busy && repeatable(prior) && current(prior);
  check(valid() && bytes > 0, '최근 검증의 실행 조건을 다시 확인하세요.');
  const detail = [
    runId ? '원본과 변경안의 사본을 각각 한 번씩 비교 검증' : '작업 파일 사본을 한 번 검증',
    'Node.js 내장 테스트 · node --test --test-isolation=none -- ' + entry,
    ...names,
    bytes + ' bytes · ' + revision.slice(0, 12) + (runId ? ' → ' + target.slice(0, 12) : ''),
    '실행마다 20초, 출력 1 MiB 한도입니다. 결과 집계와 상대 경로, 해시를 이 PC에 저장합니다.',
    '코드를 직접 실행합니다. 운영체제나 네트워크 격리를 제공하지 않습니다. 직접 검토한 신뢰할 수 있는 코드에만 허용하세요.',
  ].join('\n');

  async function run(stillAuthorized) {
    if (!valid()) return hold();
    running = true;
    let started;
    const allowed = () => stillAuthorized() === true;
    try {
      ws.drain();
      if (!allowed() || !current(prior)) {
        prior = null;
        return hold();
      }
      const executed = await validation.execute(
        input,
        (scope) => matches(scope) && scope.bytes === bytes,
        () => current(prior) && allowed(),
        (id) => {
          started = id;
          ws.drain();
          const row = latest();
          return row?.id === id && row.status === 'running' && current(row) && allowed();
        }
      );
      const row = latest();
      prior = null;
      if (!executed || !matches(row)) return hold();
      if (!started && row.status === 'cancelled' && validation.panel.id === row.id) return report(row);
      if (!started || row.id !== started) return hold();
      // Only our own finished measurement can replace the bound record.
      // An intervening PC check, even with identical counts, cannot inherit it.
      if (repeatable(row) && current(row)) prior = row;
      return report(row);
    } catch {
      prior = null;
      return started ? { ok: false, summary: '재검증 결과를 확인하지 못했어요.' } : hold();
    } finally {
      running = false;
    }
  }
  return { detail, valid, run };
}

module.exports = { prepare };
