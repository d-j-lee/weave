"""Offline collaboration, stop boundaries, revision evidence and responsive layout."""
import os
from pathlib import Path

from playwright.sync_api import sync_playwright

with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.environ.get("WEAVE_TEST_CHROMIUM"))
    p = browser.new_page(offline=True, viewport={"width": 1440, "height": 920})
    p.set_default_timeout(7000)
    errors, requests = [], []
    p.on("pageerror", lambda e: errors.append(str(e)))
    p.on("console", lambda m: errors.append(m.text[:220]) if m.type == "error" else None)
    p.on("request", lambda r: requests.append(r.url))
    p.goto((Path(__file__).resolve().parents[1] / "dist" / "Weave-Preview.html").as_uri())
    click = p.click
    click("#openBoard")

    def start(checkpoint=True):
        click("#newRun")
        click("#teamMode")
        assert p.is_checked("#teamGate")
        if not checkpoint:
            click("#teamGate")
        click("#actions .primary")
        if checkpoint:
            p.wait_for_selector("#releaseTeam")
            assert p.evaluate("boardRun.counts") == {"claude": 1, "codex": 0}
            assert p.locator(".teamNode").count() == 6
            assert p.locator(".teamTask").count() == 4
            assert "authorize.spec.ts" in p.inner_text("#inspectBody")

    start()
    click("#openMonitor")
    assert "배정 확인" in p.inner_text("#dispatchLink")
    click("#dispatchLink")
    click(".judge-actions button:last-child")
    assert p.evaluate("[boardRun.status,boardRun.counts.codex]") == ["cancelled", 0]
    start(False)
    p.wait_for_selector(".teamNode[data-step=build][data-state=running]")
    click("#redo")
    assert p.evaluate("boardRun.status") == "cancelled"
    start()
    click("#releaseTeam")
    p.wait_for_selector(".teamNode[data-step=verify][data-state=running]")
    assert p.locator(".teamNode[data-state=running]").count() == 2
    p.locator("#judgment").get_by_text("예시 변경안 적용").wait_for(timeout=16000)
    assert p.evaluate("boardRun.counts") == {"claude": 3, "codex": 8}
    assert p.evaluate("boardRun.round") == 2
    p.locator(".teamNode[data-step=build]").last.click()
    assert "authorize.spec.ts" in p.inner_text("#inspectBody")
    assert p.evaluate("currentRound().diffs[chosenFile].name").endswith("authorize.spec.ts")
    p.select_option("#inspectNav select", "0")
    assert p.evaluate("currentRound().verdict") == "block"
    click(".teamNode[data-step=audit]")
    assert "동시 요청" in p.inner_text("#inspectBody")
    p.select_option("#inspectNav select", "-1")
    p.locator("#inspectNav").get_by_text("실행 내역").click()
    assert p.locator("#inspectBody .workerOutcomes>div").count() == 2
    click("#theme")
    for width in [1920, 1280, 1030, 760, 390]:
        p.set_viewport_size({"width": width, "height": 780})
        p.wait_for_timeout(180)
        for selector in ["header", "#board", "#flowmap", "#inspectNav"]:
            assert p.eval_on_selector(selector, "x=>x.scrollWidth<=x.clientWidth+1"), (selector, width)
    # The prior review must not put its memo in a new conversation.
    p.set_viewport_size({"width": 1280, "height": 800})
    p.evaluate("async () => { api.stop(); await api.provider('codex'); api.start(); }")
    handoff = p.locator("#judgment").get_by_text("핵심 세션에 전달", exact=True)
    handoff.click()
    p.fill("#body textarea", "이 대화에서만 검토")
    before = p.evaluate("state.session")
    p.evaluate("() => { api.stop(); api.start(); }")
    p.wait_for_function("id => state.session && state.session !== id", arg=before)
    click("#actions .primary")
    assert p.is_visible("#dialog") and not p.input_value("#demoInput")
    assert "세션 상태가 바뀌었습니다" in p.inner_text("#dialogNotice")
    click("#close")
    # A new review can accept the exact candidate that a prior reviewer rejected.
    # Drive the real engine and board with two different edit groupings.
    p.evaluate("""async () => {
      const file = 'calc.ts', line = 'return a;', heading = 'function run(a) {';
      let builds = 0;
      const review = new WeaveFlow.Flow({
        notify() {},
        inspect: async () => ({ok:true,stale:false}),
        call: async (key,input,schema,signal,cap,ctx) => {
          ctx.dispatched();
          const summary = '모의 검토';
          if (key === 'plan') return {data:{
            summary, steps:['구현'], criteria:['경계값'], assignments:[{task:'계산',files:[file]}],
            audit:'부호', verify:'경계값'
          }};
          if (key === 'build') {
            const prefix = ++builds === 2 ? heading + '\\n' : '';
            return {data:{summary, edits:[{file,before:prefix+line,after:prefix+'return a + 1;'}]}};
          }
          const rejected = builds === 1 && key === 'audit';
          return {data:{
            summary, file, line:2, verdict:rejected?'block':'clear',
            evidence:rejected?'경계 입력의 결과 불일치':'추가 결함 없음',
            action:rejected?'상한을 먼저 확인하세요.':'채택 가능', next:builds===1?'revise':'accept'
          }};
        }
      });
      latestRun = boardRun = await review.execute({
        id:'repeated',goal:'계산 확인',unit:'personal',team:true,repair:true,
        files:[{name:file,content:[heading,line,'}'].join('\\n')}],revision:'same'
      });
      priorIndex = -1;
      chosenFile = 0;
      boardPage = 'diff';
      drawBoard();
    }""")
    assert p.evaluate("boardRun.unchanged && boardRun.blockedRound === 1")
    result = p.inner_text("#judgment")
    assert "v1 변경안과 동일" in result and "경계 입력의 결과 불일치" in result
    assert "예시 변경안 적용" not in result
    click("#judgment .source-link")
    assert p.locator("#inspectBody .line-focus").count() == 1
    p.locator(".judge-actions").get_by_text("수정 후 재검토").click()
    feedback = p.input_value("#body textarea")
    assert "상한을 먼저 확인하세요." in feedback and "채택 가능" not in feedback
    print("PASS retained veto, evidence link and revision input after an identical result")
    assert not errors, errors
    assert not [r for r in requests if r.startswith(("http:", "https:"))]
    browser.close()
    print("PASS gated + automatic team, cancellation, 2 parallel stages, v1/v2, file drill-down, 5 widths, no external requests")
