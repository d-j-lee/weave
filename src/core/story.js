// A bounded, reproducible reading of the visible screen. No state or execution privileges.
(function (root, build) {
  if (typeof module === 'object') module.exports = build(require('./lens.js'));
  else root.WeaveStory = build(root.WeaveLens);
})(globalThis, function (L) {
  'use strict';
  const clean = (s) =>
    L.safe(s, 500)
      .replace(/^[\s│└┌─⎿╰├⏺●✻✽✳✢*•↳]+/u, '')
      .trim();
  const trim = (s, n = 138) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
  const file = (s) => s.split(/[\\/]/).at(-1);
  // A local excerpt for navigation only. It cannot grant authority or set
  // the session's permission / completion state.
  const followUp =
    /[?？]$|확인(?:이|해|을)?\s*필요|남(?:았|아|겨|은)|보류|미검증|미확인|검증하지 못|결정해|주의|위험|\b(?:pending|unverified|blocked|remaining|todo|risk|needs? review)\b/i;
  const names = {
    read: '탐색',
    ask: '요청',
    edit: '변경',
    run: '실행',
    test: '검증',
    reply: '응답',
    fail: '오류',
    screen: '화면',
  };
  function command(group) {
    if (!['test', 'run'].includes(group.kind)) return '';
    // Long commands may share an abbreviated label. Never match by that label.
    const line = group.lines[0].trim();
    if (line.length > 480) return '';
    const match = clean(line).match(/^(?:Bash|PowerShell|Run|Shell|Terminal)\((.+)\)$/i);
    if (match) return match[1];
    if (
      /^(?:PS [A-Z]:\\.*?> |\$ |npm test\b|node --test\b|go test\b|dotnet test\b|pytest\b|cargo test\b|(?:\.[\\/])?(?:mvnw?|gradlew?)(?:\.bat|\.cmd)?\s+)/i.test(
        line
      )
    )
      return line;
    return '';
  }
  function summarize(g) {
    const lines = g.lines.map(clean).filter(Boolean),
      cmd = command(g);
    const title = clean(g.title);
    let main = title,
      sub = '',
      measure = '',
      change = '',
      before = null;
    const mark = g.hits ? 'bad' : g.pass ? 'good' : '';
    const paths = [];
    if (g.kind === 'read' || g.kind === 'edit') {
      const operations = lines
        .map((l) =>
          /^(Read|Grep|Search|Glob|WebSearch|WebFetch|Explore|List|LS|Edit|Write|Update|Create|Patch|MultiEdit|NotebookEdit|Delete)\((.{1,280})\)$/i.exec(
            l
          )
        )
        .filter(Boolean);
      for (const hit of operations) if (!paths.includes(hit[2])) paths.push(hit[2]);
      if (paths.length) {
        const short = paths.map(file);
        const display = new Set(short).size === paths.length ? short : paths;
        main =
          display.slice(0, 3).join('  ·  ') +
          (display.length > 3 ? ' 외 ' + (display.length - 3) + '건' : '');
        sub =
          g.kind === 'read'
            ? lines
                .filter((s) => !/^\w+\(/.test(s) && !/^[-+]/.test(s))
                .slice(0, 2)
                .join(' · ')
            : paths.length === 1 && paths[0] !== main
              ? paths[0]
              : '';
      }
      if (g.kind === 'edit' && (g.add || g.del)) measure = '+' + g.add + '  −' + g.del;
      if (g.kind === 'read' && operations.length > 1) measure = operations.length + '회';
    } else if (g.kind === 'test' || g.kind === 'fail' || g.kind === 'run') {
      const result = g.fail || lines.find((s) => L.shade(s) === 'pos') || '';
      const message = result.replace(/^(?:FAIL(?:ED)?|PASS(?:ED)?|✓|✔|✖)\s+/i, '').trim();
      const link = lines.find((s) =>
        /^(?:at\s+)?[^ ]+\.(?:[cm]?[jt]sx?|go|py|java|cs|rs|kt|rb|php):\d+/i.test(s)
      );
      if (message && cmd) {
        main = message;
        sub = cmd;
      } else if (cmd) {
        main = cmd;
        sub = g.hint;
      } else if (message) {
        main = message;
        sub = title !== result ? title : g.hint;
      }
      if (link && link !== main && link !== sub)
        sub = [sub, link.replace(/^at\s+/, '')].filter(Boolean).join(' · ');
      if (g.totals) {
        const detail = L.formatTotals(g.totals);
        if (
          g.hits &&
          g.fail &&
          !L.totals(g.fail) &&
          g.fail !== detail &&
          !/^(?:ℹ|#) fail \d+$/u.test(g.fail)
        ) {
          sub = [detail, sub].filter(Boolean).join(' · ');
        } else {
          main = detail;
          sub = cmd || link || '터미널 출력 집계';
        }
      }
      if (g.values) measure = '기대 ' + g.values.expected + ' / 실제 ' + g.values.received;
      if (g.hits && /^completed · -?\d+$/.test(result))
        main = '명령 종료 코드 ' + result.split(' · ')[1];
    } else if (g.kind === 'reply' || g.kind === 'screen') {
      main = lines[0] || title;
      sub =
        lines
          .slice(1)
          .find((l) =>
            /(확인|필요|남았|제약|다음|주의|보류|위험|미검증|실패|warning|remaining|next|todo|risk|blocked)/i.test(
              l
            )
          ) ||
        lines[1] ||
        '';
    }
    if (g.kind === 'edit' && g.add) {
      const calls = [];
      for (const l of lines)
        if (/^\+(?!\+)/.test(l)) {
          for (const m of l.matchAll(/\b([a-z_$][\w$]*(?:\.[a-z_$][\w$]*)+)\s*\(/gi))
            if (!calls.includes(m[1])) calls.push(m[1]);
        }
      if (calls.length)
        sub =
          '추가 줄 · ' +
          calls
            .slice(0, 3)
            .map((x) => x + '()')
            .join(' · ');
    }
    // Keep unfamiliar shell commands visible even when their output is empty.
    const listing =
      /^(?:(?:pwd|ls|dir|Get-Location|Get-ChildItem)(?:\s+[-.\w/\\]+)*|git (?:status|log|ls-files)(?:\s+[-.\w/\\=]+)*)$/i;
    const quiet =
      (g.kind === 'read' || (g.kind === 'run' && listing.test(cmd))) &&
      !g.lines.some((line) => line.length > 480) &&
      !mark &&
      !g.add &&
      !g.del &&
      !lines.some(
        (l) =>
          L.shade(l) === 'warn' ||
          /승인|주의|권한|경고|실패|오류|삭제|허용|확인 필요|denied|permission|confirm|exception|failed|\berror\b|\bwarn(?:ing)?\b|allow\?|delete|remove|fatal|panic|[?？]/i.test(
            l
          )
      );
    if (sub === main) sub = '';
    return {
      id: g.id,
      quiet,
      kind: g.kind,
      label: names[g.kind],
      main: trim(main || title || '출력'),
      sub: trim(sub),
      mark,
      measure,
      change,
      before,
      cmd,
      paths,
      ...(g.kind === 'reply' && { cue: trim(lines.findLast((s) => followUp.test(s)) || '') }),
    };
  }
  // Shared lines come only from a verified exact match in one session's reader.
  // The ordering of repeated commands must still be recomputed after a rollover.
  function reader() {
    const summaries = new WeakMap();
    return (groups) => build(groups, summaries);
  }
  function build(groups, summaries) {
    const turns = [],
      byId = new Map(),
      prior = new Map(),
      signals = new Map();
    // A 120-line display boundary is not a new command. Keep one winning
    // signal per invocation, preferring failure over any later PASS label.
    for (const g of groups) {
      const id = g.from || g.id;
      if (g.hits || (g.pass && !signals.get(id)?.hits)) signals.set(id, g);
    }
    let turn;
    for (const g of groups) {
      if (!turn || g.turn !== turn.no) {
        turn = {
          no: g.turn,
          first: g.id,
          items: [],
          read: 0,
          edit: 0,
          checks: 0,
          failed: 0,
          passed: 0,
          delta: '',
          subject: g.kind === 'ask' ? g.title : '요청 이전 출력',
        };
        turns.push(turn);
      }
      let base = summaries?.get(g.lines);
      if (!base || base.kind !== g.kind) {
        base = summarize(g);
        summaries?.set(g.lines, base);
      }
      const cmd = g.from ? byId.get(g.from)?.cmd || '' : base.cmd;
      if (g.from) base = { ...base, cmd, from: g.from };
      const result = signals.get(g.from || g.id) === g;
      const previous = result && cmd && prior.get(cmd);
      const item =
        previous?.mark && base.mark && previous.mark !== base.mark
          ? {
              ...base,
              id: g.id,
              change: previous.mark === 'bad' ? '실패 → 통과 표시' : '통과 → 실패 표시',
              before: previous.id,
            }
          : base.id === g.id
            ? base
            : { ...base, id: g.id };
      if (result && cmd && item.mark) prior.set(cmd, item);
      if (item.change) turn.delta = item.change;
      if (g.kind === 'edit') turn.edit += Math.max(1, item.paths.length);
      if (g.kind === 'read') turn.read += Math.max(1, item.paths.length);
      if (g.kind === 'test' && !g.from) turn.checks++;
      if (result && g.hits) turn.failed++;
      else if (result && g.pass) turn.passed++;
      turn.items.push(item);
      byId.set(item.id, item);
    }
    for (const t of turns) {
      t.summary = [
        t.read ? '탐색 ' + t.read : '',
        t.edit ? '변경 ' + t.edit : '',
        t.checks ? '검증 ' + t.checks : '',
        t.failed ? '실패 단서 ' + t.failed : t.delta || (t.passed ? '통과 표시 ' + t.passed : ''),
      ]
        .filter(Boolean)
        .join(' · ');
      t.key = t.first + '|' + t.subject;
    }
    return { turns, byId };
  }
  // Omit raw terminal lines. Every selected item points into the same captured
  // frame, including the original output of a command that later changed.
  function outline(turn) {
    const row = { turn };
    for (const item of turn.items) {
      if (item.kind === 'edit') row.edit = item;
      if (item.kind === 'test' && (!item.from || item.mark)) row.check = item;
      if (item.mark === 'bad') row.failure = item;
      if (item.before !== null) row.retry = item;
      if (item.kind === 'reply') row.reply = item;
      if (item.cue) row.cue = item;
    }
    return row;
  }
  // Only consecutive exploratory steps are compacted. Never join across a prompt or
  // suppress a warning, an edit, a check, or the most recent activity.
  function collapse(items, expanded) {
    const out = [],
      pending = [];
    const flush = () => {
      if (pending.length >= 3) out.push({ bundle: pending.splice(0) });
      else out.push(...pending.splice(0));
    };
    for (const i of items) {
      if (i.quiet && i !== items.at(-1) && !expanded.has(i.id)) pending.push(i);
      else {
        flush();
        out.push(i);
      }
    }
    flush();
    return out;
  }

  // Never resolve terminal input as a filesystem path. Only reference a current Git entry.
  function relatedFiles(group, item, files) {
    const candidates = [...item.paths];
    if (['test', 'run', 'fail'].includes(group.kind)) {
      for (const row of group.lines) {
        if (row.length > 480) continue;
        const at = clean(row).match(/^(?:at\s+)?([^:()]+\.[a-z0-9]+):\d+(?::\d+)?$/i);
        if (at) candidates.push(at[1]);
      }
    }
    const paths = new Set(candidates.map((v) => v.replaceAll('\\', '/').replace(/^\.\//, '')));
    return files
      .filter(
        (f) =>
          f.status !== '??' &&
          !/^(?:[a-z]:|\/)/i.test(f.name) &&
          !f.name.split('/').includes('..') &&
          paths.has(f.name)
      )
      .map((f) => f.name);
  }
  return { build, reader, outline, collapse, relatedFiles };
});
