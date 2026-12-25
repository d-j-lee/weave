"""Trace related criteria and exact test records in the offline preview."""
import os
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.environ.get("WEAVE_TEST_CHROMIUM"))
    page = browser.new_page(viewport={"width": 1440, "height": 920}, offline=True, has_touch=True)
    page.set_default_timeout(7000)
    errors, requests = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.on("request", lambda r: requests.append(r.url))
    url = (Path(__file__).resolve().parents[1] / "dist" / "Weave-Preview.html").as_uri()
    page.goto(url)
    loc, click, js = page.locator, page.click, page.evaluate
    loc("#lensStream .has-fail").first.wait_for()
    picker, focus, impact = loc("#evidencePicker"), loc("#evidenceFocus"), loc("#evidenceImpact")
    inbound, outbound = loc("#evidenceIn"), loc("#evidenceOut")
    source, refresh = loc("#evidenceSource"), loc("#evidenceRefresh")
    names = js("state.criteria.map(c => c.title)")

    def snapshot():
        return js("""() => {
            const s = api.inspect();
            return [s.seq, s.read, s.goal, s.criteria, s.checks, s.policy.charges, s.armed,
                    s.flight?.armed, s.director.armed, s.director.history, s.phase, s.tasks,
                    api.screen, latestRun?.id, latestRun?.applied];
        }""")

    def fits(width):
        page.set_viewport_size({"width": width, "height": 840})
        for selector in ("#dialog", "#body", "#actions", "#evidenceMap", "#evidenceFocus",
                         "#evidencePath", "#evidenceImpact"):
            el = loc(selector)
            if el.is_visible():
                assert el.evaluate("e => e.scrollWidth <= e.clientWidth + 2"), (width, selector)

    def criterion(i):
        return loc(".criterionName").filter(has_text=names[i])

    def choose_criterion(i):
        option = picker.locator("option[data-kind=criterion]").filter(has_text=names[i])
        picker.select_option(option.get_attribute("value"))
        expect(focus).to_have_attribute("data-kind", "criterion")
        expect(focus).to_contain_text(names[i])

    def test_result(passed):
        # Supply two distinct retained reports through the same event as the example runner.
        js("""ok => {
            const entry = ok ? 'tests/first.spec.ts' : 'tests/second.spec.ts';
            const revision = (ok ? 'b' : 'c').repeat(64);
            const record = {
                id: crypto.randomUUID(), time: Date.now(), entry, revision, target: revision,
                names: [entry], status: ok ? 'passed' : 'failed',
                result: {total: 5, passed: ok ? 5 : 3, failed: ok ? 0 : 2, skipped: 0,
                         node: '24.24.0', elapsed: 17, code: ok ? 0 : 1}
            };
            api.testEvent(WeaveChecks.restore({checks: [record]}).checks[0], null, 'CheckFinished');
        }""", passed)

    def fresh_preview():
        page.reload()
        loc("#lensStream .has-fail").first.wait_for()
        expect(loc("#projectName")).to_have_text("ledger-api")

    def current_proposal():
        fresh_preview()
        click("#openBoard")
        click("#saveRun")
        click("#archive")
        expect(loc("#taskHeading")).to_contain_text("보관한 작업")
        assert js("boardRun.archived && boardRun !== latestRun")
        click("#openMonitor")
        before = snapshot()
        click("#goalChecks")
        click("#criteriaEvidence")
        picker.select_option("proposal")
        expect(focus).to_contain_text("적용 차단")
        source.click()
        expect(loc("#board")).to_be_visible()
        expect(loc("#taskHeading")).not_to_contain_text("보관한 작업")
        assert js("boardRun === latestRun && !boardRun.archived && priorIndex === -1")
        assert snapshot() == before

    def live_destinations():
        fresh_preview()
        # Hold the simulated runner at an explicit phase until the user reaches it.
        js("""() => {
            const entry = 'tests/live.spec.ts', revision = 'a'.repeat(64);
            const run = {id: crypto.randomUUID(), time: Date.now(), status: 'running',
                         entry, names: [entry], revision, target: revision};
            api.testEvent(run, {id: run.id, phase: '현재 코드 실행', rows: []}, 'CheckStarted');
        }""")
        before = snapshot()
        click("#goalChecks")
        click("#criteriaEvidence")
        picker.select_option("check-1")
        expect(focus).to_contain_text("검증 중")
        source.click()
        expect(loc("#dialog")).not_to_be_visible()
        expect(loc("#validation .vRunning")).to_have_text("현재 코드 실행")
        assert js("tab === 'validation'") and snapshot() == before
        js("api.testEvent({...state.checks[0], status: 'cancelled'}, null, 'CheckFinished')")
        expect(loc("#validation .vState")).to_have_text("중단")

        # A Codex subscription limit belongs to the session controls.
        js("""async () => {
            api.stop();
            await api.provider('codex');
            const s = api.inspect();
            s.flight.view.level = 'limited';
            api.cb(s);
        }""")
        before = snapshot()
        click("#goalChecks")
        click("#criteriaEvidence")
        picker.select_option("quota")
        expect(source).to_have_text("세션 한도 보기")
        source.click()
        expect(loc("#flightPanel")).to_be_visible()
        expect(loc("#directorPanel")).to_have_count(0)
        assert js("state.provider === 'codex'") and snapshot() == before

    def report_isolation():
        fresh_preview()
        test_result(False)
        click("#goalChecks")
        click("#criteriaEvidence")
        picker.select_option("check-1")
        source.click()
        expect(loc("#dialog .vEntry")).to_contain_text("tests/second.spec.ts")
        expect(loc(".ackValidation")).to_be_enabled()
        js("""async () => {
            window.oldReview = document.querySelector('.ackValidation');
            window.oldCheck = $('checkEvidence');
            await api.switchWork({id: 'demo-1'});
        }""")
        expect(loc("#projectName")).to_have_text("identity-api")
        expect(loc("#dialog")).not_to_be_visible()
        expect(loc("#dialog .vReport, #checkEvidence, .ackValidation")).to_have_count(0)
        before = snapshot()
        js("oldReview.click(); oldCheck.click()")
        expect(loc("#dialog")).not_to_be_visible()
        assert snapshot() == before

        # Even on return the old review button must not acknowledge the same failure.
        js("api.switchWork({id: 'demo-0'})")
        expect(loc("#projectName")).to_have_text("ledger-api")
        before = snapshot()
        js("oldReview.click()")
        assert js("state.checks[0].status === 'failed' && !state.checks[0].reviewed")
        assert snapshot() == before
        click("#jumpTests")
        loc("#validation").get_by_role("button", name="최근 1회").click()
        expect(loc(".vPrevious")).to_contain_text("tests/second.spec.ts")
        js("""async () => {
            window.oldHistory = document.querySelector('.vPrevious');
            api.stop();
            await api.provider('codex');
        }""")
        expect(loc("#dialog")).not_to_be_visible()
        expect(loc("#dialog .vHistory, #dialog .vPrevious")).to_have_count(0)
        before = snapshot()
        js("oldHistory.click()")
        expect(loc("#dialog")).not_to_be_visible()
        assert snapshot() == before

        # The provider can stay the same while its account is no longer verified.
        click("#goalChecks")
        click("#criteriaEvidence")
        picker.select_option("check-1")
        expect(source).to_be_enabled()
        assert js("state.provider === 'codex' && state.account?.state === 'connected'")
        js("""() => {
            window.oldAccountSource = $('evidenceSource');
            const s = api.inspect();
            s.account = {state: 'changed'};
            api.cb(s);
        }""")
        assert js("state.provider === 'codex' && state.account.state === 'changed'")
        expect(loc("#dialog")).not_to_be_visible()
        expect(loc("#evidenceMap")).to_have_count(0)
        js("oldAccountSource.click()")
        expect(loc("#dialog")).not_to_be_visible()
        assert snapshot() == before

    # The default workspace keeps one terminal, an editable draft and the existing navigation.
    expect(loc("#modes button")).to_have_count(4)
    expect(loc("#journey button")).to_have_count(5)
    expect(loc("#console .xterm")).to_have_count(1)
    assert js("""$('demoInput').getBoundingClientRect().bottom <=
                 document.querySelector('footer').getBoundingClientRect().top""")
    draft = "아직 전송하지 않은 한국어 요청"
    page.fill("#demoInput", draft)
    js("""() => {
        window.originalTerm = term;
        $('demoInput').setSelectionRange(2, 7);
        api.note('PRIVATE_JOURNAL_NOTE');
        api.write('PRIVATE_TERMINAL_OUTPUT\\r\\n');
    }""")
    before = snapshot()
    click("#missionExpand")
    expect(loc("#missionExpand")).to_have_attribute("aria-expanded", "true")
    loc("#missionEvidence").press("Enter")
    expect(page.get_by_role("dialog", name="근거 지도")).to_be_visible()
    expect(page.get_by_role("combobox", name="항목 탐색")).to_be_focused()
    first = picker.input_value()
    picker.select_option("goal")
    expect(focus).to_contain_text(js("state.goal"))
    choose_criterion(1)
    expect(focus).to_contain_text("막힘")
    expect(loc("#evidencePath")).to_contain_text("완료 기준")
    expect(picker.locator("option[data-kind=check]")).to_have_count(0)
    assert not any(t in loc("#evidenceMap").text_content() for t in ("PRIVATE_", draft))
    click("#evidenceReset")
    expect(picker).to_have_value(first)
    page.keyboard.press("Escape")
    expect(loc("#dialog")).not_to_be_visible()
    assert snapshot() == before
    click("#missionExpand")
    click("#theme")
    expect(loc("html")).to_have_attribute("data-theme", "dark")

    # Two deliberate manual decisions share one exact file. The third criterion is unrelated.
    click("#goalChecks")
    for i in (0, 1):
        criterion(i).click()
        page.fill(".criteriaForm textarea", f"PRIVATE_MANUAL_NOTE_{i}")
        click(".chooseSource")
        page.select_option(".criterionSource select", "src/payments/authorize.ts")
        expect(loc(".sourceDigest")).to_contain_text("저장 전 재대조")
        click("[data-judgment=verified]")
        expect(loc(".criteriaList")).to_contain_text(f"PRIVATE_MANUAL_NOTE_{i}")
    before = snapshot()
    click("#criteriaEvidence")
    choose_criterion(0)
    expect(picker.locator("option[data-kind=file]")).to_have_count(1)
    outbound.locator("button[data-kind=file]").click()
    expect(focus).to_have_attribute("data-kind", "file")
    expect(focus).to_be_focused()
    expect(impact).to_contain_text("연결된 완료 기준 2개")
    expect(inbound).to_contain_text(names[0])
    expect(inbound).to_contain_text(names[1])
    expect(inbound).not_to_contain_text(names[2])
    html = loc("#evidenceMap").inner_html()
    assert not any(t in html for t in ("PRIVATE_", "authorize.ts", "7d9c3e198c03"))
    for width in (1440, 1024, 740, 390, 320):
        fits(width)
    inbound.get_by_role("button").filter(has_text=names[1]).tap()
    expect(focus).to_contain_text(names[1])
    source.tap()
    expect(criterion(1)).to_be_focused()
    assert snapshot() == before
    click("#criteriaEvidence")
    choose_criterion(1)
    js("window.oldSource = $('evidenceSource')")
    new_goal = "새 목표 <img src=x> " + "경계값검증" * 35
    js("g => api.goal(g)", new_goal)
    before = snapshot()
    expect(refresh).to_be_visible()
    expect(source).to_be_disabled()
    expect(picker).to_be_disabled()
    js("oldSource.click()")
    expect(refresh).to_be_visible()
    expect(focus).to_contain_text(names[1])
    refresh.tap()
    expect(refresh).not_to_be_visible()
    choose_criterion(1)
    expect(focus).to_contain_text("재확인")
    outbound.locator("button[data-kind=file]").tap()
    expect(impact).to_contain_text("재확인 2개")
    picker.select_option("goal")
    expect(focus).to_contain_text("새 목표 <img src=x>")
    expect(loc("#evidenceMap img")).to_have_count(0)
    fits(320)
    click("#close")
    assert snapshot() == before

    # A newer failure must not move the criterion's link to the new result.
    page.set_viewport_size({"width": 1440, "height": 920})
    click("#theme")
    test_result(True)
    click("#goalChecks")
    criterion(2).click()
    page.fill(".criteriaForm textarea", "이전 검증 범위 확인")
    loc(".testAttach input").check()
    click("[data-judgment=verified]")
    expect(loc(".criteriaList")).to_contain_text("테스트 5건")
    click("#close")
    test_result(False)
    before = snapshot()
    click("#jumpTests")
    click(".fullResult")
    expect(loc("#dialog .vEntry")).to_contain_text("tests/second.spec.ts")
    click("#checkEvidence")
    expect(focus).to_have_attribute("data-kind", "check")
    expect(focus).to_contain_text("실패")
    expect(impact).to_contain_text("연결한 완료 기준이 없습니다")
    choose_criterion(2)
    outbound.locator("button[data-kind=proof]").click()
    expect(focus).to_contain_text("기록 일치")
    outbound.locator("button[data-kind=check]").click()
    expect(focus).to_contain_text("통과")
    expect(impact).to_contain_text(names[2])
    fits(390)
    source.click()
    expect(loc("#dialog .vEntry")).to_contain_text("tests/first.spec.ts")
    expect(loc("#dialog .vState")).to_contain_text("5/5")
    expect(loc(".ackValidation")).to_have_count(0)
    click("#checkEvidence")
    expect(focus).to_contain_text("통과")
    assert snapshot() == before
    expect(loc("#demoInput")).to_have_value(draft)
    assert js("""term === originalTerm && $('demoInput').selectionStart === 2 &&
                 $('demoInput').selectionEnd === 7""")

    # Once the original run leaves the eight-entry window, only its summary survives.
    js("window.previousRun = $('evidenceSource')")
    for _ in range(7):
        test_result(False)
    before = snapshot()
    expect(refresh).to_be_visible()
    js("previousRun.click()")
    expect(refresh).to_be_visible()
    click("#evidenceRefresh")
    expect(picker.locator("option[data-kind=check]")).to_have_count(8)
    choose_criterion(2)
    outbound.locator("button[data-kind=proof]").click()
    expect(focus).to_contain_text("보관 목록 밖")
    expect(source).not_to_be_visible()
    expect(outbound.locator("button[data-kind=check]")).to_have_count(0)
    expect(inbound).to_contain_text(names[2])
    assert snapshot() == before

    # Retained controls from an earlier provider cannot reopen its private records.
    choose_criterion(2)
    expect(source).to_be_enabled()
    js("""async () => {
        window.oldSource = $('evidenceSource');
        api.stop();
        await api.provider('codex');
    }""")
    expect(loc("#dialog")).not_to_be_visible()
    expect(loc("#evidenceMap")).to_have_count(0)
    before = snapshot()
    js("oldSource.click()")
    expect(loc("#dialog")).not_to_be_visible()
    assert snapshot() == before

    # A project switch while reading the graph invalidates its controls as well.
    page.set_viewport_size({"width": 1440, "height": 920})
    click("#goalChecks")
    click("#criteriaEvidence")
    choose_criterion(0)
    js("""async () => {
        window.oldProjectSource = $('evidenceSource');
        await api.switchWork({id: 'demo-1'});
    }""")
    expect(loc("#projectName")).to_have_text("identity-api")
    expect(loc("#dialog")).not_to_be_visible()
    expect(loc("#evidenceMap")).to_have_count(0)
    before = snapshot()
    click("#missionExpand")
    click("#missionEvidence")
    js("oldProjectSource.click()")
    expect(focus).to_have_attribute("data-kind", "permission")
    expect(picker.locator("option[data-kind=criterion], option[data-kind=check]")).to_have_count(0)
    assert all(t not in loc("#evidenceMap").text_content()
               for t in (new_goal, "config/session.json", *names))
    source.click()
    expect(loc("#dialog")).not_to_be_visible()
    expect(loc("#demoInput")).to_be_focused()
    assert js("state.phase === 'approval' && state.events.at(-1).kind === 'PermissionRequest'")
    assert snapshot() == before
    current_proposal()
    live_destinations()
    report_isolation()
    assert requests == [url] * 4 and not errors, (requests, errors)
    print("PASS shared evidence, refresh, retained checks, current review, live destinations and isolation")
    browser.close()
