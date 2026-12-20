"""Follow a decision through later observations without editing or replaying it."""
import os
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.environ.get("WEAVE_TEST_CHROMIUM"))
    page = browser.new_page(viewport={"width": 1440, "height": 920}, offline=True, has_touch=True)
    page.set_default_timeout(7000)
    errors, requests = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.on("request", lambda r: requests.append(r.url))
    url = (Path(__file__).resolve().parents[1] / "dist" / "Weave-Preview.html").as_uri()
    page.goto(url)
    loc, click, js = page.locator, page.click, page.evaluate
    loc("#lensStream .has-fail").first.wait_for()
    timeline, picker = loc("#evidenceTimeline"), loc("#tracePicker")
    comparison, record = loc("#traceComparison"), loc("#traceRecord")
    entries = loc("#directorEntries details")
    draft = "미전송 요청의 한글 선택 범위"
    reason = "동시 요청을 한 번 더 확인한다."

    def snapshot():
        return js("""() => {
            const s = api.inspect();
            const d = s.director;
            return [s.seq, s.goal, s.criteria, s.checks, s.tasks, s.phase, s.session, s.armed,
                    s.pendingPermission, s.pendingPermissionId, s.policy.charges, s.flight.armed,
                    d.armed, d.until, d.left, d.history, d.revision, api.screen];
        }""")

    def fits(width, box):
        page.set_viewport_size({"width": width, "height": 844})
        for item in (loc("#dialog"), loc("#body"), box, box.locator(".traceGrid")):
            expect(item).to_be_visible()
            assert item.evaluate("e => e.scrollWidth <= e.clientWidth + 2"), (width, item)

    def criteria(box, then, following, now):
        cells = box.locator(".traceGrid tr[data-field=criteria] td")
        expect(cells).to_have_count(3)
        for i, value in enumerate((then, following, now)):
            expect(cells.nth(i)).to_contain_text(value)

    def expand():
        if not timeline.evaluate("el => el.open"):
            timeline.locator("summary").click()
        expect(picker).to_be_visible()

    def run_example(selector):
        click("#jumpTests")
        click(selector)
        click("#actions .primary")
        expect(loc(".fullResult")).to_be_visible()

    page.fill("#demoInput", draft)
    js("""() => {
        window.originalTerm = term;
        $('demoInput').setSelectionRange(2, 7);
        api.note('PRIVATE_NOTE');
        api.write('PRIVATE_OUTPUT\\r\\n');
    }""")
    before = snapshot()
    click("#missionExpand")
    click("#missionEvidence")
    expect(loc("#evidenceMap")).to_be_visible()
    expect(timeline).not_to_be_visible()
    click("#close")
    assert snapshot() == before

    # The two edits following this decision produce their own history records.
    run_example(".runCurrent")
    click("#missionDecide")
    page.select_option("#reflectChoice", "verify")
    page.fill("#reflectReason", reason)
    click("#reflectSave")
    expect(entries.first).to_contain_text(reason)
    criteria(entries.first, "1/3", "—", "1/3")
    click("#close")
    for i in (1, 2):
        click("#goalChecks")
        loc(".criterionName").nth(i).click()
        page.fill(".criteriaForm textarea", f"PRIVATE_CHECK_{i}")
        click(".chooseSource")
        page.select_option(".criterionSource select", "src/payments/authorize.ts")
        click("[data-judgment=verified]")
        expect(loc(".criteriaList")).to_contain_text(f"PRIVATE_CHECK_{i}")
        click("#close")
    run_example(".compareRun")
    expect(loc("#validation .vState")).to_contain_text("3/5 → 3/5")
    assert js("state.director.history.length === 3 && state.criteria.every(c => c.status === 'verified')")
    assert js("!state.armed && !state.director.armed && !state.flight.armed && !state.policy.charges.length")
    before = snapshot()
    click("#missionEvidence")
    expand()
    expect(picker.locator("option")).to_have_count(3)
    picker.select_option("0")
    criteria(comparison, "3/3", "—", "3/3")
    picker.select_option("1")
    criteria(comparison, "2/3", "3/3", "3/3")
    picker.select_option("2")
    criteria(comparison, "1/3", "2/3", "3/3")
    expect(picker.locator("option:checked")).to_contain_text("사용자 · 추가 검증 필요")
    expect(comparison.locator(".traceSummary")).to_contain_text("완료 기준")
    private = ("PRIVATE_", draft, reason, "authorize.ts", "authorize.spec.ts", "7d9c3e198c03",
               js("state.checks[1].id"))
    markup = timeline.inner_html()
    assert all(t not in markup for t in private)
    for width in (1440, 390):
        fits(width, comparison)
    comparison.get_by_role("button", name="현재 기준 2").tap()
    expect(loc("#evidenceFocus")).to_contain_text(js("state.criteria[1].title"))
    expect(picker).to_have_value("2")
    record.tap()
    original = entries.filter(has_text=reason)
    expect(original.locator("summary")).to_be_focused()
    expect(original.locator(".traceReview")).to_be_visible()
    criteria(original, "1/3", "2/3", "3/3")

    # Filtering out the next decision must not change chronological adjacency.
    page.fill("#historySearch", reason)
    expect(entries).to_have_count(1)
    click("#directorReflection > summary")
    page.fill("#reflectReason", "아직 기록하지 않은 판단")
    page.fill("#directorDirection", "저장 전인 작업 방향")
    js("window.editor = $('reflectReason'); editor.setSelectionRange(3, 6)")
    original.locator("summary").click()
    original.locator("summary").press("Enter")
    criteria(original, "1/3", "2/3", "3/3")
    expect(original.locator(".traceSummary")).to_contain_text("완료 기준")
    for width in (390, 1440):
        fits(width, original.locator(".traceReview"))
    expect(loc("#directorDirection")).to_have_value("저장 전인 작업 방향")
    expect(loc("#reflectReason")).to_have_value("아직 기록하지 않은 판단")
    assert js("editor === $('reflectReason') && editor.selectionStart === 3 && editor.selectionEnd === 6")
    click("#close")
    assert snapshot() == before

    # Both test runs failed. Only the later one compared a patch.
    click("#goalChecks")
    click("#criteriaEvidence")
    expand()
    picker.select_option("2")
    comparison.get_by_role("button", name="당시").click()
    expect(loc("#evidencePicker")).to_have_value("check-2")
    click("#evidenceSource")
    expect(loc("#dialog .vState")).to_contain_text("3/5")
    expect(loc("#dialog .vState")).not_to_contain_text("→")
    expect(loc(".ackValidation")).to_have_count(0)
    assert snapshot() == before
    click("#checkEvidence")
    expand()
    picker.select_option("2")

    # Simulate a concurrent goal edit. Stale indices must not open a different decision.
    js("window.oldRecord = $('traceRecord'); api.goal('새 목표에서 기준을 다시 확인한다.')")
    expect(loc("#evidenceChange")).to_be_visible()
    expect(picker).to_be_disabled()
    expect(record).to_be_disabled()
    before = snapshot()
    click("#evidenceRefresh")
    expand()
    # A delayed handler must reject its old view even without native disabled-button filtering.
    js("oldRecord.dispatchEvent(new MouseEvent('click'))")
    expect(picker).to_be_enabled()
    picker.select_option("3")
    expect(comparison.locator(".traceScope")).to_contain_text("목표")
    criteria(comparison, "1/3", "2/3", "—")
    expect(comparison.get_by_role("button")).to_have_count(0)
    assert snapshot() == before
    expect(loc("#demoInput")).to_have_value(draft)
    assert js("term === originalTerm && $('demoInput').selectionStart === 2 && $('demoInput').selectionEnd === 7")

    # A pre-upgrade row carries prose only. Do not infer the old state from it.
    click("#close")
    js("""() => {
        const s = api.inspect();
        delete s.director.history.at(-1).trace;
        api.cb(s);
    }""")
    click("#missionEvidence")
    expand()
    picker.select_option("3")
    expect(comparison.locator(".traceSummary")).to_contain_text("당시 상태를 기록하지 않아")
    expect(comparison.locator(".traceGrid")).not_to_be_visible()
    js("""async () => {
        window.prior = $('traceRecord');
        api.stop();
        await api.provider('codex');
    }""")
    expect(loc("#dialog")).not_to_be_visible()
    expect(timeline).to_have_count(0)
    assert js("state.provider === 'codex' && !state.director.history.length")
    before = snapshot()
    click("#goalChecks")
    click("#criteriaEvidence")
    js("prior.dispatchEvent(new MouseEvent('click'))")
    expect(loc("#evidenceMap")).to_be_visible()
    expect(timeline).not_to_be_visible()
    expect(loc("#directorEntries")).to_have_count(0)
    assert snapshot() == before

    # A first reflection has no saved rows yet. A goal change and reversal
    # must not silently transfer an open draft to a new goal with the same text.
    page.reload()
    loc("#lensStream .has-fail").first.wait_for()
    click("#missionExpand")
    click("#missionDecide")
    page.fill("#reflectReason", reason)
    expect(loc("#reflectSave")).to_be_enabled()
    js("() => { const initial = state.goal; api.goal('다른 목표'); api.goal(initial) }")
    expect(loc("#reflectSave")).to_be_disabled()
    expect(loc("#reflectRefresh")).to_be_visible()
    expect(loc("#reflectReason")).to_have_value(reason)
    assert js("!state.director.history.length")
    click("#reflectRefresh")
    expect(loc("#reflectSave")).to_be_enabled()
    js("api.task({op:'add', title:'상태 대조', reason:'점검', waiting:true})")
    expect(loc("#reflectSave")).to_be_disabled()
    expect(loc("#reflectReason")).to_have_value(reason)
    assert js("!state.director.history.length")

    # One explicitly approved simulated briefing. Reading its decision cannot renew the grant.
    page.clock.install()
    page.reload()
    loc("#lensStream .has-fail").first.wait_for()
    click("#tryDirector")
    click("#directorBrief")
    click("#directorConfirm")
    page.wait_for_function("""() => !state.director.busy && !state.director.armed &&
                              state.director.history[0].actor === 'pilot'""")
    assert js("state.policy.charges.map(c => c.kind)") == ["coach"]
    before = snapshot()
    click("#close")
    click("#missionExpand")
    click("#missionEvidence")
    expand()
    picker.select_option("0")
    expect(picker.locator("option:checked")).to_contain_text("오토파일럿")
    grant = comparison.locator("tr[data-field=grant] td")
    expect(grant).to_have_text(["1/1", "—", "위임 없음"])
    record.click()
    expect(entries.first.locator("summary")).to_be_focused()
    expect(entries.first.locator("summary")).to_contain_text(js("state.director.history[0].choice"))
    # When the live reading expires, keep the original reading and the open record.
    quota = entries.first.locator("tr[data-field=quota] td")
    expect(quota).to_have_text(["일반", "—", "일반"])
    expect(loc("#directorUsage")).not_to_contain_text("미확인")
    page.clock.fast_forward(600_100)
    expect(loc("#directorUsage")).to_contain_text("미확인")
    expect(quota.last).to_be_visible()
    expect(quota).to_have_text(["일반", "—", "미확인"])
    live = entries.first.locator("tr[data-field=decision] td").last
    expect(live).to_have_text("재판단 필요")
    expect(entries.first.locator("summary")).to_be_focused()
    assert snapshot() == before
    assert requests == [url] * 3 and not errors, (requests, errors)
    print("PASS human and pilot observations, retained test, refresh, drafts, quota expiry and isolation")
    browser.close()
