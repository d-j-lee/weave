// The screen is a reading aid only. Neither permission nor tool completion is inferred from text.
(function (root, build) {
  const lib =
    typeof module === 'object'
      ? build(require('./criteria.js'), require('./oversight.js'))
      : build(root.WeaveCriteria, root.WeaveChecks);
  if (typeof module === 'object' && module.exports) module.exports = lib;
  else root.WeaveLens = lib;
})(globalThis, (C, O) => {
  'use strict';
  const defaults = () => ({ mode: 'suggest', trigger: 'risk', direction: '' });
  const safe = (s, n = 200) =>
    String(s || '')
      .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ')
      .trim()
      .slice(0, n);
  function policy(p) {
    if (
      !p ||
      !['watch', 'suggest', 'prepare'].includes(p.mode) ||
      !['risk', 'edit', 'turn'].includes(p.trigger) ||
      typeof p.direction !== 'string' ||
      p.direction.length > 600
    )
      throw Error('개입 설정을 확인하세요.');
    return { mode: p.mode, trigger: p.trigger, direction: safe(p.direction, 600) };
  }
  const editTools = ['Edit', 'Write', 'NotebookEdit', 'MultiEdit'];
  const readTools = ['Read', 'Grep', 'Glob', 'WebFetch', 'WebSearch'];
  function signal(events) {
    const main = events.filter((e) => !e.nested);
    const last = main.findLastIndex((e) =>
      ['Started', 'SessionStart', 'UserPromptSubmit', 'SessionEnd', 'Closed', 'Exited'].includes(
        e.kind
      )
    );
    const slice = main.slice(Math.max(0, last));
    const first = slice[0]?.kind;
    const steps = slice.filter((e) => ['PostToolUse', 'PostToolUseFailure'].includes(e.kind));
    const fails = slice.filter((e) => ['StopFailure', 'PostToolUseFailure'].includes(e.kind));
    return {
      turn: first === 'UserPromptSubmit' ? slice[0].seq : null,
      steps: steps.length,
      edits: steps.filter((e) => e.kind === 'PostToolUse' && editTools.includes(e.tool)).length,
      failures: fails.length,
      lastTool: steps.at(-1)?.tool || '',
      stopped: slice.some((e) => e.kind === 'Stop'),
    };
  }
  // The turns that are still on record, by kind and tool name alone. The last
  // events say what just happened, this says what kind of session it has been.
  function course(events, { last = 10, partial = false } = {}) {
    const turns = [];
    const all = {
      turns: 0,
      edits: 0,
      commands: 0,
      failures: 0,
      failedCommands: 0,
      compactions: 0,
      permissions: 0,
    };
    let turn = null;
    const work = ['PostToolUse', 'PostToolUseFailure', 'Stop', 'StopFailure', 'Interrupt'];
    for (const e of events) {
      if (e.nested) continue;
      if (e.kind === 'PreCompact') all.compactions++;
      if (e.kind === 'PermissionRequest') all.permissions++;
      // Work before the first request on record belongs to a turn whose beginning
      // is gone. One long turn can fill the whole record.
      if (e.kind === 'UserPromptSubmit' || (!turn && work.includes(e.kind))) {
        turn = {
          reads: 0,
          edits: 0,
          commands: 0,
          agents: 0,
          others: 0,
          failures: 0,
          failedCommands: 0,
          minutes: 0,
          end: 'open',
          from: e.time,
          ...(e.kind === 'UserPromptSubmit' ? {} : { cut: true }),
        };
        turns.push(turn);
      }
      // A command or the end of the session the next day is not a part of the turn.
      if (!turn || !work.includes(e.kind)) continue;
      if (Number.isFinite(e.time) && Number.isFinite(turn.from))
        turn.minutes = Math.max(0, Math.round((e.time - turn.from) / 60000));
      // A call that failed was made all the same. Without that, a turn of failing
      // tests reads as a turn that never ran them.
      const failed = e.kind === 'PostToolUseFailure';
      if (failed || e.kind === 'PostToolUse') {
        const command = ['Bash', 'PowerShell'].includes(e.tool);
        if (failed) turn.failures++;
        if (failed && command) turn.failedCommands++;
        if (editTools.includes(e.tool)) turn.edits++;
        else if (command) turn.commands++;
        else if (e.tool === 'Agent') turn.agents++;
        else if (readTools.includes(e.tool)) turn.reads++;
        else turn.others++;
        // An answer that is sent on goes on in the same turn. A call that ends late
        // does not undo that the turn was broken off.
        if (turn.end === 'done') turn.end = 'open';
      } else if (e.kind === 'Stop') turn.end = 'done';
      else if (e.kind === 'StopFailure') turn.end = 'failed';
      else if (e.kind === 'Interrupt') turn.end = 'interrupted';
    }
    for (const t of turns) for (const k of ['edits', 'commands', 'failures', 'failedCommands']) all[k] += t[k];
    all.turns = turns.length;
    return { ...all, partial, recent: turns.slice(-last).map(({ from, ...t }) => t) };
  }
  function matches(p, f) {
    return p.trigger === 'turn' || (p.trigger === 'edit' ? f.edits > 0 : f.failures > 0);
  }
  function abstain(p) {
    return /개입\s*(?:하지\s*마|하지\s*않|금지|없이)|관찰만|알림만|자동\s*(?:조치|개입|실행|제안)\s*금지|do not intervene|observe only|no intervention/i.test(
      p.direction
    );
  }
  const types = {
    ask: ['요청', 'arrow', '#b9a5ff'],
    read: ['탐색', 'search', '#87b8ff'],
    edit: ['수정', 'pen', '#72e0c0'],
    test: ['검증', 'test', '#efc277'],
    fail: ['오류', 'alert', '#ff9b8c'],
    run: ['실행', 'terminal', '#86c9ff'],
    reply: ['응답', 'review', '#b2bcca'],
    screen: ['화면', 'stack', '#b8abc9'],
  };
  const mutedHeading = /^[\s│└┌─⎿╰├⏺●✻✽✳✢*•↳]+/u;
  const clean = (s) => s.replace(mutedHeading, '').trim();
  // Counts printed by a runner are local clues only. Never combine summaries
  // from different packages or treat skipped tests as successes.
  function totals(line) {
    if (!line || line.length > 512) return null;
    const t = clean(line);
    let m;
    const counts = (
      total,
      failed = 0,
      errors = 0,
      skipped = 0,
      passed = total - failed - errors - skipped
    ) => {
      if (!total || passed < 0 || passed + failed + errors + skipped !== total) return null;
      return { total, failed, errors, skipped, passed };
    };
    if (
      (m =
        /^(?:\[(?:ERROR|INFO)\]\s*)?Tests run:\s*(\d{1,8}),\s*Failures:\s*(\d{1,8}),\s*Errors:\s*(\d{1,8}),\s*Skipped:\s*(\d{1,8})(?:\s*(?:,|--).*)?$/i.exec(
          t
        ))
    )
      return counts(+m[1], +m[2], +m[3], +m[4]);
    if (
      (m = /^(\d{1,8}) tests? completed(?:,\s*(\d{1,8}) failed)?(?:,\s*(\d{1,8}) skipped)?$/i.exec(
        t
      ))
    )
      return counts(+m[1], Number(m[2] || 0), 0, Number(m[3] || 0));
    if (
      (m =
        /^(?:Failed!|Passed!)\s*-\s*Failed:\s*(\d{1,8}),\s*Passed:\s*(\d{1,8}),\s*Skipped:\s*(\d{1,8}),\s*Total:\s*(\d{1,8})(?:,\s*Duration:.*)?$/i.exec(
          t
        ))
    )
      return counts(+m[4], +m[1], 0, +m[3], +m[2]);
    const jest = /^Tests:\s*(.+),\s*(\d{1,8}) total$/i.exec(t);
    const py = !jest && /^=+\s+(.+?)\s+in\s+\d+(?:\.\d+)?s\s+=+$/i.exec(t);
    if (!jest && !py) return null;
    const parts = (jest || py)[1].toLowerCase().split(/,\s*/);
    const rows = new Map();
    for (const part of parts) {
      const row = /^(\d{1,8}) (passed|failed|skipped|errors?|warnings?|todo)$/.exec(part);
      if (!row) return null;
      const key = row[2].replace(/^errors$/, 'error');
      if (rows.has(key)) return null;
      rows.set(key, +row[1]);
    }
    const passed = rows.get('passed') || 0,
      failed = rows.get('failed') || 0,
      errors = rows.get('error') || 0;
    const skipped = (rows.get('skipped') || 0) + (rows.get('todo') || 0);
    return counts(
      jest ? +jest[2] : passed + failed + errors + skipped,
      failed,
      errors,
      skipped,
      passed
    );
  }
  function nodeTotals(lines) {
    const first = lines.findLastIndex((l) => /^(?:ℹ|#)\s+tests\s+\d{1,8}$/u.test(clean(l)));
    if (first < 0) return null;
    const fields = new Map();
    for (const l of lines.slice(first, first + 10)) {
      const row = /^(?:ℹ|#)\s+(tests|suites|pass|fail|cancelled|skipped|todo)\s+(\d{1,8})$/u.exec(
        clean(l)
      );
      if (!row || fields.has(row[1])) break;
      fields.set(row[1], Number(row[2]));
    }
    const total = fields.get('tests'),
      passed = fields.get('pass'),
      failed = fields.get('fail');
    const skipped = (fields.get('skipped') || 0) + (fields.get('todo') || 0);
    const errors = fields.get('cancelled') || 0;
    if (!total || total !== passed + failed + errors + skipped) return null;
    return { total, passed, failed, errors, skipped };
  }
  function formatTotals(c) {
    return [
      '통과 ' + c.passed + '/' + c.total,
      c.failed ? '실패 ' + c.failed : '',
      c.errors ? '오류 ' + c.errors : '',
      c.skipped ? '제외 ' + c.skipped : '',
    ]
      .filter(Boolean)
      .join(' · ');
  }
  // Codex renders a trailer after a command. A nonzero code is a clue even
  // after a PASS line. Zero alone cannot confirm a test result.
  const trailer = /^↳ (completed|failed|declined|cancelled|interrupted)(?: · (-?\d+))?$/;
  const editLine = /^편집 · \S/;
  function failed(s) {
    const end = trailer.exec(s.trim());
    if (end) return end[1] !== 'completed' || (end[2] != null && Number(end[2]) !== 0);
    const q = clean(s);
    if (
      /^(?:> Task \S+ FAILED$|--- FAIL:|BUILD FAILED\b|(?:ℹ|#) fail [1-9]\d*\b|Caused by: [\w.$]+(?:Error|Exception)\b)/i.test(
        q
      )
    )
      return true;
    if (
      /^(?:tests?:\s*)?(?:\d+\s+passed[ ,·]+\s*[1-9]\d*\s+failed|(?:[1-9]\d*\s+failed)\b)/i.test(q)
    )
      return true;
    return (
      !/^(?:0\s+(?:failed|errors?)\b|(?:fail(?:ed)?|errors?)\s*[:=]?\s*0\b)/i.test(q) &&
      /^(?:❌|✖|×\s|FAIL(?:ED|URE)?\b|(?:[a-z]+)?Error\b|Traceback\b|Exception\b|panic:|fatal:|오류(?:\s|$)|실패(?:\s|$)|[1-9]\d* (?:failed|errors?)\b|not ok\b|exit (?:code|status) [1-9])/i.test(
        q
      )
    );
  }
  const passed = (s) => /^(?:✓|✔|PASS(?:ED)?\b|\d+ passed\b|ok \d+|성공\b|통과\b)/i.test(clean(s));
  function classify(line) {
    const t = line.trim(),
      q = clean(line);
    if (/^> Task :\S+/.test(t)) return failed(q) ? 'fail' : '';
    if (/^[❯›]\s*\S/.test(t) || /^>\s+\S/.test(t)) return 'ask';
    if (failed(line)) return 'fail';
    if (/^(Read|Grep|Search|Glob|WebSearch|WebFetch|Explore|List|LS)\s*[(（]/i.test(q)) return 'read';
    if (
      editLine.test(t) ||
      /^(Edit|Write|Update|MultiEdit|NotebookEdit|Create|Patch|Delete)\s*[(（]/i.test(q) ||
      /^diff --git |^@@ /.test(q)
    )
      return 'edit';
    if (/^(?:Bash|PowerShell|Run|Shell|Terminal)\s*[(（]|^[$]\s|^PS [A-Z]:\\/i.test(q))
      return /\b(?:test|tests|pytest|jest|vitest|check|lint|build|tsc|compile|verify)\b/i.test(q)
        ? 'test'
        : 'run';
    if (
      passed(q) ||
      /^(?:npm test|node --test|pytest|go test|dotnet test|cargo test|(?:\.[\\/])?(?:mvnw?|gradlew?)(?:\.bat|\.cmd)?\s+.*\b(?:test|check|verify|build)\b|테스트 결과)/i.test(
        q
      )
    )
      return 'test';
    if (/^[●⏺]\s/.test(t)) return 'reply';
    return '';
  }
  function shade(line, summary = totals(line)) {
    if (summary) return summary.failed || summary.errors ? 'neg' : summary.passed ? 'pos' : 'warn';
    if (failed(line)) return 'neg';
    if (passed(line)) return 'pos';
    const t = line.replace(/^[\s│└⎿]+/, '');
    if (/^\+(?!\+)/.test(t)) return 'add';
    if (/^[-−](?!-)/.test(t)) return 'del';
    if (/^(?:warn(?:ing)?\b|경고|⚠)/i.test(t)) return 'warn';
    return '';
  }
  // The cursor can rewrite any row on the bottom page. Only reuse text that
  // was already in scrollback last time, anchored to an xterm marker so that
  // trimming a full ring cannot shift one command's output onto another.
  function scrollback(term) {
    let marker,
      rows = [];
    function clear() {
      marker?.dispose();
      marker = null;
      rows = [];
    }
    // A reset can replace the normal buffer without disposing its old markers.
    const resize = term.onResize(clear);
    const change = term.buffer.onBufferChange(clear);
    function begin(buffer) {
      const end = buffer.baseY - 1;
      if (buffer !== term.buffer.active || buffer.type !== 'normal' || end < term.rows) {
        clear();
        return;
      }
      const prior = rows,
        previousEnd = marker?.line ?? -1;
      if (previousEnd !== end) {
        clear();
        marker = term.registerMarker(-buffer.cursorY - 1);
        if (!marker || marker.line !== end) {
          clear();
          return;
        }
      }
      rows = [];
      return (row, i, trim) => {
        // Re-read both edges of the circular buffer, including the first
        // page that xterm 6 can touch with an origin-relative alignment test.
        if (i > end || i < term.rows) return row.translateToString(trim);
        const old = i <= previousEnd ? prior[previousEnd - i] : null;
        const entry = old?.trim === trim ? old : { trim, text: row.translateToString(trim) };
        rows[end - i] = entry;
        return entry.text;
      };
    }
    return {
      begin,
      clear,
      dispose() {
        clear();
        resize.dispose();
        change.dispose();
      },
    };
  }
  // Read the xterm screen after parsing VT, including wrapped logical lines and active alternate buffer.
  function screen(buffer, maxRows = 6500, maxChars = 500000, history) {
    const translate = history?.begin(buffer);
    let lines = [],
      size = 0,
      i = buffer.length - 1,
      partial = '',
      wrap = false;
    const floor = Math.max(0, buffer.length - maxRows);
    for (; i >= floor; i--) {
      const row = buffer.getLine(i);
      if (!row) continue;
      const text = translate ? translate(row, i, !wrap) : row.translateToString(!wrap);
      size += text.length;
      partial = text + partial;
      wrap = row.isWrapped;
      if (!wrap || partial.length > 8192) {
        lines.push(partial);
        partial = '';
      }
      if (size >= maxChars) {
        i--;
        break;
      }
    }
    if (partial) lines.push(partial);
    lines.reverse();
    while (lines.length && !lines.at(-1).trim()) lines.pop();
    return { lines, type: buffer.type, truncated: i >= 0, offset: i + 1 };
  }
  function measurement(lines) {
    // Only adjacent, labeled, finite nonnegative values from the same assertion are comparable.
    for (let i = lines.length - 1; i > 0; i--) {
      const received = /^(?:Received|Actual|실제값?)\s*[:=]?\s*(\d{1,12}(?:\.\d{1,5})?)\s*$/i.exec(
        clean(lines[i])
      );
      if (!received) continue;
      const expected = /^(?:Expected|기대값?)\s*[:=]?\s*(\d{1,12}(?:\.\d{1,5})?)\s*$/i.exec(
        clean(lines[i - 1])
      );
      if (expected) return { expected: Number(expected[1]), received: Number(received[1]) };
    }
    return null;
  }
  // A reader owns just the preceding frame. Buffer line numbers are not stable across
  // scrollback rotation, resize or a cursor rewrite. Match text, never position.
  function reader() {
    let prior,
      serial = 0;
    return (lines, type = 'normal') => {
      const cache = {
        prior: prior?.type === type ? prior : null,
        rows: new Map(),
        groups: new Map(),
        keys: [],
        next: () => '.' + ++serial,
      };
      const result = digest(lines, type, cache);
      prior = { type, rows: cache.rows, groups: cache.groups };
      return result;
    };
  }
  function token(raw) {
    const text = raw.replace(/[\u202a-\u202e\u2066-\u2069]/g, '');
    if (!text.trim()) return { text: '' };
    const summary = totals(text);
    const kind = summary ? 'test' : classify(text);
    const tone = shade(text, summary);
    return {
      text,
      summary,
      kind,
      tone,
      echo: kind === 'ask' && /^>\s+/.test(text.trim()),
      end: trailer.test(text.trim()) || editLine.test(text.trim()),
      positive: kind === 'test' && passed(text),
    };
  }
  function digest(lines, type = 'normal', cache = null) {
    const out = [];
    let g = null,
      ended = false,
      turn = 0;
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      const fact = cache?.prior?.rows.get(raw) || cache?.rows.get(raw) || token(raw);
      cache?.rows.set(raw, fact);
      const { text: l, summary, tone } = fact;
      if (!l) {
        if (g && g.lines.at(-1)?.trim()) g.lines.push('');
        continue;
      }
      const attached = !ended && ['test', 'run', 'fail'].includes(g?.kind);
      let k = summary && attached ? '' : fact.kind;
      // npm script echoes start with > inside the command output.
      if (fact.echo && attached && g.kind !== 'fail') k = '';
      if (k === 'ask') turn++;
      if (k === 'fail' && attached) k = '';
      if (k === 'test' && fact.positive && attached && g.kind !== 'fail') k = '';
      if (ended && !k) k = 'reply';
      ended = fact.end;
      if (!k && !g) k = type === 'alternate' ? 'screen' : 'reply';
      const same = k && g?.kind === k && ['read', 'edit'].includes(k);
      if ((k && !same) || g.lines.length >= 120) {
        // Preserve the command boundary across display chunks. A later test
        // result belongs to that invocation, not another run of the same text.
        const from = !k && attached && g.kind !== 'fail' ? g.from || g.id : null;
        g = {
          id: i + 1,
          kind: k || g.kind,
          lines: [],
          turn,
          hits: 0,
          pass: 0,
          add: 0,
          del: 0,
          fail: '',
          title: '',
        };
        if (from) g.from = from;
        out.push(g);
        cache?.keys.push(g.kind + (from || ''));
      }
      if (cache) {
        // Reuse the row token's local number instead of serializing the whole
        // output. A double dot marks an interior blank. Trailing blanks drop out.
        fact.key ??= cache.next();
        cache.keys[out.length - 1] += (g.lines.at(-1) === '' ? '.' : '') + fact.key;
      }
      g.lines.push(l);
      if (summary && (!g.totals || tone === 'neg' || (!g.totals.failed && !g.totals.errors)))
        g.totals = summary;
      if (tone === 'neg') {
        g.hits++;
        if (!g.fail) g.fail = clean(l);
      }
      if (tone === 'pos') g.pass++;
      if (tone === 'add') g.add++;
      if (tone === 'del') g.del++;
    }
    for (let i = 0; i < out.length; i++) {
      const el = out[i];
      if (!el.lines.at(-1)) el.lines.pop();
      if (cache) {
        // The key selects a candidate. Verify every line before reusing its
        // analysis, and keep the current frame's position and turn.
        const key = cache.keys[i];
        const old = cache.prior?.groups.get(key) || cache.groups.get(key);
        if (old && old.lines.length === el.lines.length && old.lines.every((l, j) => l === el.lines[j])) {
          out[i] =
            old.id === el.id && old.turn === el.turn ? old : { ...old, id: el.id, turn: el.turn };
          cache.groups.set(key, out[i]);
          continue;
        }
        cache.groups.set(key, el);
      }
      if (el.kind === 'test' || el.kind === 'run') {
        const stats = nodeTotals(el.lines);
        if (stats) {
          el.totals = stats;
          if (stats.failed || stats.errors) {
            if (!el.hits) el.hits = 1;
            if (!el.fail) el.fail = formatTotals(stats);
          } else if (stats.passed && !el.pass) el.pass = 1;
        }
      }
      if (el.hits || el.pass) el.values = measurement(el.lines);
      const progress = el.lines.at(-1)?.match(/(?:^|\s)(100|\d{1,2})%(?:\s|$)/);
      if (progress) el.progress = Number(progress[1]);
      const first = clean(el.lines[0]).replace(/^[›❯>]\s*/, '');
      el.title = (el.fail || first).slice(0, 180);
      const tools = el.lines
        .map(
          (l) =>
            clean(l).match(
              /^(?:Read|Grep|Glob|Search|Edit|Write|Update|Create|Patch)\(([^)]{1,120})\)/i
            )?.[1]
        )
        .filter(Boolean);
      if (tools.length)
        el.title =
          (el.kind === 'read' ? '살펴본 대상' : '변경 대상') +
          ' · ' +
          tools[0] +
          (tools.length > 1 ? ' 외 ' + (tools.length - 1) + '건' : '');
      if (el.kind === 'test' || el.kind === 'run')
        el.title = first.replace(/^(?:Bash|PowerShell|Run|Shell)\((.+)\)$/i, '$1');
      el.hint = (
        el.fail ||
        el.lines
          .slice(1)
          .map(clean)
          .find((x) => x && /(?:passed|failed|성공|실패|확인|필요|검증|요청)/i.test(x)) ||
        ''
      ).slice(0, 150);
      if (el.hint === el.title) el.hint = '';
    }
    return out;
  }
  function priority(text) {
    if (/보안|인증|권한|security|secret|취약/i.test(text))
      return ['보안', '권한 경계와 민감 정보 노출 가능성을 먼저 점검하세요.'];
    if (/동시|경합|중복|race|병렬|재시도|멱등/i.test(text))
      return [
        '동시성',
        '같은 키로 요청을 겹쳐 보내고 실제 호출 횟수와 실패 후 재시도를 확인하세요.',
      ];
    if (/지연|성능|latency|속도|병목/i.test(text))
      return ['성능', '같은 입력에서 변경 전후 지연과 처리량을 비교하세요.'];
    if (/비용|토큰|예산|budget/i.test(text))
      return ['비용', '추가 호출 전에 현재까지의 근거와 남은 비용부터 비교하세요.'];
    if (/테스트|회귀|검증|test/i.test(text))
      return ['검증', '실패하는 최소 사례를 고정한 뒤 같은 조건으로 다시 검증하세요.'];
    return ['작업 범위', '목표와 실제 변경 범위를 대조하고 확인하지 못한 조건을 구분하세요.'];
  }
  function assess(s, groups, p, changed = 0) {
    const f = signal(s.events || []),
      active = s.active,
      approval = active && s.phase === 'approval';
    const lastAsk = groups.findLastIndex((g) => g.kind === 'ask');
    const visible = groups.slice(Math.max(0, lastAsk));
    const problem = visible.findLast((g) => g.hits);
    const test = visible.findLast((g) => g.kind === 'test');
    const edit = visible.findLast((g) => g.kind === 'edit');
    const [focus, tip] = priority(p.direction || s.goal);
    const hasRisk = f.failures > 0 || !!problem || s.phase === 'failed';
    let title,
      detail,
      action,
      alt,
      mismatch = false,
      target = visible.at(-1),
      code = 'quiet';
    if (!active) {
      title = '핵심 세션이 열려 있지 않습니다';
      detail = '세션을 시작하면 이 화면에서 최근 출력과 도구 흐름을 함께 볼 수 있습니다.';
      action = '아래 터미널을 열어 새 세션을 시작하세요.';
      alt = '이전 기록과 Git 변경부터 확인해도 됩니다.';
    } else if (s.inputBlocked) {
      code = 'hold';
      title = '계정을 다시 확인하세요';
      detail = '새 입력과 승인을 보류했습니다. 먼저 터미널과 변경 파일을 확인하세요.';
      action = s.provider === 'codex'
        ? '구독과 사용량에서 구독 확인을 누르세요.'
        : '세션을 종료하고 계정과 업무 범위를 확인하세요.';
      alt = '이미 전달한 작업은 계속될 수 있습니다.';
    } else if (approval) {
      code = 'hold';
      title = '권한 요청을 직접 확인하세요';
      detail = '추가 권한 요청입니다. 터미널 또는 확인 창에서 실행 범위를 검토하세요.';
      action = '검토 전까지 자동 조치를 보류합니다.';
      alt = '요청을 거부하고 더 좁은 범위의 작업을 지시할 수 있습니다.';
    } else if (hasRisk) {
      code = 'risk';
      target = problem || test || target;
      mismatch = !!problem?.values && problem.values.expected !== problem.values.received;
      title = mismatch
        ? '기대값과 실제값이 다릅니다'
        : problem
          ? problem.totals && (problem.totals.failed || problem.totals.errors)
            ? '테스트 집계에 실패나 오류가 있습니다'
            : '오류로 보이는 출력이 있습니다'
          : '실패 이벤트가 관찰됐습니다';
      detail = problem
        ? '출력 단서 · ' +
          (problem.totals && (problem.totals.failed || problem.totals.errors)
            ? formatTotals(problem.totals)
            : problem.fail.slice(0, 180))
        : '이 턴의 도구 실패 또는 중단 이벤트를 확인하세요.';
      action = tip;
      alt = '수정을 보류하고 재현 조건과 예상 결과만 먼저 정리하세요.';
    } else if ((edit || f.edits || changed) && (!test || !test.pass || test.id < (edit?.id || 0))) {
      code = 'check';
      title = '변경 이후 검증 근거가 부족합니다';
      detail =
        '최근 출력에서 변경 뒤의 성공 표시를 찾지 못했습니다. 다른 창의 실행 여부는 알 수 없습니다.';
      target = edit || target;
      action = tip;
      alt = '코드 변경을 멈추고 독립적인 테스트 설계를 요청하세요.';
    } else if (test?.pass) {
      code = 'check';
      title = '성공 표시와 검증 범위를 대조하세요';
      target = test;
      detail =
        '출력 단서 · ' +
        (test.totals
          ? formatTotals(test.totals)
          : clean(test.lines.find(passed) || '').slice(0, 130)) +
        ' · 실행 결과를 독립 확인하지 않았습니다.';
      action = tip;
      alt = '추가 작업 없이 미확인 조건을 판단 기록으로 남길 수 있습니다.';
    } else {
      title = s.phase === 'busy' ? '작업이 진행 중입니다' : '다음 지시를 준비할 수 있습니다';
      detail = '진행 단계와 도구 사용을 기준으로 요약합니다.';
      action = tip;
      alt = '현 상태를 유지하고 다음 턴을 기다리세요.';
    }
    const hold =
      abstain(p) ||
      !active ||
      s.inputBlocked ||
      approval ||
      p.mode === 'watch' ||
      s.phase === 'failed' ||
      s.phase === 'ending';
    const ready = !s.inputBlocked && s.phase === 'ready' && s.seen && !!f.turn && f.stopped;
    const gap = C.summary(s);
    // Keep titles and notes local. Only generic guidance can reach a prepared draft.
    if (!hold && ready && gap.total) {
      const condition = gap.first?.status;
      if (gap.complete) {
        if (!hasRisk)
          action = '등록한 기준을 모두 확인했습니다. 별도로 남은 위험과 인계할 내용을 정리하세요.';
        alt = hasRisk
          ? '확인한 범위에서 발생한 실패라면 해당 기준을 다시 여세요.'
          : '추가 작업을 보류하고 인계문에서 검증 범위를 검토하세요.';
      } else if (condition === 'blocked') {
        if (!hasRisk)
          action = test?.pass
            ? '통과한 테스트가 막힌 사례와 같은 조건인지 대조하고 기대값과 실제값을 확인하세요.'
            : '막힌 기준의 재현 조건과 최근 변경 범위를 대조하세요.';
        alt = '막힌 이유와 해결 조건을 기록하고 다른 검증부터 진행하세요.';
      } else if (condition === 'stale') {
        if (!hasRisk) action = '마지막 확인 뒤 바뀐 범위를 살펴보고 같은 조건으로 다시 검증하세요.';
        alt = '검증을 보류하고 변경 범위와 다시 실행할 항목을 인계하세요.';
      } else if (!hasRisk && test?.pass) {
        action = '통과한 테스트가 미확인 기준 중 어디까지 다루는지 실제 입력과 결과로 확인하세요.';
      }
    }
    const lastTest = s.checks?.[0];
    const verificationHold = O.hold(s);
    if (verificationHold && !hold && ready && !hasRisk) {
      action =
        lastTest.status === 'failed'
          ? '실패한 테스트의 입력과 기대값을 비교하고 수정 범위를 먼저 정하세요.'
          : lastTest.status === 'running'
            ? '복사본 검증이 끝날 때까지 결과를 기다리세요.'
            : '검증 대상과 실행 환경을 다시 확인한 뒤 같은 테스트를 실행하세요.';
      alt = '검증에서 확인하지 못한 항목을 인계문에 남기세요.';
    }
    const auto =
      !verificationHold &&
      !gap.hold &&
      p.mode === 'prepare' &&
      !hold &&
      ready &&
      (matches(p, f) || (p.trigger === 'risk' && hasRisk));
    const draft = [
      p.direction,
      action,
      hasRisk
        ? '실패의 원인과 근거, 다음 검증 방법을 구분해 보고해 주세요.'
        : '확인한 내용과 미검증 항목을 따로 보고해 주세요.',
    ]
      .filter(Boolean)
      .join(' ')
      .slice(0, 790);
    return {
      code,
      title,
      detail,
      action,
      alt,
      auto,
      hold,
      ready,
      focus,
      draft,
      target: target?.id,
      mismatch,
      values: target?.values,
      f,
    };
  }
  return {
    defaults,
    policy,
    signal,
    course,
    matches,
    abstain,
    types,
    screen,
    scrollback,
    digest,
    reader,
    assess,
    shade,
    safe,
    totals,
    formatTotals,
  };
});
