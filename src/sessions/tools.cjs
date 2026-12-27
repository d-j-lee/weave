'use strict';
// One line per tool call: the terminal's own tool name, what it acted on and
// what came back. The lane, the current-activity line and folded runs share it.
const { veil } = require('./veil.cjs');
const FAMILY = {
  Edit: 'edit',
  Write: 'edit',
  MultiEdit: 'edit',
  NotebookEdit: 'edit',
  Bash: 'shell',
  PowerShell: 'shell',
  BashOutput: 'shell',
  KillShell: 'shell',
  TaskStop: 'shell',
  Read: 'read',
  Grep: 'read',
  Glob: 'read',
  LSP: 'read',
  WebFetch: 'web',
  WebSearch: 'web',
};
const line = (s, n = 160) => {
  const one = String(s ?? '').replace(/\s+/g, ' ').trim();
  return one.length > n ? one.slice(0, n - 1) + '…' : one;
};
// For a reader, a long text keeps both ends. What it comes to, and what it asks, is
// at its end. An address says little and takes the room of a sentence.
const tidy = (s) =>
  s
    .replace(/\*\*|^#{1,6} /gm, '')
    .replace(/\[([^[\]\n]{1,200})\]\((?:https?:|\/)[^)\s[]*\)/g, '$1')
    .replace(/\bhttps?:\/\/([^\s/)>\]"'`]+)[^\s)>\]"'`]{24,}/g, (all, host) => host + '/…' + all.slice(-14))
    .replace(/(?:[A-Za-z]:)?(?:[\\/][^\s\\/:"'`<>|]+){4,}/g, (all) => (all.length > 48 ? '…' + all.match(/[\\/][^\\/]+$/)[0] : all));
// Of one line that is clean already.
function middle(one, n) {
  if (one.length <= n) return one;
  const tail = Math.floor((n - 3) * 0.4);
  return one.slice(0, n - 3 - tail).trimEnd() + ' … ' + one.slice(-tail).trimStart();
}
const ends = (s, n = 160) => middle(tidy(veil(s ?? '')).replace(/\s+/g, ' ').trim(), n);
// A long text cut between two words. Half of a key is not known as one.
function cut(s, n) {
  if (s.length <= n) return s;
  let at = n;
  while (at > n - 4000 && at > 0 && !/\s/.test(s[at - 1])) at--;
  return s.slice(0, at);
}
const count = (s) => (typeof s === 'string' && s ? s.split('\n').length - (s.endsWith('\n') ? 1 : 0) : 0);

function file(p) {
  const bits = String(p || '').split(/[\\/]+/).filter(Boolean);
  return { target: bits.at(-1) || '', detail: bits.slice(-3, -1).join('/'), path: String(p || '') };
}

function call(name, input = {}) {
  const at = name.lastIndexOf('__');
  const short = at >= 0 ? name.slice(at + 2) : name;
  const server = at >= 0 ? name.slice(0, at).replace(/^mcp__/, '') : '';
  const out = { name: short, family: FAMILY[name] || (server ? 'web' : 'other'), target: '', detail: '' };
  if (server) out.server = server;
  const i = input && typeof input === 'object' ? input : {};
  if (i.file_path || i.notebook_path) {
    Object.assign(out, file(i.file_path || i.notebook_path));
    const edits = name === 'MultiEdit' && Array.isArray(i.edits) ? i.edits : [i];
    if (name === 'Write') out.lines = { add: count(i.content), del: 0 };
    else if (out.family === 'edit')
      out.lines = edits.reduce(
        (n, e) => ({ add: n.add + count(e?.new_string), del: n.del + count(e?.old_string) }),
        { add: 0, del: 0 }
      );
    else if (Number.isInteger(i.offset)) out.detail += ' :' + i.offset;
  } else if (typeof i.command === 'string') {
    out.target = line(i.description || i.command);
    out.command = i.command.slice(0, 4000);
  } else if (typeof i.pattern === 'string') {
    out.target = line(i.pattern, 90);
    out.detail = line(i.path || i.glob || '', 60);
  } else if (typeof i.url === 'string') {
    out.target = line(i.url.replace(/^https?:\/\//, ''), 90);
  } else if (typeof i.skill === 'string') {
    out.target = line(i.skill, 60);
    out.detail = line(i.args, 80);
  } else {
    const first = Object.values(i).find((v) => typeof v === 'string' && v.trim());
    out.target = line(i.query || i.subject || i.description || i.title || first || '', 110);
  }
  return out;
}

function resultText(block) {
  const c = block?.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((b) => (b?.type === 'text' ? b.text : b?.type === 'image' ? '[이미지]' : '')).join('\n');
  return '';
}

const refused = (row, text) => row.toolUseResult === 'User rejected tool use' || /^The user doesn't want to proceed with this tool use/.test(text);
const reason = (text) => text.match(/the user said:\s*([\s\S]+)$/i)?.[1] || '';
// What a person wrote when they refused a tool, or nothing.
function refusal(row) {
  const blocks = Array.isArray(row.message?.content) ? row.message.content : [];
  for (const block of blocks) {
    if (block?.type !== 'tool_result') continue;
    const text = resultText(block).trim();
    if (refused(row, text)) return reason(text).trim();
  }
  return '';
}

// ok | failed | denied, and one line that says what came back.
function outcome(row, block, tool) {
  const text = resultText(block).trim();
  const decided = row.permissionDecision;
  const rejected = refused(row, text);
  if (rejected || (decided?.decision && decided.decision !== 'accept'))
    return {
      state: 'denied',
      by: rejected || /^user_/.test(decided?.source || '') ? 'user' : decided?.reasonType || decided?.source || '',
      // The rest of a person's refusal is Claude Code talking to the model.
      result: line(rejected ? reason(text) : text.replace(/^[^:]{0,60}has been denied[^.]*\.?/, ''), 240),
    };
  if (block?.is_error) return { state: 'failed', result: line(text.replace(/<\/?tool_use_error>/g, ''), 240) };
  const r = row.toolUseResult;
  let result = '';
  if (tool?.family === 'shell') {
    const lines = (typeof r?.stdout === 'string' ? r.stdout : text).trim().split('\n');
    result = lines.length > 1 ? line(lines.at(-1), 120) + ' · ' + lines.length + '줄' : line(lines[0], 160);
  } else if (tool?.family === 'read') {
    const n = r?.numFiles ?? r?.numLines ?? r?.file?.numLines;
    result = Number.isInteger(n) ? n + (r?.file ? '줄' : '개') : text ? count(text) + '줄' : '';
  } else if (tool?.family !== 'edit') result = line(text, 160);
  return { state: 'ok', result };
}

module.exports = { call, outcome, refusal, resultText, line, ends, middle, cut, count };
