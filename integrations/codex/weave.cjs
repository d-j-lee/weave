'use strict';

// A local MCP stdio server. Only fixed actions on one paired project cross the boundary.
const http = require('node:http');
const { execFile } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const path = require('node:path');
const { once } = require('node:events');

const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const actions = { first: '1번', second: '2번', third: '3번', stage: '확정', discard: '취소' };
const makeTool = (name, description, properties = {}) => ({
  name,
  description,
  inputSchema: {
    type: 'object',
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  },
  annotations: {
    readOnlyHint: name === 'weave_status',
    destructiveHint: name === 'weave_review',
    openWorldHint: false,
  },
});
const tools = [
  makeTool(
    'weave_connect',
    '사용자가 명시적으로 요청할 때만 Windows의 연결 창을 엽니다. 코드는 PC 창에만 입력합니다. 대화에서 코드를 요청하지 마세요.'
  ),
  makeTool(
    'weave_status',
    '연결한 개인 프로젝트의 현재 판단 근거와 선택지를 읽습니다. spoken을 먼저 전하고 요청 시 상세 근거를 설명하세요.'
  ),
  makeTool(
    'weave_review',
    '사용자가 고른 항목만 초안에 반영하거나 정정합니다. stage는 초안을 PC 검토로 넘기고 discard는 초안을 취소합니다. 실행과 권한 승인은 지원하지 않습니다.',
    {
      snapshot: {
        type: 'string',
        pattern: '^[0-9a-f]{24}$',
        description: '사용자가 본 최신 결과의 snapshot',
      },
      action: { type: 'string', enum: Object.keys(actions) },
    }
  ),
  makeTool('weave_disconnect', '위브 비서의 이 연결을 해제합니다. 작업이나 위임은 중단되지 않습니다.'),
];

const record = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const keys = (obj, names) => record(obj) && Object.keys(obj).every((k) => names.includes(k));
const result = (text, isError = false) => ({ content: [{ type: 'text', text }], isError });
const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

// Never put a pairing code on the command line, in the model's chat or in config.toml.
async function askWindows() {
  if (process.platform !== 'win32') return '';
  const script = `
    $ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName System.Windows.Forms
    [System.Windows.Forms.Application]::EnableVisualStyles()
    $f = New-Object Windows.Forms.Form
    $f.Text = 'Weave · 개인 비서 연결'
    $f.StartPosition = 'CenterScreen'
    $f.FormBorderStyle = 'FixedDialog'
    $f.MinimizeBox = $f.MaximizeBox = $false
    $f.TopMost = $true
    $f.AutoScaleMode = 'Dpi'
    $f.ClientSize = New-Object Drawing.Size(460,145)
    $label = New-Object Windows.Forms.Label
    $label.SetBounds(16,15,424,55)
    $label.Text = '이 개인 프로젝트의 상태와 선택지를 ChatGPT에 전달하고 PC 검토용 초안을 바꿀 수 있습니다. 직접 요청한 경우에만 위브의 일회용 코드 10자리를 입력하세요.'
    $field = New-Object Windows.Forms.TextBox
    $field.SetBounds(16,74,424,24)
    $field.MaxLength = 11
    $field.UseSystemPasswordChar = $true
    $ok = New-Object Windows.Forms.Button
    $ok.SetBounds(250,106,90,28)
    $ok.Text = '연결'
    $ok.Enabled = $false
    $field.add_TextChanged({$ok.Enabled = $field.Text -cmatch '^[0-9]{5} ?[0-9]{5}$'})
    $ok.DialogResult = 'OK'
    $cancel = New-Object Windows.Forms.Button
    $cancel.SetBounds(350,106,90,28)
    $cancel.Text = '취소'
    $cancel.DialogResult = 'Cancel'
    $f.AcceptButton = $ok
    $f.CancelButton = $cancel
    $f.Controls.AddRange(@($field,$label,$ok,$cancel))
    if ($f.ShowDialog() -eq 'OK') {[Console]::Write($field.Text.Replace(' ',''))}
    $f.Dispose()
  `;
  const exe = path.join(
    process.env.SystemRoot,
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe'
  );
  return new Promise((resolve) => {
    execFile(
      exe,
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-Command', script],
      { timeout: 45000, maxBuffer: 4096, windowsHide: true },
      (err, output) => resolve(err ? '' : output)
    );
  });
}

function post(port, route, body, token) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method: 'POST',
        path: '/api/' + route,
        agent: false,
        signal: AbortSignal.timeout(5000),
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(data),
          ...(token ? { Authorization: 'Bearer ' + token } : {}),
        },
      },
      (res) => {
        res.on('error', reject);
        if (
          res.statusCode !== 200 ||
          !/^application\/json\b/i.test(res.headers['content-type'] || '')
        ) {
          reject(res.statusCode);
          res.destroy();
          return;
        }
        const buf = [];
        let size = 0;
        res.on('data', (chunk) => {
          size += chunk.length;
          if (size > 32768) res.destroy(new Error());
          else buf.push(chunk);
        });
        res.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(buf).toString()));
          } catch {
            reject();
          }
        });
      }
    );
    req.on('error', reject);
    req.end(data);
  });
}

function clean(v) {
  if (typeof v !== 'string' || v.length > 1000) throw new Error();
  return v;
}

function projectView(v, snapshot) {
  const choice = (c) => ({ title: clean(c.title), detail: clean(c.detail) });
  if (
    !Array.isArray(v.choices) ||
    v.choices.length > 3 ||
    !Array.isArray(v.evidence) ||
    !['off', 'changes', 'quiet'].includes(v.watch) ||
    !Number.isSafeInteger(v.updatedAt) ||
    !Number.isSafeInteger(v.progress.done) ||
    !Number.isSafeInteger(v.progress.total) ||
    !(v.deadline == null || Number.isSafeInteger(v.deadline)) ||
    !(v.draft === null || typeof v.draft?.confirmed === 'boolean')
  )
    throw new Error();
  return {
    snapshot,
    spoken: clean(v.spoken),
    phase: clean(v.phase),
    watch: v.watch,
    lastChangeUtc: new Date(v.updatedAt).toISOString(),
    headline: clean(v.headline),
    summary: clean(v.summary),
    evidence: v.evidence.map(clean),
    progress: { done: v.progress.done, total: v.progress.total },
    deadlineUtc: v.deadline == null ? null : new Date(v.deadline).toISOString(),
    advice: clean(v.advice),
    choices: v.choices.map((c, i) => ({ action: Object.keys(actions)[i], ...choice(c) })),
    draft: v.draft && { ...choice(v.draft), forPcReview: v.draft.confirmed },
  };
}

function session({ port = 43152, prompt = askWindows } = {}) {
  let token,
    last,
    state = 'new';
  async function disconnect() {
    const active = token;
    token = last = null;
    if (active) await post(port, 'logout', {}, active);
  }
  async function call(name, args) {
    try {
      if (name === 'weave_disconnect') {
        await disconnect();
        return result('위브 비서 연결을 해제했습니다.');
      }
      let view;
      if (name === 'weave_connect') {
        if (token) return result('이미 연결했습니다. weave_status로 상태를 확인하세요.');
        const code = await prompt();
        if (typeof code !== 'string' || !/^[0-9]{10}$/.test(code))
          return result('Windows 연결 창을 닫았거나 사용할 수 없습니다.', true);
        const paired = await post(port, 'pair', { code, client: 'chatgpt' });
        if (typeof paired.token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(paired.token))
          throw new Error();
        token = paired.token;
        view = paired.view;
      } else {
        if (!token)
          return result('연결이 필요합니다. Windows에서 weave_connect를 직접 요청하세요.', true);
        if (name === 'weave_review') {
          if (!last || args.snapshot !== last.snapshot || !last.allowed.includes(args.action)) {
            return result(
              '이 선택은 현재 화면과 맞지 않습니다. 최신 상태를 읽고 다시 물어보세요.',
              true
            );
          }
          const revision = last.revision;
          last = null;
          view = await post(port, 'say', { text: actions[args.action], revision }, token);
        } else view = await post(port, 'view', {}, token);
      }
      const snapshot = randomBytes(12).toString('hex');
      const safe = projectView(view, snapshot);
      const allowed = safe.choices.map((c) => c.action);
      if (safe.draft) {
        allowed.push('discard');
        if (!safe.draft.forPcReview) allowed.push('stage');
      }
      last = { snapshot, revision: clean(view.revision), allowed };
      return result(JSON.stringify(safe));
    } catch (err) {
      last = null;
      if (name === 'weave_disconnect')
        return result('로컬 연결을 잊었습니다. PC에서 연결 해제를 확인하세요.', true);
      if (err === 401 || err === 403) {
        token = null;
        return result('인증이 유효하지 않습니다. PC에서 새 코드로 다시 연결하세요.', true);
      }
      if (err === 409)
        return result('근거가 바뀌었습니다. 최신 상태를 읽고 사용자에게 다시 물어보세요.', true);
      if (err === 429) return result('요청이 너무 많습니다. 잠시 뒤 상태를 확인하세요.', true);
      return result('결과를 확인할 수 없습니다. 재시도 전에 PC에서 현재 상태를 확인하세요.', true);
    }
  }
  async function handle(msg) {
    const { id, method, params = {} } = msg || {};
    if (
      !record(msg) ||
      msg.jsonrpc !== '2.0' ||
      typeof method !== 'string' ||
      (id !== undefined && typeof id !== 'string' && !Number.isSafeInteger(id))
    ) {
      return rpcError(null, -32600, 'Invalid Request');
    }
    const ok = (value) => ({ jsonrpc: '2.0', id, result: value });
    if (id === undefined) {
      if (method === 'notifications/initialized' && state === 'starting') state = 'ready';
      return;
    }
    if (method === 'ping') return ok({});
    if (!record(params)) return rpcError(id, -32602, 'Invalid params');
    if (method === 'initialize' && state === 'new') {
      if (
        typeof params.protocolVersion !== 'string' ||
        !record(params.capabilities) ||
        !record(params.clientInfo)
      )
        return rpcError(id, -32602, 'Invalid params');
      state = 'starting';
      return ok({
        protocolVersion: versions.includes(params.protocolVersion)
          ? params.protocolVersion
          : versions[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'weave-assistant', version: '1.0.0' },
        instructions:
          '위브 안건은 권한 승인과 별개입니다. 근거를 물으면 읽기만 하고 사용자가 정정하면 최신 선택을 되짚으세요. 연결 코드는 PC 입력창에서만 받습니다.',
      });
    }
    if (state !== 'ready') return rpcError(id, -32600, 'Not initialized');
    if (method === 'tools/list') return ok({ tools });
    if (method !== 'tools/call') return rpcError(id, -32601, 'Method not found');
    const { name, arguments: args = {} } = params;
    if (
      !keys(params, ['name', 'arguments', '_meta']) ||
      !tools.some((t) => t.name === name) ||
      !(name === 'weave_review'
        ? keys(args, ['action', 'snapshot']) &&
          typeof args.action === 'string' &&
          Object.hasOwn(actions, args.action) &&
          typeof args.snapshot === 'string' &&
          /^[a-f0-9]{24}$/.test(args.snapshot)
        : keys(args, []))
    )
      return rpcError(id, -32602, 'Invalid params');
    return ok(await call(name, args));
  }
  return { handle, disconnect };
}

async function run(input, output, connection = session()) {
  let line = '',
    oversized = false;
  input.setEncoding('utf8');
  try {
    for await (const chunk of input) {
      let pos = 0;
      while (pos < chunk.length) {
        const end = chunk.indexOf('\n', pos);
        if (!oversized) {
          line += chunk.slice(pos, end < 0 ? undefined : end);
          oversized = line.length > 16384;
        }
        if (end < 0) break;
        let reply;
        try {
          if (oversized) throw new Error();
          reply = await connection.handle(JSON.parse(line));
        } catch {
          reply = rpcError(null, -32700, 'Parse error');
        }
        if (reply && !output.write(JSON.stringify(reply) + '\n')) await once(output, 'drain');
        line = '';
        oversized = false;
        pos = end + 1;
      }
    }
  } finally {
    await connection.disconnect();
  }
}

if (require.main === module)
  run(process.stdin, process.stdout).catch(() => {
    process.exitCode = 1;
  });
module.exports = { session, run };
