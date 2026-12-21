'use strict';
// One native confirmation covers exactly the selected recent folders. An ID
// is not a capability. No paths, account details, or trust tokens come from UI.
const fs = require('node:fs');
const path = require('node:path');
const { check, uuid } = require('./policy.cjs');
const { locate } = require('./projects.cjs');
const { limit } = require('./worklist.js');
const stale = '최근 목록이나 폴더가 바뀌었습니다. 목록을 확인한 뒤 다시 선택하세요.';
function select(input, rows) {
  const ids = input?.ids;
  check(
    Array.isArray(ids) &&
      ids.length >= 2 &&
      ids.length <= limit &&
      Object.keys(input).length === 1 &&
      new Set(ids).size === ids.length,
    '서로 다른 프로젝트를 2~' + limit + '개 선택하세요.'
  );
  return Array.from(ids, (id) => {
    const row = uuid(id) && rows.find((r) => r.id === id);
    check(row, stale);
    return row;
  });
}
function identity(cwd) {
  try {
    // Match single-project reopen for symlinks and parent junctions. Windows
    // expands DOS short names in the native result, so compare its file ID.
    const canonical = fs.realpathSync(cwd);
    const stat = fs.lstatSync(cwd, { bigint: true });
    const target = fs.statSync(fs.realpathSync.native(cwd), { bigint: true });
    check(
      !path.relative(cwd, canonical) &&
        stat.isDirectory() &&
        !stat.isSymbolicLink() &&
        stat.dev === target.dev &&
        stat.ino === target.ino
    );
    return [stat.dev, stat.ino, stat.birthtimeNs].join('/');
  } catch {
    throw Error(stale);
  }
}
function inspect(entries) {
  const picked = [];
  return entries.map(({ id, cwd }) => {
    const stamp = identity(cwd);
    check(!locate(cwd, picked) && !picked.some((p) => p.stamp === stamp), stale);
    picked.push({ ws: { cwd }, stamp });
    return { id, cwd, stamp };
  });
}
function verify(row) {
  check(identity(row.cwd) === row.stamp, stale);
}
async function authorize(input, list, ask, current) {
  const rows = select(input, await list());
  check(current(), stale);
  // List all full paths before touching the selected folders, even to stat them.
  const detail = rows.map((r, i) => i + 1 + '. ' + r.cwd).join('\n');
  check(detail.length < 3600, '경로가 길어 한 화면에서 확인할 수 없습니다. 개별적으로 여세요.');
  if (
    (await ask(
      '선택한 프로젝트 ' + rows.length + '개의 코드와 설정을 신뢰하나요?',
      detail +
        '\n\n첫 프로젝트를 작업실에 표시합니다. 각 폴더의 Git 상태와 계정 설정을 확인할 수 있습니다. 에이전트 세션이나 자동 개입을 시작하지 않습니다.',
      '함께 열기'
    )) !== true
  )
    return null;
  const after = select(input, await list());
  check(current() && after.every((r, i) => r.cwd === rows[i].cwd && r.at === rows[i].at), stale);
  return inspect(after);
}
module.exports = { authorize, verify };
