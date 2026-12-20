// Runs in an offline document. All imported values go to text or input properties.
const el = (key) => document.getElementById(key);
const entries = [];
const statuses = ['pending', 'pass', 'hold', 'fail'];
const decisions = ['pending', 'hold', 'pilot', 'release'];
let dirty = false;
function note(message, error = false) {
  el('notice').setAttribute('role', error ? 'alert' : 'status');
  el('notice').textContent = message;
}
function update() {
  let visible = 0;
  const counts = { pending: 0, pass: 0, hold: 0, fail: 0 };
  const filter = el('filter').value;
  for (const { node, status } of entries) {
    const k = status.value;
    node.dataset.state = k;
    counts[k]++;
    node.hidden = filter !== 'all' && filter !== k && !(filter === 'open' && k !== 'pass');
    if (!node.hidden) visible++;
  }
  el('empty').hidden = visible !== 0;
  for (const k of statuses) el(k).textContent = counts[k];
  el('progress').value = counts.pass;
  el('changed').textContent = dirty ? '저장하지 않은 변경' : '기록은 이 창에서만 유지됩니다';
}
for (const [i, [title, task, expected]] of build.rows.entries()) {
  const node = el('item').content.firstElementChild.cloneNode(true);
  node.querySelector('.number').textContent = String(i + 1).padStart(2, '0');
  node.querySelector('h3').textContent = title;
  node.querySelector('.action').textContent = task;
  node.querySelector('.expect').textContent = expected;
  const status = node.querySelector('select'),
    memo = node.querySelector('textarea');
  status.setAttribute('aria-label', title + ' 판정');
  memo.setAttribute('aria-label', title + ' 근거');
  entries.push({ node, status, memo });
  el('checks').append(node);
}
el('version').textContent = build.version;
el('hash').textContent = build.sha256;
el('size').textContent = (build.bytes / 1048576).toFixed(1) + ' MiB';
el('progress').max = entries.length;
el('filter').onchange = update;
document.addEventListener('input', (e) => {
  if (!e.target.matches('textarea, select:not(#filter), #scope')) return;
  dirty = true;
  note('');
  update();
});
window.addEventListener('beforeunload', (e) => {
  if (dirty) {
    e.preventDefault();
    e.returnValue = true;
  }
});
function integrity(state, message) {
  el('integrity').dataset.state = state;
  el('integrity').textContent = message;
}
let selection = 0;
el('zip').onchange = async (e) => {
  const file = e.target.files[0],
    id = ++selection;
  e.target.value = '';
  if (!file) return integrity('empty', '파일 미선택');
  if (file.size !== build.bytes) return integrity('mismatch', '용량 불일치 · 설치 보류');
  integrity('pending', '검사 중…');
  try {
    const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
    if (id !== selection) return;
    const value = Array.from(new Uint8Array(digest), (x) => x.toString(16).padStart(2, '0')).join('');
    if (value === build.sha256) integrity('match', 'SHA-256 일치');
    else integrity('mismatch', '해시 불일치 · 설치 보류');
  } catch {
    if (id === selection) integrity('error', '검사 실패 · PowerShell로 대조하세요');
  }
};
function snapshot() {
  return {
    schema: 1,
    version: build.version,
    sha256: build.sha256,
    scope: el('scope').value,
    decision: el('decision').value,
    reason: el('reason').value,
    cases: entries.map(({ status, memo }, i) => ({
      name: build.rows[i][0],
      status: status.value,
      note: memo.value,
    })),
  };
}
el('save').onclick = () => {
  const state = snapshot();
  const link = document.createElement('a');
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' })
  );
  link.href = url;
  link.download = 'Weave-' + build.version + '-review.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  dirty = false;
  update();
  note('저장을 요청했습니다. 다운로드한 JSON은 평문이므로 안전하게 보관하세요.');
};
function valid(state) {
  const safe = (s, max) => typeof s === 'string' && s.length <= max && !s.includes('\u0000');
  return (
    state?.schema === 1 &&
    state.version === build.version &&
    state.sha256 === build.sha256 &&
    safe(state.scope, 220) &&
    decisions.includes(state.decision) &&
    safe(state.reason, 1000) &&
    Array.isArray(state.cases) &&
    state.cases.length === entries.length &&
    state.cases.every(
      (x, i) => x?.name === build.rows[i][0] && statuses.includes(x.status) && safe(x.note, 600)
    )
  );
}
el('load').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  e.target.disabled = true;
  try {
    if (file.size > 65536) throw Error();
    const s = JSON.parse(await file.text());
    if (!valid(s)) throw Error();
    if (dirty && !confirm('저장하지 않은 변경을 버리고 이 기록을 불러올까요?')) return;
    el('scope').value = s.scope;
    el('reason').value = s.reason;
    el('decision').value = s.decision;
    entries.forEach(({ status, memo }, i) => {
      status.value = s.cases[i].status;
      memo.value = s.cases[i].note;
    });
    el('filter').value = 'all';
    dirty = false;
    update();
    note('이 빌드의 기록을 열었습니다. ZIP 대조 결과는 가져오지 않습니다.');
  } catch {
    note('이 빌드와 맞는 인수 기록 JSON을 선택하세요. 현재 입력은 유지됩니다.', true);
  } finally {
    e.target.disabled = false;
  }
};
update();
