'use strict';

// Only the desktop host speaks to the Tower that issued the one-time code.
// Do not inherit browser cookies, proxy settings, redirects or a shared pool.
const http = require('node:http');
const net = require('node:net');
const { createHash } = require('node:crypto');
const { check } = require('./policy.cjs');
const limit = 8192;
const failed = '관제탑과 연결하지 못했습니다. 같은 PC에서 새 코드를 발급해 다시 연결하세요.';
const secret = (s) =>
  typeof s === 'string' && /^[\w-]{43}$/.test(s) && Buffer.from(s, 'base64url').toString('base64url') === s;
const exact = (o, keys) =>
  !!o && typeof o === 'object' && !Array.isArray(o) &&
  Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k));
function offer(code) {
  const m = typeof code === 'string' && /^CT1\.([1-9]\d{0,4})\.([\w-]{43})$/.exec(code);
  check(m && +m[1] <= 65535 && secret(m[2]), '관제탑에서 복사한 연결 코드를 확인하세요.');
  return { port: +m[1], secret: m[2] };
}
const uuid = (s) =>
  typeof s === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(s);
const views = ['attention', 'term', 'monitor', 'tasks', 'criteria', 'board', 'flight', 'validation'];
function validate(c) {
  check(
    exact(c, ['id', 'ref', 'rev', 'view', 'expires']) &&
      uuid(c.id) && uuid(c.ref) && uuid(c.rev) && views.includes(c.view) &&
      Number.isSafeInteger(c.expires) && c.expires > 0 && c.expires <= Date.now() + 3000,
    failed
  );
}

function touchLink(port, lost) {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1, maxFreeSockets: 1 });
  let socket, pending, token, closed = false;
  // A new process could take the port between polls. Refuse a replacement
  // connection before it gets any bytes, even if the agent evicts its socket.
  agent.createConnection = () => {
    check(!socket && !closed, failed);
    socket = net.createConnection({ host: '127.0.0.1', port });
    const ended = () => {
      if (closed) return;
      close();
      lost();
    };
    socket.once('end', ended);
    socket.once('close', ended);
    return socket;
  };
  function close() {
    closed = true;
    token = undefined;
    pending?.destroy();
    agent.destroy();
  }
  async function post(op, key, data) {
    const body = Buffer.from(JSON.stringify(data));
    check(!closed && !pending && secret(key) && body.length <= limit, failed);
    let timeout;
    try {
      return await new Promise((resolve, reject) => {
        const req = pending = http.request({
          agent, hostname: '127.0.0.1', port, method: 'POST', path: '/api/weave/' + op,
          maxHeaderSize: limit,
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': body.length,
            'x-centaur-weave': key,
          },
        });
        const fail = () => {
          reject(Error(failed));
          req.destroy();
        };
        timeout = setTimeout(fail, 3000);
        req.on('error', fail);
        req.on('upgrade', fail);
        req.on('information', fail);
        req.on('response', (res) => {
          res.on('error', fail);
          if (
            res.statusCode !== 200 || res.socket !== socket || res.headers.connection === 'close' ||
            !/^application\/json(?:;\s*charset=utf-8)?$/i.test(res.headers['content-type'] || '') ||
            res.headersDistinct['content-type']?.length !== 1 ||
            res.headers['content-encoding'] || Number(res.headers['content-length']) > limit
          ) return fail();
          const chunks = [];
          let size = 0;
          res.on('data', (part) => {
            if ((size += part.length) > limit) return fail();
            chunks.push(part);
          });
          res.on('end', () => {
            if (!res.complete || closed || socket.destroyed || !size) return fail();
            try {
              const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
              const data = JSON.parse(text);
              // The two reply shapes use only numbers and short ASCII
              // identifiers. Duplicate keys must not silently win at parse time.
              const fields = Object.keys(data).length + Object.keys(data.command ?? {}).length;
              if (text.split(':').length !== fields + 1) return fail();
              resolve(data);
            } catch {
              fail();
            }
          });
        });
        req.end(body);
      });
    } catch {
      throw Error(failed);
    } finally {
      clearTimeout(timeout);
      pending = undefined;
    }
  }
  return {
    async pair(code) {
      check(!token, failed);
      const v = await post('pair', code, {});
      // A listener taking over the old port must not receive the first sync.
      // Only the Tower that issued the offer can supply its original token.
      check(
        !closed && exact(v, ['version', 'token']) && v.version === 1 && secret(v.token) &&
          v.token !== code && createHash('sha256').update(v.token).digest('base64url') === code,
        failed
      );
      token = v.token;
    },
    async sync(projects, ack) {
      const v = await post('sync', token, { projects, ack });
      check(!closed && exact(v, ['command']), failed);
      if (v.command !== null) validate(v.command);
      return v.command;
    },
    stop(leave) {
      if (leave && token && !pending && !closed)
        void post('leave', token, {}).then(close, close);
      else close();
    },
  };
}

module.exports = { offer, touchLink, exact };
