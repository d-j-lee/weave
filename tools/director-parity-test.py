"""Exercise the offline shell through real controls and inspect its in-memory receipts."""
import os
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


url = (Path(__file__).resolve().parents[1] / "dist" / "Weave-Preview.html").as_uri()

with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.environ.get("WEAVE_TEST_CHROMIUM"))
    page = browser.new_page(viewport={"width": 1440, "height": 960}, offline=True, locale="ko-KR")
    page.set_default_timeout(7000)
    errors, requests = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.on("request", lambda r: requests.append(r.url))
    loc, click, js = page.locator, page.click, page.evaluate

    def charges():
        return js("state.policy.charges.map(c => c.kind)")

    def events():
        return js("state.events.map(e => e.kind)")

    def scenario(value):
        page.select_option("#directorScenario", value)
        page.wait_for_function("value => state.preview.scenario === value", arg=value)

    def fresh(value="normal", mobile=False):
        # A reload must also discard the preceding scenario, authority and quota.
        page.set_viewport_size({"width": 390, "height": 844} if mobile else {"width": 1440, "height": 960})
        page.goto(url)
        loc("#lensStream .has-fail").first.wait_for()
        if mobile:
            click("#director")
            click("#directorTry")
        else:
            click("#tryDirector")
        expect(loc("#directorPreview")).to_be_visible()
        page.wait_for_function("() => !state.active && state.goal && state.director.direction")
        assert not js("state.director.armed || state.director.busy || state.session")
        assert js("state.director.level") == 4
        assert charges() == []
        expect(loc("#directorStatus")).to_contain_text("프로젝트 위임 꺼짐")
        expect(loc("#directorLevelLabel")).to_have_text("다음 위임 범위")
        expect(loc("#directorTerms")).to_contain_text("승인 시")
        reserve = js("state.flight.view.reserve")
        expect(loc("#directorTerms")).to_contain_text(f"안전 여유 {reserve}%")
        assert js("state.preview.scenario") == "normal"
        expect(loc("#directorUsage")).to_contain_text("10/10")
        if value != "normal":
            scenario(value)

    def confirm(op="Arm", mobile=False, *, handback="standard"):
        before = js("state.director.revision")
        spending = charges()
        boundary = {"standard": "", "edit": "편집 도구", "failure": "도구 오류"}[handback]
        if op == "Arm":
            expect(loc("#directorHandback")).to_have_value("standard")
            if boundary:
                page.select_option("#directorHandback", handback)
        click("#director" + op)
        consent = loc("#directorConsent")
        expect(consent).to_be_visible()
        expect(loc("#directorDecline")).to_be_focused()
        expect(loc("#directorSimulation")).to_contain_text("오프라인 예시")
        if op == "Arm":
            expect(loc("#directorConsentDetail")).to_contain_text(js("state.goal"))
            expect(loc("#directorConsentDetail")).to_contain_text("60분")
            limit = loc("#directorLimit").input_value()
            expect(loc("#directorConsentDetail")).to_contain_text(f"최대 {limit}회")
            if boundary:
                expect(loc("#directorConsentDetail")).to_contain_text(boundary)
        if mobile:
            assert consent.evaluate("n => n.scrollWidth <= n.clientWidth + 2")
        assert charges() == spending
        click("#directorConfirm")
        expect(consent).to_have_count(0)
        page.wait_for_function(
            "rev => state.director.revision > rev && !state.director.busy", arg=before
        )
        if boundary and js("state.director.armed"):
            expect(loc("#directorHandback")).not_to_be_visible()
            expect(loc("#directorStatus")).to_contain_text(boundary)

    def finish():
        # Move the fixture through the same tool and Stop events as its timer.
        for _ in range(12):
            if not js("state.preview.running"):
                break
            step = loc("#directorStep")
            step.evaluate("b => { if (!b.disabled && !b.hidden) b.click() }")
        assert not js("state.preview.running"), events()
        assert not js("state.flight.armed || state.director.armed")
        expect(loc("#directorHandback")).to_be_visible()
        expect(loc("#directorHandback")).to_have_value("standard")

    fresh(mobile=True)
    page.select_option("#directorLimit", "3")
    confirm(mobile=True)
    assert js("state.active && state.seen && state.phase === 'busy' && state.preview.running")
    assert js("state.director.left") == 1
    assert charges() == ["coach", "turn"]
    assert js("state.flight.view.rows.map(r => r.left)") == [59, 47.75]
    expect(loc("#directorUsage")).to_contain_text("8/10")
    session = js("state.session")
    click("#directorStep")
    assert "PostToolUse" in events()
    finish()
    assert charges() == ["coach", "turn", "turn"]
    assert events().count("UserPromptSubmit") == 1 and events().count("Stop") == 2
    assert js("state.phase === 'ready' && state.active")
    assert js("state.session") == session
    assert "오토파일럿" in js("api.screen")
    assert js("state.director.direction") not in js("api.screen")
    expect(loc("#directorLabel")).to_have_text("결과 확인")
    expect(loc("#directorStatus")).to_have_text("프로젝트 위임 꺼짐 · 확인 필요")
    expect(loc("#directorLast")).to_contain_text(js("state.preview.last"))
    assert js("state.preview.last") in js("api.screen")
    expect(loc("#directorUsage")).to_contain_text("7/10")
    click("#close")
    expect(loc("#lensStream")).to_contain_text("guide.md")
    # The terminal timeline and both quota views must describe the same run.
    expect(loc("#autopilot")).to_contain_text("51%")
    click("#subscriptions")
    expect(loc("#subPanel")).to_contain_text("51%")
    expect(loc("#subPanel")).to_contain_text("81%")
    click("#close")
    # Returning through the tour must reuse the same project and preserve its charges.
    page.set_viewport_size({"width": 1440, "height": 960})
    click("#openSessions")
    loc(".sessionRow").filter(has_text="ledger-api").locator(".sessionSwitch").click()
    # Same Gmail observation, separately scoped approval history and project budget.
    assert js("state.flight.view.rows.map(r => r.left)") == [51, 45.75]
    assert not js("state.director.armed || state.director.history.length")
    assert charges() == []
    click("#demoLabel")
    click("#tourDirector")
    expect(loc("#directorPanel")).to_be_visible()
    assert js("api.worklist().then(list => list.items.length)") == 4
    assert js("state.session") == session
    assert len(charges()) == 3
    print("PASS mobile trial, terminal events, single session, capped follow-up, no double spend")

    fresh("cold")
    assert js("state.flight.view.level") == "unknown"
    expect(loc("#directorBrief")).to_be_disabled()
    expect(loc("#directorStart")).not_to_be_visible()
    expect(loc("#directorUsage")).to_contain_text("미확인")
    # A context switch during confirmation must discard the pending approval.
    owner = js("api.id")
    click("#directorConnect")
    expect(loc("#directorConsent")).to_be_visible()
    js("api.switchWork({ id: 'demo-0' })")
    expect(loc("#directorConsent")).to_have_count(0)
    js("id => api.switchWork({ id })", owner)
    assert not js("state.session || state.active || state.director.armed")
    assert not charges()
    click("#director")
    confirm("Connect")
    page.wait_for_function("() => state.active && state.flight.view.level === 'normal'")
    assert charges() == [] and "UserPromptSubmit" not in events()
    confirm()
    assert js("state.phase === 'ready' && state.director.armed && !state.preview.running")
    assert charges() == ["coach"]
    click("#close")
    prompt = loc("#demoInput")
    prompt.fill("링크 한 개를 검토해 줘.")
    prompt.press("Enter")
    page.wait_for_function("() => state.preview.running")
    click("#interrupt")
    assert "Interrupt" in events()
    assert not js("state.director.armed || state.flight.armed || state.preview.running")
    assert js("state.phase") == "ready"
    assert charges() == ["coach"]
    print("PASS protected cold connection, direct input and terminal interruption")

    fresh("cold")
    confirm("Connect")
    assert js("state.active && state.phase === 'ready'")
    loc("#directorLevel").press("ArrowLeft")
    expect(loc("#directorLevel")).to_have_value("3")
    click("#directorSave")
    page.wait_for_function("() => state.director.level === 3")
    # A one-call grant ends with the briefing, before the session attaches.
    page.select_option("#directorLimit", "1")
    confirm(handback="edit")
    assert charges() == ["coach"] and "UserPromptSubmit" not in events()
    assert not js("state.director.armed || state.flight.armed || state.preview.running")
    expect(loc("#directorHandback")).to_be_visible()
    expect(loc("#directorHandback")).to_have_value("standard")

    # The manual turn belongs to the user. Only this grant's briefing is charged.
    page.select_option("#directorLimit", "5")
    scenario("failure")
    confirm(handback="failure")
    assert js("state.director.attached && state.flight.armed && state.phase === 'ready'")
    assert charges() == ["coach", "coach"]
    click("#close")
    prompt.fill("검증 결과를 확인해 줘.")
    prompt.press("Enter")
    page.wait_for_function("() => state.preview.running")
    click("#director")
    finish()
    assert events().count("PostToolUseFailure") == 1 and events().count("Stop") == 1
    assert charges() == ["coach", "coach"]
    assert js("state.director.history[0].trace.grant") == {"used": 1, "limit": 5}
    expect(loc("#directorImpact")).to_be_visible()
    expect(loc("#directorImpact")).to_have_text("위임 1/5회 차감")
    expect(loc("#directorReviewChanges")).to_be_visible()
    expect(loc("#directorReason, #directorNote").filter(has_text="도구 오류").first).to_be_visible()
    print("PASS one-call reset and low-risk manual turn handback without an automatic follow-up")

    fresh("limited")
    assert js("state.flight.view.level") == "limited"
    expect(loc("#directorBrief")).to_be_disabled()
    confirm()
    assert js("state.director.armed && state.preview.waiting && !state.active")
    active = loc("#directorStatus").inner_text()
    assert "완전 자율" in active and "한도 대기" in active and "5회 남음" in active
    loc("#directorLevel").press("Home")
    expect(loc("#directorLevelName")).to_have_text("관찰")
    expect(loc("#directorLevelLabel")).to_have_text("개입 범위 초안")
    expect(loc("#directorStatus")).to_have_text(active)
    expect(loc("#directorTerms")).to_contain_text("기존 위임을 해제")
    click("#directorReset")
    expect(loc("#directorLevelLabel")).to_have_text("승인한 개입 범위")
    expect(loc("#directorLevelName")).to_have_text("완전 자율")
    assert js("state.routing.locked && api.inspect().routing.locked")
    assert not events() and not charges()
    expect(loc("#start")).to_be_disabled()
    assert js("() => { try { api.start(); return false } catch { return true } }")
    assert not events() and not charges()
    scenario("normal")
    page.wait_for_function("() => state.preview.running")
    assert charges() == ["coach", "turn"] and events().count("SessionStart") == 1
    click("#directorStop")
    assert js("state.preview.running && !state.director.armed")
    finish()
    assert events().count("Stop") == 1
    assert charges() == ["coach", "turn"]
    scenario("limited")
    scenario("normal")
    assert js("state.flight.view.rows.map(r => r.left)") == [59, 47.75]
    print("PASS quota hold, fresh reading, operator handback and debit preservation")

    fresh("approval")
    confirm()
    finish()
    assert js("state.phase === 'approval' && state.director.decision.consensus")
    assert events()[-1] == "PermissionRequest"
    assert charges() == ["coach", "turn"]
    expect(loc("#directorBrief")).to_be_disabled()
    expect(loc("#directorArm")).to_be_disabled()
    click("#close")
    prompt.fill("/deny")
    prompt.press("Enter")
    page.wait_for_function("() => state.phase === 'ready'")
    assert not js("state.director.armed || state.preview.running")
    assert charges() == ["coach", "turn"]
    print("PASS permission boundary and explicit denial")

    fresh("failure")
    confirm()
    finish()
    assert events().count("PostToolUseFailure") == 1
    assert events().count("Stop") == 2 and events().count("UserPromptSubmit") == 1
    assert "실패 원인" in js("api.screen")
    assert charges() == ["coach", "turn", "turn"]

    # Both early returns skip the diagnostic. A read-only turn must still
    # advance, and a successful edit alone must not trip the error-only rule.
    for rule in ["failure", "edit"]:
        fresh("failure")
        confirm(handback=rule)
        finish()
        assert events().count("PostToolUseFailure") == 1 and events().count("Stop") == 1
        assert charges() == ["coach", "turn"]
        assert js("state.phase === 'ready' && state.active && state.director.needsReview")
        expect(loc("#directorReason, #directorNote").filter(has_text="도구 오류").first).to_be_visible()
        assert "실패 원인 한 가지 확인" not in js("api.screen")

    fresh("editing")
    confirm(handback="failure")
    finish()
    assert charges() == ["coach", "turn", "turn", "turn"]
    assert events().count("Stop") == 3 and "PostToolUseFailure" not in events()

    fresh("editing", mobile=True)
    confirm(handback="edit", mobile=True)
    # Inspect the signal while the editing turn is still running, before Stop.
    for _ in range(4):
        if js("state.director.handbackCue"):
            break
        loc("#directorStep").evaluate("b => b.click()")
    assert js("state.flight.armed && state.director.armed && state.preview.running")
    expect(loc("#autopilot .flightNext")).to_have_text("이번 턴 뒤 인계 · 자동 후속 없음")
    pilot = js("async () => (await api.worklist()).items.find(p => p.id === api.id)")
    assert pilot["pilot"]["returning"] and pilot["pilot"]["left"] == 2
    assert pilot["reserved"] == 0
    finish()
    assert events().count("Stop") == 2 and events().count("UserPromptSubmit") == 1
    assert charges() == ["coach", "turn", "turn"]
    assert js("state.phase === 'ready' && state.active && state.director.needsReview")
    assert js("state.director.history[0].trace.grant") == {"used": 3, "limit": 5}
    expect(loc("#directorImpact")).to_have_text("위임 3/5회 차감")
    expect(loc("#directorReason, #directorNote").filter(has_text="편집 도구").first).to_be_visible()
    click("#directorReviewChanges")
    expect(loc("#git")).to_be_visible()
    assert charges() == ["coach", "turn", "turn"]
    assert not js("state.flight.armed || state.director.armed")
    print("PASS edit and failure handback, preserved allowance and local file review")

    fresh("stalled")
    confirm()
    finish()
    assert events().count("Stop") == 1 and "PostToolUse" not in events()
    assert charges() == ["coach", "turn"]
    # Default path, no field changes or accelerations. A spare call is not a reason to loop.
    fresh()
    confirm()
    page.wait_for_function("() => !state.preview.running && !state.director.armed", timeout=20000)
    assert charges() == ["coach", "turn", "turn", "turn"]
    assert events().count("Stop") == 3 and events().count("UserPromptSubmit") == 1
    expect(loc("#directorLast")).to_contain_text("외부 링크 1개 미검증")
    expect(loc("#directorLabel")).to_contain_text("결과 확인")
    expect(loc("#directorStatus")).to_contain_text("확인 필요")
    expect(loc("#directorUsage")).to_contain_text("6/10")
    assert "외부 링크 1개 미검증" not in js("JSON.stringify(state.events)")
    click("#directorFollow")
    expect(loc("#lensStream")).to_contain_text("외부 링크 1개 미검증")
    print("PASS timed default run, terminal result, handback and metadata isolation")
    fresh()
    confirm()
    js("() => { window.trialRef = api; return api.switchWork({id: 'demo-0'}) }")
    page.wait_for_function("() => state.name === 'ledger-api'")
    assert not js("state.director.direction || state.director.armed")
    js("() => { for (let i=0; i<12 && trialRef.inspect().preview.running; i++) trialRef.previewStep() }")
    page.wait_for_function("() => state.flight.view.rows[0].left === 43")
    assert not charges() and js("trialRef.inspect().policy.charges.length") == 4
    assert js("state.otherQuota.rows[0].left") == 81
    assert "docs/guide.md" not in js("api.screen")
    print("PASS background usage reaches the foreground project without sharing its grant or output")
    assert page.context.pages == [page]
    assert requests == [url] * 13 and not errors, (requests, errors)
    print("PASS single diagnostic on failure, idle loop prevention and offline boundaries")
    browser.close()
