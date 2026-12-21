'use strict';
// Type-check Weave's JavaScript in the scopes the runtimes load it into. Nothing is
// emitted or built. The programs are the Node processes (Electron main and preload,
// Claude Code hooks, the installer and tools), the workspace renderer (the scripts
// src/ui/index.html loads into one global scope), the phone assistant page and the
// offline acceptance sheet.
// The baseline records how many diagnostics of each code every file has today, with the
// comments that switch the checker off and the JSDoc `any` types. npm test fails when a
// count changes: new code cannot add type errors, and fixed ones cannot return.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { isDeepStrictEqual } = require('node:util');
const { createHash } = require('node:crypto');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const baselineFile = path.join(__dirname, 'typecheck-baseline.json');
// Counts are only comparable under the same compiler and the same checker definition.
const checker = createHash('sha256')
  .update(fs.readFileSync(__filename, 'utf8').replace(/\r\n/g, '\n'))
  .digest('hex')
  .slice(0, 16);
const relative = (file) => path.relative(root, path.resolve(file)).split(path.sep).join('/');
const vendor = (rel) => rel.split('/').includes('node_modules');
const owned = (rel) => !rel.startsWith('../') && !vendor(rel);
// A diagnostic in a dependency, or one without a file, gets a key of its own so that it
// can never match the baseline.
const keyOf = (d) => (d.file === '(options)' || owned(d.file) ? d.file : '(outside) ' + d.file);

// Every comment of a file, read token by token from the syntax tree so that strings and
// regular expressions that look like comments do not count. A comment on the same line
// trails the token before it; one on a new line leads the token after it.
function comments(source) {
  const found = new Map(),
    text = source.text;
  const add = (ranges) => {
    for (const { pos, end } of ranges || []) found.set(pos, text.slice(pos, end));
  };
  (function visit(/** @type {import('typescript').Node} */ node) {
    const children = node
      .getChildren(source)
      .filter(
        (child) => child.kind < ts.SyntaxKind.FirstJSDocNode || child.kind > ts.SyntaxKind.LastJSDocNode
      );
    if (!children.length) {
      add(ts.getLeadingCommentRanges(text, node.pos));
      add(ts.getTrailingCommentRanges(text, node.end));
    }
    for (const child of children) visit(child);
  })(source);
  return [...found].sort(([a], [b]) => a - b);
}

// Comments that switch the checker off, in the forms TypeScript honours, and JSDoc types
// that switch it off for one value.
function loosened(source) {
  const found = [];
  for (const [pos, text] of comments(source)) {
    const directive =
      /^\/\/\/?\s*@ts-(nocheck|ignore|expect-error)\b/.exec(text) ||
      /^\/\*[/*]*\s*@ts-(ignore|expect-error)\b/.exec(text);
    if (directive)
      found.push({ pos, code: 'ts-' + directive[1], message: 'Comment that turns off type checking' });
    if (text.startsWith('/**'))
      for (const m of text.matchAll(/\{\s*(?:any|\*|\?)\s*\}/g))
        found.push({
          pos: pos + m.index,
          code: 'jsdoc-any',
          message: 'JSDoc type that turns off type checking',
        });
  }
  return found;
}

function walk(dir, keep) {
  const entries = fs.readdirSync(path.join(root, dir), { withFileTypes: true });
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return entries.flatMap((entry) => {
    const rel = dir + '/' + entry.name;
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : walk(rel, keep);
    return keep(entry.name) ? [path.join(root, rel)] : [];
  });
}

// The renderer's global scope in load order: our scripts and the bundled libraries.
function rendererScripts() {
  const main = fs.readFileSync(path.join(root, 'src/main.cjs'), 'utf8');
  const assets = new Map(
    [...main.matchAll(/'(\/[\w.-]+\.js)': \['([^']+)', 'text\/javascript'\]/g)].map((m) => [m[1], m[2]])
  );
  const html = fs.readFileSync(path.join(root, 'src/ui/index.html'), 'utf8');
  return [...html.matchAll(/<script[^>]*src="([^"]+)"/g)].map((m) => {
    const asset = assets.get('/' + m[1]);
    if (!asset) throw Error('No asset entry for ' + m[1] + ' in src/main.cjs');
    return path.join(root, 'src', asset);
  });
}

// Globals of the bundled libraries, from the libraries' own declarations.
const vendors = {
  '@xterm/xterm': 'declare var Terminal: typeof import("@xterm/xterm").Terminal;',
  '@xterm/addon-fit': 'declare var FitAddon: typeof import("@xterm/addon-fit");',
};

// The bridge the preload exposes, method names from its loops. Arguments and replies
// are not typed yet.
function bridge() {
  const file = path.join(root, 'src/preload.cjs');
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const members = [];
  let name;
  (function visit(/** @type {import('typescript').Node} */ node) {
    if (ts.isForOfStatement(node) && ts.isArrayLiteralExpression(node.expression)) {
      const body = node.statement.getText(source);
      const signature = body.includes('ipcRenderer.invoke')
        ? '(arg?: any): Promise<any>;'
        : body.includes('ipcRenderer.send')
          ? '(arg?: any): void;'
          : body.includes('ipcRenderer.on')
            ? '(listener: (arg: any) => void): void;'
            : null;
      if (!signature) throw Error('Unrecognized bridge loop in src/preload.cjs');
      const prefix = body.includes("api['on' + ") ? 'on' : '';
      for (const item of node.expression.elements)
        if (ts.isStringLiteral(item)) members.push('  ' + prefix + item.text + signature);
    }
    const [exposed] = ts.isCallExpression(node) ? node.arguments : [];
    if (
      ts.isCallExpression(node) &&
      node.expression.getText(source) === 'contextBridge.exposeInMainWorld' &&
      ts.isStringLiteral(exposed)
    )
      name = exposed.text;
    ts.forEachChild(node, visit);
  })(source);
  if (!name || !members.length) throw Error('Could not read the bridge in src/preload.cjs');
  return [
    'interface WeaveBridge {',
    ...members,
    '}',
    'interface Window { ' + name + ': WeaveBridge; }',
    'declare var ' + name + ': WeaveBridge;',
  ];
}

// Assignments to `root.Weave…` and `window.…` in a script, read from the syntax tree.
function assignments(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found = { root: new Set(), window: new Set() };
  (function visit(/** @type {import('typescript').Node} */ node) {
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(node.left) &&
      ts.isIdentifier(node.left.expression)
    ) {
      const owner = node.left.expression.text,
        name = node.left.name.text;
      if (owner === 'root' && name.startsWith('Weave')) found.root.add(name);
      if (owner === 'window') found.window.add(name);
    }
    ts.forEachChild(node, visit);
  })(source);
  return found;
}

// What the renderer's global scope holds that TypeScript cannot follow: the core modules
// assign `root.Weave… =` at load, some scripts assign `window.…`, the preload exposes the
// bridge and the bundled libraries define their own globals.
function rendererGlobals(scripts) {
  const lines = [],
    seen = new Map(),
    windowed = new Set();
  for (const file of scripts) {
    const rel = relative(file);
    if (vendor(rel)) {
      const library = Object.keys(vendors).find((name) => rel.includes('node_modules/' + name + '/'));
      if (!library) throw Error('Declare the globals of ' + rel + ' in tools/typecheck.cjs');
      lines.push(vendors[library]);
      continue;
    }
    const text = fs.readFileSync(file, 'utf8'),
      found = assignments(file, text);
    // Only a file that also exports for Node has a type TypeScript can name.
    const type = /\bmodule\.exports\s*=/.test(text)
      ? 'typeof import(' + JSON.stringify(file.split(path.sep).join('/')) + ')'
      : 'any';
    for (const global of found.root) {
      if (seen.has(global) && seen.get(global) !== rel)
        throw Error(global + ' is defined by both ' + seen.get(global) + ' and ' + rel);
      if (seen.has(global)) continue;
      seen.set(global, rel);
      lines.push('declare var ' + global + ': ' + type + ';');
    }
    for (const name of found.window) windowed.add(name);
  }
  if (windowed.size)
    lines.push('interface Window { ' + [...windowed].map((n) => n + ': any;').join(' ') + ' }');
  return [...lines, ...bridge()].join('\n') + '\n';
}

const checked = { allowJs: true, checkJs: true, noEmit: true, skipLibCheck: true, target: 'es2024' };
// Newer built-ins that both Node 24 and Electron 45 run (checked with Node 24.24.0 and
// Electron 45.7.0). Decorators and the other proposals are left out.
const current = [
  'es2024',
  'esnext.array',
  'esnext.collection',
  'esnext.disposable',
  'esnext.error',
  'esnext.float16',
  'esnext.iterator',
  'esnext.promise',
  'esnext.sharedmemory',
];
// Pages opened in a browser we do not ship: a phone, or the operator's browser.
const page = { ...checked, lib: ['es2024', 'dom', 'dom.iterable'], types: [] };
const programs = {
  node: {
    options: {
      ...checked,
      module: 'nodenext',
      moduleResolution: 'nodenext',
      resolveJsonModule: true,
      lib: current,
      typeRoots: ['node_modules/@types'],
      types: ['node'],
    },
    // CommonJS files, and the shared modules' Node branch even where only tests load it.
    roots: () => [
      ...['src', 'tools', 'integrations'].flatMap((dir) =>
        walk(dir, (name) => name.endsWith('.cjs') && !name.endsWith('.test.cjs'))
      ),
      ...walk('src', (name) => name.endsWith('.js')).filter((file) =>
        /\bmodule\.exports\s*=/.test(fs.readFileSync(file, 'utf8'))
      ),
    ],
  },
  renderer: {
    // Module resolution only finds the bundled libraries' declarations. The scripts
    // themselves are not modules.
    options: {
      ...checked,
      module: 'esnext',
      moduleResolution: 'bundler',
      lib: [...current, 'dom', 'dom.iterable'],
      types: [],
    },
    roots: rendererScripts,
    globals: rendererGlobals,
  },
  mobile: { options: page, roots: () => [path.join(root, 'src/assistant/mobile/mobile.js')] },
  acceptance: {
    options: page,
    roots: () => [path.join(root, 'tools/acceptance-ui.js')],
    // tools/acceptance.cjs puts the package facts in front of the script.
    globals: () =>
      'declare const build: { version: string; bytes: number; sha256: string; rows: string[][] };\n',
  },
};
const browser = (name) => name !== 'node';

function compilerOptions(name) {
  const { options, errors } = ts.convertCompilerOptionsFromJson(programs[name].options, root);
  if (errors.length) throw Error(ts.flattenDiagnosticMessageText(errors[0].messageText, ' '));
  return options;
}

// The `if (typeof module === 'object')` branch of a shared module's wrapper never runs in
// a browser scope.
function nodeOnly(source) {
  const ranges = [];
  (function visit(/** @type {import('typescript').Node} */ node) {
    if (
      ts.isIfStatement(node) &&
      /^typeof module\s*===?\s*['"]object['"]$/.test(node.expression.getText(source))
    )
      ranges.push([node.getStart(source), node.thenStatement.end]);
    ts.forEachChild(node, visit);
  })(source);
  return (at) => ranges.some(([start, end]) => at >= start && at < end);
}

// One program's diagnostics, for the files it is responsible for. A browser program is
// responsible for the scripts it loads, not for Node files their wrappers require.
function diagnose(name, roots = programs[name].roots()) {
  const options = compilerOptions(name),
    host = ts.createCompilerHost(options),
    spec = programs[name];
  const scripts = roots.filter((file) => !vendor(relative(file)));
  const extra = [];
  if (spec.globals) {
    const virtual = path.join(root, '(typecheck)', name + '-globals.ts'),
      text = spec.globals(roots);
    const { getSourceFile, fileExists, readFile } = host;
    host.getSourceFile = (file, ...rest) =>
      path.resolve(file) === virtual
        ? ts.createSourceFile(file, text, ts.ScriptTarget.Latest)
        : getSourceFile(file, ...rest);
    host.fileExists = (file) => path.resolve(file) === virtual || fileExists(file);
    host.readFile = (file) => (path.resolve(file) === virtual ? text : readFile(file));
    extra.push(virtual);
  }
  const program = ts.createProgram({ rootNames: [...extra, ...scripts], options, host });
  const responsible = browser(name)
    ? new Set([...scripts, ...extra].map(relative))
    : new Set(
        program
          .getSourceFiles()
          .map((s) => relative(s.fileName))
          .filter((file) => !vendor(file))
      );
  const skip = new Map();
  const diagnostics = [];
  for (const d of ts.getPreEmitDiagnostics(program)) {
    const file = d.file ? relative(d.file.fileName) : '(options)';
    if (d.file && !vendor(file) && !responsible.has(file)) continue;
    if (d.file && browser(name)) {
      if (!skip.has(file)) skip.set(file, nodeOnly(d.file));
      if (skip.get(file)(d.start || 0)) continue;
    }
    const at = d.file && d.file.getLineAndCharacterOfPosition(d.start || 0);
    diagnostics.push({
      program: name,
      file,
      line: at ? at.line + 1 : 0,
      column: at ? at.character + 1 : 0,
      code: 'TS' + d.code,
      message: ts.flattenDiagnosticMessageText(d.messageText, ' '),
    });
  }
  // Ways to switch the checker off count like diagnostics.
  for (const source of program.getSourceFiles()) {
    const file = relative(source.fileName);
    if (!responsible.has(file)) continue;
    for (const { pos, code, message } of loosened(source)) {
      const at = source.getLineAndCharacterOfPosition(pos);
      diagnostics.push({
        program: name,
        file,
        line: at.line + 1,
        column: at.character + 1,
        code,
        message,
      });
    }
  }
  return diagnostics;
}

// Counts per program, file and code.
function check() {
  const counts = {},
    diagnostics = [];
  for (const name of Object.keys(programs)) {
    counts[name] = {};
    for (const d of diagnose(name)) {
      const byCode = (counts[name][keyOf(d)] ||= {});
      byCode[d.code] = (byCode[d.code] || 0) + 1;
      diagnostics.push(d);
    }
  }
  return { typescript: ts.version, checker, programs: counts, diagnostics };
}

function readBaseline(file = baselineFile) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function sorted(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((k) => [k, sorted(value[k])])
  );
}

function writeBaseline(result, file) {
  const body = {
    typescript: result.typescript,
    checker: result.checker,
    programs: sorted(result.programs),
  };
  fs.writeFileSync(file, JSON.stringify(body, null, 2) + '\n');
}

// Groups whose count differs from the baseline, and whether the compiler and the checker
// are the ones that recorded it.
function compare(result, baseline) {
  const changes = [];
  for (const name of new Set([
    ...Object.keys(result.programs),
    ...Object.keys(baseline.programs || {}),
  ])) {
    const now = result.programs[name] || {},
      before = (baseline.programs || {})[name] || {};
    for (const file of new Set([...Object.keys(now), ...Object.keys(before)])) {
      for (const code of new Set([
        ...Object.keys(now[file] || {}),
        ...Object.keys(before[file] || {}),
      ])) {
        const from = (before[file] || {})[code] || 0,
          to = (now[file] || {})[code] || 0;
        if (from !== to) changes.push({ program: name, file, code, from, to });
      }
    }
  }
  return {
    compiler: baseline.typescript === result.typescript && baseline.checker === result.checker,
    changes,
  };
}

// Lines that differ from the last commit, to point at the likely new diagnostic.
function changedLines(file) {
  try {
    const tracked = execFileSync('git', ['ls-files', '--', file], {
      cwd: root,
      encoding: 'utf8',
    }).trim();
    if (!tracked) return null; // A new file: every line is new.
    const diff = execFileSync('git', ['diff', '-U0', 'HEAD', '--', file], {
      cwd: root,
      encoding: 'utf8',
    });
    const lines = new Set();
    for (const [, start, count] of diff.matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm))
      for (let i = 0; i < (count === undefined ? 1 : Number(count)); i++) lines.add(Number(start) + i);
    return lines;
  } catch {
    return new Set();
  }
}

function report(result, diff, lineChanges = changedLines) {
  const lines = [];
  if (!diff.compiler)
    lines.push(
      'TypeScript or tools/typecheck.cjs changed since the baseline. Review the counts, then run' +
        ' `npm run typecheck -- --update --accept-new` and say why in the pull request.'
    );
  const added = diff.changes.filter((c) => c.to > c.from),
    fixed = diff.changes.filter((c) => c.to < c.from);
  const changes = new Map();
  for (const c of added) {
    lines.push(c.program + ' · ' + c.file + ' · ' + c.code + ' ' + c.from + ' → ' + c.to);
    if (!changes.has(c.file)) changes.set(c.file, lineChanges(c.file));
    const changed = changes.get(c.file);
    const group = result.diagnostics
      .filter((d) => d.program === c.program && keyOf(d) === c.file && d.code === c.code)
      .map((d) => ({ d, fresh: !changed || changed.has(d.line) }))
      .sort((a, b) => b.fresh - a.fresh);
    for (const { d, fresh } of group)
      lines.push((fresh ? '+ ' : '  ') + d.file + ':' + d.line + ':' + d.column + ' ' + d.message);
  }
  if (added.length) {
    lines.push('Fix the new diagnostics above (+ marks lines changed since the last commit).');
    lines.push(
      'If the code is right and TypeScript cannot see it, state the type with a JSDoc cast such as' +
        ' `/** @type {HTMLDialogElement} */ (element)`. A cast to any counts as a new diagnostic.'
    );
    lines.push(
      'Do not raise the baseline to accept them. For a moved file, run' +
        ' `npm run typecheck -- --update --accept-new` and say why in the pull request.'
    );
  }
  for (const c of fixed)
    lines.push(c.program + ' · ' + c.file + ' · ' + c.code + ' ' + c.from + ' → ' + c.to);
  if (fixed.length && !added.length)
    lines.push(
      'Fewer diagnostics than recorded. Run `npm run typecheck -- --update` and commit the baseline.'
    );
  return lines.join('\n');
}

function summary(result) {
  return Object.entries(result.programs)
    .map(([name, files]) => {
      const total = Object.values(files).reduce(
        (sum, codes) => sum + Object.values(codes).reduce((a, b) => a + b, 0),
        0
      );
      return name + ' ' + total;
    })
    .join(' · ');
}

// Higher counts that `--accept-new` may record: all of them after a TypeScript upgrade or
// a change to this checker,
// otherwise only a moved file, whose counts reappear unchanged under a name the baseline
// did not have.
function movable(result, baseline, diff) {
  const added = diff.changes.filter((c) => c.to > c.from);
  if (!diff.compiler) return added;
  const moved = new Set();
  for (const [name, now] of Object.entries(result.programs)) {
    const before = (baseline.programs || {})[name] || {};
    const gone = Object.keys(before).filter((file) => !now[file]);
    for (const file of Object.keys(now).filter((f) => !before[f])) {
      const same = gone.findIndex((old) => isDeepStrictEqual(before[old], now[file]));
      if (same < 0) continue;
      gone.splice(same, 1);
      moved.add(name + '\0' + file);
    }
  }
  return added.filter((c) => moved.has(c.program + '\0' + c.file));
}

// `--update` records lower counts. A higher count needs `--accept-new`, and only for a
// moved file or a TypeScript upgrade.
function main(
  args,
  { result = check(), file = baselineFile, log = console.log, warn = console.error } = {}
) {
  if (args.includes('--list'))
    for (const d of result.diagnostics)
      log(d.program + ' ' + d.file + ':' + d.line + ':' + d.column + ' ' + d.code + ' ' + d.message);
  const baseline = fs.existsSync(file) ? readBaseline(file) : { programs: {} };
  const diff = compare(result, baseline);
  const added = diff.changes.filter((c) => c.to > c.from);
  const allowed = args.includes('--accept-new') ? movable(result, baseline, diff) : [];
  const refused = added.filter((c) => !allowed.includes(c));
  if (args.includes('--update') && !refused.length) {
    writeBaseline(result, file);
    for (const c of added)
      log('Accepted ' + c.program + ' · ' + c.file + ' · ' + c.code + ' ' + c.from + ' → ' + c.to);
    log('Recorded type diagnostics · ' + summary(result));
    return 0;
  }
  if (diff.compiler && !diff.changes.length) {
    log('Type diagnostics match the baseline · ' + summary(result));
    return 0;
  }
  warn(report(result, diff));
  if (args.includes('--update')) {
    if (args.includes('--accept-new'))
      warn('--accept-new records only moved files and TypeScript upgrades. Fix the others first.');
    warn('The baseline was not changed.');
  }
  return 1;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { programs, diagnose, check, compare, report, readBaseline, main };
