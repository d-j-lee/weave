'use strict';
// Executed by node.exe, outside Electron. Do not echo stdin or let it supply output paths.
const fs = require('node:fs'),
  path = require('node:path'),
  { randomUUID } = require('node:crypto');
const EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
  'PermissionRequest',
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
function minimize(input) {
  if (!input || !EVENTS.includes(input.hook_event_name)) return null;
  return {
    kind: input.hook_event_name,
    tool: TOOLS.includes(input.tool_name) ? input.tool_name : '',
    nested: !!input.agent_id && !['SubagentStart', 'SubagentStop'].includes(input.hook_event_name),
  };
}
function config(node, dir) {
  const action = { type: 'command', command: node, args: [__filename, dir], timeout: 5 };
  return { hooks: Object.fromEntries(EVENTS.map((name) => [name, [{ hooks: [action] }]])) };
}
async function record(dir, stream) {
  let bytes = 0,
    parts = [];
  for await (const part of stream) {
    bytes += part.length;
    if (bytes <= 4 * 1024 * 1024) parts.push(part);
  }
  if (bytes > 4 * 1024 * 1024) return;
  const raw = JSON.parse(Buffer.concat(parts).toString('utf8'));
  const e = minimize(raw);
  if (!e) return;
  if (
    e.kind === 'SessionStart' &&
    !e.nested &&
    typeof raw.session_id === 'string' &&
    /^[0-9a-f-]{36}$/i.test(raw.session_id)
  )
    e.session = raw.session_id;
  const file = path.join(dir, Date.now() + '-' + randomUUID());
  fs.writeFileSync(file + '.tmp', JSON.stringify(e), { flag: 'wx', mode: 0o600 });
  fs.renameSync(file + '.tmp', file + '.json');
}
if (require.main === module) record(process.argv[2], process.stdin).catch(() => {});
module.exports = { minimize, config, EVENTS, TOOLS };
