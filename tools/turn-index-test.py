"""Offline regression for the local, snapshot-bound turn view. Run after npm run preview."""
import os
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


url = (Path(__file__).resolve().parents[1] / "dist" / "Weave-Preview.html").as_uri()
with sync_playwright() as pw:
    b = pw.chromium.launch(executable_path=os.environ.get("WEAVE_TEST_CHROMIUM"))
    p = b.new_page(offline=True, has_touch=True, viewport={"width": 390, "height": 844}, locale="ko-KR")
    p.set_default_timeout(7500)
    errors, requests = [], []
    p.on("pageerror", lambda e: errors.append(str(e)))
    p.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    p.on("request", lambda req: requests.append(req.url))
    loc, js, tap = p.locator, p.evaluate, p.tap
    p.goto(url)
    loc("#lensStream .has-fail").first.wait_for()
    original = js("[state.seq, state.policy.charges, state.phase, state.criteria, state.director.history]")

    def write(lines, clear=False):
        js(r"""async ([rows,clear]) => {
          if(clear) term.reset()
          await new Promise(done=>term.write('\r\n'+rows.join('\r\n')+'\r\n',done))
          monitor.refresh()
        }""", [lines, clear])
        expect(loc("#tailLine")).to_contain_text(lines[-1])

    def fits():
        for selector in ["#monitor", "#progressTools", "#lensStream", "#dialog", "#turnSheet", ".turnList"]:
            assert loc(selector).evaluate("x=>x.scrollWidth <= x.clientWidth+2"), selector

    write(["❯ 재검증을 시작해 주세요", "● Bash(npm test -- concurrency)", "PASS 9 passed",
           "● 보류 · 실제 결제사에서도 확인할까요?"])
    expect(loc(".compressed .turnOutcome").first).to_contain_text("실패 단서")
    expect(loc("#storyHead")).to_contain_text("실패 → 통과 표시")
    p.fill("#findText", "Received")
    expect(loc("#storyHead")).to_contain_text("검색·분류")
    p.fill("#findText", "")
    loc("#findText").blur()
    expect(loc("#storyHead")).to_contain_text("실패 → 통과 표시")
    tap("#turnIndex")
    expect(loc(".turnItem")).to_have_count(2)
    for width in [320, 390, 760, 1024, 1440]:
        p.set_viewport_size({"width": width, "height": 844})
        fits()
    tap(".turnFilters [data-filter=cue]")
    expect(loc(".turnCue")).to_contain_text("실제 결제사")
    tap(".turnFilters [data-filter=retry]")
    expect(loc(".turnDelta")).to_have_text("실패 → 통과 표시")
    tap(".turnBefore")
    expect(loc("#turnSheet")).to_have_count(0)
    expect(loc(".expanded .block-head:focus")).to_contain_text("기대 1 / 실제 4")
    print("PASS keyboard focus, collapsed captions, restored search header and paired retry evidence")

    # A resize can reflow the terminal while the sheet is open. Return from
    # its pinned copy before writing another live fixture.
    if loc("#freezeTail").inner_text() == "실시간 복귀":
        tap("#freezeTail")

    # Older requests and repeated commands beyond the ordinary 50 groups.
    many = ["❯ 처음", "$ npm test", "PASS 3 passed", "↳ completed · 3", "배포를 보류합니다."]
    for i in range(800):
        many += ["❯ 점검 " + str(i), "● Read(src/module.ts)", "● 결과 없음"]
    many += ["❯ 요약", "● <img id='unsafe' src='about:blank'> 진행할까요?"]
    write(many, clear=True)
    loc("#turnIndex").focus()
    p.keyboard.press("Enter")
    expect(loc(".turnItem")).to_have_count(6)
    expect(loc(".turnPage")).to_contain_text("802")
    expect(loc("#unsafe")).to_have_count(0)
    p.get_by_role("button", name="이전", exact=True).click()
    expect(loc(".turnPage")).to_contain_text("796")
    tap(".turnFilters [data-filter=failure]")
    expect(loc(".turnItem")).to_have_count(1)
    expect(loc(".turnIssue")).to_contain_text("명령 종료 코드 3")
    tap(".turnFault")
    expect(loc("#lensStream .expanded")).to_contain_text("completed · 3")
    assert loc("#lensStream .output-block").count() <= 50
    tap(".returnLive")
    expect(loc("#tailLine")).to_contain_text("진행할까요?")
    print("PASS 802 prompts, six summaries per page, nonzero exit and bounded distant jump")

    # A terminal redraw may reuse old line IDs while the operator is reading.
    p.set_viewport_size({"width": 390, "height": 844})
    write(["❯ 대기", "$ npm test", "FAIL early", "↳ completed · 2", "검증을 보류합니다."], clear=True)
    tap("#turnIndex")
    write(["❯ 새 출력", "$ npm test", "PASS later", "↳ completed · 0", "새 요청을 입력하세요."], clear=True)
    tap(".turnIssue")
    expect(loc("#lensStream .expanded")).to_contain_text("FAIL early")
    expect(loc("#freezeTail")).to_have_text("실시간 복귀")
    expect(loc("#liveNote")).to_contain_text("고정됨 · 새 화면")
    expect(loc("#tailLine")).to_contain_text("검증을 보류합니다.")
    tap("#freezeTail")
    expect(loc("#lensStream .stepTitle").nth(1)).to_have_text("later")
    expect(loc("#liveNote")).not_to_contain_text("새 화면")
    tap("#turnIndex")
    p.keyboard.press("Escape")
    expect(loc("#turnSheet")).to_have_count(0)
    assert js("[state.seq, state.policy.charges, state.phase, state.criteria, state.director.history]") == original
    assert requests == [url] and not errors, (requests, errors)
    print("PASS changing screen preserves original evidence, no permission, approval or network effects")
    b.close()
