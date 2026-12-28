"""Exercise the offline touch workspace using a real browser. Run npm run preview first."""
import os
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

url = (Path(__file__).resolve().parents[1] / "dist" / "Weave-Preview.html").as_uri()
with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.environ.get("WEAVE_TEST_CHROMIUM"))
    p = browser.new_page(offline=True, has_touch=True, viewport={"width": 1024, "height": 640})
    p.set_default_timeout(6500)
    errors, external = [], []
    p.on("pageerror", lambda ex: errors.append(str(ex)))
    p.on("console", lambda msg: errors.append(msg.text) if msg.type == "error" else None)
    p.on("request", lambda req: external.append(req.url) if req.url.startswith(("http:", "https:")) else None)
    loc, tap = p.locator, p.tap
    p.goto(url + "#tablet")
    loc("#lensStream .has-fail").first.wait_for()
    expect(loc("#openTower")).to_be_hidden()
    expect(loc("#tabletGit small")).to_contain_text("4")
    expect(loc("#tabletVerify small")).to_have_text("위브 기록 없음")
    expect(loc("#tabletHandoff small")).to_contain_text("1/3")
    expect(loc("#tabletDecide b")).to_have_text("3")
    expect(loc("#tabletDecide small")).to_have_text("권한 확인")
    for w, h in [(780, 558), (820, 900), (1024, 640), (1280, 752), (1600, 952), (1707, 1019)]:
        p.set_viewport_size({"width": w, "height": h})
        p.wait_for_timeout(150)
        offsets = p.evaluate("""() => ['body','body > header','#tabletKeys','#display',
                ...[...document.querySelectorAll('#tabletKeys button:not([hidden])')].map(b=>'#'+b.id)]
          .flatMap(s => {
            const el = document.querySelector(s), b = el.getBoundingClientRect();
            if (b.left < -1 || b.right > innerWidth+1 || b.height < 44 || b.bottom > innerHeight+1 ||
                b.width < 44 || el.scrollWidth > el.clientWidth + 1) return [s];
            return [];
          })""")
        assert not offsets, (w, h, offsets)
        assert loc("body > header").evaluate("e => e.scrollHeight === e.clientHeight"), (w, h)
        assert loc("#pinList").evaluate("""e => [...e.children].some(c => c.offsetWidth > 0)""")
        targets = loc("#workMenu, #progressTools button, #progressTools select, #findText")
        assert targets.evaluate_all("""buttons => buttons.every(b => {
          const r = b.getBoundingClientRect();
          if (!r.width) return true;
          return r.width >= 44 && r.height >= 44 && b.contains(
            document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
        })"""), (w, h)
    p.set_viewport_size({"width": 1024, "height": 640})
    tap("#tabletDecide")
    expect(loc("#dialog")).to_be_visible()
    expect(loc("#inboxRows .issue[data-lane='decide'] strong")).to_have_text(
        ["권한 확인", "변경안 적용 차단", "완료 기준 막힘"]
    )
    tap("#close")
    tap("#tabletSessions")
    expect(loc("#sessionDesk")).to_be_visible()
    tap("#close")
    for key, pane in [("Git", "files"), ("Verify", "validation"), ("Terminal", "term")]:
        tap("#tablet" + key)
        expect(loc("#" + pane)).to_be_visible()
    assert loc("#demoInput").bounding_box()["height"] >= 44
    tap("#tabletWrite")
    field = loc("#tabletDraft")
    expect(field).to_be_focused()
    expect(loc("#tabletBasis")).to_contain_text("같은 키로 4건 동시 요청 시 승인 1회")
    expect(loc("#tabletBasis")).to_contain_text("단일 프로세스에서 승인 함수가 4회 호출됨")
    expect(loc("#tabletBasis")).to_contain_text("위브 기록 없음")
    # Use Chromium's editing path. Assigning a textarea value in JS bypasses maxlength.
    cdp = p.context.new_cdp_session(p)
    limit = "검토 " + "가" * 787
    suffix = " 삭제 및 배포 금지"
    whole_request = limit + suffix
    controls = loc("#actions button")
    count = loc("#tabletDraftCount")
    def unobscured(nodes):
        return nodes.evaluate_all("""nodes => nodes.length > 0 && nodes.every(e => {
            const r = e.getBoundingClientRect();
            return [r.top + 5, r.bottom - 5].every(
                y => e.contains(document.elementFromPoint(r.x + r.width / 2, y)));
        })""")

    def check_excess():
        value = field.input_value()
        assert value == whole_request, (len(value), value[-17:])
        expect(field).to_have_attribute("aria-invalid", "true")
        assert "tabletDraftCount" in field.get_attribute("aria-describedby").split()
        expect(count).to_contain_text(f"{len(suffix)}자 초과")
        expect(count).to_contain_text(f"{len(whole_request)} / 790")
        assert controls.count() == 2 and controls.evaluate_all("buttons=>buttons.every(b=>b.disabled)")
        assert loc("#demoInput").input_value() == ""
    cdp.send("Input.insertText", {"text": whole_request})
    check_excess()
    loc(".tabletPrompts button").first.tap()
    check_excess()
    expect(loc("#dialogNotice")).to_contain_text("초안 길이를")
    field.focus()
    p.set_viewport_size({"width": 780, "height": 175})
    p.evaluate("new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))")
    assert unobscured(loc("#tabletDraft, #dialogNotice, #tabletDraftCount, #actions button, #close"))
    p.set_viewport_size({"width": 1024, "height": 640})
    tap("#close")
    tap("#tabletWrite")
    check_excess()
    field.fill(limit)
    expect(count).to_contain_text("790 / 790")
    assert controls.evaluate_all("buttons=>buttons.every(b=>!b.disabled)")
    field.press("End")
    cdp.send("Input.imeSetComposition", {"text": "금", "selectionStart": 1, "selectionEnd": 1})
    assert field.input_value() == limit + "금"
    cdp.send("Input.insertText", {"text": suffix})
    check_excess()
    tap("#close")
    p.evaluate("monitor.draft('검토 메모')")
    assert field.input_value() == "검토 메모"
    field.fill(whole_request)
    check_excess()
    # A late note acknowledgement must not discard edits or clear the length gate.
    p.evaluate("""() => {
        const original = api.note;
        const probe = window.noteProbe = {calls: [], restore() {api.note = original;}};
        api.note = value => new Promise(done => { probe.calls.push(value); probe.done = done; });
    }""")
    controls.first.evaluate("b => b.click()")
    assert p.evaluate("noteProbe.calls") == []
    field.fill(limit)
    controls.first.tap()
    assert p.evaluate("noteProbe.calls") == [limit]
    field.fill("새 글")
    assert controls.evaluate_all("buttons=>buttons.every(b=>b.disabled)")
    field.fill(whole_request)
    p.evaluate("noteProbe.done(true)")
    expect(loc("#body .criterionError")).to_contain_text("수정 전 내용만 저장했습니다.")
    check_excess()
    p.evaluate("noteProbe.restore(); delete window.noteProbe")
    field.fill("별도 검토")
    tap("#close")
    tap("#tabletWrite")
    check_excess()
    field.fill("정산 경계, 손실 없이")
    field.evaluate("e => e.setSelectionRange(4, 7)")
    # Windows may resize the viewport with the editor already focused.
    for h in [510, 280, 175, 310, 510]:
        p.set_viewport_size({"width": 780, "height": h})
        p.evaluate("new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))")
        assert field.evaluate("""e => {
            const r = e.getBoundingClientRect();
            return e === document.activeElement && e.selectionStart === 4 && e.selectionEnd === 7 &&
                [r.top + 6, r.bottom - 6].every(y => document.elementFromPoint(r.x + 12, y) === e);
        }"""), h
        assert unobscured(loc("#tabletDraftCount, #actions button")), h
    p.set_viewport_size({"width": 1024, "height": 640})
    loc(".tabletPrompts button").first.tap()
    original = field.input_value()
    assert original.startswith("정산 경계, ") and original.endswith("손실 없이"), original
    tap("#tabletContext")
    whole = field.input_value()
    assert len(whole) > len(original) and "기준" in whole
    assert not loc("#demoInput").input_value()
    assert "승인 함수" not in whole and "4건" not in whole
    tap("#close")
    tap("#tabletWrite")
    assert field.input_value() == whole
    loc("#demoInput").evaluate("e => e.value = '작성 중'")
    tap("#actions .primary")
    expect(loc("#dialog")).to_be_visible()
    assert loc("#demoInput").input_value() == "작성 중"
    loc("#demoInput").evaluate("e => e.value = ''")
    tap("#actions .primary")
    expect(loc("#dialog")).to_be_hidden()
    assert loc("#demoInput").input_value() == "작업 지시 · " + whole.strip().replace("\n", " ")
    tap("#tabletWrite")
    assert not field.input_value()
    tap("#close")
    # The input box and button can stay mounted across a session change.
    p.evaluate("""async () => {
        api.stop(); await api.provider('codex'); api.start();
        window.turns = []; api.codexSend = s => window.turns.push(s);
    }""")
    tap("#tabletTerminal")
    loc("#demoInput").fill("다음 세션에는 보내지 마세요")
    submit = loc("#demoSubmit")
    submit.scroll_into_view_if_needed()
    point = submit.bounding_box()
    previous = p.evaluate("state.session")
    cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [
        {"x": point["x"] + point["width"]/2, "y": point["y"] + point["height"]/2, "id": 1}
    ]})
    p.evaluate("() => { api.stop(); api.start() }")
    p.wait_for_function("old => state.session && state.session !== old", arg=previous)
    cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
    p.evaluate("new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))")
    assert not p.evaluate("window.turns")
    # A new press must not silently adopt the words from a different conversation either.
    expect(loc("#demoInput")).to_have_value("")
    submit.tap()
    assert not p.evaluate("window.turns")
    tap("#priorInput")
    expect(loc("#dialog textarea")).to_have_value("다음 세션에는 보내지 마세요")
    tap("#close")
    expect(loc("#demoInput")).to_have_value("")
    loc("#demoInput").fill("다시 눌러 보낸 지시")
    submit.tap()
    assert p.evaluate("window.turns") == [
        {"session": p.evaluate("state.session"), "message": "다시 눌러 보낸 지시"}
    ]
    # Bringing back a prior input requires a review and a separate send.
    tap("#priorInput")
    tap("#actions .primary")
    expect(loc("#demoInput")).to_have_value("다음 세션에는 보내지 마세요")
    expect(loc("#priorInput")).to_be_hidden()
    assert len(p.evaluate("window.turns")) == 1
    # A late acknowledgement cannot erase a newer edit, even if the text is identical.
    text = loc("#demoInput").input_value()
    p.evaluate("""() => {
        window.sendNow = api.codexSend;
        api.codexSend = turn => new Promise(done => {
            window.turns.push(turn);
            window.ack = done;
        });
    }""")
    submit.tap()
    p.wait_for_function("!!window.ack")
    loc("#demoInput").fill("")
    loc("#demoInput").fill(text)
    p.evaluate("window.ack()")
    p.wait_for_function("!submitting.has(api)")
    expect(loc("#demoInput")).to_have_value(text)
    assert len(p.evaluate("window.turns")) == 2
    loc("#demoInput").fill("")
    # A returned line belongs to the dialog that requested it.
    p.evaluate("""() => {
        api.codexSend = window.sendNow;
        window.draftNow = api.draft;
        api.draft = () => new Promise(done => window.line = done);
    }""")
    tap("#tabletWrite")
    field.fill("이전 창에서만")
    tap("#actions .primary")
    p.wait_for_function("!!window.line")
    tap("#close")
    tap("#tabletWrite")
    field.fill("지금 창의 글")
    p.evaluate("window.line('작업 지시 · 이전 창에서만')")
    expect(field).to_have_value("지금 창의 글")
    expect(loc("#demoInput")).to_have_value("")
    assert len(p.evaluate("window.turns")) == 2
    p.evaluate("() => { api.draft = window.draftNow; }")
    field.fill("")
    tap("#close")
    # A passing comparison and the actual working tree can describe different code.
    for status, match, label in [
        ("passed", "original", "변경안 미적용"), ("passed", "", "근거 재확인"),
        ("passed", "target", "기준 확인 완료"), ("stale", "", "근거 재확인"),
        ("failed", "original", "테스트 실패"), ("error", "", "실행 오류"),
        ("incomplete", "target", "검증 불충분"), ("running", "", "검증 중"),
        ("cancelled", "", "중단"), ("interrupted", "", "예기치 않은 중단")
    ]:
        p.evaluate("""([status,testMatch]) => {
            state = {...state, testMatch,
                criteria:[{id:'demo', title:'수동 기준', status:'verified',note:'직접 확인'}],
                checks:[{id:'a',runId:'r',status, result:status === 'passed' ? {passed:4,total:4} : null}]};
            tabletUI.update();
        }""", [status, match])
        tap("#tabletWrite")
        expect(loc("#tabletContext")).to_contain_text(label)
        if match == "original" and status == "passed":
            expect(loc("#tabletVerify small")).to_have_text(label)
            expect(loc("#tabletBasis")).to_contain_text("현재 원본 · 변경안 미적용")
            expect(loc("#tabletBasis")).to_contain_text("비교 · 통과 · 4/4")
        tap("#close")
    # Do not leave the previous text on screen across an account change.
    tap("#tabletTerminal")
    loc("#demoInput").fill("이 로그인에서만")
    p.evaluate("() => { api.stop(); api.start(); }")
    tap("#priorInput")
    expect(loc("#dialog textarea")).to_have_value("이 로그인에서만")
    p.evaluate("sync({...state, inputBlocked: true, account: {state: 'changed'}})")
    expect(loc("#dialog")).to_be_hidden()
    expect(loc("#dialog textarea")).to_have_count(0)
    expect(loc("#priorInput")).to_be_hidden()
    tap("#display")
    tap("#tabletSettings")
    tap("#tabletOff")
    expect(loc("#tabletKeys")).to_be_hidden()
    p.goto(url)
    p.reload()
    loc("#lensStream .has-fail").first.wait_for()
    expect(loc("#tabletKeys")).to_be_hidden()
    p.evaluate("monitor.draft('일반 입력')")
    expect(loc("#body textarea")).to_have_attribute("maxlength", "790")
    expect(count).to_have_count(0)
    tap("#actions .primary")
    expect(loc("#demoInput")).to_have_value("검토 메모 · 일반 입력")
    assert not errors and not external, (errors, external)
    browser.close()
    print("Tablet • 6 work areas, live decision context, draft recovery, insertion without send, mode exit")
