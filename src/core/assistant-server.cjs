'use strict';

const http = require('node:http');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const { randomBytes, randomInt, timingSafeEqual } = require('node:crypto');

const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/mobile.js', ['mobile.js', 'text/javascript']],
  ['/mobile.css', ['mobile.css', 'text/css']],
]);
const headers = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; " +
    "img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'microphone=(self), camera=(), geolocation=()',
  'X-Content-Type-Options': 'nosniff',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cross-Origin-Opener-Policy': 'same-origin',
};
const messages = {
  400: '입력 내용을 다시 확인하세요.',
  401: 'PC에서 새 연결 코드를 받아 연결하세요.',
  403: '연결 범위가 달라졌습니다. PC에서 다시 확인하세요.',
  404: '지원하지 않는 주소입니다.',
  409: '작업 상태가 바뀌었습니다. 새로고침 후 다시 선택하세요.',
  413: '요청이 너무 깁니다.',
  429: '요청이 많습니다. 잠시 후 다시 시도하세요.',
  500: '요청을 처리하지 못했습니다. PC에서 상태를 확인하세요.',
};

function reject(status = 400) {
  throw Object.assign(new Error(messages[status]), { status });
}

// Same-origin browser requests only. Native clients (HA) send no Origin.
// An HTTPS reverse proxy must preserve Host or rewrite both forwarded headers.
function sameOrigin(h) {
  if (h['sec-fetch-site'] && !['same-origin', 'none'].includes(h['sec-fetch-site'])) return false;
  if (h.origin === undefined) return true;
  if (h.origin === 'https://' + h.host) return true;
  if (/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(h.host) && h.origin === 'http://' + h.host) return true;
  return (
    !!h['x-forwarded-host'] &&
    h['x-forwarded-proto'] === 'https' &&
    h.origin === 'https://' + h['x-forwarded-host']
  );
}

async function readBody(req) {
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'])) reject();
  if (Number(req.headers['content-length']) > 4096) reject(413);
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 4096) reject(413);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    reject();
  }
}

const fields = {
  pair: ['code', 'client'],
  view: [],
  say: ['text', 'revision'],
  export: ['revision'],
  import: ['answer', 'revision'],
  logout: [],
};

function validate(op, body) {
  const turn = op === 'say' && body && Object.hasOwn(body, 'turn');
  if (turn && (typeof body.turn !== 'string' || !/^[a-f0-9]{32}$/.test(body.turn))) reject();
  const keys = turn ? [...fields.say, 'turn'] : fields[op];
  if (
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body) ||
    Object.keys(body).length !== keys.length
  )
    reject();
  for (const key of keys) {
    if (!Object.hasOwn(body, key)) reject();
    const value = body[key];
    if (
      typeof value !== 'string' ||
      !value.trim() ||
      value.length > (key === 'revision' ? 128 : 300) ||
      !value.isWellFormed() ||
      /[\x00-\x1f\x7f\u2028\u2029]/.test(value)
    )
      reject();
  }
  if (op === 'say') body.text = body.text.trim();
  if (op === 'pair') {
    if (!/^\d{10}$/.test(body.code) || !['android', 'assist', 'chatgpt'].includes(body.client))
      reject();
  }
}

// A label can become a structured object in the host without warning. Do not
// serialize its nested properties even when the field itself is public.
function scalars(data, names) {
  const result = {};
  for (const name of names) {
    const value = data[name];
    if (value != null && !['string', 'boolean', 'number'].includes(typeof value)) reject(500);
    result[name] = value;
  }
  return result;
}

function voice(v) {
  if (!v) return null;
  return {
    ...scalars(v, ['until']),
    actions: v.actions.map((item) => scalars(item, ['id', 'title', 'detail', 'left'])),
    pending: v.pending ? scalars(v.pending, ['id', 'title', 'until']) : null,
    job: v.job ? scalars(v.job, ['id', 'title', 'status', 'summary', 'updatedAt']) : null,
  };
}
function view(v, device) {
  const choice = ['id', 'title', 'detail'];
  return {
    ...scalars(v, [
      'revision',
      'updatedAt',
      'phase',
      'tone',
      'headline',
      'summary',
      'spoken',
      'listen',
      'advice',
      'watch',
      'deadline',
    ]),
    device: device.id,
    voice: voice(v.voice),
    progress: scalars(v.progress, ['done', 'total']),
    evidence: v.evidence.filter((line) => typeof line === 'string'),
    choices: v.choices.map((item) => scalars(item, choice)),
    draft: v.draft ? scalars(v.draft, [...choice, 'confirmed']) : null,
    notice: v.notice ? scalars(v.notice, ['id', 'text']) : null,
  };
}

function createAssistantServer({ dispatch, port, onDisconnect }) {
  if (typeof dispatch !== 'function' || !Number.isInteger(port) || port < 0 || port > 65535)
    throw new TypeError('비서 연결 설정을 확인하세요.');
  const tokens = new Map();
  const devices = () => {
    expire();
    return Array.from(tokens.values(), (session) => session.device);
  };
  let pending, starting;
  let closed = false;
  let last = Date.now();

  function disconnect(matches) {
    // A host callback can synchronously read devices again. Detach the
    // entire set first, and notify only for the original device objects.
    const ended = [];
    for (const [token, { device, timer }] of tokens) {
      if (!matches(device)) continue;
      tokens.delete(token);
      clearTimeout(timer);
      ended.push(device);
    }
    for (const device of ended) onDisconnect?.(device);
  }

  function clear() {
    pending = null;
    disconnect(() => true);
  }

  function expire() {
    const now = Date.now();
    const rollback = now < last;
    last = now;
    if (rollback) clear();
    if (pending && now >= pending.until) pending = null;
    disconnect((device) => now >= device.until);
    return now;
  }

  function pair() {
    const now = expire();
    if (closed || !server.listening) reject(403);
    if (tokens.size >= 8) reject(429);
    let code;
    do {
      code = String(randomInt(10 ** 10)).padStart(10, '0');
    } while (pending?.code === code);
    const until = now + 180000;
    pending = { code, until, remaining: 5 };
    return { code, until };
  }

  // No awaits from credential validation through dispatch. A one-time code
  // cannot be redeemed twice, even with simultaneous requests.
  function route(op, body, authorization) {
    if (closed) reject(403);
    const now = expire();
    validate(op, body);
    if (op === 'pair') {
      if (!pending) reject(401);
      if (!timingSafeEqual(Buffer.from(body.code), Buffer.from(pending.code))) {
        if (--pending.remaining === 0) {
          pending = null;
          reject(429);
        }
        reject(401);
      }
      pending = null;
      // Only the host sees the capability object. The short ID is a display label, never a credential.
      let id;
      do {
        id = randomBytes(3).toString('hex').toUpperCase();
      } while (devices().some((device) => device.id === id));
      const device = Object.freeze({ id, client: body.client, until: now + 8 * 3600000 });
      const initial = view(dispatch('view', {}, body.client, device), device);
      if (closed) reject(403);
      const token = randomBytes(32).toString('base64url');
      const timer = setTimeout(
        () => disconnect((candidate) => candidate === device),
        device.until - Date.now()
      ).unref();
      tokens.set(token, {
        client: body.client,
        device,
        timer,
        window: now,
        requests: 0,
      });
      return { token, view: initial };
    }
    const token = /^Bearer ([\w-]{43})$/.exec(authorization)?.[1];
    const session = tokens.get(token);
    if (!session) reject(401);
    if (op === 'logout') {
      disconnect((device) => device === session.device);
      return { ok: true };
    }
    if (now - session.window >= 60000) {
      session.window = now;
      session.requests = 0;
    }
    if (++session.requests > 120) reject(429);
    if (body.turn && session.client !== 'assist') reject();
    const result = dispatch(op, body, session.client, session.device);
    if (closed) reject(403);
    return op === 'export' ? scalars(result, ['prompt']) : view(result, session.device);
  }

  async function handle(req, res) {
    try {
      const asset = assets.get(req.url);
      if (req.method === 'GET' && asset) {
        const bytes = await readFile(path.join(__dirname, '../assistant/mobile', asset[0]));
        res.writeHead(200, { ...headers, 'Content-Type': asset[1] + '; charset=utf-8' });
        return res.end(bytes);
      }
      if (!sameOrigin(req.headers)) reject(400);
      const op = req.url.slice(5);
      if (req.method !== 'POST' || !req.url.startsWith('/api/') || !Object.hasOwn(fields, op))
        reject(404);
      const body = await readBody(req);
      if (req.headersDistinct.authorization?.length > 1) reject();
      const reply = JSON.stringify(route(op, body, req.headers.authorization));
      res.writeHead(200, { ...headers, 'Content-Type': 'application/json; charset=utf-8' });
      res.end(reply);
    } catch (err) {
      const status =
        Number.isInteger(err?.status) && Object.hasOwn(messages, err.status) ? err.status : 500;
      if (status === 403) clear();
      if (res.destroyed || res.headersSent) return;
      res.writeHead(status, {
        ...headers,
        Connection: 'close',
        'Content-Type': 'application/json; charset=utf-8',
      });
      res.end(JSON.stringify({ error: messages[status] }));
    }
  }

  const server = http.createServer(
    {
      headersTimeout: 5000,
      requestTimeout: 10000,
      connectionsCheckingInterval: 1000,
      maxHeaderSize: 8192,
    },
    handle
  );
  server.maxConnections = 32;

  function start() {
    if (closed || starting) reject(403);
    starting = new Promise((resolve, fail) => {
      server.on('error', fail);
      server.listen(port, '127.0.0.1', () => resolve(server.address().port));
    });
    return starting;
  }

  async function close() {
    closed = true;
    clear();
    if (!server.listening && starting) await starting.catch(() => {});
    if (!server.listening) return;
    return new Promise((resolve) => {
      // Dispatch may revoke the workspace synchronously. Allow the pending
      // 403 response to flush, but do not wait on a stalled request body.
      const cutoff = setTimeout(() => server.closeAllConnections(), 1000).unref();
      server.close(() => {
        clearTimeout(cutoff);
        resolve();
      });
    });
  }

  function count() {
    expire();
    return tokens.size;
  }

  return { start, close, pair, count, devices };
}

module.exports = { createAssistantServer };
