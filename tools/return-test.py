"""After npm run preview. Exercise project return and bounded reads with no desktop APIs."""
from pathlib import Path
import os
from playwright.sync_api import sync_playwright

with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.environ.get("WEAVE_TEST_CHROMIUM"))
    page = browser.new_page(offline=True, viewport={"width": 1030, "height": 740})
    page.set_default_timeout(6500)
    errors, network = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("request", lambda req: network.append(req.url) if req.url.startswith("http") else None)
    page.goto((Path(__file__).resolve().parents[1] / "dist" / "Weave-Preview.html").as_uri())
    js, click = page.evaluate, page.click

    def wait(predicate, arg=None):
        for _ in range(100):
            if js(predicate, arg):
                return
            page.wait_for_timeout(40)
        raise AssertionError(predicate)

    def project(name):
        page.locator("#workList").get_by_text(name, exact=True).click()
        wait("name => state.name === name", arg=name)

    def palette(q):
        page.keyboard.press("Control+Shift+p")
        page.fill(".jumpSearch", q)

    def action(text):
        page.locator("#actions").get_by_text(text, exact=True).click()

    page.locator("#lensStream .has-fail").first.wait_for()
    js("document.querySelector('#lensBrief').scrollTop=9999")
    palette("클로드")
    assert page.locator(".jumpChoice[data-resume]").count() == 3
    page.fill(".jumpSearch", "ledger")
    page.keyboard.press("Enter")
    wait("document.querySelector('#lensBrief').scrollTop===0")
    assert page.locator("#lensBrief").bounding_box()["y"] >= 0
    before = js("state.read")
    js("window.ledgerFixture=api; void 0")
    project("identity-api")
    js("ledgerFixture.note('첫 구간의 결정')")
    project("ledger-api")
    assert "새 기록 1건" in page.inner_text("#returnStrip")
    project("storefront-web")
    js("ledgerFixture.note('두 번째 구간의 결정')")
    palette("ledger-api")
    page.keyboard.press("Shift+Enter")
    wait("state.name==='ledger-api'")
    assert "새 기록 2건" in page.inner_text("#returnStrip")
    click("#returnStrip")
    assert "판단 기록 추가 2회" in page.inner_text(".recapSteps")
    assert "다른 프로젝트" in page.inner_text(".recap")
    target = page.locator(".recapSteps button").last.get_attribute("data-seq")
    page.locator(".recapSteps button").last.click()
    page.locator('#timeline .eventTarget[data-seq="' + target + '"]').wait_for()
    assert js("state.read") == before
    print("PASS multiple departures before review, aliases, briefing focus and matching journal row")

    click("#returnStrip")
    page.locator("#actions").get_by_text("건 포함").click()
    snapshot = js("state.seq")
    js("api.note('읽는 동안 추가한 판단')")
    assert "1건 추가" in page.inner_text(".recapRefresh")
    assert "읽는 동안 추가한 판단" not in page.inner_text(".recap")
    click(".recapRead")
    wait("state.read===state.seq-1")
    assert js("state.read") == snapshot
    assert "새 기록 1건" in page.inner_text("#returnStrip")
    click("#returnStrip")
    assert "읽는 동안 추가한 판단" in page.inner_text(".recap")
    js("api.note('한 건 더 추가')")
    click(".recapRefresh")
    assert "한 건 더 추가" in page.inner_text(".recap")
    assert page.is_hidden(".recapRefresh")
    for width, height in [(390, 740), (1030, 700), (1440, 840)]:
        page.set_viewport_size({"width": width, "height": height})
        for query in ["#dialog", ".recap", "#actions"]:
            assert page.locator(query).evaluate("e=>e.scrollWidth<=e.clientWidth+1"), (width, query)
        rect = page.locator(".recapRead").bounding_box()
        assert rect["y"] >= 0 and rect["y"] + rect["height"] <= height
    click("#close")
    click("#mark")
    wait("state.seq===state.read")
    assert page.is_hidden("#returnStrip") and page.is_hidden("#returnInfo")
    print("PASS observed-only acknowledgement, live update, refresh, global mark and three widths")

    click("#subscriptions")
    action("세션 종료")
    click("#choose-codex")
    click("#close")
    for word in ["코덱스", "Codex"]:
        palette(word)
        assert "ledger-api" in page.inner_text(".jumpChoice[data-resume]")
        assert page.locator(".jumpChoice[data-resume]").count() == 1
        page.fill(".jumpSearch", "독립 검토 요청")
        assert page.locator(".jumpChoice").count() == 0
        page.keyboard.press("Escape")
    assert not errors and not network, (errors, network)
    print("PASS Codex aliases, conditional commands and offline isolation")
    browser.close()
