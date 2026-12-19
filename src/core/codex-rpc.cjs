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
      if (
        /^(OPENAI_.*|CODEX_API_KEY|ANTHROPIC_.*|CLAUDE_CODE_OAUTH_TOKEN|ELECTRON_RUN_AS_NODE)$/i.test(
          k
        )
      )
        delete env[k];
    this.child = launch(
      exe,
      [
        'app-server',
        '--listen',
        'stdio://',
        '-c',
        'model_provider="openai"',
        ...(worker?.flags || []),
      ],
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
          if (msg.error || !Object.hasOwn(msg, 'result'))
            p.reject(Error('Codex 요청 실패 · ' + p.method));
          else {
            p.onResult?.(msg.result);
            p.resolve(msg.result);
          }
        }
      } catch {
        this.close('Codex 응답을 검증할 수 없습니다.');
      }
    });
    for (const src of [this.child, this.child.stdin, this.child.stdout])
      src.once('error', () =>
        this.close('Codex 연결에 실패했습니다. CLI 설치 및 버전을 확인하세요.')
      );
    this.child.once('close', () => this.close('Codex 연결이 끊겼습니다.'));
  }
  write(message) {
    check(!this.closed, 'Codex 연결이 종료되었습니다.');
    this.child.stdin.write(JSON.stringify(message) + '\n');
  }
  request(method, params, ms = 20000, onResult) {
    return new Promise((resolve, reject) => {
      check(!this.closed && this.pending.size < 32, 'Codex 연결을 확인하세요.');
      const id = ++this.seq;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(Error('Codex 응답 시간 초과 · ' + method));
      }, ms);
      this.pending.set(id, { resolve, reject, timer, method, onResult });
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
    this.child.stdin.destroy();
    this.child.kill();
    this.ended(message);
  }
}
module.exports = { CodexRPC };
