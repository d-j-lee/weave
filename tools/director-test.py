"""Exercise resident autopilot in the offline fixture. Run after npm run preview."""
import os
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.environ.get("WEAVE_TEST_CHROMIUM"))
    page = browser.new_page(viewport={"width": 1440, "height": 960}, offline=True)
    page.set_default_timeout(6000)
    errors, requests = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.on("request", lambda req: requests.append(req.url))
    url = (Path(__file__).resolve().parents[1] / "dist" / "Weave-Preview.html").as_uri()
    page.clock.install()
    page.goto(url)
    loc, click, js = page.locator, page.click, page.evaluate
    loc("#lensStream .has-fail").first.wait_for()
    panel, goal = loc("#directorPanel"), loc("#directorGoal")
    direction, level = loc("#directorDirection"), loc("#directorLevel")
    history, prompt = loc("#directorHistory"), loc("#demoInput")
    rows = loc(".sessionRow")

    def fits(width):
        page.set_viewport_size({"width": width, "height": 850})
        for selector in [
            "#dialog", "#body", "#actions", "#directorPanel",
            "#directorDecision", "#directorHistory", "#directorControls",
        ]:
            assert loc(selector).evaluate("e => e.scrollWidth <= e.clientWidth + 2"), (width, selector)

    def open_director():
        click("#director")
        expect(panel).to_be_visible()
        for field in ["Done", "Current", "Remaining", "Reason", "Next"]:
            item = loc("#director" + field)
            expect(item).to_be_visible()
            assert item.inner_text().strip(), field

    def authorize(operation, *, hold_turn=False):
        before = js("state.director.revision")
        charges = js("state.policy.charges.length")
        click("#director" + operation)
        expect(loc("#directorConsent")).to_be_visible()
        assert js("state.policy.charges.length") == charges
        click("#directorConfirm")
        expect(loc("#directorConsent")).to_have_count(0)
        if hold_turn:
            # Complete the simulated briefing, keeping the initial turn open.
            page.clock.run_for(1000)
        page.wait_for_function(
            "(rev) => state.director.revision > rev && !state.director.busy", arg=before
        )

    def new_project(name):
        click("#openSessions")
        assert "rule-marker" not in loc("#sessionDesk").text_content()
        page.fill(".sessionForm input", name)
        page.select_option(".sessionForm select", "claude")
        click(".sessionForm button")
        expect(loc("#terminalProvider")).to_have_text("Claude Code")
        assert not js("state.active || state.session || state.goal")
        open_director()
        expect(direction).to_have_value("")
        expect(goal).to_have_value("")
        assert not js("state.director.history.length || state.director.armed")

    # A session with evidence and an unsent terminal draft.
    expect(loc("#modes button")).to_have_count(4)
    draft = "미전송 요청은 개입 기록에 포함하지 않습니다."
    prompt.fill(draft)
    original_goal = js("state.goal")
    open_director()
    expect(goal).to_have_value(original_goal)
    expect(level).to_have_value("4")
    assert draft not in panel.text_content()
    assert draft not in js("JSON.stringify(state.director)")
    expect(loc("#directorDone")).to_contain_text("순차 재시도")
    expect(loc("#directorRemaining")).to_contain_text("동시 요청")
    click("#directorEvidence summary")
    expect(loc("#directorEvidence")).to_contain_text("1/3")
    expect(loc("#directorStart")).not_to_be_visible()
    rules = '동시 요청을 먼저 검증한다.\n<b id="rule-marker">운영 배포는 직접 결정한다.</b>'
    level.press("Home")
    expect(level).to_have_value("0")
    expect(loc("#directorLevelName")).to_contain_text("관찰")
    direction.fill(rules)
    direction.dispatch_event("keydown", {"key": "Enter", "isComposing": True})
    js("api.refreshAccount()")
    expect(direction).to_have_value(rules)
    expect(direction).to_be_focused()
    expect(loc("#directorSave")).to_be_enabled()
    expect(loc("#directorArm")).to_be_disabled()
    assert not js("state.director.armed || state.director.direction")
    click("#directorSave")
    assert js("[state.director.direction, state.director.level]") == [rules, 0]
    expect(loc("#directorHandback")).not_to_be_visible()
    assert not js("state.director.armed")
    expect(loc("#directorArm")).to_be_disabled()
    level.press("End")
    expect(loc("#directorLevelName")).to_contain_text("완전 자율")
    expect(level).to_have_attribute("aria-valuetext", "완전 자율")
    direction.fill("편집 취소")
    click("#directorReset")
    expect(direction).to_have_value(rules)
    expect(level).to_have_value("0")
    level.press("End")
    click("#directorSave")
    authorize("Arm")
    assert js("state.director.decision.consensus && !state.director.decision.auto")
    assert not js("state.director.armed")
    click("#directorDefer")
    assert js("state.active && !state.director.armed")
    expect(prompt).to_have_value(draft)
    assert rules not in js("api.screen")
    assert "rule-marker" not in js("JSON.stringify(state.events)")
    assert "rule-marker" not in js("api.worklist().then(list => JSON.stringify(list))")
    history.locator(":scope > summary").click()
    newest = history.locator("details").first
    newest.locator("summary").click()
    last = js("state.director.history[0]")
    assert last["actor"] == "user"
    for key in ["choice", "context", "reason", "outcome"]:
        assert last[key]
        expect(newest).to_contain_text(last[key])
    expect(newest).to_contain_text(last["evidence"][0])
    expect(newest).to_contain_text("영향 높음")
    expect(history).to_contain_text("오토파일럿")
    assert draft not in history.text_content()
    expect(loc("#rule-marker")).to_have_count(0)
    for width in [1440, 1024, 760, 390, 360]:
        fits(width)
    page.keyboard.press("Escape")
    expect(panel).not_to_be_visible()
    click("#theme")
    open_director()
    expect(direction).to_have_value(rules)
    expect(loc("html")).to_have_attribute("data-theme", "dark")
    fits(390)
    click("#close")
    page.set_viewport_size({"width": 1440, "height": 960})

    # A fresh project can request guidance without first opening a terminal.
    new_project("검색 인덱스")
    plan = "검색 인덱스 생성 시간 단축\n정확도에 영향이 있다면 중단하고 알려 줘."
    direction.fill(plan)
    click("#directorSave")
    # Declining or closing a pending confirmation must never launch or charge.
    click("#directorBrief")
    expect(loc("#directorConsent")).to_be_visible()
    click("#directorDecline")
    expect(loc("#directorConsent")).to_have_count(0)
    assert not js("state.active || state.director.armed || state.policy.charges.length")
    assert js("state.director.history[0].actor") == "user"
    page.wait_for_function("() => state.director.history[0].choice === '실행 승인 취소'")
    click("#directorArm")
    expect(loc("#directorConsent")).to_be_visible()
    before_cancel = js("state.director.revision")
    page.keyboard.press("Escape")
    expect(loc("#directorConsent")).to_have_count(0)
    page.wait_for_function("rev => state.director.revision > rev", arg=before_cancel)
    if not panel.is_visible():
        open_director()
    assert not js("state.active || state.director.armed || state.policy.charges.length")
    authorize("Brief")
    assert js("state.policy.charges.map(c => c.kind)") == ["coach"]
    proposal = loc("#directorProposal")
    expect(proposal).to_be_visible()
    assert not js("state.active || state.session || state.goal")
    click("#directorDismiss")
    expect(proposal).not_to_be_visible()
    assert not js("state.active || state.session || state.goal")
    first_goal = "검색 응답 시간 개선"
    goal.fill(first_goal)
    click("#directorSave")
    authorize("Brief")
    expect(proposal).to_be_visible()
    expect(goal).to_have_value(first_goal)
    expect(loc("#directorStart")).to_be_disabled()
    # Only the signal identifier reaches another project. Navigation reopens the owning decision.
    click("#close")
    page.keyboard.press("Alt+7")
    item = loc('#inboxRows .issue[data-issue="director"]')
    expect(item).to_have_count(1)
    assert first_goal not in loc("#inboxRows").inner_text()
    item.first.click()
    expect(panel).to_be_visible()
    expect(proposal).to_be_visible()
    suggested = js("state.director.decision.proposedGoal")
    assert suggested and suggested != first_goal
    expect(proposal).to_contain_text(suggested)
    click("#directorAccept")
    expect(goal).to_have_value(suggested)
    assert js("state.goal") == suggested
    assert not js("state.active || state.session || state.director.armed")
    assert js("state.director.history.some(h => h.actor === 'pilot')")
    expect(loc("#directorStart")).to_be_enabled()
    # Keep the timed fixture from finishing between the enabled check and the manual step.
    page.clock.pause_at(js("new Date(Date.now() + 5000).toISOString()"))
    authorize("Start")
    page.wait_for_function("() => state.active && !!state.session")
    expect(loc("#directorStart")).not_to_be_visible()
    assert js("state.events.filter(e => e.kind === 'SessionStart').length") == 1
    assert js("state.policy.charges.map(c => c.kind)") == ["coach", "coach", "turn"]
    # A one-off start waits for the real turn boundary before another delegation.
    expect(loc("#directorStep")).to_be_enabled()
    click("#directorStep")
    page.clock.resume()
    page.wait_for_function("() => !state.preview.running && state.phase === 'ready'")
    assert js("state.events.some(e => e.kind === 'Stop') && !state.director.armed")
    page.select_option("#directorLimit", "1")
    expect(loc("#directorTerms")).to_contain_text("브리핑 1회로 종료")
    page.select_option("#directorLimit", "2")
    authorize("Arm")
    assert js("state.director.armed && state.director.left === 1")
    click("#directorStop")
    assert js("state.active && !state.director.armed")
    authorize("Arm")
    click("#close")
    click("#directorQuickStop")
    expect(loc("#directorQuickStop")).not_to_be_visible()
    assert js("state.active && !state.director.armed")

    # A provider switch must leave Claude's direction and history behind.
    click("#stop")
    click("#subscriptions")
    click("#choose-codex")
    click("#close")
    expect(loc("#terminalProvider")).to_have_text("Codex")
    open_director()
    expect(direction).to_have_value("")
    assert not js("state.director.history.length || state.director.enabled")
    expect(loc("#directorArm")).not_to_be_visible()
    expect(loc("#directorHandback")).not_to_be_visible()
    expect(loc("#directorBrief")).to_be_disabled()
    click("#close")

    # Starting from scratch needs consensus at level 3, explicit delegation at 4.
    new_project("문서 검증")
    target = "사용 안내의 링크를 확인한다."
    goal.fill(target)
    direction.fill(target + "\n한 번에 문서 하나씩 확인한다.")
    level.press("ArrowLeft")
    expect(level).to_have_value("3")
    click("#directorSave")
    authorize("Arm")
    assert js("!state.active && state.director.decision.consensus && !state.director.decision.auto")
    level.press("End")
    click("#directorSave")
    assert not js("state.active || state.director.armed")
    # A single call covers the briefing only, leaving no grant to open a session.
    page.select_option("#directorLimit", "1")
    expect(loc("#directorTerms")).to_contain_text("승인 시 브리핑만")
    expect(loc("#directorHandback")).not_to_be_visible()
    authorize("Arm")
    assert not js("state.active || state.director.armed || state.director.left")
    page.select_option("#directorLimit", "5")
    # Hold the simulated turn while switching projects. A slow renderer must
    # not spend the next turn before the operator can inspect the reservation.
    page.clock.pause_at(js("new Date(Date.now() + 5000).toISOString()"))
    authorize("Arm", hold_turn=True)
    assert js("state.active && state.director.armed && state.director.left === 3")
    assert js("state.flight.armed && state.preview.running && state.phase === 'busy'")
    expect(loc("#autopilot .flightHead")).to_contain_text("프로젝트 위임")
    assert js("state.policy.charges.map(c => c.kind)") == ["coach", "coach", "coach", "turn"]
    assert js("state.events.filter(e => e.kind === 'SessionStart').length") == 1
    click("#close")

    # Permission prompts always stay with the user, even at full autonomy.
    click("#openSessions")
    rows.filter(has_text="identity-api").locator(".sessionSwitch").click()
    assert js("state.phase === 'approval'")
    expect(loc("#directorQuickStop")).not_to_be_visible()
    expect(loc("#workQuota")).to_contain_text("3회")
    # The local decision graph must stay on this project's permission while
    # the global stop control still accounts for the background project's grant.
    click("#goalChecks")
    click("#criteriaEvidence")
    expect(loc("#evidenceFocus")).to_have_attribute("data-kind", "permission")
    expect(loc("#evidenceMap")).not_to_contain_text(target)
    click("#close")
    assert js("state.phase === 'approval'")
    expect(loc("#workQuota")).to_contain_text("3회")
    click("#workQuota")
    click(".stopAll")
    expect(loc("#workQuota")).not_to_be_visible()
    page.clock.resume()
    open_director()
    expect(level).to_have_value("4")
    expect(direction).to_have_value("")
    direction.fill("회귀 검증은 계속 진행해 줘.")
    click("#directorSave")
    expect(loc("#directorReason")).to_contain_text("권한")
    expect(loc("#directorArm")).to_be_disabled()
    expect(loc("#directorBrief")).to_be_disabled()
    assert js("state.director.decision.consensus && !state.director.decision.auto")
    assert js("state.phase === 'approval'")
    click("#close")
    click("#openSessions")
    rows.filter(has_text="문서-검증").locator(".sessionSwitch").click()
    assert js("state.active && !state.director.armed && !state.flight.armed")
    page.wait_for_function("() => !state.preview.running && state.phase === 'ready'")
    assert js("state.policy.charges.length") == 4
    expect(loc("#directorQuickStop")).not_to_be_visible()
    click("#openSessions")
    rows.filter(has_text="ledger-api").locator(".sessionSwitch").click()
    expect(prompt).to_have_value(draft)
    open_director()
    expect(direction).to_have_value(rules)
    expect(goal).to_have_value(original_goal)
    assert plan not in panel.text_content()
    click("#close")

    # Moving personal Claude to company scope drops the previous grant and history.
    click("#stop")
    click("#subscriptions")
    click("#openRouting")
    page.select_option("#routeScope", "work")
    page.fill("#routeDomain", "company.example")
    click("#routeSave")
    page.wait_for_function("() => state.routing.scope === 'work' && !state.routing.privateClaude")
    assert not js("state.session")
    expect(prompt).to_have_value(draft)
    click("#close")
    open_director()
    expect(direction).to_have_value("")
    assert not js("state.director.history.length || state.director.armed || state.director.enabled")
    assert "rule-marker" not in panel.text_content()
    expect(loc("#directorBrief")).to_be_disabled()
    expect(loc("#directorArm")).not_to_be_visible()
    click("#close")
    # Returning to the same profile restores intent and history but no authority.
    js("api.routeSave({scope:'personal',domain:'',profile:'default'})")
    open_director()
    expect(direction).to_have_value(rules)
    assert js("state.director.history.length && !state.director.armed && !state.session")
    assert page.context.pages == [page]
    assert requests == [url] and not errors, (requests, errors)
    print("PASS resident briefing, consent, starts, cross-project stop, privacy, history and five widths")
    browser.close()
