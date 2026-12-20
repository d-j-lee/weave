'use strict';
const { spawn } = require('node:child_process');
const os = require('node:os');
const { check } = require('./policy.cjs');

// Local app-server protocol. No listening port, renderer RPC passthrough or stderr forwarding.
class CodexRPC {
  constructor(exe, notify, ended, launch = spawn, worker = null) {
    check(exe, 'codex.exe를 설치하고 Weave를 다시 시작하세요.');
    this.seq = 0;
    this.pending = new Map();
    const env = { ...process.env };
    for (const k of Object.keys(env))
      if (/^(OPENAI_.*|CODEX_API_KEY|ANTHROPIC_.*|CLAUDE_.*|ELECTRON_RUN_AS_NODE)$/i.test(k))
        delete env[k];
    this.child = launch(
      exe,
      ['app-server', '--listen', 'stdio://', '-c', 'model_provider="openai"', ...(worker?.flags || [])],
      {
        cwd: worker?.cwd || os.homedir(),
        env,
        stdio: ['pipe', 'pipe', 'ignore'],
        windowsHide: true,
        shell: false,
      }
    );
    this.ended = ended;
    let buffer = '';
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (part) => {
      if (this.closed) return;
      try {
        buffer += part;
        check(buffer.length < 16 * 1024 * 1024);
        let i;
        while (!this.closed && (i = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, i).trim();
          buffer = buffer.slice(i + 1);
          if (!line) continue;
          const msg = JSON.parse(line);
          if (typeof msg.method === 'string') {
            notify(msg);
            continue;
          }
          const p = this.pending.get(msg.id);
          if (!p) continue;
          this.pending.delete(msg.id);
          clearTimeout(p.timer);
          const now = Date.now();
          // A suspended Windows host may drain the pipe before running timers.
          if (now < p.started || now >= p.deadline)
            p.reject(Error('Codex 응답 시간 초과 · ' + p.method));
          else if (msg.error || !Object.hasOwn(msg, 'result'))
            p.reject(Error('Codex 요청 실패 · ' + p.method));
          else {
            try {
              p.onResult?.(msg.result);
              p.resolve(msg.result);
            } catch {
              // The entry has already left pending. Settle it before closing.
              p.reject(Error('Codex 응답을 검증할 수 없습니다.'));
              this.close('Codex 응답을 검증할 수 없습니다.');
            }
          }
        }
      } catch {
        this.close('Codex 응답을 검증할 수 없습니다.');
      }
    });
    for (const src of [this.child, this.child.stdin, this.child.stdout])
      src.on('error', () => this.close('Codex 연결에 실패했습니다. CLI 설치 및 버전을 확인하세요.'));
    const disconnected = () => this.close('Codex 연결이 끊겼습니다.');
    // On Windows another process can keep a pipe handle open after the server
    // exits. Conversely a closed pipe can leave a still-running child.
    this.child.once('exit', disconnected);
    this.child.once('close', disconnected);
    this.child.stdout.once('end', disconnected);
    this.child.stdout.once('close', disconnected);
    this.child.stdin.once('close', disconnected);
  }
  write(message) {
    check(!this.closed, 'Codex 연결이 종료되었습니다.');
    try {
      check(!this.child.stdin.destroyed && !this.child.stdin.writableEnded);
      this.child.stdin.write(JSON.stringify(message) + '\n');
    } catch {
      this.close('Codex 연결이 끊겼습니다.');
      throw Error('Codex 요청을 전송할 수 없습니다.');
    }
  }
  request(method, params, ms = 20000, onResult) {
    return new Promise((resolve, reject) => {
      check(!this.closed && this.pending.size < 32, 'Codex 연결을 확인하세요.');
      const id = ++this.seq;
      const started = Date.now();
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(Error('Codex 응답 시간 초과 · ' + method));
      }, ms);
      this.pending.set(id, {
        resolve,
        reject,
        timer,
        method,
        onResult,
        started,
        deadline: started + ms,
      });
      this.write({ id, method, params });
    });
  }
  async init() {
    await this.request('initialize', {
      clientInfo: { name: 'weave', title: 'Weave', version: require('../../package.json').version },
      capabilities: { experimentalApi: false },
    });
    this.write({ method: 'initialized' });
  }
  close(message = '') {
    if (this.closed) return;
    this.closed = true;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(Error('Codex 연결이 종료되었습니다.'));
    }
    this.pending.clear();
    try {
      this.child.stdin.destroy();
    } catch {}
    try {
      this.child.kill();
    } catch {}
    this.ended(message);
  }
}
module.exports = { CodexRPC };
