"""Offline UI contract for the workspace, planning and evidence flows."""
import os
from pathlib import Path

from playwright.sync_api import sync_playwright

with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.environ.get("WEAVE_TEST_CHROMIUM"))
    p = browser.new_page(viewport={"width": 1440, "height": 920})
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
    widths("#progressTools", "#monitor")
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
    browser.close()
