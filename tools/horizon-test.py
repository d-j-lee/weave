"""Exercise the offline continuation forecast and decision history after npm run preview."""
import os
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.environ.get("WEAVE_TEST_CHROMIUM"))
    page = browser.new_page(viewport={"width": 1440, "height": 920}, offline=True)
    page.set_default_timeout(7000)
    errors, requests = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("console", lambda msg: errors.append(msg.text) if msg.type == "error" else None)
    page.on("request", lambda request: requests.append(request.url))
    url = (Path(__file__).resolve().parents[1] / "dist" / "Weave-Preview.html").as_uri()
    page.goto(url)
    loc, click, js = page.locator, page.click, page.evaluate
    loc("#lensStream .has-fail").first.wait_for()
    assert js("typeof window.desk === 'undefined'")
    unsent = "미전송 입력 · 복귀 전 확인"
    page.fill("#demoInput", unsent)
    snapshot = js("[api.inspect(), api.screen]")
    panel = loc("#flightPanel")
    forecast = panel.locator("#flightHorizon")
    scope = loc("#flightScope")
    scenario = loc("#flightScenario")
    maximum = loc("#flightMax")
    reserve = loc("#flightReserve")
    fallback = loc("#flightFallback")
    history = loc("#flightHistory")
    evidence = history.locator("#flightEvidence")

    def fits(*selectors):
        for query in ("#dialog", "#body", "#actions", "#flightPanel", "#flightHorizon", *selectors):
            gap = loc(query).evaluate("e => e.scrollWidth - e.clientWidth")
            assert gap <= 2, (page.viewport_size, query, gap)

    def check(normal, short, stop):
        expect(forecast).to_be_visible()
        expect(forecast).to_have_attribute("data-normal", str(normal))
        expect(forecast).to_have_attribute("data-short", str(short))
        expect(forecast).to_have_attribute("data-stop", stop)
        fits()

    def unchanged():
        expect(loc("#demoInput")).to_have_value(unsent)
        assert js("[api.inspect(), api.screen]") == snapshot
        assert requests == [url] and not errors, (requests, errors)

    expect(loc("html")).to_have_attribute("data-theme", "light")
    click("#autopilot")
    check(3, 0, "approval")
    expect(panel.locator(".flightLeft h3")).to_have_text("세션 위임 꺼짐")
    expect(scope).to_contain_text("예측 전용")
    expect(forecast).to_contain_text("실험 예산 12회")
    expect(forecast).not_to_contain_text("프로젝트 잔여")
    expect(loc("#flightSubmit")).to_have_attribute("aria-describedby", "flightScope")
    maximum.select_option("1")
    check(1, 0, "approval")
    # 68% remaining, learned 14 points per normal turn and a 15% reserve.
    # After three normal turns only a single short check fits.
    maximum.select_option("12")
    check(3, 1, "short")
    expect(scope).to_contain_text("후속 최대 12회")
    scenario.select_option("1")
    check(0, 1, "short")
    # Exactly 21% left against 18% reserve plus 3 points is insufficient.
    reserve.fill("18")
    check(0, 0, "wait")
    expect(scope).to_contain_text("안전 여유 18%")
    reserve.fill("4")
    expect(scope).to_contain_text("5~50")
    expect(loc("#flightSubmit")).to_be_disabled()
    reserve.fill("15")
    check(0, 1, "short")
    for step, reason in [("2", "wait"), ("3", "unknown"), ("5", "wait")]:
        scenario.select_option(step)
        check(0, 0, reason)
    scenario.select_option("6")
    fallback.fill("")
    check(0, 0, "failed")
    fallback.fill("실패한 입력 한 건만 확인")
    check(0, 1, "short")
    click("#flightSubmit")
    expect(loc(".flightOutput")).to_contain_text("실패한 입력 한 건만 확인")
    click("#close")
    unchanged()
    print("PASS learned forecast, approval cap, exact safety margin, reset and recovery instruction")

    # An unsent peer review can be released before reset. Both the live
    # estimate and the submitted example must distinguish it from usage.
    click("#autopilot")
    loc("#flightWake").check()
    loc("#flightDays").select_option("7")
    loc("#flightCycles").select_option("3")
    expect(scope).to_contain_text("7일")
    expect(scope).to_contain_text("자동 복귀 최대 3회")
    loc("#flightWake").press("Space")
    expect(scope).to_contain_text("1일")
    expect(scope).to_contain_text("자동 복귀 꺼짐")
    loc("#flightWake").press("Space")
    reserve.fill("25")
    scenario.select_option("2")
    check(0, 0, "wait")
    expect(forecast).to_contain_text("복귀 후보")
    scenario.select_option("9")
    check(0, 0, "wait")
    expect(forecast).not_to_contain_text("복귀 후보")
    expect(forecast).to_contain_text("협업 보호분")
    click("#flightSubmit")
    expect(loc("#dialog")).not_to_contain_text("복귀 후보")
    expect(loc("#dialog small")).to_contain_text("협업 보호분")
    click("#close")
    unchanged()
    print("PASS temporary team hold suppresses wake candidates in both forecasts")

    def replay():
        click("#autopilot")
        expect(maximum).to_have_value("3")
        expect(reserve).to_have_value("15")
        scenario.select_option("8")
        expect(history).to_be_visible()
        details = []
        for kind in ("normal", "cooldown", "probe", "resume"):
            event = history.locator(f'button[data-kind="{kind}"]').first
            expect(event).to_be_visible()
            event.focus()
            page.keyboard.press("Enter")
            expect(evidence).to_be_visible()
            text = evidence.inner_text().strip()
            assert text and text not in details, (kind, text)
            details.append(text)
            fits("#flightHistory", "#flightEvidence")
        scenario.select_option("0")
        expect(history).to_be_hidden()
        check(3, 0, "approval")
        click("#close")
        unchanged()

    replay()
    click("#theme")
    expect(loc("html")).to_have_attribute("data-theme", "dark")
    page.set_viewport_size({"width": 390, "height": 740})
    replay()
    print("PASS keyboard history, distinct decision evidence, mobile dark layout and no side effects")

    # The project may finish while an independent simulation still contains a Korean draft.
    page.clock.install()
    click("#director")
    click("#directorTry")
    page.clock.pause_at(js("new Date(Date.now() + 5000).toISOString()"))
    page.select_option("#directorLimit", "3")
    click("#directorArm")
    click("#directorConfirm")
    expect(loc("#directorConsent")).to_have_count(0)
    page.wait_for_function("() => state.director.busy && state.policy.charges.length === 1")
    page.clock.run_for(1000)
    page.wait_for_function("() => state.preview.running")
    click("#directorFlight")
    expect(panel.locator(".flightLeft h3")).to_have_text("프로젝트 위임에 연결")
    draft = loc("#flightDirection")
    draft.fill("확인 중인 한글 초안")
    draft.dispatch_event("keydown", {"key": "Enter", "isComposing": True})
    page.clock.run_for(18000)
    assert not js("state.director.armed || state.flight.armed || state.preview.running")
    expect(panel.locator(".flightLeft h3")).to_have_text("세션 위임 꺼짐")
    expect(draft).to_have_value("확인 중인 한글 초안")
    expect(draft).to_be_focused()
    assert requests == [url] and not errors, (requests, errors)
    print("PASS project handback preserves the simulation draft and focus")
    browser.close()
