"""Offline cross-project triage and team handoff. Run after npm run preview."""
import os
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.environ.get("WEAVE_TEST_CHROMIUM"))
    page = browser.new_page(viewport={"width": 1440, "height": 920}, offline=True)
    page.set_default_timeout(7000)
    errors, requests = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("console", lambda message: errors.append(message.text) if message.type == "error" else None)
    page.on("request", lambda request: requests.append(request.url))
    # Inspect the exact copy without touching the tester's system clipboard.
    page.add_init_script("""
        window.clipboardWrites = [];
        Object.defineProperty(navigator, 'clipboard', {
            value: {writeText: async text => window.clipboardWrites.push(text)}
        });
    """)
    url = (Path(__file__).resolve().parents[1] / "dist" / "Weave-Preview.html").as_uri()
    page.goto(url)
    loc, click, js = page.locator, page.click, page.evaluate
    press = page.keyboard.press

    def fits(*selectors):
        for query in ("#dialog", "#body", "#actions", *selectors):
            gap = loc(query).evaluate("e => e.scrollWidth - e.clientWidth")
            assert gap <= 2, (page.viewport_size, query, gap)

    def global_queue():
        expect(loc("#scopeAll")).to_have_attribute("aria-pressed", "true")
        expect(approval).to_have_count(1)
        expect(rows.first).to_have_attribute("data-issue", "approval")
        expect(approval).to_contain_text("identity-api")
        assert sum("ledger-api" in text for text in rows.all_inner_texts()) >= 2
        assert "config/session.json" not in page.inner_text("#inboxRows")
        fits("#inboxRows")

    loc("#lensStream .has-fail").first.wait_for()
    assert js("typeof window.desk === 'undefined'")
    rows = loc("#inboxRows .issue")
    approval = loc('#inboxRows .issue[data-issue="approval"]')
    unsent = "미전송 입력 · 테스트 범위 확인"
    page.fill("#demoInput", unsent)
    press("Alt+7")
    expect(loc("#dialog")).to_be_hidden()
    expect(loc("#demoInput")).to_have_value(unsent)
    page.focus("#workMenu")
    page.dispatch_event("#workMenu", "keydown", {
        "key": "7", "code": "Digit7", "altKey": True, "isComposing": True
    })
    expect(loc("#dialog")).to_be_hidden()
    expect(loc("#allIssues")).to_have_accessible_name("나를 기다리는 것 1건 · 프로젝트의 권한 확인 1건 · 전체 프로젝트 주요 상태 4건")
    # The rail says it by name. The project on screen is left out of its own list.
    expect(loc("#waits .railRow")).to_have_count(1)
    expect(loc("#waits .railRow")).to_contain_text("identity-api")
    expect(loc("#waits .railRow")).to_contain_text("프로젝트 · 권한 확인")
    expect(loc("#inbox")).to_have_accessible_name("현재 프로젝트 확인할 일 3건")
    before = js("[state.seq, state.read, state.session]")
    click("#allIssues")
    global_queue()
    decide = loc('#queueCount [data-lane="decide"]')
    check = loc('#queueCount [data-lane="check"]')
    progress = loc('#queueCount [data-lane="watch"]')
    outside = loc('#queueOutside')
    expect(decide).to_have_text("내 차례 2")
    expect(check).to_have_text("문제 점검 2")
    expect(progress).to_have_text("진행·대기 0")
    decide.click()
    expect(rows).to_have_count(2)
    expect(rows.first).to_have_attribute("data-issue", "approval")
    expect(rows.last).to_have_attribute("data-issue", "criteria")
    expect(outside).to_be_hidden()
    check.click()
    expect(rows).to_have_count(2)
    expect(approval).to_have_count(0)
    expect(outside).to_contain_text("목록 밖 권한 1건")
    progress.click()
    expect(rows).to_have_count(0)
    expect(loc("#inboxRows")).to_contain_text("진행·대기")
    expect(outside).to_be_visible()
    outside.click()
    global_queue()
    expect(loc("#scopeAll")).to_be_focused()
    click("#close")
    expect(loc("#demoInput")).to_have_value(unsent)
    assert js("[state.seq, state.read, state.session]") == before
    click("#inbox")
    expect(approval).to_have_count(0)
    expect(loc('[data-issue="terminal"]')).to_be_visible()
    click("#scopeAll")
    global_queue()
    approval.focus()
    press("ArrowDown")
    expect(rows.nth(1)).to_be_focused()
    press("End")
    expect(rows.last).to_be_focused()
    press("Home")
    expect(approval).to_be_focused()
    page.select_option("#queueProject", label="identity-api")
    expect(rows).to_have_count(1)
    expect(approval).to_be_visible()
    page.select_option("#queueProject", label="storefront-web")
    expect(rows).to_have_count(0)
    expect(decide).to_have_text("내 차례 0")
    expect(check).to_have_text("문제 점검 0")
    expect(progress).to_have_text("진행·대기 0")
    expect(outside).to_be_visible()
    click("#scopeHere")
    expect(loc("#scopeHere")).to_have_attribute("aria-pressed", "true")
    expect(loc("#queueProject")).to_be_hidden()
    expect(approval).to_have_count(0)
    expect(loc('[data-issue="terminal"]')).to_be_visible()
    click("#close")
    page.focus("#workMenu")
    press("Alt+7")
    global_queue()
    approval.click()
    expect(loc("#projectName")).to_have_text("identity-api")
    expect(loc("#dialog")).to_be_hidden()
    expect(loc("#demoInput")).to_have_value("")
    assert js("tab==='term' && state.phase==='approval' && state.events.at(-1).kind==='PermissionRequest'")
    print("PASS scoped inbox, IME and input isolation, priority and approval-free navigation")

    js("window.identityFixture = api; void 0")
    loc("#workList").get_by_text("ledger-api", exact=True).click()
    expect(loc("#demoInput")).to_have_value(unsent)
    click("#theme")
    assert js("document.documentElement.dataset.theme === 'dark'")
    page.set_viewport_size({"width": 390, "height": 740})
    click("#workMenu")
    click("#queueJump")
    global_queue()
    check.click()
    fits("#queueCount", "#queueOutside", "#inboxRows")
    expect(outside).to_be_visible()
    outside.click()
    global_queue()
    approval.focus()
    # A user in the other simulated session resolves the request while this list stays open.
    js("identityFixture.input('/deny')")
    expect(approval).to_have_count(0)
    expect(loc("#scopeAll")).to_be_focused()
    expect(loc("#allIssues")).to_have_accessible_name("나를 기다리는 것 1건 · 전체 프로젝트 주요 상태 3건")
    # Without the permission its turn came to an end. That waits for the next words.
    assert "프로젝트 · 턴이 끝났습니다" in loc("#waits .railRow").text_content()
    assert js("""async () => {
        try { await api.switchWork({id: identityFixture.id, signal: "approval"}); }
        catch { return true; }
        return false;
    }""")
    expect(loc("#inboxRows")).to_contain_text("ledger-api")
    expect(loc("#projectName")).to_have_text("ledger-api")
    expect(loc("#demoInput")).to_have_value(unsent)
    click("#close")
    print("PASS live withdrawal of resolved background requests, palette and mobile dark mode")

    js("api.note('CONFIDENTIAL_NOTE'); api.write('CONFIDENTIAL_OUTPUT\\r\\n')")
    snapshot = js("[state.seq, state.read, state.session]")
    click("#handoff")
    private = loc("#dialog textarea:visible")
    draft = private.input_value() + "\nCONFIDENTIAL_DRAFT · 검토 전"
    private.fill(draft)
    click("#shareTeam")
    report = loc("#teamReport")
    expect(report).to_be_visible()
    assert report.evaluate("e => e.readOnly")
    text = report.input_value()
    assert text.startswith("## 팀 공유용 요약") and "예시" in text
    for prohibited in [
        "CONFIDENTIAL_", "ledger-api", "identity-api", "authorize.ts", "Expected  1",
        "Received  4", unsent, *js("[state.cwd, state.session, state.goal, state.tasks[0].title]")
    ]:
        assert prohibited not in text, prohibited
    fits()
    js("api.task({op:'add',title:'CONFIDENTIAL_FOLLOWUP',reason:'',waiting:true})")
    assert report.input_value() == text
    loc("#reportLanguage").select_option("en")
    english = report.input_value()
    assert english.startswith("## Team update") and "0 awaiting a response" in english
    assert "CONFIDENTIAL_" not in english and unsent not in english
    fits("#reportLanguage")
    loc("#reportLanguage").select_option("ko")
    assert report.input_value() == text
    assert js("clipboardWrites") == []
    click("#actions .primary")
    assert js("clipboardWrites") == [text]
    loc("#actions").get_by_text("새로고침", exact=True).click()
    updated = report.input_value()
    assert updated != text and "응답 대기 1건" in updated and "CONFIDENTIAL_" not in updated
    click("#sharePrivate")
    expect(private).to_have_value(draft)
    click("#close")
    expect(loc("#demoInput")).to_have_value(unsent)
    assert js("[state.seq, state.read, state.session]") == snapshot
    page.set_viewport_size({"width": 1440, "height": 920})
    press("Control+Shift+p")
    page.fill(".jumpSearch", "팀 공유용 요약")
    press("Enter")
    expect(report).to_be_visible()
    assert "CONFIDENTIAL_" not in report.input_value()
    fits()
    assert js("clipboardWrites") == [text]
    assert requests == [url] and not errors, (requests, errors)
    print("PASS private edits retained, team clipboard isolation, direct report and offline boundaries")
    click("#close")
    click("#demoLabel")
    click("#tourLanguage")
    expect(loc("#title")).to_have_text("Weave tour")
    click('[data-tour="4"]')
    assert report.input_value().startswith("## Team update")
    assert "1 awaiting a response" in report.input_value()
    assert "CONFIDENTIAL_" not in report.input_value()
    click("#close")
    click("#demoLabel")
    click('[data-tour="3"]')
    expect(loc("#board")).to_be_visible()
    click("#demoLabel")
    click('[data-tour="2"]')
    expect(loc("#scopeAll")).to_have_attribute("aria-pressed","true")
    click("#close")
    click("#demoLabel")
    click('[data-tour="1"]')
    expect(loc("#lensStream .has-fail.expanded").first).to_be_visible()
    assert js("[state.seq, state.read, state.session]") == snapshot
    assert js("clipboardWrites") == [text]
    assert requests == [url] and not errors, (requests, errors)
    print("PASS Korean and English snapshot parity, four tour actions and no unintended writes")

    # B finishes before A. The newest result is A's failure, despite B starting later.
    failed_seq = js("""() => {
        const s = api.inspect();
        for (const kind of ['ReviewStarted', 'ReviewStarted', 'ReviewDone', 'ReviewFailed'])
            s.events.push({kind, seq: ++s.seq, time: Date.now()});
        s.helpers = [
            {id:'A', role:'review', name:'검토 A', time:1, status:'failed', completedSeq:s.seq, result:'A 오류'},
            {id:'B', role:'test', name:'검토 B', time:2, status:'done', completedSeq:s.seq - 1, result:'B 완료'}
        ];
        api.inspect = () => structuredClone(s);
        api.cb(api.inspect());
        return s.seq;
    }""")
    click("#inbox")
    click('#inboxRows [data-issue="reviewFailed"]')
    expect(loc('#worker details[data-id="A"][open]')).to_be_focused()
    expect(loc('#worker details[data-id="B"][open]')).to_have_count(0)
    # A result can leave memory while its event is still in the journal.
    js("""() => {
        const s = api.inspect();
        s.helpers.shift();
        api.inspect = () => structuredClone(s);
        api.cb(api.inspect());
    }""")
    click("#inbox")
    click("#scopeAll")
    click('#inboxRows [data-issue="reviewFailed"]')
    expect(loc(f'#timeline [data-seq="{failed_seq}"]')).to_be_focused()
    assert js("state.read") == snapshot[1]
    assert requests == [url] and not errors, (requests, errors)
    print("PASS exact failed review and fallback to its event after result eviction")
    click("#note")
    memo = loc("#dialog textarea:visible")
    memo.fill(draft)
    js("api.switchWork({id:api.id,signal:'reviewFailed'})")
    expect(loc("#pendingJump")).to_be_visible()
    js("""() => {
        const s = api.inspect();
        s.events.push({kind:'ReviewFailed', seq:++s.seq, time:Date.now()});
        api.inspect = () => structuredClone(s);
        api.cb(api.inspect());
    }""")
    expect(loc("#pendingJump")).to_be_hidden()
    expect(memo).to_have_value(draft)
    click("#close")
    expect(loc("#timeline .eventTarget")).to_have_count(0)
    print("PASS a later failed review cannot take over a deferred request for an earlier one")
    js("""async () => {
        window.timedList = await api.worklist();
        const peer = timedList.items.find(p => p.name === 'identity-api');
        peer.provider='codex';
        peer.active=true;
        peer.pulse.phase='approval';
        peer.signals=['approval'];
        peer.permissionUntil=Date.now()+100000;
        deskUI.roster(timedList, p=>p.name);
        deskUI.inbox(true);
        document.querySelector('[data-issue=approval]').focus();
        peer.permissionUntil+=5000;
        deskUI.roster(timedList, p=>p.name);
    }""")
    expect(approval).to_contain_text("권한 검토")
    expect(approval).to_contain_text("남은 시간")
    expect(loc("#scopeAll")).to_be_focused()
    assert requests == [url] and not errors, (requests, errors)
    print("PASS a replacement Codex deadline releases the old focus")

    page.reload()
    loc("#lensStream .has-fail").first.wait_for()
    page.fill("#demoInput", unsent)
    js("$('demoInput').setSelectionRange(1, 4, 'backward')")
    receipt = """[state.seq, state.read, state.session, state.phase, state.policy.charges.length,
                  $('demoInput').value, $('demoInput').selectionStart, $('demoInput').selectionEnd,
                  $('demoInput').selectionDirection]"""
    before = js(receipt)
    failure = js("state.events.findLast(e => e.kind === 'PostToolUseFailure').seq")
    target = loc(f'#timeline [data-seq="{failure}"]')

    def press_issue(issue):
        loc(f'#inboxRows [data-issue="{issue}"]').press("Enter")

    def palette_ledger(key="Enter"):
        press("Control+Shift+p")
        page.fill(".jumpSearch", "ledger-api")
        press(key)

    palette_ledger()
    expect(target).to_be_focused()
    click("#openMonitor")
    click(".workRow.selected")
    expect(target).to_be_focused()
    page.focus("#workMenu")
    press("Alt+7")
    press_issue("approval")
    expect(loc("#projectName")).to_have_text("identity-api")
    expect(loc("#demoInput")).to_have_value("")
    page.focus("#workMenu")
    press("Alt+7")
    press_issue("tool")
    expect(target).to_be_focused()
    expect(target).to_be_in_viewport()
    expect(loc(".has-fail.expanded")).to_have_count(0)
    press("Alt+8")
    click(".sessionRow.current .sessionSignal")
    expect(target).to_be_focused()
    click(".activity")
    loc("#actions").get_by_text("실패 기록 보기", exact=True).click()
    expect(target).to_be_focused()
    click("#inbox")
    press_issue("terminal")
    expect(loc(".has-fail.expanded .block-head")).to_be_focused()
    press("Tab")
    expect(loc(".has-fail.expanded .pinEvidence")).to_be_focused()
    assert js(receipt) == before
    print("PASS journal signals and local terminal clues reach distinct focus targets without writes")

    # Simulate a desktop recheck while the archive is open. With the failure
    # outside this session's boundary the review becomes the primary issue.
    js("""async () => {
        const listen = api.onflow, inspect = api.inspect;
        api.onflow = callback => {
            window.recheckArchive = async stale => {
                api.run = {...latestRun, stale};
                callback(api.run);
                await workUI.fetchList();
            };
            listen(callback);
        };
        api.inspect = () => {
            const s = inspect();
            s.coach.since = s.seq + 1;
            return s;
        };
        window.restoreSession = () => { api.inspect = inspect; api.cb(inspect()); };
        await boardOpenProject();
        api.cb(api.inspect());
    }""")
    click("#openBoard")
    click("#saveRun")
    archived = js("api.recall()")
    click("#archive")
    expect(loc("#judgment")).to_contain_text("보관본 · 읽기 전용")
    click("#openMonitor")
    click("#openBoard")
    expect(loc("#judgment")).to_contain_text("보관본 · 읽기 전용")
    js("recheckArchive(true)")
    expect(loc("#decisionLabel")).to_have_text("기준 변경")
    expect(loc("#judgment")).to_contain_text("보관본 · 읽기 전용")
    palette_ledger("Shift+Enter")
    expect(loc("#judgment")).to_contain_text("보관본 · 읽기 전용")
    palette_ledger()
    expect(loc("#judgment")).to_be_focused()
    expect(loc("#judgment")).to_contain_text("원본 변경 · 새 검토 필요")
    click("#archive")
    js("recheckArchive(false)")
    click("#openMonitor")
    click(".workRow.selected")
    expect(loc("#judgment")).to_be_focused()
    expect(loc("#judgment")).not_to_contain_text("읽기 전용")
    js("restoreSession()")
    click("#archive")
    press("Alt+7")
    press_issue("blocked")
    expect(loc("#judgment")).to_be_focused()
    expect(loc("#judgment")).not_to_contain_text("읽기 전용")
    assert js(receipt) == before
    click("#judgment .primary")
    click("#actions .primary")
    loc("#judgment").get_by_text("예시 변경안 적용").wait_for(timeout=20000)
    loc('select[aria-label="검토 버전"]').select_option("0")
    expect(loc("#judgment")).to_contain_text("이전 검토 · 읽기 전용")
    # The archive read may still be in flight when the live issue is chosen.
    js("""() => {
        window.savedRecall = api.recall;
        api.recall = () => new Promise(resolve => { window.deliverArchive = resolve; });
    }""")
    click("#archive")
    before = js(receipt)
    press("Alt+7")
    press_issue("proposal")
    expect(loc("#judgment")).to_be_focused()
    js("""async () => {
        api.recall = savedRecall;
        deliverArchive(await api.recall());
    }""")
    expect(loc("#judgment .judge-head")).to_contain_text("v2")
    expect(loc("#judgment")).not_to_contain_text("읽기 전용")
    assert js("boardRun === latestRun && currentRound() === latestRun")
    assert js("api.recall()") == archived
    assert js(receipt) == before and js("!latestRun.applied")
    print("PASS only a live review signal restores the current version while preserving the archive")

    # A second failure can arrive behind an unsaved dialog with exactly the
    # same signal, project and label. Do not redirect the first request.
    click("#openMonitor")
    click("#note")
    memo = loc("#dialog textarea:visible")
    memo.fill(draft)
    memo.evaluate("e=>e.setSelectionRange(2,6)")
    js("api.switchWork({id:api.id, signal:'tool'})")
    expect(loc("#pendingJump")).to_be_visible()
    js("""() => {
        const seq = state.seq + 1;
        const event = {kind:'StopFailure', seq, time:Date.now()};
        sync({...state, seq, events:[...state.events, event]});
    }""")
    expect(loc("#pendingJump")).to_be_hidden()
    expect(memo).to_be_focused()
    expect(memo).to_have_value(draft)
    assert memo.evaluate("e=>[e.selectionStart,e.selectionEnd]") == [2,6]
    click("#close")
    expect(loc("#timeline .eventTarget")).to_have_count(0)
    expect(loc("#demoInput")).to_have_value(unsent)
    assert requests == [url, url] and not errors, (requests, errors)
    print("PASS same-signal replacement cancels a deferred jump without taking the draft or selection")
    browser.close()
