"""Offline collaboration, stop boundaries, revision evidence and responsive layout."""
import os
from pathlib import Path

from playwright.sync_api import sync_playwright

with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.environ.get("WEAVE_TEST_CHROMIUM"))
    p = browser.new_page(viewport={"width": 1440, "height": 920})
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
    assert not errors, errors
    assert not [r for r in requests if r.startswith(("http:", "https:"))]
    browser.close()
    print("PASS gated + automatic team, cancellation, 2 parallel stages, v1/v2, file drill-down, 5 widths, no external requests")
