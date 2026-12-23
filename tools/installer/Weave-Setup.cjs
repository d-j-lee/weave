// Also used at package time. Only built-in Node APIs are available beside Weave.exe.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
// A scanner can briefly hold a just-written file on Windows. Retry only
// sharing errors, for a fraction of a second, before giving up.
function move(from, to, ready = () => {}) {
  for (const ms of [10, 20, 40, 80, 160, 0]) {
    ready();
    try {
      return fs.renameSync(from, to);
    } catch (err) {
      if (!ms || !['EPERM', 'EBUSY', 'EACCES'].includes(err.code)) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    }
  }
}
const inventory = 'Weave-Package.json';
const packagePath = 'resources/app/package.json';
const required = [
  'Weave.exe',
  'Weave-Setup.cjs',
  'Weave-Shortcut.ps1',
  'Weave-Setup.cmd',
  'START-HERE.md',
  'INSTALL.ko.md',
  'LICENSE',
  'LICENSES.chromium.html',
  'THIRD-PARTY.md',
  'resources/app/src/main.cjs',
  'resources/app/src/preload.cjs',
  'resources/app/src/ui/index.html',
  ...[
    'node-pty/LICENSE',
    '@xterm/xterm/LICENSE',
    '@xterm/addon-fit/LICENSE',
    'typescript/LICENSE.txt',
    'typescript/ThirdPartyNoticeText.txt',
  ].map((f) => 'resources/app/node_modules/' + f),
];
const fail = (ok, message) => {
  if (!ok) throw new Error(message);
};
const sum = (data) => crypto.createHash('sha256').update(data).digest('hex');
const samePath = (x, y) => path.resolve(x).toLowerCase() === path.resolve(y).toLowerCase();
const stat = (file) => fs.lstatSync(file, { throwIfNoEntry: false });

function parse(version) {
  const m =
    typeof version === 'string' &&
    version.length < 80 &&
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/.exec(version);
  fail(m && !m[4]?.split('.').some((x) => /^0\d+$/.test(x)), '지원하지 않는 버전 형식입니다.');
  return m.slice(1, 4).concat(m[4]?.split('.') || []);
}
function compare(a, b) {
  const x = parse(a),
    y = parse(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if (x[i] === y[i]) continue;
    if (!x[i] || !y[i]) return (!x[i] ? 1 : -1) * (i === 3 ? 1 : -1);
    const nx = /^\d+$/.test(x[i]),
      ny = /^\d+$/.test(y[i]);
    if (nx !== ny) return nx ? -1 : 1;
    return (nx ? BigInt(x[i]) > BigInt(y[i]) : x[i] > y[i]) ? 1 : -1;
  }
  return 0;
}

function folder(dir) {
  const item = stat(dir);
  fail(
    item?.isDirectory() && !item.isSymbolicLink() && samePath(dir, fs.realpathSync.native(dir)),
    '연결된 경로나 다른 폴더입니다. ' + dir
  );
}
function fileStat(file, max = 536870912) {
  const item = stat(file);
  fail(
    item?.isFile() && item.nlink === 1 && item.size <= max,
    '파일이 없거나 잘못 연결됐습니다. ' + file
  );
  return item;
}
function digest(file) {
  const hash = crypto.createHash('sha256');
  const buf = Buffer.allocUnsafe(256 * 1024);
  const fd = fs.openSync(file, 'r');
  try {
    let bytes;
    while ((bytes = fs.readSync(fd, buf, 0, buf.length, null))) hash.update(buf.subarray(0, bytes));
    return hash.digest('hex');
  } finally {
    fs.closeSync(fd);
  }
}
// Generate relative names from the actual tree. Never trust an inventory path
// to select arbitrary files for copying or deletion.
function scan(root) {
  const files = [],
    seen = new Set();
  let size = 0;
  function visit(rel = '') {
    const dir = path.join(root, rel);
    folder(dir);
    const entries = fs.readdirSync(dir).sort();
    fail(entries.length > 0 && entries.length < 4096, '예상하지 못한 패키지 폴더입니다. ' + dir);
    for (const base of entries) {
      const name = rel ? rel + '/' + base : base;
      if (name === inventory) continue;
      fail(
        /^[a-zA-Z0-9@_+-][a-zA-Z0-9@_.+-]*$/.test(base) &&
          !base.endsWith('.') &&
          !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(base) &&
          name.length <= 220 &&
          !seen.has(name.toLowerCase()) &&
          seen.size < 4096,
        '잘못된 패키지 경로입니다. ' + name
      );
      seen.add(name.toLowerCase());
      const file = path.join(dir, base);
      if (stat(file)?.isDirectory()) visit(name);
      else {
        const bytes = fileStat(file).size;
        size += bytes;
        fail(size <= 1024 ** 3, '패키지 크기를 확인하세요.');
        files.push({ name, bytes, sha256: digest(file) });
      }
    }
  }
  visit();
  for (const key of [...required, packagePath])
    fail(
      files.some((x) => x.name === key && x.bytes),
      '필수 파일이 없습니다. ' + key
    );
  const info = path.join(root, packagePath);
  fileStat(info, 65536);
  const { name, version, main } = JSON.parse(fs.readFileSync(info, 'utf8'));
  // 1.0.0-rc.5 opens through src/app.cjs. Earlier builds must stay verifiable for a rollback.
  fail(name === 'weave-cc-win' && ['src/app.cjs', 'src/main.cjs'].includes(main), 'Weave Windows 패키지를 선택하세요.');
  parse(version);
  return { schema: 1, name, version, files };
}
function build(root) {
  const bytes = JSON.stringify(scan(root)) + '\n';
  fs.writeFileSync(path.join(root, inventory), bytes, { flag: 'wx', flush: true });
  return sum(bytes);
}
function verify(root, expected) {
  folder(root);
  const manifest = path.join(root, inventory);
  fileStat(manifest, 2 * 1024 * 1024);
  const data = fs.readFileSync(manifest),
    id = sum(data);
  fail(!expected || expected === id, '설치 기록과 파일 목록의 SHA-256이 다릅니다.');
  const result = scan(root);
  fail(
    data.equals(Buffer.from(JSON.stringify(result) + '\n')),
    '파일이 변경되거나 누락되었습니다. 신뢰한 배포본을 새 폴더에 다시 풀어 주세요.'
  );
  return { ...result, id, root };
}

// Windows 11 clients default to the Restricted execution policy, and Explorer marks
// files from a downloaded ZIP. Bypass applies to this one process only and never
// overrides a Group Policy setting.
function shortcutArgs(script, mode, link, ...args) {
  return [
    '-NoLogo',
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    script,
    mode,
    link,
    ...args,
  ];
}
// The same rule as oversight.js nodeRelease: Node.js 24 or any later release.
// Setup can load only built-in modules, so it keeps its own copy; a test holds them equal.
function runtimeIssue({ platform, arch, node }) {
  if (platform !== 'win32' || arch !== 'x64')
    return 'Windows x64가 필요합니다. 현재 ' + platform + ' ' + arch + '입니다.';
  const m = typeof node === 'string' && /^(\d{1,4})\.\d{1,6}\.\d{1,6}$/.exec(node);
  if (m && Number(m[1]) >= 24) return null;
  return (
    'Node.js 24 이상이 필요합니다. 현재 Node.js ' +
    node +
    '입니다. nodejs.org의 최신 LTS를 설치한 뒤 다시 시도하세요.'
  );
}
function windows() {
  const issue = runtimeIssue({
    platform: process.platform,
    arch: process.arch,
    node: process.versions.node,
  });
  fail(!issue, issue);
  const local = process.env.LOCALAPPDATA,
    roaming = process.env.APPDATA;
  const sys = path.join(process.env.SystemRoot, 'System32');
  const powershell = path.join(process.env.ProgramFiles, 'PowerShell', '7', 'pwsh.exe');
  const shell = fs.existsSync(powershell)
    ? powershell
    : path.join(sys, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  // A cold PowerShell start plus the Add-Type compile took over 30 s once on a CI runner
  // with real-time scanning off. A slower or scanned PC must not fail a sound install.
  const options = { windowsHide: true, timeout: 120000, maxBuffer: 1024 * 1024, encoding: 'utf8' };
  const adapter = (mode, link, ...args) =>
    execFileSync(
      shell,
      shortcutArgs(path.join(__dirname, 'Weave-Shortcut.ps1'), mode, link, ...args),
      options
    ).trim();
  return {
    local,
    roaming,
    read: (link) => JSON.parse(Buffer.from(adapter('read', link), 'base64').toString('utf8')),
    create: (link, target, description) => adapter('create', link, target, description),
    idle() {
      const result = execFileSync(
        path.join(sys, 'tasklist.exe'),
        ['/FI', 'IMAGENAME eq Weave.exe', '/FO', 'CSV', '/NH'],
        options
      );
      fail(result && !/Weave\.exe/i.test(result), '실행 중인 Weave 창을 모두 닫고 다시 시도하세요.');
    },
  };
}
function locations({ local, roaming }) {
  for (const dir of [local, roaming]) {
    fail(
      path.isAbsolute(dir) && (process.platform !== 'win32' || /^[a-z]:\\/i.test(dir)),
      '로컬 사용자 폴더를 확인하세요.'
    );
    folder(dir);
  }
  return {
    root: path.join(local, 'Programs', 'Weave'),
    link: path.join(roaming, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Weave.lnk'),
  };
}
function parents(dir, base) {
  if (samePath(dir, base)) return;
  parents(path.dirname(dir), base);
  if (!stat(dir)) fs.mkdirSync(dir);
  folder(dir);
}
const validId = (id) => /^[0-9a-f]{64}$/.test(id);
function shortcut(host, root, link) {
  if (!stat(link)) return null;
  fileStat(link, 65536);
  const { target, cwd, args, description } = host.read(link);
  const match = /^Weave ([a-zA-Z0-9.-]+) \(([0-9a-f]{64}|none)\)$/.exec(description);
  const current = path.basename(path.dirname(target));
  fail(
    match &&
      validId(current) &&
      current !== match[2] &&
      samePath(target, path.join(root, current, 'Weave.exe')) &&
      samePath(cwd, path.dirname(target)) &&
      args === '',
    '기존 Weave 바로 가기가 다른 설치를 가리킵니다. 기존 파일을 유지합니다.'
  );
  parse(match[1]);
  return {
    current,
    previous: match[2] === 'none' ? null : match[2],
    version: match[1],
    checksum: digest(link),
  };
}
function stage(root, source) {
  const dest = path.join(root, source.id);
  if (stat(dest)) return verify(dest, source.id);
  const tmp = path.join(root, '.stage-' + crypto.randomUUID());
  fs.mkdirSync(tmp);
  try {
    for (const { name } of [...source.files, { name: inventory }]) {
      const file = path.join(tmp, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.copyFileSync(path.join(source.root, name), file, fs.constants.COPYFILE_EXCL);
    }
    const staged = verify(tmp, source.id);
    const created = fs.lstatSync(tmp, { bigint: true });
    move(tmp, dest);
    return { ...staged, root: dest, created };
  } finally {
    if (stat(tmp)) fs.rmSync(tmp, { recursive: true, force: true });
  }
}
function clean(root, id, beforeRemove) {
  const old = verify(path.join(root, id), id);
  beforeRemove?.();
  // No recursive delete of an existing installation or user directory.
  const dirs = new Set();
  for (const { name } of [...old.files, { name: inventory }]) {
    const file = path.join(old.root, name);
    for (let dir = path.dirname(file); dir !== old.root; dir = path.dirname(dir)) dirs.add(dir);
    fs.unlinkSync(file);
  }
  for (const dir of [...dirs].sort((a, b) => b.length - a.length)) fs.rmdirSync(dir);
  fs.rmdirSync(old.root);
}
function change(host, sourceDir, action, selection) {
  fail(
    ['verify', 'install', 'rollback', 'uninstall'].includes(action),
    'verify | install | rollback | uninstall'
  );
  const source = verify(sourceDir);
  const { root, link } = locations(host);
  const programs = path.dirname(link);
  if (stat(programs)) folder(programs);
  if (stat(root)) folder(root);
  const prior = shortcut(host, root, link);
  if (selection) {
    fail(
      selection.source === source.id && selection.installed === prior?.checksum,
      '메뉴를 연 뒤 설치 상태가 달라졌습니다. 다시 확인하세요.'
    );
  }
  // Losing a shortcut must not silently turn an older package into a fresh
  // install over an existing app. Reuse only this exact staged build.
  if (!prior && stat(root)) {
    for (const name of fs.readdirSync(root)) {
      fail(
        !validId(name) || name === source.id,
        '기존 프로그램을 보존했습니다. 원래 시작 메뉴 바로 가기와 배포본을 확인하세요.'
      );
    }
  }
  const get = (id) => id && verify(path.join(root, id), id);
  const report = (active, previous, warning = '') => ({
    version: source.version,
    active: active?.version || null,
    previous: previous?.version || null,
    count: source.files.length,
    exe: active ? path.join(active.root, 'Weave.exe') : null,
    warning,
  });
  if (action !== 'verify') {
    fail(
      !sourceDir.toLowerCase().startsWith(root.toLowerCase() + path.sep),
      '압축을 푼 별도 폴더에서 실행하세요.'
    );
    host.idle();
  }
  let current;
  try {
    current = get(prior?.current);
    if (current) fail(current.version === prior.version, '기존 바로 가기의 버전이 다릅니다.');
  } catch (e) {
    if (action !== 'rollback' || !prior?.previous) throw e;
    // A corrupt active build must not prevent return to a verified earlier build.
    current = null;
  }
  const previous = get(prior?.previous);
  if (action === 'verify') return report(current, previous);
  if (action === 'uninstall') {
    fail(current, '관리 중인 설치를 찾을 수 없습니다.');
    host.idle();
    fail(digest(link) === prior.checksum, '바로 가기가 변경됐습니다.');
    fs.unlinkSync(link);
    for (const old of [current, previous]) if (old) clean(root, old.id);
    if (!fs.readdirSync(root).length) fs.rmdirSync(root);
    return report(null, null);
  }
  let next;
  if (action === 'rollback') {
    fail(previous, '되돌릴 직전 설치가 없습니다.');
    next = previous;
  } else {
    if (current) {
      if (source.id === current.id) return report(current, previous);
      fail(
        compare(source.version, current.version) > 0,
        '같은 버전의 다른 배포본이나 이전 버전으로 덮어쓸 수 없습니다. 되돌리기를 사용하세요.'
      );
    }
    parents(root, host.local);
    parents(programs, host.roaming);
    next = stage(root, source);
  }
  const temp = path.join(programs, '.Weave-' + crypto.randomUUID() + '.lnk');
  try {
    host.create(
      temp,
      path.join(next.root, 'Weave.exe'),
      'Weave ' + next.version + ' (' + (current?.id || 'none') + ')'
    );
    const candidate = shortcut(host, root, temp);
    fail(
      candidate?.current === next.id &&
        candidate.previous === (current?.id || null) &&
        candidate.version === next.version,
      '새 바로 가기를 확인하지 못했습니다.'
    );
    // Shortcut generation calls out to Windows. Re-check the staged build
    // before the existing entry can move to a different target.
    verify(next.root, next.id);
    host.idle();
    move(temp, link, () =>
      fail(
        prior ? stat(link)?.isFile() && digest(link) === prior.checksum : !stat(link),
        '설치 도중 바로 가기가 변경됐습니다.'
      )
    );
  } catch (error) {
    // Only a directory promoted by this attempt can be abandoned here. A
    // replaced shortcut or directory means another owner may have claimed it.
    if (next.created && next.id !== prior?.current && next.id !== prior?.previous) {
      try {
        clean(root, next.id, () => {
          host.idle();
          const live = fs.lstatSync(next.root, { bigint: true });
          fail(
            live.dev === next.created.dev && live.ino === next.created.ino,
            '설치 위치가 바뀌었습니다.'
          );
          if (prior) fileStat(link, 65536);
          fail(prior ? digest(link) === prior.checksum : !stat(link), '시작 메뉴가 변경됐습니다.');
        });
      } catch {
        error.message += ' 설치 파일 일부를 보존했습니다. ' + next.root;
      }
    }
    throw error;
  } finally {
    if (stat(temp)) fs.unlinkSync(temp);
  }
  let warning = prior && !current ? '손상된 기존 설치는 원래 위치에 보존했습니다.' : '';
  if (previous && previous.id !== next.id) {
    try {
      clean(root, previous.id);
    } catch {
      warning = '이전 패키지 정리가 보류됐습니다. ' + previous.root;
    }
  }
  return report(next, current, warning);
}
async function locked(host, run) {
  // A local named pipe releases its lock even if the installer is interrupted.
  const token = sum(locations(host).root.toLowerCase()).slice(0, 32);
  const server = require('node:net').createServer((socket) => socket.destroy());
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({ path: '\\\\.\\pipe\\Weave-Setup-' + token, exclusive: true }, resolve);
  });
  try {
    return await run();
  } finally {
    server.close();
  }
}
async function main() {
  const args = process.argv.slice(2);
  fail(args.length <= 1, '한 번에 작업 하나를 지정하세요.');
  const host = windows();
  let action = args[0],
    selection;
  if (!action) {
    const rl = require('node:readline/promises').createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    try {
      const image = verify(__dirname);
      const { root, link } = locations(host);
      if (stat(path.dirname(link))) folder(path.dirname(link));
      const current = shortcut(host, root, link);
      selection = { source: image.id, installed: current?.checksum };
      console.log('Weave  ·  현재 Windows 사용자 전용\n설치 경로  ' + root);
      console.log('배포본  ' + image.version + '  ·  현재 설치  ' + (current?.version || '없음'));
      console.log(
        '1  패키지와 설치 상태 검사\n2  설치 또는 업데이트\n3  직전 버전으로 되돌리기\n4  프로그램만 제거하고 작업 기록 보존'
      );
      action = { __proto__: null, 1: 'verify', 2: 'install', 3: 'rollback', 4: 'uninstall' }[
        (await rl.question('번호 선택  ·  Enter로 취소  ')).trim()
      ];
      if (!action) return;
      if (action === 'rollback' && current?.previous) {
        const older = verify(path.join(root, current.previous), current.previous);
        if (
          (await rl.question(older.version + ' 버전으로 전환할까요? (y/N) ')).trim().toLowerCase() !==
          'y'
        )
          return;
      }
      if (
        action === 'uninstall' &&
        (await rl.question('시작 메뉴와 설치한 프로그램을 제거할까요? (y/N) ')).trim().toLowerCase() !==
          'y'
      )
        return;
    } finally {
      rl.close();
    }
  }
  const result = await locked(host, () => change(host, __dirname, action, selection));
  console.log('배포본 ' + result.version + '  ·  ' + result.count + '개 파일 SHA-256 대조');
  console.log(
    '현재 설치  ' + (result.active || '없음') + '  ·  직전 설치  ' + (result.previous || '없음')
  );
  if (result.exe) console.log('시작 메뉴에서 Weave를 여세요.\n' + result.exe);
  if (result.warning) console.warn(result.warning);
}
module.exports = {
  build,
  verify,
  compare,
  locations,
  change,
  windows,
  locked,
  required,
  runtimeIssue,
  shortcutArgs,
};
if (require.main === module)
  main().catch((error) => {
    console.error('진행을 중단했습니다. ' + error.message);
    process.exitCode = 1;
  });
