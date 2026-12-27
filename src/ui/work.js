'use strict';
// A small projection for the switcher. Project contents stay in the owning renderer.
const workUI = (() => {
  const W = WeaveWork;
  const decisions = WeaveReturn.register();
  let snapshot = { items: [] },
    pending = new WeakMap(),
    demos,
    activeDemo,
    lastHash = '';
  const close = () => $('dialog').close();
  const changedIssue = () => tell('확인할 일이 바뀌었습니다. 최신 목록에서 다시 선택하세요.');
  // Keep the identity of deferred evidence in this renderer only. A later
  // failure or review can have the same signal, label and destination.
  function evidenceKey(target, signal) {
    if (signal === 'tool' || target === 'review') {
      const e = signal === 'tool' ? W.turnFailure(state) : W.unreadReview(state);
      return e ? JSON.stringify([state.session, e.seq, e.kind, e.time]) : null;
    }
    if (signal && target === 'board')
      return latestRun ? JSON.stringify([latestRun.id, latestRun.round]) : null;
  }
  const go = (target, signal, glance = false) => {
    if (target === 'director') {
      const hint = WeaveMission.summary(state);
      return directorUI.open(['forecast', 'recovery'].includes(hint?.target) ? hint.target : undefined);
    }
    if (target === 'flight') return flightUI.open();
    if (target === 'criteria') {
      monitor.open();
      return criteriaUI.list();
    }
    if (target === 'tasks') return tasks(undefined, glance);
    if (target === 'monitor') {
      if (signal === 'tool') {
        const event = W.turnFailure(state);
        if (!event) return changedIssue();
        $('lensBrief').scrollTop = 0;
        return revealEvent(event.seq);
      }
      monitor.open();
      requestAnimationFrame(() => {
        $('lensBrief').scrollTop = 0;
        const panel = document.querySelector('.lens-insight');
        if (panel.getBoundingClientRect().top >= window.innerHeight || window.innerWidth <= 760)
          panel.scrollIntoView({ block: 'start' });
      });
      return;
    }
    if (target === 'board') {
      if (!signal) return boardMode(true, glance);
      const row = destination(W.entry('local', state, latestRun), signal);
      if (row?.target !== 'board') return changedIssue();
      return openLatestReview(glance);
    }
    if (target === 'review') {
      const event = W.unreadReview(state);
      if (!event || (signal === 'reviewFailed' && event.kind !== 'ReviewFailed')) return changedIssue();
      const status = event.kind === 'ReviewFailed' ? 'failed' : 'done';
      const h = state.helpers.find((h) => h.completedSeq === event.seq && h.status === status);
      if (!h) {
        boardMode(false);
        tell('검토 결과가 남아 있지 않아 해당 기록을 엽니다.');
        return revealEvent(event.seq);
      }
      selected = h.id;
      target = 'worker';
    }
    boardMode(false);
    switchTab(target, undefined, glance);
    // A timed permission lives in the foreground project only. Focus its
    // review control after terminal layout without clicking or acknowledging it.
    if (!glance && target === 'term' && state.pendingPermission && state.pendingPermissionId) {
      const ticket = state.pendingPermissionId,
        source = api;
      afterDockLayout(() => {
        const review = $('reviewPermission');
        if (
          api === source &&
          state?.pendingPermissionId === ticket &&
          (!state.pendingPermissionUntil || state.pendingPermissionUntil > Date.now()) &&
          !$('dialog').open &&
          !review.hidden &&
          !review.disabled &&
          tab === 'term' &&
          !workspace.hidden
        )
          review.focus();
      });
    }
  };
  const current = () => snapshot.items.find((x) => x.id === snapshot.self);
  // A detached window can bring this project forward while a modal owns an
  // unsaved draft. Keep one destination here, never the draft in a peer view.
  let deferred;
  function cancelJump() {
    if (!deferred) return;
    clearTimeout(deferred.timer);
    deferred = null;
    show($('pendingJump'), false);
    putText($('pendingJump').firstElementChild, '');
  }
  $('cancelJump').onmousedown = (event) => event.preventDefault();
  on('cancelJump', () => {
    const resume = document.activeElement === $('cancelJump') && deferred?.focus;
    cancelJump();
    if (resume?.isConnected && $('dialog').contains(resume)) resume.focus({ preventScroll: true });
  });
  function destination(item, signal) {
    return signal ? W.queue([item]).find((row) => row.id === signal) : item;
  }
  function matches(jump, item) {
    const row = destination(item, jump.signal);
    return (
      presented &&
      snapshot.self === jump.project &&
      api === jump.owner &&
      WeaveReturn.scope(state) === jump.scope &&
      jump.evidence !== null &&
      jump.evidence === evidenceKey(jump.target, jump.signal) &&
      jump.ticket === state.pendingPermissionId &&
      (!jump.ticket || (jump.until === state.pendingPermissionUntil && jump.until > Date.now())) &&
      row?.target === jump.target &&
      (row.title || row.label) === jump.label
    );
  }
  function deferJump(target, signal) {
    const row = destination(current(), signal);
    if (row?.target !== target) return;
    const jump = {
      target,
      signal,
      evidence: evidenceKey(target, signal),
      label: row.title || row.label,
      focus: document.activeElement,
      project: snapshot.self,
      owner: api,
      scope: WeaveReturn.scope(state),
      ticket: state.pendingPermissionId,
      until: state.pendingPermissionUntil,
    };
    if (!matches(jump, current())) return;
    deferred = jump;
    if (jump.ticket) jump.timer = setTimeout(cancelJump, jump.until - Date.now());
    const deadline = jump.ticket ? ' · ' + time(jump.until) + ' 만료' : '';
    putText($('pendingJump').firstElementChild, '닫은 뒤 이동 · ' + jump.label + deadline);
    show($('pendingJump'));
  }
  // Keep a separate cursor for every project, including each in-memory demo.
  // Opening a briefing or following a link never acknowledges its records.
  function returnStatus() {
    const strip = $('returnStrip');
    const cursor = pending.get(api);
    const receipt = decisions.changes(api, state);
    const showLog = cursor && state.seq > Math.max(state.read, cursor.since);
    if (!showLog && !(cursor?.through > state.seq)) {
      // A decision may be first. Keep the journal boundary until the user
      // reads it, even if the first event arrives while the sheet is open.
      if (receipt) pending.set(api, { since: state.seq, switched: false });
      else pending.delete(api);
    }
    if (!showLog && !receipt) {
      strip.title = '';
      putText(strip.querySelector('span'), '');
      putText($('returnInfo'), '');
      show($('returnInfo'), false);
      show(strip, false);
      return;
    }
    if (showLog) cursor.since = Math.max(cursor.since, state.read);
    const d = showLog ? W.changes(state, cursor.since) : {};
    const label = [receipt && '판단 ' + receipt.count + '건', d.count && '새 기록 ' + d.count + '건']
      .filter(Boolean)
      .join(' · ');
    putText($('returnInfo'), '복귀 요약 · ' + label);
    const summary = [
      receipt?.latest?.choice,
      label,
      d.failures && '실패 ' + d.failures,
      d.edits && '편집 ' + d.edits,
      d.reviews && '검토 ' + d.reviews,
      d.turns && '턴 종료 ' + d.turns,
      (d.partial || receipt?.partial) && '일부 집계',
    ]
      .filter(Boolean)
      .join('  ·  ');
    putText(strip.querySelector('span'), summary);
    strip.title = summary;
    strip.classList.toggle('hasFailures', !!d.failures || !!(receipt && state.director.needsReview));
    show(strip);
    show($('returnInfo'));
    return summary;
  }
  function restoreReader() {
    if (state && presented && !$('dialog').open && !workspace.hidden && !main.hidden && tab === 'web')
      safe(() => api.reveal?.(bounds()))();
  }
  function arrival({ since, through, target, signal, presence, directorRevision, directorStream, glance }) {
    if (!state) return;
    // A touch request is for now only. Never defer it behind a form, refocus
    // an input or start the ordinary return-time Git and proposal checks.
    if (glance !== undefined) {
      dockVisit++;
      if (!presented || document.querySelector('dialog[open]')) return;
      if (document.hasFocus() || Date.now() >= glance ||
        (signal && destination(W.entry('local', state, latestRun), signal)?.target !== target))
        return restoreReader();
      // On returning, Enter must not submit a retained draft. Release focus
      // before opening any sheet so closing it cannot restore an input.
      document.activeElement?.blur();
      go(target, signal, true);
      requestFit();
      return;
    }
    if (directorStream !== state.director?.stream) directorRevision = null;
    if (presence === 'away') {
      decisions.leave(api, state, directorRevision);
      return;
    }
    if (Number.isSafeInteger(since)) decisions.back(api, state, directorRevision);
    if (Number.isSafeInteger(since) && (through ?? state.seq) > Math.max(since, state.read)) {
      const earlier = pending.get(api);
      pending.set(api, {
        since: Math.min(earlier?.since ?? since, since),
        through,
        window: earlier?.window ?? !!presence,
        switched: earlier?.switched ?? true,
      });
    }
    returnStatus();
    if (presence) return;
    cancelJump();
    if (target && $('dialog').open) deferJump(target, signal);
    else if (target) go(target, signal);
    else restoreReader();
    if (!example && latestRun?.status === 'ready') safe(() => api.recheck(latestRun.id))();
    safe(refreshGit)();
    requestFit();
  }
  function mock() {
    if (!demos) {
      // One page models one desktop. Refresh the visible project when a hidden
      // project spends from the same subscription, without copying its journal.
      const meters = new Map();
      let queued = false;
      const pool = {
        meters,
        changed() {
          if (queued) return;
          queued = true;
          queueMicrotask(() => {
            queued = false;
            const visible = activeDemo;
            if (api !== visible || !visible?.cb) return;
            const fresh = visible.inspect();
            const usage = (s) => JSON.stringify([s?.flight?.view?.rows, s?.otherQuota?.rows]);
            if (usage(state) !== usage(fresh)) visible.cb(fresh);
          });
        },
      };
      const project = (index, fork) => window.makeExample(index, fork, pool);
      demos = [window.attachScenario(project(0)), project(1), project(2)];
      activeDemo = demos[0];
      let trial;
      function connect(a, i) {
        a.isCurrent = () => activeDemo === a;
        a.tryDirector = async () => {
          if (a !== activeDemo) return false;
          // Never replace an existing demo project, unsent input or approval.
          if (!trial) {
            if (demos.length >= W.limit)
              throw Error('프로젝트가 5개 열려 있습니다. 기존 Claude 프로젝트에서 방향을 설정하세요.');
            const index = demos.length;
            const child = project(index, { label: 'guide-links', provider: 'claude' });
            child.trial = true;
            connect(child, index);
            const goal = '사용 안내의 링크를 확인한다.';
            await child.seedDirector(
              goal,
              goal +
                '\n내부 링크와 대상 파일을 한 단계씩 확인해 줘. 외부 주소는 직접 열지 말고 목록으로 남겨 줘.'
            );
            demos.push(child);
            trial = child;
          }
          if (a !== trial) await a.switchWork({ id: trial.id });
          return true;
        };
        a.id = 'demo-' + i;
        a.forkWork = async ({ label, provider }) => {
          if (a !== activeDemo || demos.length >= W.limit) throw Error('열린 세션을 확인하세요.');
          const index = demos.length;
          const child = project(index, { label, provider, routing: a.inspect().routing });
          connect(child, index);
          demos.push(child);
          await a.switchWork({ id: child.id });
          return true;
        };
        a.pauseAll = async () => {
          for (const o of demos) {
            const s = o.inspect();
            if (s.director) await o.director({ op: 'stop' });
            if (s.armed) o.arm(false);
            if (s.coach.remaining || s.coach.status === 'working') await o.cancelCoach();
          }
          return true;
        };
        // As in the app, a global direction reaches only projects of the same scope.
        a.share = (policy) =>
          demos.forEach((o) => {
            if (o !== a && o.inspect().routing?.scope === a.inspect().routing?.scope) o.inherit(policy);
          });
        a.worklist = async () => ({
          self: a.id,
          items: demos.map((o) => W.entry(o.id, o.inspect(), o.run, o.away)),
        });
        const prepare = a.prepare,
          flow = a.onflow;
        a.prepare = async () => {
          a.run = await prepare();
          await fetchList();
          return a.run;
        };
        a.onflow = (f) =>
          flow((r) => {
            a.run = r;
            if (a === activeDemo) f(r);
            safe(fetchList)();
          });
        a.onstate = (f) =>
          (a.cb = (s) => {
            if (a === activeDemo) f(s);
            safe(fetchList)();
          });
        const listen = a.ondata;
        a.ondata = (f) =>
          listen((s) => {
            if (a === activeDemo) f(s);
          });
        a.switchWork = async ({ id, attention, signal }) => {
          const dest = demos.find((d) => d.id === id);
          if (!dest) return;
          dest.expire();
          let target = attention ? W.attention(dest.inspect(), dest.run).target : null;
          if (signal !== undefined) {
            const item = W.entry(dest.id, dest.inspect(), dest.run, dest.away);
            const row = W.queue([item]).find((r) => r.id === signal);
            if (!row) throw Error('확인할 일이 바뀌었습니다. 최신 목록에서 다시 선택하세요.');
            target = row.target;
          }
          if (dest !== activeDemo) {
            a.away = pending.get(a)?.since ?? state.seq;
            decisions.leave(a, state, state.director?.revision);
            const input = $('demoInput');
            a.unsent = input.value;
            a.unsentSelection = [input.selectionStart, input.selectionEnd, input.selectionDirection];
            input.value = dest.unsent || '';
            if (dest.unsent && dest.unsentSelection) input.setSelectionRange(...dest.unsentSelection);
            $('worker').replaceChildren();
            $('timeline').replaceChildren();
            $('brief').replaceChildren();
            $('patch').replaceChildren();
            $('files').replaceChildren();
            selected = '';
            activeDemo = dest;
            await boot(true);
          }
          const since = dest.away;
          dest.away = undefined;
          await fetchList();
          if (api === dest)
            arrival({
              since,
              target,
              signal,
              directorRevision: state.director?.revision,
              directorStream: state.director?.stream,
            });
        };
      }
      demos.forEach(connect);
    }
    return activeDemo;
  }
  function bind() {
    const owner = api;
    api.onroster?.((list) => {
      if (owner === api) render(list);
    });
    api.onarrival?.((data) => {
      if (owner === api) arrival(data);
    });
  }
  async function fetchList() {
    const source = api;
    const list = await source.worklist();
    if (api === source) render(list);
  }
  function jump({ id, signals }, attention = false) {
    // Resolve the displayed reason, not whichever issue happens to rank first
    // when the request reaches the host. Plain switches keep the previous view.
    const signal = attention && signals?.[0];
    return api.switchWork(signal ? { id, signal } : { id, attention });
  }
  function displayName(p) {
    return W.projectTitle(p, snapshot.items);
  }
  function headerLabel() {
    return current() ? displayName(current()) : state?.name;
  }
  function badge(p, i) {
    const b = node(
      'span',
      'workMonogram',
      p.name
        .split(/[\s_.-]+/)
        .map((t) => t.charAt(0))
        .join('')
        .slice(0, 2)
        .toUpperCase() || '•'
    );
    b.dataset.color = String(i % 5);
    return b;
  }
  function status(p) {
    const t = node(
      'span',
      'workStatus',
      (p.id === snapshot.detached ? '별도 창 · ' : '') +
        (p.scope === 'work' ? '회사 · ' : p.scope === 'personal' ? '개인 · ' : '') +
        (p.provider === 'codex' ? 'Codex · ' : '') +
        p.label
    );
    t.dataset.rank = p.rank;
    t.prepend(node('b'));
    return t;
  }
  const queue = () => [...(state?.tasks || [])].sort((a, b) => Number(a.waiting) - Number(b.waiting));
  function render(list) {
    // A direct IPC read may finish after a newer push, including a dock.
    if (snapshot.self === list.self && list.order < snapshot.order) return;
    snapshot = list;
    setPresented(list.presented !== false);
    if (deferred && (!state || !matches(deferred, current()))) cancelJump();
    if (!state || !list.items.length || !presented) return;
    sessionUI.sync(list, displayName);
    const hash = JSON.stringify(list, (key, value) =>
      key === 'pulse' || key === 'order' ? undefined : value
    );
    if (lastHash === hash) return;
    lastHash = hash;
    $('projectName').textContent = headerLabel();
    show($('workMenu'));
    const reserved = list.items.reduce((sum, p) => sum + p.reserved, 0);
    $('workQuota').textContent = reserved ? '예약 ' + reserved + '회' : '브리핑 중';
    show($('workQuota'), reserved > 0 || list.items.some((p) => p.briefing));
    deskUI.roster(list, displayName);
    $('workTotal').textContent = list.items.length;
    show($('openMore'), !example);
    if ($('dialog').open) {
      document.querySelector('.jumpSummary')?.refresh();
      document.querySelector('.jumpList')?.refresh();
    }
    const focus = document.activeElement?.dataset?.project;
    $('workList').replaceChildren(
      ...list.items.map((p, i) => {
        const here = p.id === list.self;
        const b = button('', () => jump(p, here), 'workRow' + (here ? ' selected' : ''));
        b.dataset.project = p.id;
        b.title =
          displayName(p) +
          ' · ' +
          (here ? '확인할 위치로' : '이전 화면으로') +
          ' · ' +
          (routingUI.label(p.scope, p.actor, p.provider) || 'Claude') +
          ' · ' +
          p.detail;
        if (here) b.setAttribute('aria-current', 'true');
        const label = node('span', 'workName');
        label.append(node('strong', '', displayName(p)), status(p));
        b.append(badge(p, i), label);
        if (p.delta) b.append(node('span', 'workDelta mono', '+' + p.delta));
        else if (here) b.append(icon('chevron'));
        return b;
      })
    );
    if (focus)
      all('#workList button')
        .find((b) => b.dataset.project === focus)
        ?.focus({ preventScroll: true });
  }
  // Permission and assignment changes need not advance the journal or director.
  function syncRecap() {
    if ($('dialog').open) document.querySelector('.recapRefresh')?.sync();
  }
  function update(last) {
    if (
      deferred &&
      (!last || last.seq > state.seq || !matches(deferred, W.entry(deferred.project, state, latestRun)))
    )
      cancelJump();
    if (last && last.seq > state.seq) pending.delete(api);
    syncRecap();
    if (!last && !example && state.seq > state.read)
      pending.set(api, { since: state.read, switched: false });
    if (
      !last ||
      last.seq !== state.seq ||
      last.read !== state.read ||
      last.director?.revision !== state.director?.revision ||
      WeaveReturn.scope(last) !== WeaveReturn.scope(state)
    ) {
      returnStatus();
    }
    if (last && JSON.stringify(last.tasks) === JSON.stringify(state.tasks)) return;
    const list = queue();
    $('taskCount').textContent = list.length;
    const box = $('workTasks');
    box.replaceChildren();
    for (const t of list.slice(0, 2)) {
      const b = button('', () => tasks(t.id), 'workTask');
      b.append(icon(t.waiting ? 'clock' : 'fork'), node('span', '', t.title));
      b.title = (t.waiting ? '대기 · ' : '') + t.title + ' ' + t.reason;
      box.append(b);
    }
    if (!list.length) box.append(button('다음 행동 남기기', () => taskForm(), 'newTodo'));
    if (list.length > 2)
      box.append(button('전체 ' + list.length + '건 보기', () => tasks(), 'newTodo'));
  }
  function taskForm(t, seed = '') {
    const title = node('input'),
      reason = node('textarea'),
      waiting = node('input');
    title.placeholder = '다음에 할 구체적인 행동';
    title.maxLength = 140;
    title.value = t?.title || seed.slice(0, 140);
    title.setAttribute('aria-label', '할 일');
    reason.rows = 3;
    reason.maxLength = 280;
    reason.value = t?.reason || seed.slice(140, 420);
    reason.placeholder = '결정 근거, 완료 조건 또는 기다리고 있는 답변';
    reason.setAttribute('aria-label', '근거 또는 조건');
    waiting.type = 'checkbox';
    waiting.checked = t?.waiting || false;
    const toggle = node('label', 'row');
    toggle.append(waiting, document.createTextNode('다른 사람이나 선행 작업의 응답 대기'));
    const save = button(
      t ? '수정 저장' : '할 일 추가',
      async () => {
        if (!title.value.trim()) return title.focus();
        await api.task({
          op: t ? 'edit' : 'add',
          id: t?.id,
          title: title.value,
          reason: reason.value,
          waiting: waiting.checked,
        });
        close();
        tell('저장했습니다 · ' + state.name);
      },
      'primary'
    );
    title.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.isComposing) save.click();
    };
    const actions = [...(state.tasks?.length ? [button('목록', () => tasks())] : []), save];
    if (t)
      actions.unshift(
        button(
          '삭제',
          async (e) => {
            if (!e.currentTarget.dataset.again) {
              e.currentTarget.dataset.again = 'yes';
              e.currentTarget.textContent = '삭제 확인';
              return;
            }
            await api.task({ op: 'remove', id: t.id });
            tasks();
          },
          'danger'
        )
      );
    const group = node('div', 'taskForm');
    if (seed.length > 140)
      group.append(
        node('small', '', '긴 제안은 제목과 조건에 나눴습니다. 최대 420자까지 확인 후 저장하세요.')
      );
    group.append(
      title,
      reason,
      toggle,
      node(
        'small',
        '',
        example
          ? '예시에서만 유지합니다.'
          : '이 폴더의 로컬 기록에 평문으로 저장합니다. 비밀 정보는 제외하세요.'
      )
    );
    modal(state.name + ' · ' + (t ? '할 일 수정' : '새 할 일'), [group], actions);
    title.focus();
  }
  function tasks(first, glance = false) {
    const list = queue(),
      box = node('div', 'taskSheet');
    if (!list.length) {
      if (glance)
        return modal(state.name + ' · 이어 할 일', [node('p', '', '남은 할 일이 없습니다.')]);
      close();
      return tell('남은 할 일이 없습니다.');
    }
    for (const t of list) {
      const item = node('section', 'taskCard');
      const focus = t.id === first || (!first && t === list[0]);
      const head = button('', () => tasks(t.id), 'taskSelect');
      head.append(
        icon(t.waiting ? 'clock' : 'fork'),
        node('strong', '', t.title),
        node('small', '', t.waiting ? '대기' : t === list[0] ? '다음' : '예정')
      );
      item.append(head);
      if (focus) {
        item.classList.add('active');
        const d = W.changes(state, t.seq);
        if (t.reason) item.append(node('p', '', t.reason));
        item.append(
          node(
            'small',
            '',
            d.count
              ? '저장 후 기록 ' +
                  d.count +
                  '건 · 편집 ' +
                  d.edits +
                  '회 · 실패 ' +
                  d.failures +
                  '건' +
                  (d.partial ? ' · 일부 집계' : '')
              : '저장 후 새 기록 없음'
          )
        );
        const actions = node('div', 'row taskActions');
        const apply = async (op) => {
          await api.task({ op, id: t.id });
          if (op === 'done' && list.length === 1) {
            close();
            tell('완료 내역을 판단 기록에 남겼습니다.');
          } else tasks();
        };
        actions.append(button('수정', () => taskForm(t)));
        if (t.waiting || t !== list[0]) actions.append(button('먼저 하기', () => apply('first')));
        actions.append(
          button('전달 초안', () => monitor.draft([t.title, t.reason].filter(Boolean).join(' · '))),
          button('완료 기록', () => apply('done'), 'primary')
        );
        item.append(actions);
      }
      box.append(item);
    }
    modal(
      state.name + ' · 이어 할 일',
      [
        box,
        node('small', '', '완료 기록은 내 판단을 남깁니다. 실제 실행이나 검증은 별도로 확인하세요.'),
      ],
      [button('할 일 추가', () => taskForm(), 'primary')]
    );
    detailGuard.track(box);
    requestAnimationFrame(() => box.querySelector('.active')?.scrollIntoView({ block: 'nearest' }));
  }
  function recap(includeEarlier = false) {
    const source = api,
      through = state.seq,
      cursor = pending.get(source),
      scope = WeaveReturn.scope(state),
      receipt = decisions.changes(source, state),
      revision = state.director?.revision;
    const since = includeEarlier ? state.read : (cursor?.since ?? (receipt ? through : state.read));
    const d = W.digest(state, since, through);
    const p = W.entry(source.id || 'local', state, latestRun),
      t = queue()[0];
    const group = node('div', 'recap');
    const stats = node('div', 'recapStats');
    for (const [k, v] of [
      ['턴 종료', d.turns],
      ['편집', d.edits],
      ['실패', d.failures],
      ['검토 완료', d.reviews],
    ]) {
      const item = node('div');
      item.append(node('strong', k === '실패' && v ? 'coral' : '', v), node('small', '', k));
      stats.append(item);
    }
    const note = state.events.findLast(
      (e) =>
        e.kind === 'Note' &&
        e.seq > since &&
        e.seq <= through &&
        (e.provider ?? 'claude') === (state.provider ?? 'claude')
    );
    const permission = state.pendingPermissionId;
    const statusKey = (item) =>
      JSON.stringify([
        item.signals,
        item.label,
        item.target,
        item.pilot,
        item.permissionUntil,
        evidenceKey(item.target, item.signals?.[0]),
      ]);
    const initialStatus = statusKey(p);
    const current = (live) =>
      permission === state.pendingPermissionId && initialStatus === statusKey(live);
    const refresh = button('', () => recap(includeEarlier), 'recapRefresh');
    refresh.sync = () => {
      if (source !== api || scope !== WeaveReturn.scope(state) || through > state.seq) {
        group.replaceChildren();
        $('actions').replaceChildren();
        close();
        return;
      }
      const delta = state.seq - through;
      if (delta > 0 && !pending.has(source) && state.read < state.seq)
        pending.set(source, { since: Math.max(since, state.read), switched: false });
      const extra = state.director?.revision - revision;
      if (extra > 0) decisions.observe(api, state, revision);
      const changed = !current(W.entry(p.id, state, latestRun));
      show(refresh, delta > 0 || extra > 0 || changed);
      const updates = [
        changed && '확인할 일 변경',
        delta && delta + '건 추가',
        extra > 0 && '판단 ' + extra + '건 추가',
      ];
      refresh.textContent = '읽는 동안 ' + updates.filter(Boolean).join(' · ') + ' · 최신으로 보기';
    };
    refresh.sync();
    group.append(
      node('strong', '', state.goal || state.name),
      node(
        'small',
        '',
        (cursor?.switched && !includeEarlier
          ? cursor.window
            ? '창을 떠난 뒤'
            : '다른 프로젝트를 보기 시작한 뒤'
          : receipt && !includeEarlier
            ? '이탈 시점부터 지금까지'
            : '마지막 확인 이후') +
          (d.count ? ' · 새 기록 ' + d.count + '건' : '') +
          (d.partial ? ' · 보관된 일부만 집계' : '')
      ),
      refresh
    );
    const next = node('div', 'recapNext');
    const now = node('div', 'recapNow');
    now.append(status(p));
    const decisionsDue = W.queue([p]).filter((r) => W.lane(r) === 'decide').length;
    if (decisionsDue) {
      now.append(
        button('직접 판단 ' + decisionsDue + '건 보기', () => {
          if (api !== source || scope !== WeaveReturn.scope(state)) return;
          if (!current(W.entry(p.id, state, latestRun))) return recap(includeEarlier);
          deskUI.inbox(false, '', 'decide');
        })
      );
    }
    next.append(now, node('p', '', p.detail));
    if (p.pilot) next.append(node('small', '', sessionUI.pilotText(p.pilot)));
    if (p.permissionUntil)
      next.append(
        node(
          'small',
          '',
          '권한 검토 기한 · ' +
            new Date(p.permissionUntil).toLocaleTimeString('ko-KR', { hour12: false })
        )
      );
    if (t) next.append(node('small', '', (t.waiting ? '응답 대기 · ' : '이어 할 일 · ') + t.title));
    group.append(next);
    const gap = WeaveCriteria.summary(state);
    if (gap.total) group.append(node('small', '', '완료 기준 · ' + gap.text));
    if (receipt) {
      const card = node('div', 'recapDecisions');
      const latest = receipt.latest;
      const heading = node('div');
      heading.append(
        node(
          'strong',
          '',
          '그사이의 판단 ' + receipt.count + '건' + (receipt.partial ? ' · 보관된 일부만 표시' : '')
        ),
        button(
          '개입 기록',
          () => {
            if (api !== source || scope !== WeaveReturn.scope(state)) return;
            leaveDialog();
            directorUI.open('history');
          },
          'plain'
        )
      );
      card.append(heading);
      if (latest) {
        card.append(
          node(
            'small',
            '',
            time(latest.at) + ' · ' + (latest.actor === 'user' ? '사용자' : '오토파일럿')
          ),
          node('b', '', latest.choice),
          node('p', '', latest.reason)
        );
        const result = latest.outcome?.startsWith(latest.reason + ' · ')
          ? latest.outcome.slice(latest.reason.length + 3)
          : latest.outcome;
        if (result && result !== latest.reason) card.append(node('small', '', result));
        const other = state.director.history.slice(1, Math.min(receipt.count, 5));
        if (other.length) {
          const details = node('details');
          details.append(node('summary', '', '앞선 판단 ' + other.length + '건'));
          for (const item of other) {
            const row = node('div');
            row.append(
              node(
                'small',
                '',
                time(item.at) + ' · ' + (item.actor === 'user' ? '사용자' : '오토파일럿')
              ),
              node('b', '', item.choice),
              node('p', '', item.reason)
            );
            details.append(row);
          }
          card.append(details);
        }
      }
      group.append(card);
    }
    if (d.count) group.append(stats);
    const follow = (target, signal) => {
      leaveDialog();
      go(target, signal);
    };
    if (d.steps.length) {
      const timeline = node('ol', 'recapSteps');
      group.append(node('small', '', '주요 경과 · 선택하면 해당 기록으로 이동합니다'));
      timeline.setAttribute('aria-label', '시간순 주요 기록');
      for (const step of d.steps) {
        const li = node('li');
        const b = button('', () => {
          leaveDialog();
          revealEvent(step.seq);
        });
        b.title = '해당 기록으로 이동 · ' + step.seq;
        b.dataset.seq = step.seq;
        b.dataset.tone = step.tone;
        const at = node('time', 'mono', step.at ? time(step.at) : '–');
        at.title = step.at ? openedAt.format(step.at) : '';
        const copy = node('span');
        copy.append(node('b', '', step.label), node('small', '', step.detail));
        b.append(at, copy, icon('right'));
        li.append(b);
        timeline.append(li);
      }
      group.append(timeline);
      if (d.omitted)
        group.append(node('small', '', '나머지 ' + d.omitted + '개 구간은 기록에서 확인하세요.'));
    }
    if (note) group.append(node('small', '', '마지막 판단 기록'), node('p', '', note.message));
    const actions = d.count ? [button('기록 보기', () => follow('log'))] : [];
    if (since > state.read) {
      actions.push(button('이전 ' + (since - state.read) + '건 포함', () => recap(true)));
    }
    if (receipt || (since <= state.read && through > state.read)) {
      const decisionOnly = since > state.read || !d.count;
      actions.push(
        button(
          decisionOnly ? '판단 요약만 읽음' : '여기까지 확인',
          async () => {
            if (api !== source || scope !== WeaveReturn.scope(state)) return;
            if (!decisionOnly) await source.read({ through });
            if (api !== source || scope !== WeaveReturn.scope(state)) return;
            decisions.acknowledge(source, state, receipt);
            if (group.isConnected && $('dialog').open) close();
            if (api === source) {
              const more = state.seq - through;
              if (more > 0 && !pending.has(api)) {
                pending.set(api, { since: through, switched: false });
              }
              returnStatus();
              tell(
                decisionOnly
                  ? '판단 요약만 읽었습니다. 권한과 위임 상태는 그대로입니다.'
                  : more > 0
                    ? '확인 후 새 기록 ' + more + '건이 남았습니다.'
                    : '이 시점까지 확인했습니다.'
              );
            }
          },
          'recapRead'
        )
      );
    }
    const nextLabel = {
      term: state.pendingPermission ? '권한 검토로' : '터미널 보기',
      director:
        WeaveMission.summary(state)?.target === 'forecast' ? '한도 근거 보기' : '오토파일럿 보기',
      flight: '세션 한도 보기',
      monitor: p.signals?.[0] === 'tool' ? '실패 기록 보기' : '작업 흐름 보기',
      tasks: '할 일 보기',
      board: '위임 검토',
      criteria: '완료 기준 보기',
      review: '검토 결과 보기',
      validation: '검증 기록 보기',
    };
    actions.push(
      button(
        nextLabel[p.target] || '확인할 위치로',
        () => {
          if (api !== source || scope !== WeaveReturn.scope(state)) return;
          const live = W.entry(source.id || 'local', state, latestRun);
          if (!current(live)) {
            recap(includeEarlier);
            tell('상황이 달라져 최신 요약을 열었습니다. 다음 행동을 다시 확인하세요.');
            return;
          }
          follow(live.target, live.signals?.[0]);
        },
        'primary'
      )
    );
    modal('업무 복귀 · ' + state.name, [group], actions);
  }
  $('dialog').addEventListener('close', () => {
    if (!$('dialog').open && $('body').querySelector('.recap')) {
      $('body').replaceChildren();
      $('actions').replaceChildren();
    }
  });
  const openedAt = new Intl.DateTimeFormat('ko-KR', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  function recentName(rows, r) {
    return rows.some((other) => other.id !== r.id && other.name === r.name)
      ? r.name + '  ·  ' + r.id.slice(0, 6)
      : r.name;
  }
  async function reopen(id, way = 'openRecent') {
    if ($('dialog').open) close();
    const s = await api[way]({ id });
    if (!s) return;
    project(s);
    await fetchList();
  }
  function recentRow(rows, r, management = false) {
    const item = node('div', 'recentItem');
    const title = recentName(rows, r);
    const open = button('', () => reopen(r.id), 'recentOpen');
    open.append(
      icon('folder'),
      node('b', '', title),
      node('small', '', r.opened ? '열려 있음' : openedAt.format(r.at)),
      icon('right')
    );
    open.title = title + ' · 경로 확인 후 열기';
    item.append(open);
    if (management) {
      const remove = button(
        '지우기',
        async () => {
          if (await api.removeRecent({ id: r.id })) await refreshRecent(item);
        },
        'plain'
      );
      remove.setAttribute('aria-label', title + ' 목록에서 지우기');
      item.append(remove);
    }
    return item;
  }
  let shelfVersion = 0;
  function clearShelf() {
    shelfVersion++;
    $('recentList').replaceChildren();
    show($('recentShelf'), false);
    show($('openGroup'), false);
  }
  async function loadShelf() {
    clearShelf();
    if (state || example || !api.recents) return;
    const version = shelfVersion;
    try {
      const rows = await api.recents();
      if (version !== shelfVersion || !rows.length) return;
      $('recentList').replaceChildren(...rows.slice(0, 3).map((r) => recentRow(rows, r)));
      show($('openGroup'), rows.length > 1 && !!api.openSet);
      $('manageRecent').textContent = '전체 ' + rows.length + '개 관리';
    } catch (error) {
      if (version !== shelfVersion) return;
      $('recentList').replaceChildren(node('small', '', error.message));
    }
    show($('recentShelf'));
  }
  async function refreshRecent(item) {
    if (!state) await loadShelf();
    if ($('dialog').open && item.isConnected) await manageRecent();
  }
  async function openGroup() {
    if (example || state || !api.openSet) return;
    const rows = await api.recents();
    if (state || example || rows.length < 2) return loadShelf();
    const list = node('div', 'reopenChoices');
    const choice = new Set();
    const feedback = node('small', 'reopenFeedback');
    feedback.setAttribute('role', 'status');
    const launch = button(
      '경로 확인',
      async () => {
        if (state || example || launch.disabled) return;
        const ids = [...choice];
        update(true);
        try {
          const result = await api.openSet({ ids });
          if (!result) return;
          close();
          project(result.state);
          await fetchList();
          const summary = result.opened.length + '개 프로젝트를 열었습니다. 자동 실행은 꺼져 있습니다.';
          if (!result.failed.length && !result.recovered) return tell(summary);
          const content = [node('p', '', summary)];
          if (result.recovered)
            content.push(
              node(
                'p',
                '',
                '같은 시점의 복구본으로 연 기록 ' + result.recovered + '건 · 최근 작업을 대조하세요.'
              )
            );
          if (result.failed.length) {
            content.push(
              node('p', '', '열지 못한 폴더는 위치와 접근 권한을 확인한 뒤 개별적으로 여세요.')
            );
            for (const row of rows)
              if (result.failed.includes(row.id)) content.push(node('b', '', recentName(rows, row)));
          }
          modal('프로젝트 열기 결과', content, [
            button(
              '병렬 세션 보기',
              () => {
                close();
                sessionUI.open();
              },
              'primary'
            ),
          ]);
        } finally {
          if (list.isConnected) update(false);
        }
      },
      'primary'
    );
    function update(busy) {
      launch.disabled = busy || choice.size < 2;
      launch.textContent = busy ? '폴더 확인 중…' : '경로 확인 후 열기';
      const selected = [...choice];
      for (const el of list.querySelectorAll('input')) {
        el.checked = choice.has(el.value);
        el.disabled = busy || (!el.checked && choice.size >= W.limit);
        const i = selected.indexOf(el.value);
        el.parentElement.querySelector('small').textContent =
          i < 0 ? '' : i === 0 ? '먼저 볼 프로젝트' : i + 1 + '번째';
      }
      feedback.textContent = busy
        ? '열린 프로젝트를 준비합니다.'
        : choice.size + '개 선택 · 최대 ' + W.limit + '개';
    }
    for (const r of rows) {
      const row = node('label');
      const input = node('input');
      input.type = 'checkbox';
      input.value = r.id;
      input.onchange = () => {
        if (!input.checked) choice.delete(r.id);
        else if (choice.size < W.limit) choice.add(r.id);
        update(false);
      };
      row.append(input, node('b', '', recentName(rows, r)), node('small'));
      list.append(row);
    }
    update(false);
    modal(
      '여러 프로젝트 함께 열기',
      [
        node(
          'p',
          '',
          '먼저 볼 폴더부터 선택하세요. 각 프로젝트의 기록과 설정을 열고 세션 시작과 위임은 직접 결정합니다.'
        ),
        list,
        feedback,
      ],
      [launch]
    );
  }
  on('openGroup', openGroup);
  async function manageRecent() {
    const box = node('div', 'recentManager', '최근 목록을 읽고 있습니다…');
    const clear = button(
      '목록 전체 지우기',
      async () => {
        if (await api.clearRecents()) await refreshRecent(box);
      },
      'danger'
    );
    clear.disabled = true;
    modal(
      '최근 프로젝트',
      [
        node(
          'p',
          '',
          '이 PC에 저장한 최근 폴더를 최대 8개까지 표시합니다. 열기 전에 전체 경로를 확인하세요. 목록에서 지워도 프로젝트와 작업 기록은 유지됩니다.'
        ),
        box,
      ],
      [clear]
    );
    try {
      const rows = await api.recents();
      if (!box.isConnected) return;
      if (!rows.length) box.textContent = '저장한 최근 프로젝트가 없습니다.';
      else {
        box.replaceChildren(...rows.map((r) => recentRow(rows, r, true)));
        clear.disabled = false;
      }
    } catch (error) {
      box.textContent = error.message;
      clear.disabled = false;
    }
  }
  on('manageRecent', manageRecent);
  function palette() {
    const input = node('input', 'jumpSearch'),
      list = node('div', 'jumpList');
    input.placeholder = '프로젝트, 할 일, 명령 검색';
    input.setAttribute('aria-label', '업무 검색');
    input.autocomplete = 'off';
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-expanded', 'true');
    input.setAttribute('aria-controls', 'workResults');
    list.id = 'workResults';
    list.setAttribute('role', 'listbox');
    const banner = node('div', 'jumpSummary');
    const help = node(
      'small',
      'jumpHint',
      '↑ ↓ 이동    Enter 확인할 위치로    Shift + Enter 이전 화면으로    Esc 닫기'
    );
    let recent = [];
    let cursor = 0,
      choices = [];
    function select(i) {
      cursor = i;
      choices.forEach((b, j) => b.setAttribute('aria-selected', j === i ? 'true' : 'false'));
      if (choices[i]) {
        input.setAttribute('aria-activedescendant', choices[i].id);
        choices[i].scrollIntoView({ block: 'nearest' });
      } else input.removeAttribute('aria-activedescendant');
    }
    function fill() {
      const q = input.value.trim().toLocaleLowerCase();
      list.replaceChildren();
      choices = [];
      let prev;
      const add = (group, mark, title, meta, f, extra = '') => {
        if (q && ![title, meta, extra].join(' ').toLocaleLowerCase().includes(q)) return;
        if (prev !== group) {
          list.append(node('div', 'jumpGroup', group));
          prev = group;
        }
        const b = button(
          '',
          async () => {
            leaveDialog();
            await f();
          },
          'jumpChoice'
        );
        b.dataset.key = group + '-' + title;
        b.id = 'jump-' + choices.length;
        b.setAttribute('role', 'option');
        b.tabIndex = -1;
        b.append(
          typeof mark === 'string' ? icon(mark) : mark,
          node('span', '', title),
          node('small', '', meta)
        );
        list.append(b);
        choices.push(b);
      };
      const priority = new Map();
      for (const { projectId } of W.queue(snapshot.items))
        if (!priority.has(projectId)) priority.set(projectId, priority.size);
      const order = snapshot.items
        .map((p, i) => ({ ...p, i }))
        .sort(
          (a, b) =>
            (priority.get(a.id) ?? Infinity) - (priority.get(b.id) ?? Infinity) ||
            a.rank - b.rank ||
            b.delta - a.delta
        );
      for (const p of order) {
        const tag = p.id === snapshot.self ? '현재 · ' : '';
        const n = choices.length;
        const codex = p.provider === 'codex';
        const service = codex ? 'Codex' : 'Claude';
        const activity = [
          p.scope === 'work' ? '회사' : p.scope === 'personal' ? '개인' : '미분류',
          service,
          p.active ? '세션 활성' : '세션 대기',
          p.permissionUntil &&
            new Date(p.permissionUntil).toLocaleTimeString('ko-KR', { hour12: false }) + '까지',
          p.pilot ? sessionUI.pilotText(p.pilot) : p.briefing && '브리핑 중',
          p.count && '할 일 ' + p.count,
        ]
          .filter(Boolean)
          .join(' · ');
        add(
          '프로젝트 · 우선 확인 순',
          badge(p, p.i),
          displayName(p),
          tag +
            p.label +
            (p.delta ? ' · +' + p.delta : '') +
            (p.reserved ? ' · 예약 ' + p.reserved + '회' : ''),
          () => jump(p, true),
          [p.detail, activity, codex ? '코덱스' : '클로드'].join(' ')
        );
        if (n !== choices.length) {
          choices.at(-1).dataset.key = p.id;
          const col = choices.at(-1).children[1];
          choices.at(-1).dataset.resume = p.id;
          choices.at(-1).title = p.detail;
          col.append(node('small', 'jumpReason', activity), node('small', 'jumpReason', p.detail));
        }
      }
      if (!example)
        add('프로젝트 · 우선 확인 순', 'plus', '프로젝트 추가', '최대 ' + W.limit + '개', openFolder);
      for (const r of recent) {
        if (!r.opened)
          add(
            '최근 프로젝트',
            'folder',
            recentName(recent, r),
            openedAt.format(r.at),
            () => reopen(r.id),
            '최근 프로젝트 다시 열기'
          );
      }
      for (const t of queue())
        add(
          state.name + ' · 할 일',
          t.waiting ? 'clock' : 'bookmark',
          t.title,
          t.waiting ? '응답 대기' : '열기',
          () => tasks(t.id),
          t.reason
        );
      for (const [mark, label, f, key] of [
        ['plus', '할 일 추가', () => taskForm()],
        [
          'list',
          '확인할 일과 근거',
          () => {
            boardMode(false);
            deskUI.inbox();
          },
        ],
        [
          'pin',
          '모은 근거와 인계',
          () => {
            boardMode(false);
            deskUI.openPins();
          },
        ],
        ...(example ? [['compass', '예시 둘러보기 · Tour', () => demoTour()]] : []),
        ['layout', '보기 설정', deskUI.display],
        ['book', 'Weave 사용 안내 · 개념과 흐름', () => handbook.open(), 'Alt 6'],
        ['pulse', '복귀 요약', () => recap()],
        ['target', '작업 목표 수정', () => edit('goal')],
        ['check', '완료 기준과 근거', criteriaUI.list],
        ['test', '테스트 검증과 복구', () => go('validation')],
        ['settings', '프로젝트 자동 호출 한도', verification.limits],
        ['pen', '판단 기록 남기기', () => edit('note')],
        [
          'layout',
          '현재 구간 확대와 복귀',
          () => {
            if ($('handbook').hidden) $('focus').click();
          },
          'Alt F',
        ],
        ['terminal', '원본 터미널', () => go('term'), 'Alt 1'],
        ['branch', 'Git 변경 파일', () => go('git'), 'Alt 2'],
        ['globe', '웹 브라우저', () => go('web'), 'Alt 3'],
        ['book', '기록 보기', () => go('log'), 'Alt 4'],
        ['copy', '작업 인계문 작성', handoff],
        ['lock', '팀 공유용 요약', () => handoff('', true)],
        ['stack', '전체 프로젝트 확인할 일', () => deskUI.inbox(true), 'Alt 7'],
        ['stack', '병렬 세션 관리', sessionUI.open, 'Alt 8'],
        ['pulse', '작업 요약', () => go('monitor'), 'Alt 5'],
        ...(!api.secondary ? [['route', '위임 검토', () => go('board'), 'Alt 0']] : []),
        ['cycle', '구독과 사용량', subscriptions.open],
        ...(!api.secondary && !isCodex()
          ? [
              [
                'route',
                'Claude 지휘 · 멀티 세션 협업',
                () => {
                  boardMode(true);
                  return startForm(undefined, true);
                },
              ],
            ]
          : []),
        ...(!isCodex()
          ? [
              ['review', '독립 검토 요청', () => newHelper()],
              ['bolt', 'AI 브리핑 요청', () => monitor.briefDialog(false)],
            ]
          : []),
        ['pulse', '위브 비서 · Android 및 ChatGPT', assistantUI.open],
        ['compass', '프로젝트 오토파일럿', directorUI.open],
        ['settings', '개입 설정', monitor.settingsDialog],
        ['settings', '환경 및 기록 설정', settings],
        ...(!example ? [['folder', '최근 목록 관리', manageRecent]] : []),
        ...(!example ? [['x', '현재 프로젝트 닫기', () => api.closeWork()]] : []),
      ])
        add('현재 프로젝트 명령', mark, label, key || '', f);
      if (!choices.length) list.append(node('p', '', '일치하는 업무가 없습니다.'));
      list.scrollTop = 0;
      select(0);
    }
    input.oninput = fill;
    input.onkeydown = (e) => {
      if (e.isComposing || !choices.length) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        select((cursor + (e.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const previous = choices[cursor].dataset.resume;
        if (e.shiftKey && previous) {
          leaveDialog();
          safe(() => jump({ id: previous }))();
        } else choices[cursor].click();
      }
    };
    function summary() {
      const n = snapshot.items.reduce((sum, p) => sum + p.reserved, 0);
      const count = snapshot.items.filter((p) => p.briefing).length;
      const important = W.queue(snapshot.items).length;
      const jump = button('전체 확인할 일 ' + important + '건', () => deskUI.inbox(true), 'plain');
      jump.id = 'queueJump';
      jump.append(icon('right'));
      jump.title = '전체 프로젝트의 확인할 일 열기 (Alt+7)';
      const sessions = button('병렬 세션 ' + snapshot.items.length + '개', sessionUI.open, 'plain');
      sessions.id = 'sessionsJump';
      sessions.append(icon('right'));
      sessions.title = '병렬 세션 관리 (Alt+8)';
      const restore = document.activeElement?.id;
      banner.replaceChildren(
        jump,
        sessions,
        node('span', '', '예약 ' + n + '회 · 브리핑 중 ' + count + '건')
      );
      for (const control of [jump, sessions])
        if (restore === control.id) control.focus({ preventScroll: true });
      if (n || count || snapshot.items.some((p) => p.pilot?.returning)) {
        const pause = button(
          '전체 예약 해제',
          async () => {
            if (await api.pauseAll()) {
              close();
              tell('전체 예약 해제 · 이미 실행한 독립 검토와 위임 작업은 계속됩니다.');
            }
          },
          'stopAll'
        );
        banner.append(pause);
      }
    }
    banner.refresh = summary;
    summary();
    modal('업무 전환', [input, banner, list, help]);
    list.refresh = () => {
      const old = choices[cursor]?.dataset.key;
      const scroll = list.scrollTop;
      fill();
      const match = choices.findIndex((b) => b.dataset.key === old);
      if (match >= 0) {
        list.scrollTop = scroll;
        select(match);
      }
    };
    fill();
    input.focus();
    if (!example && api.recents) {
      api
        .recents()
        .then((rows) => {
          if ($('dialog').open && list.isConnected) {
            recent = rows;
            list.refresh();
          }
        })
        .catch(() => {
          if (list.isConnected)
            help.textContent = '최근 목록을 읽지 못했습니다. 최근 목록 관리에서 확인하세요.';
        });
    }
  }
  on('taskNew', () => taskForm());
  on('openMore', openFolder);
  on('workMenu', palette);
  on('workQuota', palette);
  on('returnInfo', () => recap());
  on('returnStrip', () => recap());
  $('dialog').addEventListener('close', () => {
    if ($('dialog').open) return;
    if (deferred) {
      const jump = deferred;
      cancelJump();
      // The roster can trail the owner's state. Check the live signal too,
      // even if a replacement points at the very same tab.
      if (state && matches(jump, W.entry(jump.project, state, latestRun)))
        go(jump.target, jump.signal);
    }
    restoreReader();
  });
  document.addEventListener(
    'keydown',
    (e) => {
      if (!state || e.isComposing || e.keyCode === 229 || $('dialog').open) return;
      if (
        ['Digit7', 'Digit8'].includes(e.code) &&
        e.altKey &&
        !e.ctrlKey &&
        !e.shiftKey &&
        !e.target.closest?.('#console,textarea,input,select,[contenteditable]')
      ) {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) e.code === 'Digit7' ? deskUI.inbox(true) : sessionUI.open();
        return;
      }
      if (!e.ctrlKey || e.altKey) return;
      if (
        (e.code === 'KeyK' && !e.shiftKey && !e.target.closest?.('#console,textarea,input')) ||
        (e.shiftKey && e.code === 'KeyP')
      ) {
        e.preventDefault();
        e.stopPropagation();
        palette();
      }
    },
    true
  );
  function keyHint() {
    $('workMenu').querySelector('kbd').textContent = document.activeElement?.closest?.(
      '#console,input,textarea'
    )
      ? 'Ctrl ⇧ P'
      : 'Ctrl K';
  }
  document.addEventListener('focusin', keyHint);
  document.addEventListener('focusout', () => requestAnimationFrame(keyHint));
  return {
    openFolder(id) {
      // What is being written there is not thrown away for it.
      if ($('dialog').open) throw Error('열어 둔 창을 닫은 뒤 세션에서 다시 여세요.');
      return reopen(id, 'openFolder');
    },
    cancelJump,
    clearShelf,
    loadShelf,
    manageRecent,
    bind,
    update,
    fetchList,
    palette,
    mock,
    taskForm,
    tasks,
    recap,
    syncRecap,
    headerLabel,
  };
})();
