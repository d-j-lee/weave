// Build the operator's offline copy from the exact archive and the documented checks.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { Script } = require('node:vm');
const base = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(base, file), 'utf8').replace(/\r\n/g, '\n');
const sum = (bytes, type = 'hex') => createHash('sha256').update(bytes).digest(type);
function build(zip, version) {
  const rows = read('docs/ACCEPTANCE.ko.md')
    .split('## 확인할 순서')[1]
    .split('## 도입 판단 기록')[0]
    .split('\n')
    .filter((s) => s.startsWith('|'))
    .slice(2)
    .map((s) =>
      s
        .slice(1, -1)
        .split('|')
        .map((x) =>
          x
            .trim()
            .replaceAll('**', '')
            .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        )
    );
  assert(rows.length === 12 && rows.every((row) => row.length === 3 && row.every(Boolean)));
  assert.equal(new Set(rows.map(([name]) => name)).size, rows.length);
  const data = { version, bytes: zip.length, sha256: sum(zip), rows };
  const script =
    "'use strict';\nconst build = " +
    JSON.stringify(data).replaceAll('<', '\\u003c') +
    ';\n' +
    read('tools/acceptance-ui.js');
  new Script(script);
  const template = read('tools/acceptance.html');
  const html = template
    .replace('SCRIPT_HASH', () => sum(script, 'base64'))
    .replace(/<script>\s*SCRIPT_BODY;?\s*<\/script>/, () => '<script>' + script + '</script>');
  assert(html.includes('<script>' + script + '</script>'));
  assert(html.includes("'sha256-" + sum(script, 'base64') + "'"));
  assert.equal(html.split('<script>').length, 2);
  assert.equal(html.split('</script>').length, 2);
  return html;
}
if (require.main === module) {
  const zip = fs.readFileSync(path.join(base, 'dist/Weave-Windows-x64.zip'));
  assert(zip.length && zip.length < 400 * 1024 ** 2);
  const html = build(zip, require('../package.json').version);
  fs.writeFileSync(path.join(base, 'dist/Weave-Acceptance.html'), html);
  console.log('PASS generated offline acceptance checks for Windows ZIP', sum(zip));
}
module.exports = { build };
