"""The offline desk shares the actual dialog and facts without opening a connection."""
import os
from pathlib import Path
import re
from playwright.sync_api import expect, sync_playwright

with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.environ.get("WEAVE_TEST_CHROMIUM"))
    page = browser.new_page(viewport={"width": 1360, "height": 860}, offline=True)
    page.set_default_timeout(5500)
    errors, requests = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("request", lambda r: requests.append(r.url))
    page.goto((Path(__file__).resolve().parents[1] / "dist/Weave-Preview.html").as_uri())
    loc = page.locator
    loc("#lensStream .has-fail").first.wait_for()
    page.click("#assistant")
    expect(loc(".asChoices button")).to_have_count(3)
    expect(loc(".asCard")).to_contain_text("1 / 3")
    for width in (1360, 1024, 760, 420, 390, 360, 320):
        page.set_viewport_size({"width": width, "height": 730})
        assert loc("header").evaluate("el => el.clientWidth >= el.scrollWidth")
        assert loc("#assistantPanel").evaluate("el => el.clientWidth >= el.scrollWidth")
    page.set_viewport_size({"width": 1360, "height": 860})
    page.click(".asDevices summary")
    expect(loc(".asDevices")).to_contain_text("외부 연결을 열지 않습니다")
    page.click(".asChoices button")
    loc("#assistantQuestion").fill("아니 두 번째")
    loc("#assistantQuestion").press("Enter")
    expect(loc(".asDecision")).to_contain_text("재현 먼저")
    loc("#assistantQuestion").fill("확정")
    page.click(".asChoices button")
    loc("#assistantQuestion").press("Enter")
    expect(loc(".asError")).to_contain_text("입력 중")
    expect(loc(".asDecision")).to_contain_text("초안 · 검증 범위 확인")
    loc("#assistantQuestion").clear()
    page.click(".asTransfer summary")
    page.get_by_text("공유 내용 보기", exact=True).click()
    prompt = loc(".asTransfer textarea").input_value()
    assert "ledger-api" not in prompt
    answer = re.search("WEAVE-[A-F0-9]{16}-3", prompt)[0]
    loc(".asTransfer input").fill(answer)
    page.get_by_text("초안으로 받기", exact=True).click()
    expect(loc(".asDecision")).to_contain_text("초안 · 근거 대조")
    page.click(".asDecision .primary")
    expect(loc("#assistant")).to_have_class(re.compile("pending"))
    page.click(".asDecision .primary")
    expect(loc("#evidencePicker")).to_be_visible()
    page.click("#close")
    page.click("#assistant")
    page.click(".asChoices button:nth-child(2)")
    page.click(".asDecision .primary")
    page.click(".asDecision .primary")
    expect(loc("#body textarea")).to_have_value(re.compile("코드를 수정하지 말고"))
    page.click("#close")
    page.click("#assistant")
    page.evaluate("state.goal += ' 변경'")
    page.click(".asDecision .primary")
    expect(loc(".asError")).to_be_visible()
    expect(loc(".asDecision .primary")).to_have_count(0)
    assert not errors, errors
    assert all(url.startswith(("file:", "data:", "blob:")) for url in requests), requests
    browser.close()
