'use strict';
const http = require('node:http');
const { createHash, randomBytes, randomUUID } = require('node:crypto');

const token = () => randomBytes(32).toString('base64url');
const command = (p, extra) => ({
  ref: p.ref, rev: p.rev, id: randomUUID(), view: 'attention', expires: Date.now() + 2700, ...extra,
});
async function tower(t, action) {
  const seen = [];
  const key = token();
  const secret = createHash('sha256').update(key).digest('base64url');
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    const op = req.url.split('/').at(-1);
    seen.push({ socket: req.socket, op, body, headers: req.headers });
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    const result = action?.(op, body, res, seen);
    if (result === false) return;
    res.end(JSON.stringify(result ??
      (op === 'pair' ? { version: 1, token: key } : op === 'sync' ? { command: null } : { ok: true })));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const port = server.address().port;
  return { code: 'CT1.' + port + '.' + secret, key, secret, seen, port };
}

module.exports = { tower, token, command };
