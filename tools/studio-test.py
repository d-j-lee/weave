"""Offline UI contract for the workspace, planning and evidence flows."""
import os
from pathlib import Path

from playwright.sync_api import sync_playwright

with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.environ.get("WEAVE_TEST_CHROMIUM"))
    p = browser.new_page(offline=True, viewport={"width": 1440, "height": 920})
    p.set_default_timeout(8000)
    errors, requests = [], []
    p.on("pageerror", lambda e: errors.append(str(e)))
    p.on("console", lambda m: errors.append(m.text[:220]) if m.type == "error" else None)
    p.on("request", lambda r: requests.append(r.url))
    p.goto((Path(__file__).resolve().parents[1] / "dist" / "Weave-Preview.html").as_uri())
    c, loc = p.click, p.locator

    def widths(*selectors):
        for w in [390, 760, 1030, 1280, 1920, 1440]:
            p.set_viewport_size({"width": w, "height": 780 if w < 1300 else 920})
            p.wait_for_timeout(120)
            for sel in ["body", "header", *selectors]:
                gap = loc(sel).evaluate("e=>e.scrollWidth-e.clientWidth")
                assert gap <= 2, (w, sel, gap)

    loc(".has-fail").first.wait_for()
    assert loc("#autopilot .quotaReset").count() == 2
    assert "꺼짐" in loc("#autopilot").inner_text()
    p.set_viewport_size({"width": 1366, "height": 768})
    assert loc("#lensBrief .criterionLink").count() == 3
    assert loc("#lensBrief .criterionHold").evaluate("""el => {
        const area = el.closest("#lensBrief");
        const actions = document.querySelector("#lensActions");
        return !area.scrollTop && el.offsetHeight > 0 &&
            el.getBoundingClientRect().bottom <= actions.getBoundingClientRect().top;
    }""")
    loc("#autopilot").press("Enter")
    assert loc("#flightPanel .flightLine").filter(has_text="초기화 예정").count() == 2
    c("#close")
    widths("#progressTools", "#monitor", "#lensBrief")
    c("#inbox")
    assert loc(".issue").count() == 3
    c('[data-issue="terminal"]')
    c(".has-fail .pinEvidence")
    assert loc("#pinList b").inner_text() == "1"
    c("#handoff")
    assert "Expected  1" not in p.input_value("#dialog textarea")
    c("#close")
    c("#pinList")
    c(".pinRow summary")
    assert "Expected  1" in loc(".pinRow pre").inner_text()
    c(".pinRow input")
    assert loc("#actions .primary").is_disabled()
    c(".pinRow input")
    c("#actions .primary")
    draft = p.input_value("#pinnedDraft")
    assert "Expected  1" in draft and "Received  4" in draft
    assert not p.input_value("#demoInput")
    c("#close")
    loc("#pinnedDraft").wait_for(state="detached")
    p.fill("#demoInput", "결제 검증 중 · 미전송")
    p.evaluate("window.priorTerminal=term")
    c("#display")
    p.get_by_label("작업 흐름과 검토 글자").select_option("read")
    p.get_by_label("터미널 글자").select_option("17")
    p.get_by_label("터미널 높이", exact=True).select_option("50")
    p.get_by_label("화면 효과").select_option("reduce")
    c("#actions .primary")
    assert p.evaluate("term===window.priorTerminal && term.options.fontSize===17")
    assert p.evaluate("document.documentElement.dataset.density==='read' && document.documentElement.dataset.motion==='reduce'")
    assert p.input_value("#demoInput") == "결제 검증 중 · 미전송"
    widths("#progressTools", "#monitor")
    c("#theme")
    c("#clearScreen")
    c("#actions .primary")
    assert loc("#pinList b").text_content() == "0"
    c("#clearScreen")
    p.reload()
    loc(".has-fail").first.wait_for()
    assert p.evaluate("term.options.fontSize===17 && document.documentElement.dataset.density==='read'")
    assert loc("#pinList b").text_content() == "0"
    print("PASS evidence, explicit disclosure, observation stop, display settings and draft retention")

    c("#newTeam")
    assert loc("#teamMode").get_attribute("aria-pressed") == "true"
    assert "최대 11회" in loc(".costPlan").inner_text()
    assert loc(".quotaAdvice").count() == 2
    assert loc(".teamUsage").inner_text().count("재검토까지 여유 예상") == 2
    # Simulate a clock tick between checking the two sample providers.
    assert p.evaluate("""() => {
      const read=Date.now;
      let tick=read();
      try {
        Date.now=()=>++tick;
        document.querySelector('#teamChoice').updateQuota();
        return document.querySelector('.teamUsage').innerText;
      } finally { Date.now=read }
    }""").count("재검토까지 여유 예상") == 2
    widths("#dialog", "#body", ".setupGrid")
    p.select_option("#builders", "1")
    assert "최대 9회" in loc(".costPlan").inner_text()
    c(".runlimit input")
    assert "최대 5회" in loc(".costPlan").inner_text()
    c(".runlimit input")
    c("#actions .primary")
    loc("#releaseTeam").wait_for()
    assert p.evaluate("boardRun.nodes.plan.data.assignments.length===1 && boardRun.counts.codex===0")
    c("#openMonitor")
    assert "배정 확인" in loc("#teamPulse").inner_text()
    assert "남은 시간" in loc("#teamPulse").inner_text()
    c("#inbox")
    assert loc(".issue").first.get_attribute("data-issue") == "assignment"
    c('[data-issue="assignment"]')
    assert p.evaluate("boardRun.counts.codex===0")
    c("#openMonitor")
    c("#teamPulse")
    c("#releaseTeam")
    loc("#judgment").get_by_text("예시 변경안 적용").wait_for(timeout=20000)
    assert p.evaluate("boardRun.counts") == {"claude": 3, "codex": 6}
    assert p.evaluate("boardRun.round===2 && boardRun.nodes.build.sessions.length===1")
    widths("#board", "#inspectNav")
    c("#compareRounds")
    assert loc(".shift").count() == 3
    c(".shift summary >> nth=0")
    assert loc(".shift[open] .shiftDetail").count() == 2
    assert "payments.get" in loc(".revisionCode .before").all_inner_texts()[0]
    assert "runOnce" in loc(".revisionCode .after").all_inner_texts()[0]
    widths("#dialog", "#body", ".revisionSheet")
    p.get_by_text("이전 버전 열기", exact=True).click()
    assert p.evaluate("priorIndex===0 && boardRun.round===2 && !boardRun.applied")
    assert not errors, errors
    assert len(requests) == 2 and all(x.startswith("file:") for x in requests), requests
    print("PASS one-builder plan, deadline, navigation, 9-call rework, version comparison, six widths, offline")
    def wait_visible(expression):
        for _ in range(100):
            if p.evaluate(expression):
                return
            p.wait_for_timeout(40)
        raise AssertionError(expression)

    p.reload()
    loc(".has-fail").first.wait_for()
    p.evaluate(r"""() => {
      const groups=Array.from({length:900},(_,i)=>'● Bash(npm test -- history-'+i+')\r\nPASS 1 passed');
      term.write('\r\n❯ history\r\n● Bash(npm test --old)\r\nFAIL old-target\r\n'+groups.join('\r\n')+
        '\r\n● Bash(npm test --now)\r\nFAIL retained-evidence\r\n● Read(src/watch.ts)\r\nwaiting-1');
    }""")
    wait_visible("document.querySelector('#tailLine').textContent.includes('waiting-1')")
    p.evaluate(r"""() => {
      window.priorCard=document.querySelector('#lensStream .has-fail');
      term.write('\r\x1b[2Kwaiting-2');
    }""")
    wait_visible("document.querySelector('#tailLine').textContent.includes('waiting-2')")
    assert p.evaluate("priorCard.isConnected")
    c("#lensStream .has-fail .block-head")
    origin = p.evaluate("""() => {
      window.beforeSearch=document.querySelector('#lensStream .has-fail');
      const stream=document.querySelector('#lensStream');
      stream.scrollTop=120;
      return stream.scrollTop
    }""")
    assert origin > 0
    p.fill("#findText", "retained-evidence")
    assert p.evaluate("!beforeSearch.isConnected")
    c("#lensStream .pinEvidence")
    p.fill("#findText", "")
    assert p.evaluate("beforeSearch.isConnected && beforeSearch.classList.contains('expanded')")
    assert loc("#lensStream .has-fail .pinEvidence").get_attribute("aria-pressed") == "true"
    assert abs(loc("#lensStream").evaluate("el=>el.scrollTop") - origin) < 2
    p.fill("#findText", "retained-evidence")
    p.evaluate(r"term.write('\r\n● Bash(update-while-searching)')")
    wait_visible("document.querySelector('#tailLine').textContent.includes('update-while-searching')")
    p.fill("#findText", "")
    assert p.evaluate("!beforeSearch.isConnected")
    assert "update-while-searching" in loc("#lensStream").inner_text()
    p.evaluate("""() => {
      const read=WeaveLens.digest(WeaveLens.screen(term.buffer.active).lines);
      studio.go("evidence",read.find(g=>g.fail.includes("old-target")).id)
    }""")
    assert "old-target" in loc("#lensStream .expanded").first.inner_text()
    assert loc("#lensStream .output-block").count() <= 50
    c(".nextGroups")
    assert loc("#lensStream .output-block").count() <= 50
    p.evaluate(r"term.write('\r\nlatest-frozen')")
    wait_visible("WeaveLens.screen(term.buffer.active).lines.at(-1).includes('latest-frozen')")
    c(".returnLive")
    wait_visible("document.querySelector('#tailLine').textContent.includes('latest-frozen')")
    assert not loc(".historyWindow").count()
    p.evaluate(r"""() => term.write('\r\n'+Array.from({length:900},(_,i)=>'일괄검색 '+i).join('\r\n'))""")
    wait_visible("document.querySelector('#tailLine').textContent.includes('일괄검색 899')")
    p.fill("#findText", "일괄검색")
    first = loc("#lensStream .code-line").count()
    assert 0 < first <= 300
    c("#lensStream .more-rows")
    assert first < loc("#lensStream .code-line").count() <= 600
    p.fill("#findText", "")
    p.evaluate("""() => {
      const paths=Array.from({length:2000},(_,i)=>({status:' M',name:'src/items/한글-'+i+'.ts'}));
      repo={branch:'large',files:paths};
      api.diff=name=>name.endsWith('-1999.ts') ? new Promise(r=>window.releaseDiff=r):Promise.resolve('preview '+name);
      files(paths[1999].name)
    }""")
    assert loc("#files button").count() == 80
    assert loc("#files button.active").get_attribute("data-name") == "src/items/한글-1999.ts"
    assert loc("#gitNext").is_disabled()
    c("#gitPrevious")
    assert loc("#gitRange").inner_text() == "1841–1920 / 2000"
    c("#gitNext")
    assert loc("#gitRange").inner_text() == "1921–2000 / 2000"
    p.fill("#gitFind", "한글-77.ts")
    assert loc("#files button").count() == 1
    c("#files button")
    p.evaluate("window.releaseDiff('late response from previous selection')")
    assert loc("#patch").inner_text() == "preview src/items/한글-77.ts"
    p.fill("#gitFind", "없는 경로")
    assert not loc("#files button").count()
    assert loc("#patch").is_hidden()
    p.fill("#gitFind", "")
    assert loc("#files button").count() == 80
    widths("#git", "#gitPager", "#files")
    assert not errors, errors
    assert len(requests) == 3 and all(x.startswith("file:") for x in requests), requests
    print("PASS live row identity, distant evidence, 2,000 paths, late diff rejection and six widths")
    browser.close()
