// Run after npm run preview. This check never executes a bundled script or fetches a URL.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Script } = require('node:vm');
const root = path.resolve(__dirname, '..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');
const index = read('src/ui/index.html');

function versions() {
  const { version } = JSON.parse(read('package.json'));
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(lock.version, version);
  assert.equal(lock.packages[''].version, version);
  assert(index.includes('Weave ' + version + '<'), 'Update the workspace footer');
  assert(read('src/core/selftest.cjs').includes('Weave ' + version + ' /'), 'Update the self-test');
  for (const file of ['docs/STATUS.md', 'docs/WINDOWS.md', 'docs/Weave-Blueprint.ko.md']) {
    const heading = read(file).split(/\r?\n/, 5).join('\n');
    assert.equal(heading.match(/\b\d+\.\d+\.\d+\b/)?.[0], version, file + ' version');
  }
  // A README may omit the release number. Match an explicit release, not a CLI prerequisite.
  const intro = read('README.md').split(/\r?\n/, 12).join('\n');
  const release = intro.match(/\bv?(\d+\.\d+\.\d+)[ -](?:alpha|beta|rc)\b/i);
  if (release) assert.equal(release[1], version, 'README.md release');
  console.log('PASS consistent application and documentation version ' + version);
}

// Enumerate actual names instead of relying on Windows' case-insensitive existsSync.
// Symlinks, build products and private metadata cannot satisfy a public link.
function documentation() {
  const paths = new Set(['.']);
  const pages = [];
  function visit(dir) {
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      if (['.git', '.claude', 'node_modules', 'dist'].includes(entry.name)) continue;
      const key = path.posix.join(dir, entry.name);
      if (entry.isDirectory()) visit(key);
      else if (!entry.isFile()) continue;
      else if (/\.md$/i.test(key)) pages.push(key);
      paths.add(key);
    }
  }
  visit('.');
  assert(paths.has('README.md'), 'Missing README.md');
  const linked = new Set();
  let count = 0;
  for (const page of pages) {
    const body = read(page)
      .replace(/^ {0,3}(\x60{3,}|~{3,}).*?\r?\n[\s\S]*?^ {0,3}\1\s*$/gm, '')
      .replace(/<!--[\s\S]*?-->|(\x60+)[^\n]*?\1/g, '');
    const check = (target) => {
      if (/^(?:https?:\/\/|mailto:)/i.test(target)) return;
      const relative = decodeURIComponent(target.split(/[?#]/, 1)[0]);
      if (!relative) return; // This check is for file paths, not generated heading IDs.
      const error = page + ' has an invalid local link to ' + target;
      assert(!/^(?:\/|[a-z][\w+.-]*:)|[\\\x00-\x1f]/i.test(relative), error);
      const key = path.posix.join(path.posix.dirname(page), relative).replace(/\/$/, '');
      assert(paths.has(key), error);
      if (page === 'README.md') linked.add(key);
      count++;
    };
    // Inline links (including linked badges), reference definitions and HTML images.
    const links = /(?:\]\(\s*|^ {0,3}\[[^\]\n]+\]:\s*)(?:<([^>\n]+)>|((?:[^\s()]|\([^()\s]*\))+))/gm;
    for (const m of body.matchAll(links)) check(m[1] || m[2]);
    for (const [tag] of body.matchAll(/<(?:a|img|source)\b[^>]*>/gi)) {
      for (const m of tag.matchAll(/\s(href|src|srcset)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
        const value = m[2] ?? m[3] ?? m[4];
        if (m[1].toLowerCase() === 'srcset') {
          for (const entry of value.split(',')) check(entry.trim().split(/\s+/)[0]);
        } else check(value);
      }
    }
  }
  for (const file of pages.filter((f) => /^(?:docs\/)?README[.-](?:en|ko)\.md$/i.test(f)))
    assert(linked.has(file), 'README.md needs a local link to ' + file);
  console.log('PASS ' + count + ' local links across ' + pages.length + ' Markdown files');
}

function preview() {
  const html = read('dist/Weave-Preview.html');
  // Independently compare the preview with the host's asset allowlist and desktop loading order.
  const assets = new Map();
  const entries = /['"]\/([\w.-]+\.(?:js|css))['"]:\s*\[\s*['"]([^'"]+)['"]/g;
  for (const [, name, file] of read('src/main.cjs').matchAll(entries)) {
    const key = path.posix.join('src', file);
    assert(/^(?:src\/(?:ui|core)|node_modules\/@xterm)\//.test(key), 'Unexpected asset ' + key);
    assert(!assets.has(name), 'Duplicate desktop asset ' + name);
    assets.set(name, key);
  }
  const ordered = [];
  const tags = /<script src="([^"]+)"><\/script>|<link rel="stylesheet" href="([^"]+)" \/>/g;
  const shell = index.replace(tags, (_, script, style) => {
    const name = script || style;
    assert(assets.has(name), 'Missing or duplicate desktop asset ' + name);
    ordered.push({ name, file: assets.get(name), kind: script ? 'script' : 'style' });
    assets.delete(name);
    return '';
  });
  assert.equal(assets.size, 0, 'Unused desktop assets ' + [...assets.keys()].join(', '));
  assert(
    ordered.some((item) => item.name === 'demo.js'),
    'Missing offline demo'
  );
  const csp =
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'none'; base-uri 'none'; form-action 'none'";
  const policy = /<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i;
  assert.equal(shell.match(policy)?.[1], csp, 'Unexpected desktop CSP');
  assert.equal(
    html.match(policy)?.[1],
    csp.replace("script-src 'self'", "script-src 'unsafe-inline'"),
    'Unexpected preview CSP'
  );
  const expected = shell.replace("script-src 'self'", "script-src 'unsafe-inline'");
  let i = 0;
  const actual = html.replace(/<(script|style)>([\s\S]*?)<\/\1>/gi, (_, kind, code) => {
    const asset = ordered[i++];
    assert(asset && asset.kind === kind, 'Unexpected inline ' + kind + ' at position ' + i);
    const source = read(asset.file).replace(/\/\/# sourceMappingURL=.*$/gm, '');
    const error = 'Stale or mismatched preview asset ' + asset.name;
    if (kind === 'script') {
      assert(code === source.replace(/<\/script/gi, '<\\/script') + '\n', error);
      assert(
        !/\b(?:contextBridge|ipcRenderer)\b|window\.desk\s*=(?!=)/.test(code),
        'Desktop bridge in ' + asset.name
      );
      new Script(code, { filename: asset.name }); // Compile only.
    } else {
      assert(code === source, error);
      assert(
        !/@import\b|url\((?!\s*['"]?(?:data:|#))/i.test(code),
        'External CSS asset in ' + asset.name
      );
    }
    return '';
  });
  assert.equal(i, ordered.length, 'Missing preview scripts or styles');
  // The builder appends dependency license comments immediately before the closing body.
  const strip = (value) => value.replace(/<!--[\s\S]*?-->/g, '').replace(/\s*<\/body>/, '</body>');
  assert(strip(actual) === strip(expected), 'Preview shell differs from the desktop template');
  assert(
    !/<(?:link|script|base|webview|iframe|object|embed)\b|\s(?:src|srcset|poster|href)\s*=/i.test(
      strip(actual)
    ),
    'Preview has a resource reference'
  );
  console.log('PASS isolated offline preview with ' + i + ' matching scripts and styles');
}

versions();
documentation();
preview();
