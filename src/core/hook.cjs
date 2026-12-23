'use strict';
// Executed by node.exe, outside Electron. Do not echo stdin or let it supply output paths.
const fs = require('node:fs'),
  path = require('node:path'),
  { randomUUID } = require('node:crypto'),
  { replaceSync } = require('./replace.cjs'),
  { statusLine } = require('./statusline.cjs');
const EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
  'PermissionRequest',
  'PermissionDenied',
  'Interrupt',
  'PostToolUse',
  'PostToolUseFailure',
  'SubagentStart',
  'SubagentStop',
  'PreCompact',
  'PostCompact',
  'Stop',
  'StopFailure',
  'SessionEnd',
];
const TOOLS = [
  'Read',
  'Grep',
  'Glob',
  'Edit',
  'Write',
  'MultiEdit',
  'NotebookEdit',
  'Bash',
  'PowerShell',
  'Agent',
  'AskUserQuestion',
  'WebFetch',
  'WebSearch',
];
const MODES = ['default', 'plan', 'acceptEdits', 'auto', 'dontAsk', 'bypassPermissions'];
// Commands can run unasked and unclassified in these. Plan is one of them
// wherever bypassPermissions is available, which a hook cannot tell.
const skipsChecks = (mode) => ['bypassPermissions', 'plan'].includes(mode);
// One budget for an automatic reply. Claude Code waits for a hook up to
// hookTimeout; the hook lives for Node start, stdin, a 350 ms Stop delay,
// replyWindow and stdout. The host must decide within relayBudget of the
// event, leaving the same 850 ms as before for the hook to collect and print.
const hookTimeout = 10;
const replyWindow = 4950;
const relayBudget = 4100;
// A permit is specific to this request, even if another grant becomes active
// in the same terminal. Only the hook can promote it after writing stdout.
function mailbox(dir, ticket) {
  const file = path.join(dir, ticket);
  return { answer: file + '.reply', permit: file + '.open', sent: file + '.sent' };
}
function minimize(input) {
  if (!input || !EVENTS.includes(input.hook_event_name)) return null;
  return {
    kind: input.hook_event_name,
    tool: TOOLS.includes(input.tool_name) ? input.tool_name : '',
    nested: !!input.agent_id && !['SubagentStart', 'SubagentStop'].includes(input.hook_event_name),
    ...(MODES.includes(input.permission_mode) ? { mode: input.permission_mode } : {}),
  };
}
const wakePrompt =
  'Weave 재개 확인입니다. 도구를 호출하거나 파일을 변경하지 말고, 직전의 미완료 단계와 다음 확인 항목만 두 줄로 답하세요.';
// Claude Code reports its own helpers (a prompt suggestion after each turn, a
// /btw answer) as a SubagentStop with an empty type. They are not session work.
const internal = (input) => input.hook_event_name === 'SubagentStop' && input.agent_type === '';
// The CLI receives this exact inert request, never the user's direction.
// Only its single-use id may enter the mailbox. Do not retain prompt text.
function directorPrompt(id) {
  return (
    'Weave 시작 확인입니다. 이 요청과 함께 전달된 Weave 컨텍스트에 목표와 작업 방향이 모두 있으면 그 범위에서 한 단위만 진행하세요. ' +
    '없으면 도구 호출이나 변경 없이 WEAVE_HOLD만 답하세요. 확인 번호 ' +
    id
  );
}
function config(node, dir, monitor = false, line) {
  const action = { type: 'command', command: node, args: [__filename, dir], timeout: hookTimeout };
  if (monitor) action.args.push('observe');
  return {
    hooks: Object.fromEntries(EVENTS.map((name) => [name, [{ hooks: [action] }]])),
    ...(monitor ? { statusLine: statusLine([node, __filename, dir, 'meter'], line) } : {}),
  };
}
function enqueue(dir, event, mode) {
  const file = path.join(dir, Date.now() + '-' + randomUUID());
  try {
    fs.writeFileSync(file + '.tmp', JSON.stringify(event), { flag: 'wx', mode: 0o600 });
    replaceSync(file + '.tmp', file + '.json');
    return file;
  } catch (error) {
    // A partially published observation is not a sample. Mark the whole
    // connection with an empty file that does not need a rename or payload.
    if (mode !== 'meter') {
      try {
        fs.closeSync(fs.openSync(path.join(dir, 'observation.gap'), 'wx', 0o600));
      } catch (gapError) {
        if (gapError.code !== 'EEXIST')
          fs.unlinkSync(path.join(dir, 'observation.ready'));
      }
    }
    throw error;
  }
}
// A short-lived mailbox lets Stop return only the instruction approved by the host.
async function record(dir, stream, mode, tee) {
  const started = Date.now();
  const limit = 4 * 1024 * 1024;
  const parts = [];
  let bytes = 0,
    raw;
  // Report a break in observation without keeping any input or inventing
  // a tool result. The status line is a separate, optional usage sample.
  const gap = () => {
    if (mode !== 'meter') enqueue(dir, { kind: 'ObservationGap' }, mode);
  };
  try {
    for await (const part of stream) {
      bytes += part.length;
      if (bytes <= limit) parts.push(part);
    }
    if (bytes <= limit)
      raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts)));
  } catch {
    if (!tee) return gap();
  }
  // The user's own status line reads the next stage of this pipeline. Give it
  // the exact input first; a failed sample must not blank it.
  if (tee) {
    process.stdout.once('error', () => {});
    process.stdout.write(Buffer.concat(parts));
  }
  if (!raw) return gap();
  if (internal(raw)) return;
  const relay = mode === 'observe' && fs.existsSync(path.join(dir, 'relay.active'));
  if (relay && raw?.hook_event_name === 'Stop') await new Promise((r) => setTimeout(r, 350));
  const now = Date.now();
  const e = mode === 'meter' ? { kind: 'Meter' } : minimize(raw);
  if (!e) return gap();
  if (mode === 'observe') e.observedAt = started;
  if (mode === 'meter') {
    const R = require('./runway.js'),
      clean = R.normalize(raw?.rate_limits, now);
    e.at = now;
    e.rates = {};
    const line = R.keys.map((k, i) => {
      if (!clean[k]) return (i ? '7d' : '5h') + ' --';
      e.rates[k] = { used_percentage: clean[k].used, resets_at: clean[k].reset / 1000 };
      return (i ? '7d' : '5h') + ' ' + Math.floor(100 - clean[k].used) + '% left';
    });
    if (!tee) process.stdout.write('Weave  ' + line.join('  |  ') + '\n');
    if (!Object.keys(e.rates).length) return;
    // A timer or a mode change reruns the line with the last known limits.
    // Only another API response makes them a new observation.
    const api = raw.cost?.total_api_duration_ms;
    if (Number.isFinite(api) && api >= 0) e.api = api;
  }
  if (e.kind === 'StopFailure' && raw.error === 'rate_limit') e.limited = true;
  const chat =
    relay &&
    !e.nested &&
    (['Stop', 'UserPromptSubmit'].includes(e.kind) ||
      (e.kind === 'PostToolUse' && fs.existsSync(path.join(dir, 'reserve.low'))));
  if (mode && typeof raw.session_id === 'string' && /^[0-9a-f-]{36}$/i.test(raw.session_id))
    e.session = raw.session_id;
  // A cancelled bootstrap can arrive after relay.active was withdrawn or
  // replaced. It is never a direct request from the user.
  if (
    mode === 'observe' &&
    !e.nested &&
    e.kind === 'UserPromptSubmit' &&
    typeof raw.prompt === 'string'
  ) {
    const id = raw.prompt.slice(-36);
    if (/^[0-9a-f-]{36}$/.test(id) && raw.prompt === directorPrompt(id)) e.directorNonce = id;
    // Weave typed this request, not the user. Cancelling the grant would come
    // too late, so stop the turn itself before the event tells the host.
    if ((e.directorNonce || raw.prompt === wakePrompt) && skipsChecks(e.mode)) {
      const reason = 'Weave: 권한 확인을 건너뛸 수 있는 모드에서는 자동 요청을 실행하지 않습니다.';
      await new Promise((resolve, reject) =>
        process.stdout.write(JSON.stringify({ decision: 'block', reason }), (err) =>
          err ? reject(err) : resolve()
        )
      );
      enqueue(dir, e, mode);
      return;
    }
  }
  if (chat) {
    e.ticket = randomUUID();
    e.at = now;
    if (e.kind === 'Stop') {
      // Missing is a first Stop. Never coerce a malformed chain marker to one.
      const active = raw.stop_hook_active;
      e.chain = active === undefined ? false : typeof active === 'boolean' ? active : null;
      const work = [raw.background_tasks, raw.session_crons];
      e.idle = work.every((a) => Array.isArray(a) && a.length === 0);
      e.background = work.some((a) => Array.isArray(a) && a.length > 0);
      e.halt =
        typeof raw.last_assistant_message === 'string' &&
        /\bWEAVE_(?:DONE|HOLD)\b/.test(raw.last_assistant_message);
    }
  }
  if (
    e.kind === 'SessionStart' &&
    !e.nested &&
    typeof raw.session_id === 'string' &&
    /^[0-9a-f-]{36}$/i.test(raw.session_id)
  )
    e.session = raw.session_id;
  const file = enqueue(dir, e, mode);
  if (chat) {
    const { answer, permit, sent } = mailbox(dir, e.ticket);
    const end = now + replyWindow;
    let retries = 0;
    while (Date.now() < end) {
      await new Promise((r) => setTimeout(r, 35));
      if (Date.now() >= end || !fs.existsSync(path.join(dir, 'relay.active'))) return;
      if (!fs.existsSync(answer)) continue;
      let buf;
      try {
        buf = fs.readFileSync(answer);
        fs.unlinkSync(answer);
      } catch (err) {
        // A Windows sharing violation can be transient. Retry only the
        // unclaimed file, never the instruction or its output.
        if (['EPERM', 'EBUSY', 'EACCES'].includes(err.code) && retries++ < 3) continue;
        return;
      }
      if (buf.length && buf.length < 24576) {
        const { createDecipheriv, createHash } = require('node:crypto');
        const d = createDecipheriv(
          'aes-256-gcm',
          createHash('sha256')
            .update(e.ticket + path.basename(file))
            .digest(),
          buf.subarray(0, 12)
        );
        d.setAuthTag(buf.subarray(12, 28));
        const bytes = Buffer.concat([d.update(buf.subarray(28)), d.final()]);
        const track = e.kind === 'Stop' || e.kind === 'UserPromptSubmit';
        const until = track ? Number(fs.readFileSync(permit, 'utf8')) : end;
        const at = Date.now();
        if (
          !Number.isSafeInteger(until) ||
          at < now ||
          at >= Math.min(end, until) ||
          !fs.existsSync(path.join(dir, 'relay.active'))
        )
          return;
        process.stdout.once('error', () => {});
        await new Promise((resolve, reject) =>
          process.stdout.write(bytes, (err) => (err ? reject(err) : resolve()))
        );
        if (track) {
          const completed = Date.now();
          if (completed < at || completed >= Math.min(end, until)) return;
          // r+ cannot resurrect a permit withdrawn during stdout delivery.
          fs.writeFileSync(permit, String(completed), { flag: 'r+' });
          replaceSync(permit, sent);
        }
      }
      break;
    }
  }
}
if (require.main === module)
  record(process.argv[2], process.stdin, process.argv[3], process.argv[4] === 'tee').catch(() => {});
module.exports = {
  minimize,
  config,
  EVENTS,
  TOOLS,
  directorPrompt,
  wakePrompt,
  skipsChecks,
  mailbox,
  replyWindow,
  relayBudget,
  hookTimeout,
};
