"""Follow automatic turns from the offline hook fixture to feedback and the next grant."""
import os
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


url = (Path(__file__).resolve().parents[1] / "dist" / "Weave-Preview.html").as_uri()

with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.environ.get("WEAVE_TEST_CHROMIUM"))
    page = browser.new_page(viewport={"width": 1440, "height": 960}, offline=True, has_touch=True)
    page.set_default_timeout(7500)
    errors, requests = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.on("request", lambda r: requests.append(r.url))
    loc, js, click = page.locator, page.evaluate, page.click
    summary = loc("#directorAdaptation > summary")
    samples = loc("#adaptSamples > li")
    pause = loc("#adaptPause")
    follow = loc("#adaptFollow")

    def fresh():
        page.goto(url)
        loc("#lensStream .has-fail").first.wait_for()
        click("#tryDirector")
        summary.click()
        expect(loc("#adaptMode")).to_have_text("자동 적용")
        expect(samples).to_have_count(0)

    def charges():
        return js("state.policy.charges.map(c => c.kind)")

    def approve():
        spent = charges()
        click("#directorArm")
        expect(loc("#directorConsent")).to_be_visible()
        assert charges() == spent
        click("#directorConfirm")
        page.wait_for_function("() => state.director.armed && state.director.attached && !state.director.busy")
        expect(pause).to_be_disabled()

    def finish():
        js("""() => {
            for (let i = 0; i < 12 && api.inspect().preview.running; i++) api.previewStep();
        }""")
        page.wait_for_function("() => !state.preview.running && !state.director.armed")
        assert not js("state.flight.armed")

    def rate(value):
        return samples.first.locator("[data-rating=" + value + "]")

    def learning(mode):
        click("#adaptSettings")
        page.select_option("#learnMode", mode)
        page.wait_for_function("v => state.learning.mode === v", arg=mode)
        click("#close")
        click("#director")
        summary.click()

    page.clock.install()
    fresh()
    approve()
    assert charges() == ["coach", "turn"]
    finish()
    spent = ["coach", "turn", "turn", "turn"]
    assert charges() == spent
    expect(samples).to_have_count(3)
    assert js("""state.director.adaptation.samples.map(s => [s.slot,s.tools,s.errors])""") == [
        ["follow", 1, 0], ["follow", 2, 0], ["first", 2, 0]
    ]
    assert js("state.director.adaptation.follow.count") == 1
    expect(follow).to_have_attribute("data-policy", "baseline")
    first_id = js("state.director.adaptation.samples[0].id")
    assert str(first_id) not in loc("#directorAdaptation").inner_html()
    for width in (1440, 740, 320, 390):
        page.set_viewport_size({"width": width, "height": 844})
        for selector in ("#body", "#directorAdaptation", "#adaptPlans", "#adaptSamples"):
            assert loc(selector).evaluate("e => e.scrollWidth <= e.clientWidth + 2"), (width, selector)

    # A saved correction uses a stable id even as new records move the original.
    js("""() => {
        window.oldRate = $('adaptSamples').querySelector('[data-rating=helpful]');
        window.oldPause = $('adaptPause');
    }""")
    rate("timing").tap()
    expect(follow).to_have_attribute("data-policy", "hold")
    expect(loc("#forecastSteps")).to_have_text("지금은 자동 요청 없음")
    expect(rate("timing")).to_have_attribute("aria-pressed", "true")
    revision = js("state.director.revision")
    js("oldRate.dispatchEvent(new MouseEvent('click')); oldPause.dispatchEvent(new MouseEvent('click'))")
    assert js("state.director.revision") == revision
    rate("intensity").press("Enter")
    expect(rate("intensity")).to_be_focused()
    expect(follow).to_have_attribute("data-policy", "single")
    expect(loc("#forecastSteps")).to_have_text("브리핑 1회 · 일반 최대 1턴")
    rate("none").tap()
    expect(rate("none")).to_be_disabled()
    expect(follow).to_have_attribute("data-policy", "baseline")
    rate("direction").tap()
    expect(follow).to_have_attribute("data-policy", "inspect")
    expect(loc("#forecastSteps")).to_have_text("브리핑 1회 · 짧은 확인 1턴")
    assert js("state.director.history[0].rating") == {"id": first_id, "value": "direction"}
    expect(samples).to_have_count(3)
    pause.tap()
    expect(pause).to_have_text("적용 재개")
    expect(loc("#adaptSummary")).to_contain_text("미적용")
    assert not js("state.director.adaptation.enabled")
    pause.tap()
    expect(pause).to_have_text("적용 보류")
    assert js("state.director.adaptation.enabled")
    print("PASS three automatic turns, one follow-up vote, stale controls and reversible assessments")

    # Reading an excluded original must not clear a search, draft or its selection.
    page.fill("#directorDirection", "저장 전 작업 방향")
    expect(pause).to_be_disabled()
    expect(rate("none")).to_be_disabled()
    click("#directorReset")
    click("#directorReflection > summary")
    page.fill("#reflectReason", "작성 중인 한글 판단")
    js("$('reflectReason').setSelectionRange(2, 6)")
    expect(loc("#adaptSettings")).to_be_disabled()
    expect(rate("none")).to_be_disabled()
    click("#directorHistory > summary")
    page.fill("#historySearch", "일치하지 않는 검색어")
    expect(loc("#directorEntries details")).to_have_count(0)
    samples.first.get_by_role("button", name="결과 기록 열기").tap()
    original = loc("#directorEntries details[open]")
    expect(original.locator("summary")).to_be_focused()
    expect(original.locator(".adaptVerdict")).to_contain_text(js("WeaveIntervention.ratings.direction"))
    expect(original).to_contain_text("직전 자동 요청 결과")
    expect(original).to_contain_text("도구 사용 1회")
    assert original.evaluate("e => state.director.history[e.position].effect.id") == first_id
    expect(loc("#historySearch")).to_have_value("일치하지 않는 검색어")
    expect(loc("#reflectReason")).to_have_value("작성 중인 한글 판단")
    assert js("[$('reflectReason').selectionStart,$('reflectReason').selectionEnd]") == [2, 6]
    page.fill("#reflectReason", "")
    click("#historyClear")
    assert charges() == spent and not js("state.director.armed")
    print("PASS touch layout, source identity across filters, Korean draft and selection")

    # A fresh grant on the same session waits for the user's turn. The adaptive
    # request checks once, then stops without counting the user's input as a vote.
    page.set_viewport_size({"width": 1440, "height": 960})
    approve()
    assert charges() == spent + ["coach"]
    expect(rate("none")).to_be_disabled()
    click("#close")
    page.fill("#demoInput", "링크 한 개를 검토해 줘.")
    page.press("#demoInput", "Enter")
    page.wait_for_function("() => state.preview.running")
    finish()
    spent += ["coach", "turn"]
    assert charges() == spent
    click("#director")
    summary.click()
    expect(samples).to_have_count(4)
    assert js("state.director.adaptation.samples[0].style") == "inspect"
    assert "변경 없이 한 가지 확인 후 인계" in js("api.screen")
    expect(samples.first).to_contain_text("확인 요청")
    learning("observe")
    expect(loc("#adaptMode")).to_have_text("관찰만")
    expect(pause).not_to_be_visible()
    rate("timing").click()
    expect(follow).to_have_attribute("data-policy", "hold")
    expect(loc("#adaptSummary")).to_contain_text("미적용")
    assert not js("state.director.adaptation.enabled || state.director.decision.adjustment")

    learning("off")
    expect(samples).to_have_count(0)
    expect(pause).not_to_be_visible()
    assert not js("state.director.adaptation.enabled || state.director.decision.adjustment")
    learning("observe")
    expect(samples).to_have_count(4)

    # Expiry changes the current assessment without modifying the original record.
    samples.first.get_by_role("button", name="결과 기록 열기").click()
    verdict = original.locator(".adaptVerdict")
    expect(verdict).to_have_text(js("WeaveIntervention.ratings.timing"))
    revision = js("state.director.revision")
    page.clock.set_system_time(js("new Date(Date.now() + 30 * 86400000 + 60000).toISOString()"))
    js("api.previewScenario('normal')")
    expect(samples).to_have_count(0)
    expect(verdict).to_have_text("현재 집계 대상 아님")
    expect(original.locator("summary")).to_be_focused()
    assert js("state.director.revision") == revision
    assert charges() == spent
    print("PASS one narrower follow-up, no manual vote, live expiry, observe and off")

    fresh()
    page.select_option("#directorScenario", "approval")
    approve()
    finish()
    assert js("state.phase") == "approval"
    expect(pause).to_be_disabled()
    expect(loc("#directorArm")).to_be_disabled()
    expect(samples).to_have_count(0)
    assert charges() == ["coach", "turn"]
    assert requests == [url, url] and not errors, (requests, errors)
    print("PASS permission handback, no synthetic outcome or further charge, offline isolation")
    browser.close()
