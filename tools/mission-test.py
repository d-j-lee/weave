"""Project owner workflow from the work page to a recovered grant and a human decision."""
import os
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

url = (Path(__file__).resolve().parents[1] / "dist" / "Weave-Preview.html").as_uri()
with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.environ.get('WEAVE_TEST_CHROMIUM'))
    page = browser.new_page(viewport={"width": 390, "height": 844}, offline=True, locale="ko-KR",
                            has_touch=True, is_mobile=True)
    page.set_default_timeout(12000)
    loc, tap, js = page.locator, page.tap, page.evaluate
    errors, requests = [], []
    page.on("request", lambda r: requests.append(r.url))
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)

    def fits(width):
        page.set_viewport_size({"width": width, "height": 844})
        if loc("#forecastMeter").is_visible():
            # A global .empty panel style once expanded unused cells by 18% at each edge.
            assert 0 < loc("#forecastMeter").bounding_box()["height"] <= 8
        for name in ["body", "#monitor", "#directorPanel", "#directorControls", "#directorForecast",
                     "#directorReflection", "#directorHistory", "#mission", "#missionDetail"]:
            if loc(name).is_visible():
                dims = loc(name).evaluate("el => [el.clientWidth, el.scrollWidth]")
                assert dims[1] <= dims[0]+2, (name, width, dims)

    def ledger():
        return js("[state.policy.charges.map(c=>c.kind), state.director.history.length, state.seq]")

    def follow_decision(signal, target):
        before = ledger()
        tap("#inbox")
        expect(loc("#scopeHere")).to_have_attribute("aria-pressed", "true")
        rows = loc("#inboxRows .issue")
        expect(rows).to_have_count(1)
        expect(rows).to_have_attribute("data-issue", signal)
        title = rows.locator("strong").inner_text()
        tap("#scopeAll")
        page.select_option("#queueProject", label=js("state.name"))
        expect(rows).to_have_count(1)
        expect(rows).to_have_attribute("data-issue", signal)
        expect(rows.locator("strong")).to_have_text(title)
        tap("#scopeHere")
        rows.tap()
        expect(loc(target)).to_be_visible()
        assert ledger() == before
        tap("#close")

    page.goto(url)
    loc("#lensStream .has-fail").first.wait_for()
    tap("#missionExpand")
    expect(loc("#missionDetail")).to_be_visible()
    expect(loc("#missionLeft")).to_contain_text("동시 요청")
    tap("#missionExpand")
    tap("#tryDirector")
    expect(loc("#forecastSteps")).to_contain_text("최대 4턴")
    before = ledger()
    page.select_option("#directorLimit", "1")
    expect(loc("#forecastReason")).to_contain_text("상한 1회")
    page.select_option("#directorLimit", "5")
    loc("#directorDirection").fill("운영 서버에 배포")
    expect(loc("#forecastReason")).to_contain_text("영향")
    assert ledger() == before
    tap("#directorReset")
    expect(loc("#forecastSteps")).to_contain_text("최대 4턴")
    page.select_option("#directorScenario", "limited")
    expect(loc("#directorBrief")).to_be_disabled()
    tap("#directorArm")
    tap("#directorConfirm")
    page.wait_for_function("() => state.director.armed && state.director.waiting")
    hold = ledger()
    assert not hold[0]
    expect(loc("#directorStatus")).to_contain_text("한도 대기")
    expect(loc("#forecastReason")).to_contain_text("승인 만료 이후")
    expect(loc("#directorConnect")).not_to_be_visible()
    tap("#directorResolve")
    expect(loc("#directorQuota")).to_have_attribute("open", "")
    expect(loc("#directorWindows")).to_contain_text("5시간")
    expect(loc("#directorWindows")).to_contain_text("7일")
    expect(loc("#directorWindows")).to_contain_text("24시간")
    expect(loc("#directorCap")).to_be_disabled()
    for w in [320, 390, 740, 1024, 1440]:
        fits(w)
    tap("#close")
    expect(loc("#missionLabel")).to_have_text("한도 대기")
    follow_decision("directorExpiry", "#directorWindows")
    tap("#missionAction")
    expect(loc("#directorQuota")).to_have_attribute("open", "")
    assert ledger() == hold
    assert js("state.director.armed && !state.flight.armed")
    tap("#directorStop")
    expect(loc("#directorCap")).to_be_enabled()
    page.select_option("#directorScenario", "interrupted")
    before = ledger()
    fits(390)
    tap("#directorArm")
    expect(loc("#directorConsent")).to_be_visible()
    assert ledger() == before
    tap("#directorConfirm")
    page.wait_for_function("() => !!state.director.interruption")
    expect(loc("#directorCheckpoint")).to_contain_text("2회 차감")
    expect(loc("#directorLabel")).to_contain_text("중단")
    expect(loc("#forecastLabel")).to_have_text("중단된 위임")
    expect(loc("#forecastSteps")).to_contain_text("2/5회")
    expect(loc("#forecastMeter .spent")).to_have_count(2)
    assert not js("state.active || state.flight.armed || state.director.armed || state.preview.running")
    assert ledger()[0] == ["coach", "turn"]
    last = ledger()
    for w in [320, 390, 740, 1024, 1440]:
        fits(w)
    tap("#close")
    expect(loc("#missionLabel")).to_contain_text("중단")
    follow_decision("director", "#directorRecovery")
    tap("#missionAction")
    expect(loc("#directorRecovery")).to_be_visible()
    assert ledger() == last
    for button, section in [("#directorChanges", "#git"), ("#directorChecks", "#validation")]:
        tap(button)
        expect(loc("#directorPanel")).not_to_be_visible()
        expect(loc(section)).to_be_visible()
        tap("#missionAction")
        expect(loc("#directorRecovery")).to_be_visible()
        assert ledger() == last
    tap("#directorInspect")
    expect(loc("#directorHistory")).to_have_attribute("open", "")
    tap("#close")
    tap("#missionExpand")
    tap("#missionDecide")
    note = "인계대조 207 · 변경 파일을 확인한 뒤 재개한다."
    loc("#reflectReason").fill(note)
    page.select_option("#reflectChoice", "verify")
    page.select_option("#reflectImpact", "high")
    expect(loc("#reflectSave")).to_be_enabled()
    js("api.note('추가된 사실')")
    expect(loc("#reflectSave")).to_be_disabled()
    expect(loc("#reflectReason")).to_have_value(note)
    tap("#reflectRefresh")
    expect(loc("#reflectSave")).to_be_enabled()
    tap("#reflectSave")
    expect(loc("#directorRecovery")).to_be_visible()
    expect(loc("#reflectPrivacy")).to_contain_text("중단 지점은 남습니다")
    expect(loc("#directorEntries details").first).to_contain_text(note)
    assert js("!!state.director.interruption && !state.active && !state.director.armed")
    assert js("state.director.history[0].choice") == "추가 검증 필요"
    assert js("state.director.history[0].impact") == "high"
    assert note not in js("JSON.stringify([state.events,api.screen,state.tasks,state.goal])")
    assert note not in js("api.worklist().then(x=>JSON.stringify(x))")
    loc("#historySearch").fill("인계대조")
    expect(loc("#directorEntries details")).to_have_count(1)
    page.select_option("#historyKind", "pilot")
    expect(loc("#directorEntries details")).to_have_count(0)
    expect(loc("#directorEntries")).to_contain_text("일치하는")
    tap("#historyClear")
    assert loc("#directorEntries details").count() == last[1]+1
    expect(loc("#directorDefer")).to_have_text("중단 확인")
    tap("#directorDefer")
    expect(loc("#directorRecovery")).not_to_be_visible()
    assert not js("state.director.interruption || state.active || state.director.armed")
    assert js("state.director.history[0].choice") == "중단 확인"
    tap("#directorReflection > summary")
    loc("#reflectReason").fill("유지할 입력")
    for w in [1440, 740, 390, 320]:
        fits(w)
    assert ledger()[0] == last[0]
    assert requests == [url] and not errors, (requests, errors)
    print("PASS mobile navigation, live projections, interrupted delegation, no replay, scoped reasons, search and five widths")
    browser.close()
