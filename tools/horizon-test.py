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
    maximum.select_option("1")
    check(1, 0, "approval")
    # 68% remaining, learned 14 points per normal turn and a 15% reserve.
    # After three normal turns only a single short check fits.
    maximum.select_option("12")
    check(3, 1, "short")
    scenario.select_option("1")
    check(0, 1, "short")
    # Exactly 21% left against 18% reserve plus 3 points is insufficient.
    reserve.fill("18")
    check(0, 0, "wait")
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
    browser.close()
