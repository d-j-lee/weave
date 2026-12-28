"""Offline provider selection, quota, handoff, draft isolation and Korean IME checks."""
from pathlib import Path
import os
from playwright.sync_api import sync_playwright

with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.environ.get("WEAVE_TEST_CHROMIUM"))
    p = browser.new_page(offline=True, viewport={"width": 1440, "height": 920})
    p.set_default_timeout(6000)
    errors, requests = [], []
    p.on("pageerror", lambda e: errors.append(str(e)))
    p.on("request", lambda r: requests.append(r.url))
    p.goto((Path(__file__).resolve().parents[1] / "dist" / "Weave-Preview.html").as_uri())
    click = p.click
    def action(text):
        p.locator("#actions").get_by_text(text, exact=True).click()
    click("#subscriptions")
    assert p.is_disabled("#choose-codex")
    assert "68%" in p.inner_text("#subPanel") and "81%" in p.inner_text("#subPanel")
    action("세션 종료")
    click("#choose-codex")
    click("#checkSubscription")
    action("새 세션 시작")
    assert p.inner_text("#terminalProvider") == "Codex"
    p.fill("#demoInput", "내 입력 한글 조합")
    p.dispatch_event("#demoInput", "keydown", {"key":"Enter", "isComposing":True})
    assert p.input_value("#demoInput") == "내 입력 한글 조합"
    p.press("#demoInput", "Shift+Enter")
    assert "\n" in p.input_value("#demoInput")
    p.press("#demoInput", "Enter")
    p.wait_for_function("!document.querySelector('#demoInput').value")
    click("#subscriptions")
    action("인계문 검토")
    p.locator("#dialog textarea").fill("다음 검증만 진행")
    action("Codex 입력창에 넣기")
    assert p.input_value("#demoInput") == "다음 검증만 진행"
    assert "81%" in p.inner_text("#autopilot")
    click("#subscriptions")
    action("세션 종료")
    click("#choose-claude")
    action("최근 대화 이어가기")
    assert p.input_value("#demoInput") == ""
    assert "68%" in p.inner_text("#autopilot")
    click("#subscriptions")
    action("세션 종료")
    click("#choose-codex")
    action("최근 대화 이어가기")
    assert p.input_value("#demoInput") == "다음 검증만 진행"
    # Resuming kept the input. A fresh conversation needs a separate review.
    click("#stop")
    click("#start")
    assert p.input_value("#demoInput") == ""
    click("#priorInput")
    assert p.locator("#dialog textarea").input_value() == "다음 검증만 진행"
    # A key already in flight when the person chooses a conversation
    # cannot send the restored draft. A fresh Enter still works.
    p.evaluate("""() => {
        window.earlier = new KeyboardEvent('keydown', {key:'Enter', bubbles:true, cancelable:true});
        window.sends = 0;
        document.querySelector('#demoSubmit').addEventListener('click', () => sends++);
    }""")
    action("이 대화에서 쓰기")
    p.evaluate("document.querySelector('#demoInput').dispatchEvent(earlier)")
    assert p.evaluate("sends") == 0
    assert p.input_value("#demoInput") == "다음 검증만 진행"
    assert p.is_hidden("#priorInput")
    p.press("#demoInput", "Enter")
    p.wait_for_function("!document.querySelector('#demoInput').value")
    assert p.evaluate("sends") == 1
    click("#theme")
    click("#subscriptions")
    for width in (1440, 1180, 1030, 760, 390):
        p.set_viewport_size({"width": width, "height": 780})
        p.wait_for_timeout(100)
        result = p.evaluate("""['body','header','#dialog','#subPanel','#actions'].map(k=>{
            const e=document.querySelector(k);return [k,e.scrollWidth-e.clientWidth]})""")
        assert max(x[1] for x in result) < 2, (width, result)
    assert not errors and all(x.startswith("file:") for x in requests), (errors,requests)
    print("PASS provider switching, handoff review, IME, local draft isolation, five layouts, offline")
    browser.close()
