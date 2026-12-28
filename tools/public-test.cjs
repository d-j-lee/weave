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
  const release = /\b\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)(?:\.\d+)?)?\b/;
  for (const file of [
    'docs/STATUS.md',
    'docs/WINDOWS.md',
    'docs/Weave-Blueprint.ko.md',
    'README.md',
    'README.ko.md',
  ]) {
    const heading = read(file).split(/\r?\n/, 9).join('\n');
    assert.equal(heading.match(release)?.[0], version, file + ' version');
  }
  console.log('PASS consistent application and documentation version ' + version);
}

// Paths git ignores (a contributor's notes, local runtimes) are not published,
// so they can neither satisfy nor break a public link. Without git, as in an
// unpacked archive, every file counts.
function ignored() {
  try {
    const out = require('node:child_process').execFileSync(
      'git',
      ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'],
      { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
    );
    return new Set(out.split('\0').filter(Boolean).map((p) => p.replace(/\/$/, '')));
  } catch {
    return new Set();
  }
}

// Enumerate actual names instead of relying on Windows' case-insensitive existsSync.
// Symlinks, build products and private metadata cannot satisfy a public link.
function documentation() {
  const paths = new Set(['.']);
  const pages = [];
  const skip = ignored();
  function visit(dir) {
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      if (['.git', '.claude', 'node_modules', 'dist'].includes(entry.name)) continue;
      const key = path.posix.join(dir, entry.name);
      if (skip.has(key)) continue;
      if (entry.isDirectory()) visit(key);
      else if (!entry.isFile()) continue;
      else if (/\.md$/i.test(key)) pages.push(key);
      paths.add(key);
    }
  }
  visit('.');
  assert(paths.has('README.md'), 'Missing README.md');
  const { linked, count } = require('./check-links.cjs').checkLinks(paths, pages, read);
  for (const file of pages.filter((f) => /^(?:docs\/)?README[.-](?:en|ko)\.md$/i.test(f)))
    assert(linked.has(file), 'README.md needs a local link to ' + file);
  console.log('PASS ' + count + ' local links across ' + pages.length + ' Markdown files');

  // A link can work in the repository but escape the ZIP after the guide moves.
  const { packagedGuides, media, integrations } = require('./package-guides.cjs');
  for (const file of integrations) assert(paths.has(file), 'Missing assistant integration ' + file);
  const docs = packagedGuides(read);
  const guides = Object.keys(docs);
  for (const file of media) assert(paths.has('docs/' + file), 'Missing guide asset ' + file);
  const offline = require('./check-links.cjs').checkLinks(
    new Set([...guides, ...media]),
    guides,
    (name) => docs[name]
  );
  console.log('PASS ' + offline.count + ' offline links across ' + guides.length + ' package guides');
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
  if (process.argv.includes('--tablet')) {
    const tablet = read('dist/Weave-Tablet.html');
    assert(tablet.includes('<body data-tablet-preview>'), 'Missing tablet mode');
    assert(tablet.replace('<body data-tablet-preview>', '<body>') === html,
      'Tablet preview differs from the checked offline application');
    console.log('PASS tablet copy adds only the initial display mode');
  }
}

// The operator's checklist is an input to the offline Windows sheet.
// Validate its shape before packaging. CI pairs the real ZIP separately.
function acceptance() {
  const { build } = require('./acceptance.cjs');
  const html = build(Buffer.from('fixture'), JSON.parse(read('package.json')).version);
  assert(html.includes('미분류') && html.includes('한글 입력'));
  console.log('PASS offline acceptance template with fixture bytes');
}

versions();
documentation();
acceptance();
preview();
