'use strict';

// A local MCP stdio server. Only fixed actions on one paired project cross the boundary.
const http = require('node:http');
const { execFile } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const path = require('node:path');
const { once } = require('node:events');

const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const actions = { first: '1번', second: '2번', third: '3번', stage: '확정', discard: '취소' };
const voiceTitles = { verify: '테스트 재실행', brief: 'AI 브리핑', start: '한 번 시작' };
const snapshotArg = {
  type: 'string',
  pattern: '^[0-9a-f]{24}$',
  description:
    '바로 직전 Weave 도구 결과의 snapshot. 어떤 Weave 도구를 부르든 새 값이 나오므로 그 사이 다른 Weave 도구를 부르면 다시 읽고 고르세요.',
};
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
    readOnlyHint: name === 'weave_status' || name === 'weave_voice_result',
    destructiveHint: ['weave_review', 'weave_voice_run', 'weave_voice_cancel'].includes(name),
    openWorldHint: name === 'weave_voice_run',
  },
});
const tools = [
  makeTool(
    'weave_connect',
    '사용자가 명시적으로 요청할 때만 Windows의 연결 창을 엽니다. 코드는 PC 창에만 입력합니다. 대화에서 코드를 요청하지 마세요.'
  ),
  makeTool(
    'weave_status',
    '현재 안건과 PC에서 이 연결에 위임한 동작을 읽습니다. 위임을 물으면 voice.actions의 번호, 제목, 잔여 횟수를 읽고 choices와 구별하세요.'
  ),
  makeTool(
    'weave_review',
    '사용자가 고른 항목만 초안에 반영하거나 정정합니다. first·second·third는 choices의 1·2·3번을 초안에 반영하고, stage는 초안을 PC 검토로 넘기며, discard는 초안을 취소합니다. 실행과 권한 승인은 지원하지 않습니다.',
    {
      snapshot: snapshotArg,
      action: { type: 'string', enum: Object.keys(actions) },
    }
  ),
  makeTool(
    'weave_voice_select',
    '사용자가 선택한 위임 동작 번호를 복창합니다. 정정할 때도 호출하세요. spoken을 그대로 읽고 반드시 사용자 다음 응답까지 멈추세요. 이 도구는 실행하지 않습니다.',
    {
      snapshot: snapshotArg,
      number: { type: 'integer', enum: [1, 2, 3], description: 'voice.actions에 나온 번호' },
    }
  ),
  makeTool(
    'weave_voice_cancel',
    '위임 동작의 실행 전 선택을 취소합니다. 이미 실행 중인 작업은 계속됩니다.',
    { snapshot: snapshotArg }
  ),
  makeTool(
    'weave_voice_run',
    '실제 실행입니다. 바로 앞 weave_voice_select의 복창을 들은 사용자가 별도 발화로 “실행 확정”이라고만 말했을 때 한 번 호출하세요. 같은 턴에서 스스로 동의하거나 재시도하지 마세요.',
    {
      snapshot: snapshotArg,
      title: { type: 'string', enum: Object.values(voiceTitles), description: '방금 복창한 동작' },
      confirmation: {
        type: 'string',
        enum: ['실행 확정'],
        description: '복창 후 사용자의 명시적 응답',
      },
    }
  ),
  makeTool(
    'weave_voice_result',
    '이 연결의 최근 위임 결과를 조회합니다. spoken을 그대로 읽으세요. 진행 중이면 완료로 표현하지 마세요.'
  ),
  makeTool(
    'weave_disconnect',
    '이 연결과 연결에 부여한 위임을 해제합니다. 이미 접수한 작업은 계속될 수 있습니다.'
  ),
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
    $label.Text = '개인 프로젝트의 요약과 초안을 ChatGPT와 공유합니다. PC에서 따로 위임하면 실제 실행도 가능합니다. 직접 요청한 경우에만 위브 코드 10자리를 입력하세요.'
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
        res.on('close', () => {
          if (!res.complete) reject();
        });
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

function validArgs(tool, args) {
  if (!tool || !keys(args, tool.inputSchema.required)) return false;
  return Object.entries(tool.inputSchema.properties).every(([key, spec]) => {
    if (!Object.hasOwn(args, key)) return false;
    const v = args[key];
    if (spec.type === 'integer' ? !Number.isInteger(v) : typeof v !== 'string') return false;
    return spec.enum ? spec.enum.includes(v) : new RegExp(spec.pattern).test(v);
  });
}

function utc(time) {
  if (!Number.isSafeInteger(time)) throw new Error();
  return new Date(time).toISOString();
}

// Only the host assigns the action order and titles. Do not expose job IDs,
// revision strings, original requests or arbitrary model-specified parameters.
function voiceView(voice) {
  if (!voice) return null;
  const { actions, pending, job, until } = voice;
  if (!Array.isArray(actions) || actions.length > 3) throw new Error();
  const options = actions.map(({ id, title, detail, left }, i) => {
    if (
      !Object.hasOwn(voiceTitles, id) ||
      voiceTitles[id] !== title ||
      !Number.isSafeInteger(left) ||
      left < 0
    )
      throw new Error();
    return { number: i + 1, title, detail: clean(detail), left };
  });
  if (pending && !options.some((a) => a.title === pending.title && voiceTitles[pending.id] === a.title))
    throw new Error();
  if (job && (!clean(job.id) || !['running', 'succeeded', 'failed', 'held'].includes(job.status)))
    throw new Error();
  return {
    untilUtc: utc(until),
    actions: options,
    pending: pending ? { title: pending.title, untilUtc: utc(pending.until) } : null,
    job: job
      ? {
          title: clean(job.title),
          status: job.status,
          summary: clean(job.summary),
          updatedUtc: utc(job.updatedAt),
        }
      : null,
  };
}

function projectView(v, snapshot) {
  const choice = (c) => ({ title: clean(c.title), detail: clean(c.detail) });
  if (
    (v.device != null && (typeof v.device !== 'string' || !/^[A-F0-9]{6}$/.test(v.device))) ||
    (v.voice && !v.device) ||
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
    device: v.device,
    voice: voiceView(v.voice),
    spoken: clean(v.spoken),
    phase: clean(v.phase),
    watch: v.watch,
    lastChangeUtc: utc(v.updatedAt),
    headline: clean(v.headline),
    summary: clean(v.summary),
    evidence: v.evidence.map(clean),
    progress: { done: v.progress.done, total: v.progress.total },
    deadlineUtc: v.deadline == null ? null : utc(v.deadline),
    advice: clean(v.advice),
    choices: v.choices.map((c, i) => ({ action: Object.keys(actions)[i], ...choice(c) })),
    draft: v.draft && { ...choice(v.draft), forPcReview: v.draft.confirmed },
  };
}

// A status read cannot mint consent. Only an immediately preceding successful
// read-back can produce a one-shot execution candidate. Client approval is
// still necessary: MCP arguments alone cannot prove who spoke a phrase.
function command(name, args, previous, now) {
  if (!previous || previous.snapshot !== args.snapshot) return;
  const { voice, allowed, candidate } = previous;
  if (name === 'weave_review' && allowed.includes(args.action))
    return { text: (voice ? '검토 ' : '') + actions[args.action] };
  if (!voice) return;
  if (name === 'weave_voice_cancel' && voice.pending) return { text: '실행 취소' };
  if (voice.job?.status === 'running' || now >= Date.parse(voice.untilUtc)) return;
  if (name === 'weave_voice_select') {
    const option = voice.actions[args.number - 1];
    if (option?.left > 0) return { text: option.title, selected: option.title };
  }
  if (
    name === 'weave_voice_run' &&
    candidate &&
    candidate.title === args.title &&
    now >= candidate.at &&
    now < candidate.until
  )
    return { text: '실행 확정' };
}

async function waitForResult(port, token, view) {
  const id = view.voice?.job?.id;
  if (!id || typeof id !== 'string') return view;
  // Only poll the same job. Never repeat /say after a timeout or disconnect.
  const start = performance.now();
  while (view.voice.job.status === 'running' && performance.now() - start < 8000) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    view = await post(port, 'view', {}, token);
    if (view.voice?.job?.id !== id) throw new Error();
  }
  return view;
}

// A failed /say may have reached the PC. Never substitute the last known job
// for this request, even across intervening status reads and transport errors.
function matchesRun(receipt, job) {
  return (
    job &&
    typeof job.id === 'string' &&
    job.id.length > 0 &&
    job.id !== receipt.before &&
    job.title === receipt.title &&
    (!receipt.accepted || job.id === receipt.accepted)
  );
}

function session({ port = 43152, prompt = askWindows, now = Date.now } = {}) {
  let token,
    last,
    receipt,
    state = 'new';
  async function disconnect() {
    const active = token;
    token = last = receipt = null;
    if (active) await post(port, 'logout', {}, active);
  }
  async function call(name, args) {
    try {
      if (name === 'weave_disconnect') {
        await disconnect();
        return result('위브 비서 연결을 해제했습니다.');
      }
      let view, selected;
      let readResult = name === 'weave_voice_result';
      if (name === 'weave_connect') {
        if (token) {
          last = null;
          return result('이미 연결했습니다. weave_status로 상태를 확인하세요.');
        }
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
        if (name === 'weave_status' || readResult) {
          view = await post(port, 'view', {}, token);
        } else {
          const intent = command(name, args, last, now());
          if (!intent) {
            if (last) last.candidate = null;
            return result(
              '현재 위임이나 마지막 선택과 맞지 않습니다. 최신 상태를 읽고 다시 물어보세요.',
              true
            );
          }
          const { revision, jobId } = last;
          last = null;
          selected = intent.selected;
          if (name === 'weave_voice_run') receipt = { before: jobId, title: args.title };
          view = await post(port, 'say', { text: intent.text, revision }, token);
          if (name === 'weave_voice_run' && matchesRun(receipt, view.voice?.job)) {
            receipt.accepted = view.voice.job.id;
            readResult = true;
            view = await waitForResult(port, token, view);
          }
        }
      }
      const snapshot = randomBytes(12).toString('hex');
      const safe = projectView(view, snapshot);
      const allowed = safe.choices.map((c) => c.action);
      if (safe.draft) {
        allowed.push('discard');
        if (!safe.draft.forPcReview) allowed.push('stage');
      }
      const { voice } = safe;
      if (readResult) safe.spoken = voice?.job?.summary || '확인할 실행 결과가 없어요.';
      if (receipt) {
        const job = view.voice?.job;
        if (matchesRun(receipt, job)) receipt = null;
        else {
          safe.runNotice = receipt.accepted
            ? '이번 요청은 접수됐지만 결과를 확인할 수 없어요.'
            : '이번 요청의 접수 여부를 확인할 수 없어요.';
          if (job && job.id === receipt.before) safe.runNotice += ' 남은 기록은 이전 요청의 결과예요.';
          safe.runNotice += ' 다시 실행하지 말고 잠시 뒤 결과를 조회하세요.';
          if (voice) voice.job = null;
          if (readResult || name === 'weave_status' || name === 'weave_voice_run')
            safe.spoken = safe.runNotice;
        }
      }
      let candidate;
      if (
        selected &&
        voice?.pending?.title === selected &&
        voice.actions.some((a) => a.title === selected && a.left > 0)
      ) {
        safe.spoken = args.number + '번 ' + safe.spoken;
        const at = now();
        candidate = { title: selected, at, until: Math.min(at + 90000, view.voice.pending.until) };
      }
      last = {
        snapshot,
        revision: clean(view.revision),
        allowed,
        voice,
        candidate,
        jobId: view.voice?.job?.id,
      };
      return result(JSON.stringify(safe));
    } catch (err) {
      last = null;
      if (name === 'weave_disconnect')
        return result('로컬 연결을 잊었습니다. PC에서 연결 해제를 확인하세요.', true);
      if (err === 401 || err === 403) {
        token = receipt = null;
        return result('인증이 유효하지 않습니다. PC에서 새 코드로 다시 연결하세요.', true);
      }
      // These are refused before the PC runs anything. Only a lost request or a
      // run that was accepted leaves its outcome unknown.
      if ([400, 409, 413, 429].includes(err) && !receipt?.accepted) receipt = null;
      if (err === 409)
        return result('근거가 바뀌었습니다. 최신 상태를 읽고 사용자에게 다시 물어보세요.', true);
      if (err === 429) return result('요청이 너무 많습니다. 잠시 뒤 상태를 확인하세요.', true);
      return result(
        '결과를 확인할 수 없습니다. 실행을 반복하지 말고 최신 상태와 실행 결과를 조회하세요.',
        true
      );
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
          '위브 연결 코드는 PC 입력창에서만 받습니다. 검토 초안과 위임 실행은 별개입니다. 위임 번호를 고르면 weave_voice_select의 spoken을 읽고 기다리세요. 이후 사용자가 “실행 확정”이라고 단독 응답한 경우만 weave_voice_run을 한 번 호출하세요. 응답이 끊기면 실행하지 말고 결과만 조회하세요.',
      });
    }
    if (state !== 'ready') return rpcError(id, -32600, 'Not initialized');
    if (method === 'tools/list') return ok({ tools });
    if (method !== 'tools/call') return rpcError(id, -32601, 'Method not found');
    const { name, arguments: args = {} } = params;
    if (
      !keys(params, ['name', 'arguments', '_meta']) ||
      !validArgs(
        tools.find((t) => t.name === name),
        args
      )
    ) {
      if (last) last.candidate = null;
      return rpcError(id, -32602, 'Invalid params');
    }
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
