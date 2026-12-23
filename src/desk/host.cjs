'use strict';
// Weave does not own sessions. It starts them as Claude Code background
// sessions and attaches a terminal, so closing or losing the app ends a view
// and never the work. The conversation keeps its id across the move.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { check } = require('../core/policy.cjs');
const { createHash } = require('node:crypto');
const { inherited, group } = require('../core/statusline.cjs');
const { replaceSync } = require('../core/replace.cjs');
const { isSid, places } = require('../sessions/paths.cjs');

// What a terminal would not have. Inherited session marks would make a new
// session a child of the one Weave was started from and stop its record.
function cleanEnv(env) {
  const out = {};
  for (const [key, value] of Object.entries(env))
    if (!/^(?:CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_CODE_.*|ELECTRON_RUN_AS_NODE)$/i.test(key)) out[key] = value;
  return out;
}

// Edits must land in the folder the person opened. By default a background
// session in a Git folder moves to its own copy first.
const settings = { worktree: { bgIsolation: 'none' } };

// Subscription limits only reach a status line command. Once a minute, keep a
// copy of its input on the way to the person's own command. Every other refresh
// runs that command alone: on some PCs a single extra process per refresh would
// nearly double the time the line takes. A half-written copy fails to parse and
// the next one replaces it.
const quote = (s) => "'" + s.replace(/'/g, "'\\''") + "'";
function sharedLine(own, dir) {
  const to = dir.replace(/\\/g, '/') + '/usage';
  const { command, ...display } = own;
  const run = group(command);
  // Replacing the shell saves a process, but only a plain command allows it.
  const builtin = /^\s*(?:\w+=|(?:source|\.|cd|eval|export|set|unset|echo|printf|test|\[|true|false|type|read|builtin|command|exec)(?:\s|$))/;
  const alone = run === command.trim() && !builtin.test(command) ? 'exec ' + run : run;
  const script = [
    't=0; { read -r t < ' + quote(to + '.at') + '; } 2>/dev/null; [[ $t =~ ^[0-9]{1,12}$ ]] || t=0',
    'if [[ -n $EPOCHSECONDS ]] && ((EPOCHSECONDS - t < 60)); then ' + alone,
    'else',
    "IFS= read -r -d '' j",
    // Before the first reply there are no limits to keep yet.
    'if [[ $j == *\'"rate_limits"\'* ]]; then',
    'printf %s "$j" > ' + quote(to + '.json') + '; printf %s "$EPOCHSECONDS" > ' + quote(to + '.at'),
    'fi',
    'printf %s "$j" | ' + run,
    'fi',
  ];
  return { ...display, type: 'command', command: script.join('\n') };
}

// Leaves a copy of an opening prompt and ends at once. It never decides and
// never holds the prompt: a hook that waits for an answer freezes it.
// Without the desk there is no folder and nothing is kept.
const slashed = (dir) => dir.replace(/\\/g, '/');
const askHook = (dir) => ({
  PermissionRequest: [{ hooks: [{ type: 'command', command: '[ -d ' + quote(slashed(dir)) + ' ] || exit 0; exec cat > ' + quote(slashed(dir) + '/') + '$$-$RANDOM.json', timeout: 10 }] }],
});

class Host {
  constructor({ claude, dir, ptyFactory, env = process.env, run, bash = false }) {
    this.dir = dir;
    this.bash = bash;
    this.claude = claude;
    this.ptyFactory = ptyFactory;
    this.env = cleanEnv(env);
    this.run = run || ((args, cwd) => this.#run(args, cwd));
    this.asks = path.join(dir, 'asks');
    fs.mkdirSync(this.asks, { recursive: true });
    this.#renew();
  }
  // Sessions read their settings again when they wake. Ones started by an
  // earlier version get what this version needs.
  #renew() {
    for (const name of fs.readdirSync(this.dir)) {
      if (!/^session-[0-9a-f]{12}\.json$/.test(name)) continue;
      const file = path.join(this.dir, name);
      try {
        const had = JSON.parse(fs.readFileSync(file, 'utf8'));
        const text = JSON.stringify({ ...had, ...settings, ...(this.bash ? { hooks: askHook(this.asks) } : {}) });
        if (text === JSON.stringify(had)) continue;
        // A session can be reading it right now.
        fs.writeFileSync(file + '.tmp', text);
        replaceSync(file + '.tmp', file);
      } catch {
        // A session keeps what it has.
      }
    }
  }
  // Claude Code reads this file again whenever it wakes the session, so each
  // variant keeps its own name and is never removed.
  // Copies of open prompts hold commands and file text. They end with the desk.
  dispose() {
    try {
      fs.rmSync(this.asks, { recursive: true, force: true });
    } catch {
      // A hook is writing. The next start clears what is left.
    }
  }
  settingsFor(cwd) {
    const own = this.bash ? inherited(cwd, places(this.env.CLAUDE_CONFIG_DIR).config) : null;
    const text = JSON.stringify({ ...settings, ...(this.bash ? { hooks: askHook(this.asks) } : {}), ...(own ? { statusLine: sharedLine(own, this.dir) } : {}) });
    const file = path.join(this.dir, 'session-' + createHash('sha256').update(text).digest('hex').slice(0, 12) + '.json');
    if (!fs.existsSync(file)) fs.writeFileSync(file, text);
    return file;
  }
  // Who sessions run as. The person's sign-in is only read, never changed.
  async account() {
    const { code, out } = await this.run(['auth', 'status'], this.dir);
    try {
      const o = JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1));
      return { ok: code === 0 && o.loggedIn !== false, name: String(o.email || o.account || '').slice(0, 120) };
    } catch {
      return null;
    }
  }

  // The command can start Claude Code's shared service, which inherits these
  // pipes and outlives it. Wait for the exit, never for the pipes to close.
  #run(args, cwd) {
    return new Promise((resolve, reject) => {
      const child = spawn(this.claude, args, { cwd, env: this.env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      for (const s of [child.stdout, child.stderr]) s.setEncoding('utf8').on('data', (d) => (out = (out + d).slice(-4194304)));
      const timer = setTimeout(() => child.kill(), 60000);
      child.on('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.on('exit', (code) => {
        clearTimeout(timer);
        setTimeout(() => {
          child.stdout.destroy();
          child.stderr.destroy();
          resolve({ code, out: out.replace(/\x1b\[[0-9;]*m/g, '') });
        }, 40);
      });
    });
  }

  // One answer from Claude Code for text given on its input. Away from every
  // project, so that no folder's instructions join in.
  think(args, input, signal) {
    return new Promise((resolve, reject) => {
      if (!this.claude) return reject(new Error('Claude Code(claude.exe)를 찾지 못했습니다.'));
      if (signal?.aborted) return resolve({ code: null, out: '' });
      // The person's sign-in and nothing else. A key would quietly take its place.
      const { ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN, ...env } = this.env;
      const child = spawn(this.claude, args, { cwd: tmpdir(), env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
      let out = '';
      const end = () => child.kill();
      const timer = setTimeout(end, 240000);
      signal?.addEventListener('abort', end, { once: true });
      child.stdout.setEncoding('utf8').on('data', (d) => (out = (out + d).slice(-4194304)));
      child.on('error', reject);
      child.on('close', (code) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', end);
        resolve({ code, out });
      });
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    });
  }

  // Starts a new conversation, or carries on a closed one under its own id.
  async start({ cwd, resume, name }) {
    check(this.claude, 'Claude Code(claude.exe)를 찾지 못했습니다.');
    check(typeof cwd === 'string' && path.isAbsolute(cwd) && fs.existsSync(cwd), '시작 폴더를 찾지 못했습니다: ' + cwd);
    check(!resume || isSid(resume), '세션 번호가 올바르지 않습니다.');
    // A session that already ran in the background keeps its own options.
    // Passing any would quietly start a copy of the conversation instead.
    const jobs = resume ? await this.#jobs(cwd) : [];
    const found = jobs.find((a) => a?.kind !== 'interactive' && a?.sessionId === resume)?.id;
    const job = resume && /^[0-9a-f]{8}$/.test(found) ? found : null;
    const args = ['--bg'];
    if (!job) args.push('--settings', this.settingsFor(cwd));
    if (resume) args.push('--resume', resume);
    if (name) args.push('--name', name);
    const { code, out } = await this.run(args, cwd);
    const id = out.match(/backgrounded\s*·\s*([0-9a-f]{8})/)?.[1];
    if (id && resume && id !== (job || resume.slice(0, 8))) {
      // Only what this call made may be taken back.
      if (!jobs.some((a) => a?.id === id)) {
        await this.run(['stop', id], cwd).catch(() => {});
        await this.run(['rm', id], cwd).catch(() => {});
      }
      throw new Error('같은 대화를 잇지 못하고 사본이 만들어져 취소했습니다. 원래 대화는 그대로입니다.');
    }
    if (id) return { id };
    if (/not trusted/i.test(out)) return { trust: true };
    throw new Error('세션을 시작하지 못했습니다. ' + (out.trim().split('\n')[0] || '종료 코드 ' + code).slice(0, 300));
  }
  async #jobs(cwd) {
    const { code, out } = await this.run(['agents', '--json', '--all'], cwd);
    let list;
    try {
      list = JSON.parse(out.slice(out.indexOf('['), out.lastIndexOf(']') + 1));
    } catch {
      list = null;
    }
    check(code === 0 && Array.isArray(list), '이 세션을 어떻게 이을지 확인하지 못했습니다. 잠시 뒤 다시 시도하세요.');
    return list;
  }
  attach(id, dims) {
    check(/^[0-9a-f]{8}$/.test(id), '세션 번호가 올바르지 않습니다.');
    return this.#terminal(['attach', id], undefined, dims);
  }
  // A folder is trusted by the person, in Claude Code's own dialog.
  trust(cwd, dims) {
    return this.#terminal([], cwd, dims);
  }
  #terminal(args, cwd, { cols, rows }) {
    return this.ptyFactory(this.claude, args, {
      cwd: cwd || this.env.USERPROFILE || this.env.HOME || process.cwd(),
      // Two terminals closed within seconds make Claude Code give up its full
      // screen on the whole PC. Tabs here come and go quickly.
      env: { CLAUDE_CODE_NO_FLICKER: '1', ...this.env },
      cols,
      rows,
      useConpty: true,
      name: 'xterm-256color',
    });
  }
  async stop(id) {
    check(/^[0-9a-f]{8}$/.test(id), '세션 번호가 올바르지 않습니다.');
    const { code, out } = await this.run(['stop', id]);
    check(code === 0, '세션을 끝내지 못했습니다. ' + out.trim().split('\n')[0]);
  }
}

module.exports = { Host, cleanEnv, sharedLine };
