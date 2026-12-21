'use strict';
const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { check } = require('./policy.cjs');
const { allowed } = require('./batch.cjs');
const isTest = (name) =>
  allowed(name) && /(?:^|[./_-])(?:test|spec)\.(?:[cm]?js)$/i.test(name) && !/[\[\]{}!]/.test(name);
const maximum = 500;

function decode(text, mark, code, elapsed) {
  const cases = [];
  let end;
  for (const line of text.split('\n')) {
    if (!line.startsWith(mark)) continue;
    const x = JSON.parse(line.slice(mark.length));
    check(!end, '테스트 보고가 중복됐습니다.');
    if (x.type === 'end') {
      end = x;
      continue;
    }
    check(
      x.placeholder === false,
      '테스트가 등록되지 않았거나 파일을 불러오지 못했습니다. 실행 환경을 확인하세요.'
    );
    check(
      x.type === 'test' &&
        typeof x.name === 'string' &&
        x.name.length <= 280 &&
        x.name &&
        Number.isSafeInteger(x.line) &&
        x.line >= 0 &&
        Number.isFinite(x.ms) &&
        x.ms >= 0 &&
        ['pass', 'fail', 'skip', 'todo'].includes(x.state) &&
        typeof x.reason === 'string' &&
        x.reason.length <= 350,
      '테스트 항목 형식 오류'
    );
    check(cases.length < maximum, '테스트가 500건을 초과합니다.');
    cases.push({ name: x.name, state: x.state, line: x.line, ms: x.ms, reason: x.reason });
  }
  check(
    end && require('./oversight.js').nodeRelease(end.node),
    'Node.js 24 이상의 테스트 보고를 받지 못했습니다.'
  );
  const c = end.counts;
  const count = (key) => cases.filter((x) => x.state === key).length;
  check(
    c &&
      c.tests === cases.length &&
      c.tests > 0 &&
      c.passed === count('pass') &&
      c.failed === count('fail') &&
      c.skipped === count('skip') &&
      c.todo === count('todo') &&
      c.cancelled === 0 &&
      [0, 1].includes(code) &&
      end.success === (code === 0) &&
      (code === 0) === (c.failed === 0),
    '테스트가 없거나 보고와 종료 코드가 일치하지 않습니다.'
  );
  return {
    cases,
    meta: {
      code,
      node: end.node,
      total: c.tests,
      passed: c.passed,
      failed: c.failed,
      skipped: c.skipped + c.todo,
      elapsed,
    },
  };
}
function compare(before, after) {
  const indexed = (rows) => {
    const map = new Map();
    for (const x of rows) {
      const id = JSON.stringify([x.name, x.line]);
      check(!map.has(id), '동일한 이름과 위치의 테스트를 구분할 수 없습니다.');
      map.set(id, x);
    }
    return map;
  };
  const old = indexed(before.cases),
    recent = indexed(after.cases);
  const counts = { fixed: 0, regressed: 0, missing: 0, added: 0 };
  const rows = [];
  for (const key of new Set([...old.keys(), ...recent.keys()])) {
    const a = old.get(key),
      b = recent.get(key);
    const kind = !a
      ? 'added'
      : !b
        ? 'missing'
        : a.state === 'fail' && b.state === 'pass'
          ? 'fixed'
          : a.state === 'pass' && b.state !== 'pass'
            ? 'regressed'
            : 'same';
    if (kind !== 'same') counts[kind]++;
    rows.push({
      ...(b || a),
      prior: a?.state || 'none',
      state: b?.state || 'none',
      kind,
      oldReason: a?.reason || '',
    });
  }
  const passed =
    after.meta.passed === after.meta.total &&
    !counts.missing &&
    !counts.added &&
    before.meta.skipped === 0 &&
    before.meta.node === after.meta.node;
  return { rows, counts, passed };
}

async function runCopy(node, files, entry, signal, timeout = 20000, gate) {
  check(node && path.isAbsolute(node), 'Node.js가 필요합니다.');
  check(
    isTest(entry) &&
      files.some((f) => f.name === entry) &&
      files.length <= 8 &&
      files.every((f) => allowed(f.name)),
    '테스트와 필요한 추적 파일을 선택하세요.'
  );
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'Weave-check-'));
  try {
    const reporter = path.join(root, '.weave-report.cjs');
    await fs.copyFile(path.join(__dirname, 'test-reporter.cjs'), reporter);
    for (const f of files) {
      const file = path.join(root, f.name);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, f.crlf ? f.content.replace(/\n/g, '\r\n') : f.content, {
        flag: 'wx',
        mode: 0o600,
      });
    }
    const mark = 'WEAVE-' + randomUUID() + ' ';
    const args = [
      '--permission',
      '--allow-fs-read=' + root,
      '--no-addons',
      '--max-old-space-size=192',
      // Initialize the reporter and its environment before loading even the test's imports.
      '--require=' + reporter,
      '--test',
      '--test-isolation=none',
      '--test-reporter=' + pathToFileURL(reporter).href,
      '--',
      './' + entry,
    ];
    const env = {
      WEAVE_REPORT: mark,
      TEMP: root,
      TMP: root,
      TMPDIR: root,
      HOME: root,
      USERPROFILE: root,
      TZ: 'UTC',
    };
    if (process.platform === 'win32') {
      // libuv fills missing Windows variables from the parent, even with an explicit env.
      // Supply empty values before spawn. The preloaded reporter removes the placeholders.
      Object.assign(env, {
        SystemRoot: process.env.SystemRoot,
        WINDIR: process.env.SystemRoot,
        PATH: '',
        HOMEDRIVE: '',
        HOMEPATH: '',
        LOGONSERVER: '',
        SYSTEMDRIVE: '',
        USERDOMAIN: '',
        USERNAME: '',
      });
    }
    if (gate) gate.authorize(await gate.unchanged());
    signal.throwIfAborted();
    return await new Promise((resolve, reject) => {
      const start = Date.now();
      const child = spawn(node, args, {
        cwd: root,
        shell: false,
        windowsHide: true,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let reason = '',
        size = 0,
        stdout = '',
        stderr = '';
      function stop(why) {
        if (!reason) {
          reason = why;
          child.kill();
        }
      }
      const abort = () => stop('검증을 중단했습니다.');
      const timer = setTimeout(() => stop('검증 실행 시간을 초과했습니다.'), timeout);
      signal.addEventListener('abort', abort, { once: true });
      for (const io of [child.stdout, child.stderr]) {
        io.setEncoding('utf8');
        io.on('data', (s) => {
          size += Buffer.byteLength(s);
          if (size > 1048576) return stop('검증 출력이 1 MiB를 초과했습니다.');
          if (io === child.stdout) stdout += s;
          else stderr = (stderr + s).slice(-1800);
        });
      }
      child.on('error', () => {
        reason = 'Node.js 자식 프로세스를 시작하지 못했습니다.';
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        try {
          check(!reason, reason);
          resolve(decode(stdout, mark, code, Date.now() - start));
        } catch (err) {
          if (!reason && stderr)
            err.detail = stderr
              .replaceAll(root, '<사본>')
              .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, ' ');
          reject(err);
        }
      });
    });
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}
module.exports = { isTest, runCopy, decode, compare };
