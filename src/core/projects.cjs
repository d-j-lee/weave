'use strict';
const path = require('node:path');
const { check } = require('./policy.cjs');
const { limit } = require('./worklist.js');
// Preserve the journal key chosen when opening the project. Use the native
// spelling too so a short DOS path cannot create a second owner for a folder.
function physical(dir, paths) {
  if (paths !== path) return dir;
  try {
    return require('node:fs').realpathSync.native(dir);
  } catch {
    // A proposed sibling does not exist yet. It is checked again after creation.
    return dir;
  }
}
function locate(cwd, slots, paths = path) {
  const same = slots.find((s) => paths.relative(s.ws.cwd, cwd) === '');
  if (same) return same;
  const resolved = physical(cwd, paths);
  const opened = slots.map((slot) => ({ slot, dir: physical(slot.ws.cwd, paths) }));
  const alias = opened.find(({ dir }) => paths.relative(dir, resolved) === '');
  if (alias) return alias.slot;
  const within = (root, dir) => {
    const rel = paths.relative(root, dir);
    return rel !== '..' && !rel.startsWith('..' + paths.sep) && !paths.isAbsolute(rel);
  };
  check(
    !opened.some(
      ({ slot, dir }) =>
        within(slot.ws.cwd, cwd) ||
        within(cwd, slot.ws.cwd) ||
        within(dir, resolved) ||
        within(resolved, dir)
    ),
    '열려 있는 프로젝트의 상위·하위 폴더입니다. 서로 다른 작업 폴더를 선택하세요.'
  );
  check(
    slots.length < limit,
    '프로젝트를 최대 ' + limit + '개까지 열 수 있습니다. 현재 업무 메뉴에서 한 프로젝트를 닫으세요.'
  );
  return null;
}
function inherit(slots, ws) {
  for (const { ws: other } of slots) {
    // Only projects in the same work scope share a global direction.
    if (other === ws || other.coach.scope !== ws.coach.scope) continue;
    other.coach.global = ws.coach.global;
    if (!other.coach.override) {
      other.director?.changed('전역 방향 변경');
      other.flight?.cancel('전역 방향 변경');
      other.coach.clear('전역 방향이 변경되어 AI 예약과 결과를 초기화했습니다.');
    }
    other.update();
  }
}
function suspend(slots) {
  for (const { ws } of slots) {
    ws.director?.cancel('전체 예약 해제');
    ws.flight?.cancel('전체 예약 해제');
    if (ws.auto.armed) ws.arm(false);
    else if (Number.isInteger(ws.generation)) ws.generation++;
    if (ws.coach.arm || ws.coach.busy) {
      ws.coach.clear('전체 예약 해제 · 브리핑을 중단했습니다.');
      ws.update();
    }
  }
}
module.exports = { locate, inherit, suspend };
