"""Private handoff workflow and stale evidence protections. Run after npm run preview."""
from pathlib import Path
import os

from playwright.sync_api import expect, sync_playwright


with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.environ.get("WEAVE_TEST_CHROMIUM"))
    page = browser.new_page(viewport={"width": 1440, "height": 920}, offline=True, has_touch=True)
    page.set_default_timeout(7000)
    errors, requests = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.on("request", lambda r: requests.append(r.url))
    page.add_init_script("""
        window.clipboardWrites = [];
        Object.defineProperty(navigator, 'clipboard', {
            value: {writeText: async text => clipboardWrites.push(text)}
        });
    """)
    url = (Path(__file__).resolve().parents[1] / "dist" / "Weave-Preview.html").as_uri()
    page.goto(url)
    loc, click, js = page.locator, page.click, page.evaluate
    details = loc("#handoffReview")
    draft = loc("#dialog textarea:visible")
    copy = loc("#actions .primary")
    add = loc("#handoffAppend")

    def fits(*selectors):
        for selector in ("#dialog", "#body", "#actions", *selectors):
            gap = loc(selector).evaluate("e => e.scrollWidth - e.clientWidth")
            assert gap <= 2, (page.viewport_size, selector, gap)

    loc("#lensStream .has-fail").first.wait_for()
    js("api.note('PRIVATE_NOTE')")
    click("#handoff")
    assert "검증·개입 상태" not in draft.input_value()
    picker = loc("#handoffFormat")
    picker.select_option("status")
    minimal = draft.input_value()
    assert "계획을 제안" in minimal and "검증·개입 상태" in minimal
    assert all(v not in minimal for v in ["PRIVATE_", "ledger-api", js("state.goal")])
    assert not add.count()
    draft.fill("PRIVATE_PLAN")
    picker.select_option("titles")
    assert js("state.goal") in draft.input_value()
    assert "PRIVATE_" not in draft.input_value()
    click("#shareTeam")
    assert js("state.goal") not in draft.input_value() and "PRIVATE_" not in draft.input_value()
    click("#sharePrivate")
    expect(picker).to_have_value("titles")
    picker.select_option("status")
    expect(draft).to_have_value("PRIVATE_PLAN")
    picker.select_option("summary")
    assert "PRIVATE_NOTE" in draft.input_value()
    draft.fill("PRIVATE_EDIT")
    add.tap()
    edited = draft.input_value()
    assert edited.startswith("PRIVATE_EDIT\n\n[예시 검증·개입 상태")
    assert "직접 판단 1건" in edited
    assert "PRIVATE_NOTE" not in edited
    assert "실행 권한이 없습니다" in edited
    expect(add).to_be_disabled()
    for width in (1440, 760, 390, 320):
        page.set_viewport_size({"width": width, "height": 745})
        fits("#shareScope", "#handoffFormat")
    click("#shareTeam")
    assert "PRIVATE_" not in draft.input_value()
    assert "검증·개입 상태" not in draft.input_value()
    assert "최근 판단" not in draft.input_value()
    js("api.goal('PRIVATE_NEW_GOAL')")
    expect(loc("#pendingJump")).to_be_hidden()
    expect(loc("#body .shareScopeNote[role=status]")).to_contain_text("이전 시점")
    click("#sharePrivate")
    expect(draft).to_have_value(edited)
    expect(copy).to_be_disabled()
    expect(add).to_be_disabled()
    expect(details).to_be_visible()
    page.tap("#handoffReview summary")
    expect(details).to_contain_text("PRIVATE_NEW_GOAL")
    fits("#handoffReview")
    js("api.note('PRIVATE_NEW_NOTE')")
    expect(loc("#handoffAcknowledge")).not_to_be_visible()
    assert js("clipboardWrites") == []
    page.tap("#handoffReview summary")
    expect(details).to_contain_text("PRIVATE_NEW_NOTE")
    page.tap("#handoffReplace")
    assert "PRIVATE_NEW_GOAL" in draft.input_value() and "PRIVATE_EDIT" not in draft.input_value()
    assert draft.input_value().count("검증·개입 상태") == 1
    expect(add).to_be_disabled()
    expect(copy).to_be_enabled()
    page.tap("#handoffUndo")
    expect(draft).to_have_value(edited)
    expect(copy).to_be_disabled()
    page.tap("#handoffReview summary")
    expect(details).to_contain_text("PRIVATE_NEW_NOTE")
    page.tap("#handoffAcknowledge")
    expect(draft).to_have_value(edited)
    expect(copy).to_be_enabled()
    copy.tap()
    assert js("clipboardWrites") == [edited]
    print("PASS opt-in checkpoint, isolated team report, touch review and second-change invalidation")
    page.set_viewport_size({"width": 1440, "height": 920})
    # A late transfer to a different provider must close the private draft and
    # cannot make an old control operate on another provider's new session.
    js("""() => {
        window.stale = document.querySelector('#actions .primary');
        api.stop();
        return api.provider('codex');
    }""")
    expect(loc("#dialog")).not_to_be_visible()
    expect(loc("#shareScope")).to_have_count(0)
    js("stale.click()")
    assert js("clipboardWrites") == [edited]
    click("#start")
    click("#handoff")
    draft.fill("PRIVATE_SECOND")
    insert = loc("#actions").get_by_text("Codex 입력창에 넣기")
    expect(insert).to_be_visible()
    page.set_viewport_size({"width": 320, "height": 745})
    fits("#shareScope")
    js("api.task({op:'add',title:'REVIEW_CHANGE',reason:'',waiting:true})")
    expect(insert).to_be_disabled()
    expect(copy).to_be_disabled()
    click("#handoffReview summary")
    expect(details).to_contain_text("REVIEW_CHANGE")
    click("#handoffAcknowledge")
    expect(insert).to_be_enabled()
    insert.tap()
    expect(loc("#demoInput")).to_have_value("PRIVATE_SECOND")
    assert js("clipboardWrites") == [edited]
    assert "PRIVATE_SECOND" not in js("api.screen")
    assert requests == [url] and not errors, (requests, errors)
    print("PASS detached controls, account boundary and explicit Codex draft insert without sending")
    page.set_viewport_size({"width": 390, "height": 844})
    page.reload()
    loc("#lensStream .has-fail").first.wait_for()
    page.tap("#tryDirector")
    page.select_option("#directorScenario", "interrupted")
    page.tap("#directorArm")
    page.tap("#directorConfirm")
    page.wait_for_function("() => !!state.director.interruption", timeout=15000)
    page.tap("#close")
    page.tap("#handoff")
    before = js("[state.seq, state.director.revision, state.policy.charges]")
    picker.select_option("status")
    recovery = draft.input_value()
    assert "승인 5회 중 2회 차감 기록" in recovery
    assert "중복 실행" in recovery and "이전 위임 중단" in recovery
    assert js("state.goal") not in recovery and "PRIVATE_" not in recovery
    for width in (390, 320, 760, 1440):
        page.set_viewport_size({"width": width, "height": 800})
        fits("#shareScope", "#handoffFormat")
    assert before == js("[state.seq, state.director.revision, state.policy.charges]")
    assert not js("state.active || state.director.armed || state.flight.armed")
    assert not js("clipboardWrites")
    assert requests == [url, url] and not errors, (requests, errors)
    print("PASS interruption to status-only resume draft without model calls, live grant or clipboard")
    browser.close()
