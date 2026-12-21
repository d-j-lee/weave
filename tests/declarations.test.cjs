'use strict';
// A second function declaration with the same name in one scope silently
// replaces the first, and plain JavaScript reports nothing. The renderer also
// loads its scripts into one global scope, where a top-level function in one
// file replaces a function of the same name in another.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const root = path.join(__dirname, '..');
const parse = (file) =>
  ts.createSourceFile(
    file,
    fs.readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS
  );
const line = (src, node) => src.getLineAndCharacterOfPosition(node.getStart()).line + 1;
// Names that a statement declares in its scope, with the kind of declaration.
function declared(statement) {
  if (ts.isFunctionDeclaration(statement) && statement.name)
    return [['function', statement.name.text, statement]];
  if (ts.isClassDeclaration(statement) && statement.name)
    return [['class', statement.name.text, statement]];
  if (ts.isVariableStatement(statement))
    return statement.declarationList.declarations
      .filter((d) => ts.isIdentifier(d.name))
      .map((d) => ['variable', d.name.text, d]);
  return [];
}
function sources(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sources(full);
    return /\.c?js$/.test(entry.name) ? [full] : [];
  });
}

test('no scope declares a function twice or reuses a function name', () => {
  const found = [];
  for (const file of [...sources(path.join(root, 'src')), ...sources(path.join(root, 'tools'))]) {
    const src = parse(file);
    (function visit(node) {
      const statements = ts.isCaseBlock(node)
        ? node.clauses.flatMap((c) => c.statements)
        : ts.isSourceFile(node) || ts.isBlock(node)
          ? node.statements
          : null;
      if (statements) {
        const seen = new Map();
        for (const [kind, name, at] of statements.flatMap(declared)) {
          const prior = seen.get(name);
          if (!prior) seen.set(name, kind);
          else if (kind === 'function' || prior === 'function')
            found.push(path.relative(root, file) + ':' + line(src, at) + ' ' + name);
        }
      }
      ts.forEachChild(node, visit);
    })(src);
  }
  assert.deepEqual(found, []);
});

test('renderer scripts share no top-level name', () => {
  const main = fs.readFileSync(path.join(root, 'src/main.cjs'), 'utf8');
  const assets = new Map(
    [...main.matchAll(/'(\/[\w.-]+\.js)': \['([^']+)', 'text\/javascript'\]/g)].map((m) => [m[1], m[2]])
  );
  const html = fs.readFileSync(path.join(root, 'src/ui/index.html'), 'utf8');
  const scripts = [...html.matchAll(/<script[^>]*src="([^"]+)"/g)].map((m) => m[1]);
  assert(scripts.length >= 30, 'Expected the renderer script list, found ' + scripts.length);
  const owners = new Map(),
    found = [];
  for (const script of scripts) {
    const asset = assets.get('/' + script);
    assert(asset, 'No asset entry for ' + script);
    // Bundled libraries define their own globals.
    if (asset.includes('node_modules')) continue;
    const src = parse(path.join(root, 'src', asset));
    for (const [, name] of src.statements.flatMap(declared)) {
      const owner = owners.get(name);
      if (owner && owner !== asset) found.push(name + ': ' + owner + ', ' + asset);
      else owners.set(name, asset);
    }
  }
  assert.deepEqual(found, []);
});
