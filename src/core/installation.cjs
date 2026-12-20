'use strict';
// Read-only verification of a portable or installed tree. The inventory is
// untrusted data, never a list of paths to open. No file contents leave main.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { check } = require('./policy.cjs');
const pkg = require('../../package.json');
const { promises: io } = fs;
const inventory = 'Weave-Package.json';
const cap = 1024 ** 3;
const required = [
  'Weave.exe',
  'resources/app/package.json',
  'resources/app/src/main.cjs',
  'resources/app/src/preload.cjs',
  'resources/app/src/ui/index.html',
];
const regular = (s) => s.isFile() && s.nlink === 1;
async function verify(root) {
  const meta = path.join(root, inventory);
  const folder = await io.lstat(root);
  check(folder.isDirectory());
  const stat = await io.lstat(meta);
  check(regular(stat) && stat.size <= 1024 * 1024);
  const data = JSON.parse(await io.readFile(meta, 'utf8'));
  check(
    data.schema === 1 &&
      data.name === pkg.name &&
      data.version === pkg.version &&
      Array.isArray(data.files) &&
      data.files.length <= 4096
  );
  const expected = new Map();
  for (const { name, bytes, sha256 } of data.files) {
    check(
      typeof name === 'string' &&
        !expected.has(name) &&
        Number.isSafeInteger(bytes) &&
        bytes >= 0 &&
        bytes <= cap &&
        typeof sha256 === 'string' &&
        /^[a-f0-9]{64}$/.test(sha256)
    );
    expected.set(name, { bytes, sha256 });
  }
  check(required.every((n) => expected.get(n)?.bytes));
  let total = 0,
    count = 0;
  const buffer = Buffer.alloc(256 * 1024);
  async function visit(rel, depth) {
    check(depth < 32);
    const dir = path.join(root, rel);
    const names = await io.readdir(dir);
    check(names.length > 0 && names.length <= 4096);
    for (const name of names) {
      const key = rel ? rel + '/' + name : name;
      if (key === inventory) continue;
      const file = path.join(dir, name);
      const st = await io.lstat(file);
      if (st.isDirectory()) {
        check(data.files.some((x) => x.name.startsWith(key + '/')));
        await visit(key, depth + 1);
        continue;
      }
      const record = expected.get(key);
      check(regular(st) && record && record.bytes === st.size && total + st.size <= cap);
      const input = await io.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
      try {
        const now = await input.stat();
        check(regular(now) && now.ino === st.ino && now.dev === st.dev && now.size === st.size);
        const hash = createHash('sha256');
        let pos = 0;
        while (pos < st.size) {
          const { bytesRead } = await input.read(
            buffer,
            0,
            Math.min(buffer.length, st.size - pos),
            pos
          );
          check(bytesRead > 0);
          hash.update(buffer.subarray(0, bytesRead));
          pos += bytesRead;
        }
        const after = await input.stat();
        check(
          after.size === pos && after.mtimeMs === now.mtimeMs && hash.digest('hex') === record.sha256
        );
      } finally {
        await input.close();
      }
      total += st.size;
      count++;
      expected.delete(key);
    }
  }
  await visit('', 0);
  check(!expected.size);
  return { count, version: pkg.version };
}
async function audit(root) {
  if (!root) return { state: 'source' };
  try {
    const result = await verify(root);
    return { state: 'verified', ...result };
  } catch {
    // Do not expose local paths, environment values, provider output or exception text.
    return { state: 'mismatch' };
  }
}
module.exports = { audit };
