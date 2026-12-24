'use strict';
// Who is speaking in a `user` row. Claude Code writes people, tools, other
// agents and its own notices with the same role, so the structured fields
// decide first and the wording is only a fallback for older rows.

const INJECTED = [
  '<local-command-caveat>',
  '<task-notification>',
  '<agent-message',
  '<system-reminder',
  '[SYSTEM NOTIFICATION',
  'Another Claude session sent a message',
  'This session is being continued',
  'Caveat: The messages below',
];
const NOTE = 'Here is a note offered by a side agent';
const STOPPED = '[Request interrupted by user';

function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((b) => b?.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .filter((t) => !/^\s*<(?:system-reminder|ide_)/.test(t))
    .join('\n');
}
const tag = (text, name) => {
  const m = text.match(new RegExp('<' + name + '>([\\s\\S]*?)</' + name + '>'));
  return m ? m[1].trim() : '';
};
const plain = (text) => text.replace(/\x1b\[[0-9;]*m/g, '').trim();

// Text a person pasted is still theirs. Keep it apart so the view can fold it.
function parts(text) {
  const out = [];
  const re = /<pasted_content([^>]*)>\n?([\s\S]*?)\n?<\/pasted_content[^>]*>/g;
  let at = 0;
  for (let m; (m = re.exec(text)); at = re.lastIndex) {
    const lead = text.slice(at, m.index).trim();
    if (lead) out.push({ text: lead });
    out.push({ text: m[2], pasted: true });
  }
  const rest = text.slice(at).trim();
  if (rest) out.push({ text: rest });
  return out;
}
const image = (content) => Array.isArray(content) && content.some((b) => b?.type === 'image');

// Returns { who, ... } or null for rows that carry nothing to show.
//   me       a person: text, via = typed | queued | command | shell
//   start    the prompt that launched a headless run
//   note     another agent's note that a person passed on
//   stop     the person interrupted
//   output   what a local command printed
//   notice   background work reporting back
//   agent    another session or agent talking
//   summary  the text Claude Code wrote when it compacted
function speech(row) {
  if (!row || row.isSidechain) return null;
  const content = row.message?.content;
  const text = textOf(content).trim();
  if (row.isCompactSummary) return { who: 'summary', text };
  if (text.startsWith(STOPPED)) return { who: 'stop', tool: text.includes('for tool use') };

  const origin = row.origin?.kind;
  if (origin === 'peer' || /^(?:Another Claude session|<agent-message)/.test(text)) return peer(text);
  if (notified(origin, text)) return { who: 'notice', ...notice(text) };

  const command = tag(text, 'command-name');
  if (command) return { who: 'me', via: 'command', text: (command + ' ' + tag(text, 'command-args')).trim() };
  if (text.startsWith('<bash-input>')) return { who: 'me', via: 'shell', text: '!' + tag(text, 'bash-input') };
  if (/^<bash-std(?:out|err)>/.test(text))
    return { who: 'output', text: plain(tag(text, 'bash-stdout') + '\n' + tag(text, 'bash-stderr')) };
  if (/^<local-command-std(?:out|err)>/.test(text))
    return { who: 'output', text: plain(tag(text, 'local-command-stdout') || tag(text, 'local-command-stderr')) };

  if (row.isMeta) return null;
  if (text.startsWith(NOTE)) return { who: 'note', text: text.replace(/^[^\n]*\n?/, '').replace(/^> ?/gm, '').trim() };
  // A person typing through the SDK, as cloud sessions do, is still the person:
  // promptSource says "sdk" there, but origin says "human". `claude -p` has no origin.
  if (origin !== 'human' && (row.promptSource === 'sdk' || (row.turnOrigin === 'sdk' && !origin)))
    return text ? { who: 'start', text } : null;
  if (origin && origin !== 'human') return null;
  if (row.promptSource === 'system' || INJECTED.some((p) => text.startsWith(p))) return null;
  if (!text && !image(content)) return null;
  return {
    who: 'me',
    via: row.promptSource === 'queued' ? 'queued' : 'typed',
    text,
    parts: parts(text),
    ...(image(content) ? { image: true } : {}),
  };
}

// Another agent's message without the frame it was delivered in.
function peer(text) {
  const from = text.match(/<agent-message from="([^"]{1,80})"/)?.[1] || '';
  const body = (text.match(/<agent-message[^>]*>([\s\S]*?)<\/agent-message>/)?.[1] || text)
    .replace(/^[\s\S]*?The report follows:\n?/, '')
    .replace(/^\s*\[harness:[^\n]*\n/, '');
  // A loop, not Math.min(...lines): a long report must not overflow the stack.
  let pad = Infinity;
  for (const l of body.split('\n')) if (l.trim()) pad = Math.min(pad, l.match(/^ */)[0].length);
  return { who: 'agent', from, text: plain(body.split('\n').map((l) => l.slice(Number.isFinite(pad) ? pad : 0)).join('\n')) };
}

// A notice is Claude Code's own: its origin says so, or in an older row without
// one it starts the text. A report or a person that quotes one is not a notice.
function notified(origin, text) {
  if (origin === 'task-notification') return text.includes('<task-notification>');
  return !origin && text.startsWith('<task-notification>');
}

function notice(text) {
  return {
    task: tag(text, 'task-id'),
    call: tag(text, 'tool-use-id'),
    status: tag(text, 'status'),
    text: tag(text, 'summary') || tag(text, 'event'),
    result: tag(text, 'result'),
  };
}

// Text typed while Claude works exists only as an attachment.
function queued(row) {
  const a = row?.attachment;
  if (row?.isSidechain || a?.type !== 'queued_command') return null;
  const text = (typeof a.prompt === 'string' ? a.prompt : textOf(a.prompt)).trim();
  if (a.origin?.kind === 'peer' || row.origin?.kind === 'peer') return peer(text);
  if (notified(a.origin?.kind || row.origin?.kind, text)) return { who: 'notice', ...notice(text) };
  const human = a.humanTurn === true || a.origin?.kind === 'human' || row.origin?.kind === 'human';
  if (!human && (a.origin || row.isMeta || INJECTED.some((p) => text.startsWith(p)))) return null;
  if (text.startsWith(NOTE)) return { who: 'note', text: text.replace(/^[^\n]*\n?/, '').replace(/^> ?/gm, '').trim() };
  return text ? { who: 'me', via: 'inserted', text, parts: parts(text) } : null;
}

module.exports = { speech, queued, parts, textOf, plain };
