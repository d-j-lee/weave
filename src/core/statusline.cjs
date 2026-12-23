'use strict';
// Usage limits reach Weave only through the status line input, and a session
// runs one status line. Read the limits in front of the user's own command and
// pass its input through unchanged, so that command keeps its shell, output
// and side effects. Settings files are only read.
const fs = require('node:fs');
const path = require('node:path');

// Local, project, then user settings: the order Claude Code gives them below
// the --settings file this result goes into. Managed settings outrank both.
function inherited(cwd, configDir) {
  for (const file of [
    path.join(cwd, '.claude', 'settings.local.json'),
    path.join(cwd, '.claude', 'settings.json'),
    path.join(configDir, 'settings.json'),
  ]) {
    let own;
    try {
      own = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')).statusLine;
    } catch {
      continue;
    }
    if (own === undefined) continue;
    const valid = own?.type === 'command' && typeof own.command === 'string' && own.command.trim();
    return valid && own.command.length <= 4000 && !own.command.includes('\0') ? own : null;
  }
  return null;
}

// Claude Code runs a status line through Git Bash when Git for Windows is
// installed and through PowerShell otherwise.
function gitBash(git, env = process.env) {
  if (process.platform !== 'win32') return true;
  const given = env.CLAUDE_CODE_GIT_BASH_PATH;
  const roots = git ? [path.dirname(path.dirname(git)), path.dirname(path.dirname(path.dirname(git)))] : [];
  return [...(given ? [given] : []), ...roots.map((r) => path.join(r, 'bin', 'bash.exe'))].some((p) => {
    try {
      return fs.statSync(p).isFile();
    } catch {
      return false;
    }
  });
}

const quote = (s) => "'" + s.replaceAll("'", "'\\''") + "'";
// A single plain command can be the last stage of the pipeline. Anything with
// shell syntax or a leading keyword is grouped, so every part still shares the
// same input. The empty line keeps a trailing backslash away from the brace.
const group = (command) =>
  /^[^\n;&|<>(){}#`!\\]+$/.test(command) && !/^\s*(?:time|if|for|while|until|case)\b/.test(command)
    ? command.trim()
    : '{ ' + command + '\n\n}';

function posix(args, own) {
  if (!own) return { type: 'command', command: args.map(quote).join(' '), padding: 0 };
  return { ...own, command: [...args, 'tee'].map(quote).join(' ') + ' | ' + group(own.command) };
}
// Without Git Bash there is no quoting that both shells accept. Encode the
// fixed script, never the JSON payload, and show Weave's own line.
function encoded(args) {
  const quoted = args.map((s) => "'" + s.replaceAll("'", "''") + "'").join(' ');
  const script =
    '$OutputEncoding=[Console]::InputEncoding=[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); ' +
    '[Console]::In.ReadToEnd() | & ' +
    quoted;
  return {
    type: 'command',
    command:
      'powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand ' +
      Buffer.from(script, 'utf16le').toString('base64'),
    padding: 0,
  };
}
function statusLine(args, { own = null, bash = process.platform !== 'win32' } = {}) {
  return bash ? posix(args, own) : encoded(args);
}

module.exports = { inherited, gitBash, statusLine, group };
