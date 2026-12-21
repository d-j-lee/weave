'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFile, spawn } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { Flow, estimate } = require('./flow.js');
const { text, check } = require('./policy.cjs');
const sum = (raw) => createHash('sha256').update(raw).digest('hex');
const allowed = (name) =>
  typeof name === 'string' &&
  name.length <= 200 &&
  !/(^|\/)(?:\.|node_modules\/|vendor\/|dist\/|build\/|con[./]|aux[./]|prn[./]|nul[./]|(?:com|lpt)\d[./])/i.test(
    name
  ) &&
  !/[\x00-\x1f\x7f<>:"|?*\\\u202a-\u202e\u2066-\u2069]/.test(name) &&
  !/(secret|credentials?|private[._-]?key|password|token|\.env[.]|^env\.)/i.test(name) &&
  name.split('/').every((s) => s.length > 0 && s === s.trim() && !s.endsWith('.')) &&
  /\.(ts|tsx|jsx|js|mjs|cjs|py|go|rb|kt|java|cs|fs|php|cpp|cc|h|hpp|c|rs|vue|svelte|css|scss|md|sql|html|xml|dart|swift|scala|sh|ps1)$/i.test(
    name
  );
function command(exe, cwd, args, { codes = [0], input, env } = {}) {
  check(exe, 'Git 실행 파일이 필요합니다.');
  check(
    !Object.keys(process.env).some((k) =>
      /^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES)$/i.test(
        k
      )
    ),
    'Git 경로 재정의를 해제한 후 실행하세요.'
  );
  return new Promise((resolve, reject) => {
    const p = execFile(
      exe,
      [
        '--no-optional-locks',
        '--literal-pathspecs',
        '-c',
        'core.fsmonitor=false',
        '-c',
        'color.ui=false',
        ...args,
      ],
      { cwd, env, windowsHide: true, timeout: 12000, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' },
      (err, out) =>
        err && !codes.includes(err.code)
          ? reject(Error('Git 검증에 실패했습니다. 프로젝트 루트, 파일 상태와 패치를 확인하세요.'))
          : resolve(out)
    );
    p.stdin.on('error', () => {});
    p.stdin.end(input);
  });
}
async function catalog(exe, cwd, names = []) {
  check(
    !(await command(exe, cwd, ['rev-parse', '--show-prefix'])).trim(),
    '프로젝트의 Git 최상위 폴더를 선택하세요.'
  );
  const entries = await command(exe, cwd, ['ls-files', '-s', '-z', '--', ...names]);
  const map = new Map();
  for (const item of entries.split('\0')) {
    const m = /^(100644|100755) ([0-9a-f]+) 0\t(.+)$/.exec(item);
    if (m && allowed(m[3])) map.set(m[3], m[1] + m[2]);
  }
  return map;
}
async function gitBase(exe, cwd, names) {
  check(
    Array.isArray(names) && names.length > 0 && names.length <= 8,
    '검토할 텍스트 파일을 1~8개 선택하세요.'
  );
  check(
    new Set(names).size === names.length && names.every(allowed),
    '허용되지 않거나 중복된 경로입니다.'
  );
  const tracked = await catalog(exe, cwd, names);
  const commit = (await command(exe, cwd, ['rev-parse', '--verify', 'HEAD'])).trim();
  const branch = (await command(exe, cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
  return { tracked, commit, branch };
}
async function readTracked(cwd, name, tracked) {
  check(tracked.has(name), 'Git 추적 파일만 선택할 수 있습니다.');
  let p = cwd;
  for (const part of name.split('/')) {
    p = path.join(p, part);
    const stat = await fs.lstat(p);
    check(!stat.isSymbolicLink(), '심볼릭 링크와 연결 폴더는 지원하지 않습니다.');
  }
  const stat = await fs.stat(p);
  check(
    stat.isFile() && stat.nlink === 1 && stat.size <= 65536,
    '일반 파일만 지원합니다. 파일당 최대 64 KiB입니다.'
  );
  const raw = await fs.readFile(p);
  const bytes = raw.length;
  check(bytes <= 65536, '파일당 최대 64 KiB입니다.');
  const s = raw.toString('utf8');
  check(
    Buffer.from(s).equals(raw) &&
      !s.includes('\0') &&
      !s.includes('\x1b') &&
      !s.includes('\ufeff') &&
      !/\r(?!\n)/.test(s),
    'BOM 없는 UTF-8 텍스트 파일만 선택하세요.'
  );
  const crlf = s.includes('\r\n');
  check(!crlf || !/(^|[^\r])\n/.test(s), '혼합 개행 파일은 지원하지 않습니다.');
  return {
    bytes,
    file: {
      name,
      content: s.replace(/\r\n/g, '\n'),
      crlf,
      hash: sum(raw),
      index: tracked.get(name),
    },
  };
}
function fingerprint(base, files) {
  return sum(JSON.stringify([base.commit, base.branch, files.map((f) => [f.name, f.hash, f.index])]));
}
async function capture(exe, cwd, names) {
  const base = await gitBase(exe, cwd, names);
  const files = [];
  let bytes = 0;
  for (const name of names) {
    const read = await readTracked(cwd, name, base.tracked);
    bytes += read.bytes;
    check(bytes <= 98304, '선택한 코드의 합계가 96 KiB를 넘습니다.');
    files.push(read.file);
  }
  return {
    files,
    commit: base.commit,
    branch: base.branch,
    revision: fingerprint(base, files),
    bytes,
  };
}
// A single bounded Git query set for all pins. Return only independent digests,
// so a missing file never prevents checks on the other criteria.
async function revisions(exe, cwd, names) {
  const base = await gitBase(exe, cwd, names);
  const results = new Map();
  for (const name of names) {
    try {
      const { file } = await readTracked(cwd, name, base.tracked);
      results.set(name, fingerprint(base, [file]));
    } catch {
      results.set(name, null);
    }
  }
  return results;
}
const ending = (file, content) => (file.crlf ? content.replace(/\n/g, '\r\n') : content);
async function createPatch(exe, files, output) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'weave-delta-'));
  let patch = '';
  try {
    for (const f of files) {
      const n = output.find((x) => x.name === f.name);
      if (!n?.changes.length) continue;
      for (const [key, content] of [
        ['a', f.content],
        ['b', n.content],
      ]) {
        const target = path.join(dir, key, f.name);
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, ending(f, content), { mode: 0o600, flag: 'wx' });
      }
      patch += await command(
        exe,
        dir,
        [
          '-c',
          'core.autocrlf=false',
          '-c',
          'core.quotePath=false',
          'diff',
          '--no-index',
          '--no-prefix',
          '--no-ext-diff',
          '--no-textconv',
          '--no-renames',
          '--no-color',
          '--',
          'a/' + f.name,
          'b/' + f.name,
        ],
        { codes: [1] }
      );
    }
    check(patch.startsWith('diff --git '), '유효한 변경이 없습니다.');
    return patch;
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
function apply(exe, cwd, patch, reverse = false, dry = true, env) {
  return command(
    exe,
    cwd,
    [
      '-c',
      'core.autocrlf=false',
      'apply',
      '--whitespace=nowarn',
      ...(dry ? ['--check'] : []),
      ...(reverse ? ['--reverse'] : []),
      '-',
    ],
    { input: patch, env }
  );
}
// Execute only Git against copies of the selected text files. No checkout, repository
// hooks, scripts or proposed code is executed. Both directions must be byte-exact.
async function rehearse(exe, files, patch, expected) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'weave-trial-'));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_CONFIG_GLOBAL = path.join(dir, '.git', 'no-global');
  env.GIT_ATTR_NOSYSTEM = '1';
  const base = files.map((f) => f.hash);
  const result = {
    files: files.length,
    changed: base.filter((h, i) => h !== expected[i]).length,
    forward: false,
    reverse: false,
  };
  try {
    check(files.length > 0 && expected.length === files.length && files.every((f) => allowed(f.name)));
    await command(exe, dir, ['init', '--template=', '-b', 'main'], { env });
    for (const f of files) {
      const p = path.join(dir, f.name);
      await fs.mkdir(path.dirname(p), { recursive: true });
      await fs.writeFile(p, ending(f, f.content), { flag: 'wx', mode: 0o600 });
    }
    const matches = async (hashes) => {
      for (const [i, f] of files.entries()) {
        const p = path.join(dir, f.name);
        const stat = await fs.lstat(p);
        if (
          !stat.isFile() ||
          stat.nlink !== 1 ||
          stat.size > 65536 ||
          sum(await fs.readFile(p)) !== hashes[i]
        )
          return false;
      }
      return true;
    };
    check(await matches(base));
    await apply(exe, dir, patch, false, false, env);
    result.forward = await matches(expected);
    if (result.forward) {
      await apply(exe, dir, patch, true, false, env);
      result.reverse = await matches(base);
    }
    return result;
  } catch {
    return result;
  } finally {
    await fs.rm(dir, { force: true, recursive: true, maxRetries: 3, retryDelay: 120 });
  }
}

function args(schema, cap) {
  check([0.5, 1, 2].includes(cap));
  return [
    '-p',
    '--restricted',
    '--strict-mcp-config',
    '--tools',
    '',
    '--disallowedTools',
    'mcp__*',
    '--permission-mode',
    'dontAsk',
    '--no-session-persistence',
    '--max-budget-usd',
    String(cap),
    '--output-format',
    'json',
    '--json-schema',
    JSON.stringify(schema),
  ];
}
function execute(exe, params, input, signal, factory = spawn, deadline = 180000) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const child = factory(exe, params, {
      cwd: os.tmpdir(),
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
      shell: false,
    });
    let done = false,
      raw = '';
    function finish(err, value) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      if (err) {
        child.kill();
        reject(err);
      } else resolve(value);
    }
    const abort = () => finish(Error('요청을 취소했습니다.'));
    const timer = setTimeout(() => finish(Error('CLI 응답 시간 제한을 초과했습니다.')), deadline);
    signal.addEventListener('abort', abort, { once: true });
    child.on('error', () => finish(Error('Claude Code 프로세스를 시작하지 못했습니다.')));
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      if (!done) {
        raw += chunk;
        if (raw.length > 1024 * 1024) finish(Error('응답 크기 제한을 초과했습니다.'));
      }
    });
    child.on('close', (code) => {
      if (done) return;
      try {
        const r = JSON.parse(raw);
        if (code || r.is_error || !r.structured_output) throw Error();
        finish(null, { data: r.structured_output, cost: r.total_cost_usd });
      } catch {
        finish(Error('구조화 응답이 없습니다. 로그인, 조직 정책, CLI 버전 또는 예산을 확인하세요.'));
      }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}
class Batch {
  constructor(ws, invoke) {
    this.ws = ws;
    this.busy = false;
    this.locked = false;
    this.teams = new WeakMap();
    this.authorities = new WeakMap();
    this.engine = new Flow({
      trackDispatch: !!ws.routing,
      screen: (payload) => {
        if (!ws.routing) return;
        const { files, ...details } = payload;
        const { domain } = ws.routing.settings;
        const clearance = require('./clearance.cjs');
        clearance.checkUnit({ brief: '협업', files, domain });
        clearance.checkPayload(details, domain);
      },
      beforeRound: (plan, signal) => this.teams.get(signal).round(plan),
      call: async (key, input, schema, signal, cap, ctx) => {
        if (key === 'plan' && ws.routing) this.authorities.set(signal, this.authority);
        const authority = this.authorities.get(signal);
        if (ctx.team) {
          if (key === 'plan') {
            this.checkCodex();
            const run = this.run;
            const t = new (require('./team.cjs').Team)(ws, signal, run.revision, () =>
              this.snapshot(run.names)
            );
            t.authority = authority;
            this.teams.set(signal, t);
            t.onDisconnect = (reason) => this.engine.interrupt(run, 'failed', reason);
            await t.plan(run.maxBuilders);
            if (t.maxBuilders === 1) {
              input =
                '이번 작업은 구현 세션 한 개만 허용한다. 파일을 나누지 말고 모든 파일을 assignments 한 항목에 묶는다.\n' +
                input;
            }
          }
          const team = this.teams.get(signal);
          if (key === 'decide') await team.decide();
          if (key !== 'plan' && key !== 'decide') {
            if (team.authority?.unit === 'shared') {
              check(
                ctx.unit === 'shared' && ctx.brief === team.authority.brief,
                '공유 지시가 바뀌었습니다.'
              );
            }
            return team.work(input, schema, ctx.dispatched);
          }
          team.live();
          ctx.dispatched();
          const result = await execute(
            ws.bin.claude,
            args(schema, cap),
            input,
            team.coordinator.signal,
            (exe, params, options) => {
              const env = ws.routing?.env() ?? require('./identity.cjs').workerEnv();
              return ws.childFactory(exe, params, { ...options, cwd: team.cwd, env });
            }
          ).finally(() => team.live());
          if (key === 'plan')
            check(
              result.data?.assignments?.length <= team.maxBuilders,
              'Claude의 파일 배정이 현재 허용한 구현 세션 수를 초과합니다.'
            );
          return result;
        }
        if (ws.routing) {
          // The first request and every later stage must still belong to the
          // account the user approved, even if its directory has not changed.
          await ws.routing.verify(authority);
          signal.throwIfAborted();
          check(!ws.disposed, '닫힌 프로젝트입니다.');
          ws.routing.assert(authority);
        }
        ws.flight?.guard('delegate');
        if (ws.routing) ctx.dispatched();
        return invoke
          ? invoke(key, input, schema, signal, cap, ctx)
          : execute(
              ws.bin.claude,
              args(schema, cap),
              input,
              signal,
              ws.routing
                ? (exe, params, options) =>
                    ws.childFactory(exe, params, { ...options, env: ws.routing.env() })
                : undefined
            );
      },
      inspect: async (run, output) => {
        // A successful write must still satisfy the same constraints used by capture() and undo.
        let size = 0;
        for (const [i, file] of output.entries()) {
          const bytes = Buffer.byteLength(ending(run.files[i], file.content));
          size += bytes;
          check(
            bytes <= 65536 && size <= 98304 && !file.content.includes('\ufeff'),
            '변경안이 파일 크기 또는 인코딩 제한을 초과합니다. 적용을 중단했습니다.'
          );
        }
        const [patch, syntax] = await Promise.all([
          createPatch(ws.bin.git, run.files, output),
          require('./syntax.cjs').examine(output),
        ]);
        const expected = run.files.map((f, i) => sum(ending(f, output[i].content)));
        run.expected = expected;
        const rehearsal = await rehearse(ws.bin.git, run.files, patch, expected);
        // The candidate is immutable, but the workspace may change during model reviews.
        const recheck = async () => {
          const stale = (await this.snapshot(run.names)).revision !== run.revision;
          let ok = false;
          if (!stale && rehearsal.forward && rehearsal.reverse)
            try {
              await apply(ws.bin.git, ws.cwd, patch);
              ok = true;
            } catch {}
          return { ok, stale };
        };
        return { patch, syntax, rehearsal, recheck, ...(await recheck()) };
      },
      notify: (run) => {
        if (!ws.disposed) ws.send('flow', run);
      },
    });
  }
  get active() {
    return this.engine.running || this.busy || this.locked;
  }
  get run() {
    return this.engine.current;
  }
  snapshot(names) {
    return capture(this.ws.bin.git, this.ws.cwd, names);
  }
  async launch(req, confirm, reference = null) {
    check(!this.active && !this.ws.validation?.busy, '실행 중인 위임 또는 검증이 있습니다.');
    this.busy = true;
    try {
      const claudeEpoch = this.ws.routing?.epoch;
      const prior = req.previous ? this.match(req.previous) : null;
      check(req.team === undefined || typeof req.team === 'boolean', '협업 방식을 확인하세요.');
      const team = req.team === true;
      check(!prior || !!prior.team === team, '기존 위임과 동일한 방식으로만 재검토할 수 있습니다.');
      if (team) {
        const { eligible, capacity } = require('./team.cjs');
        // Keep the observed login fixed through file capture, native approval
        // and the first Flow notification, before the Team owns a transport.
        this.checkCodex = require('./codex-usage.cjs').beginRead(this.ws);
        check(!reference && typeof req.checkpoint === 'boolean', '협업 확인 설정이 필요합니다.');
        eligible(this.ws);
        capacity(this.ws, 'claude', 2);
        check(
          require('./oversight.js').budget(this.ws.journal.data).left >= 5,
          '협업에 필요한 자동 호출 잔여량은 최소 5회입니다.'
        );
      }
      const feedback = text(req.feedback || '', 1200);
      const cap = req.cap;
      check([0.5, 1, 2].includes(cap));
      const snap = await this.snapshot(req.names);
      check(!this.ws.disposed);
      if (!reference) {
        check(this.ws.routing?.epoch === claudeEpoch, 'Claude 계정이 바뀌었습니다. 다시 요청하세요.');
        this.checkCodex?.();
      }
      if (prior && this.ws.routing)
        this.ws.routing.assert(this.authorities.get(prior.controller.signal));
      const authority = reference ? undefined : await this.ws.routing?.authorize(req, snap, prior);
      // Build a fresh public-only request before creating any Flow state.
      // Do not rely on a renderer hiding the internal fields.
      const publicOnly = authority?.unit === 'shared' && authority.pin.kind === 'personal';
      const goal = publicOnly ? authority.brief : text(req.goal, 300);
      const rules = publicOnly ? '' : text(req.rules || '', 800);
      check(goal && !/[\u001b]/.test(goal + rules + feedback));
      if (prior)
        check(
          prior.revision === snap.revision && prior.goal === goal && !prior.applied,
          '원본 또는 목표가 달라졌습니다. 새 작업으로 시작하세요.'
        );
      const repair = req.repair === true;
      const maxBuilders = req.maxBuilders === undefined ? prior?.maxBuilders || 2 : req.maxBuilders;
      check([1, 2].includes(maxBuilders), '구현 세션 상한을 확인하세요.');
      const { builders, claude, codex } = estimate({
        team,
        repair,
        fileCount: snap.files.length,
        maxBuilders,
        left: team ? require('./oversight.js').budget(this.ws.journal.data).left : Infinity,
      });
      check(!this.ws.disposed);
      this.checkCodex?.();
      if (
        (await confirm(snap, claude * cap, {
          unit: authority?.unit,
          brief: authority?.brief,
          actor: authority?.pin?.kind,
          team,
          builders,
          claude,
          codex,
          goal,
          rules,
          feedback,
          checkpoint: req.checkpoint,
        })) !== true
      )
        return false;
      // The question does not hold the event loop. Send only the files the user
      // approved: the project can close or the selection can change meanwhile.
      check(!this.ws.disposed);
      const approved = await this.snapshot(req.names);
      check(
        !this.ws.disposed && approved.revision === snap.revision,
        '승인하는 동안 선택한 파일이 바뀌었습니다. 다시 요청하세요.'
      );
      this.checkCodex?.();
      if (!reference) this.ws.routing?.assert(authority);
      this.authority = authority;
      const run = this.engine.execute({
        unit: authority?.unit,
        brief: authority?.brief,
        // The coordinator can receive generated text in addition to the
        // approved original. Check it before reserving the final personal call.
        screenFinal:
          team && authority?.pin?.kind === 'personal'
            ? (payload) => {
                this.ws.routing.assert(authority);
                try {
                  require('./clearance.cjs').checkPayload(payload, this.ws.routing.settings.domain);
                } catch {
                  throw Error(
                    '개인 Claude 전송 차단 · 생성된 협업 결과의 민감 정보 표시를 확인하세요.'
                  );
                }
              }
            : undefined,
        id: randomUUID(),
        reference,
        goal,
        rules,
        files: snap.files,
        revision: snap.revision,
        cap,
        feedback,
        prior,
        repair,
        team,
        checkpoint: req.checkpoint === true,
        maxBuilders: builders,
      });
      const signal = this.run?.controller.signal;
      run
        .finally(() => {
          this.teams.get(signal)?.close();
          this.teams.delete(signal);
          if (!this.ws.disposed && this.ws.routing) this.ws.update();
        })
        .catch(() => {});
      return true;
    } finally {
      this.busy = false;
      this.authority = null;
      this.checkCodex = null;
      if (!this.ws.disposed && this.ws.routing) this.ws.update();
    }
  }
  match(id) {
    const r = this.run;
    check(r && r.id === id, '더 최근의 작업이 있습니다.');
    return r;
  }
  async refresh(id) {
    const r = this.match(id);
    if (r.status !== 'ready' || this.locked) return false;
    const pending = (this.refreshing = {});
    const revision = r.applied ? r.after : r.revision;
    let stale = true;
    try {
      stale = (await this.snapshot(r.names)).revision !== revision;
    } catch {}
    if (r !== this.run || this.locked || this.ws.disposed || this.refreshing !== pending) return false;
    if (stale !== r.stale) {
      r.stale = stale;
      this.engine.emit();
    }
    return !stale;
  }
  async integrate(id, reverse, ask, protect = false) {
    const r = this.match(id);
    check(
      !this.active &&
        r.status === 'ready' &&
        !!r.patch &&
        r.patchOK &&
        r.rehearsal?.forward &&
        r.rehearsal?.reverse,
      '변경안을 먼저 검증하세요.'
    );
    check(r.verdict === 'clear' && r.applied === reverse, '검토 중인 변경안은 적용할 수 없습니다.');
    check(
      !this.ws.pty &&
        !this.ws.validation?.busy &&
        !this.ws.coach?.busy &&
        ![...this.ws.helpers.values()].some((h) => h.status === 'running'),
      '실행 중인 세션과 보조 작업을 먼저 종료하세요.'
    );
    this.locked = true;
    this.refreshing = null;
    try {
      const original = reverse ? r.after : r.revision;
      const verify = async () => {
        if (!reverse) await this.ws.validation?.canApply(r);
        const current = await this.snapshot(r.names);
        if (current.revision !== original) {
          r.stale = true;
          this.engine.emit();
          throw Error('선택한 파일이나 Git 기준이 바뀌었습니다. 적용을 중단했습니다.');
        }
        check(!this.ws.disposed && !this.ws.pty, '세션 상태가 바뀌었습니다.');
        return current;
      };
      await verify();
      await apply(this.ws.bin.git, this.ws.cwd, r.patch, reverse, true);
      if ((await ask(r)) !== true) return false;
      const approved = await verify();
      if (protect && !reverse) {
        this.ws.recovery.save(r, approved);
        await verify();
      }
      await apply(this.ws.bin.git, this.ws.cwd, r.patch, reverse, false);
      this.ws.invalidateCriteria?.('patch');
      r.applied = !reverse;
      r.stale = true;
      const result = await this.snapshot(r.names);
      const hashes = reverse ? r.files.map((f) => f.hash) : r.expected;
      check(
        result.files.every((f, i) => f.hash === hashes[i]),
        '작업 트리에 변경을 반영했지만 사후 검증이 일치하지 않습니다. Git에서 직접 확인하세요.'
      );
      if (reverse && this.ws.recovery?.info?.target === original) this.ws.recovery.remove();
      await this.ws.validation?.refresh(true);
      r.after = reverse ? null : result.revision;
      r.stale = false;
      this.ws.record('Note', {
        message:
          '[Weave ' +
          r.id.slice(0, 8) +
          '] ' +
          (reverse ? '적용 되돌림' : '검토한 패치 적용') +
          ' · ' +
          r.diffs.length +
          '개 파일 · ' +
          result.revision.slice(0, 10),
      });
      return true;
    } finally {
      this.locked = false;
      this.engine.emit();
    }
  }
  dispose() {
    this.engine.stop();
  }
}
module.exports = {
  Batch,
  rehearse,
  fingerprint,
  capture,
  catalog,
  revisions,
  createPatch,
  apply,
  allowed,
  execute,
  args,
};
