"""After npm run preview. Exercise project return and bounded reads with no desktop APIs."""
from pathlib import Path
import os
from playwright.sync_api import sync_playwright

with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.environ.get("WEAVE_TEST_CHROMIUM"))
    page = browser.new_page(offline=True, viewport={"width": 1030, "height": 740})
    page.set_default_timeout(6500)
    errors, network = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("request", lambda req: network.append(req.url) if req.url.startswith("http") else None)
    page.goto((Path(__file__).resolve().parents[1] / "dist" / "Weave-Preview.html").as_uri())
    js, click = page.evaluate, page.click

    def wait(predicate, arg=None):
        for _ in range(100):
            if js(predicate, arg):
                return
            page.wait_for_timeout(40)
        raise AssertionError(predicate)

    def project(name):
        page.locator("#workList").get_by_text(name, exact=True).click()
        wait("name => state.name === name", arg=name)

    def palette(q):
        page.keyboard.press("Control+Shift+p")
        page.fill(".jumpSearch", q)

    def action(text):
        page.locator("#actions").get_by_text(text, exact=True).click()

    page.locator("#lensStream .has-fail").first.wait_for()
    js("document.querySelector('#lensBrief').scrollTop=9999")
    palette("클로드")
    assert page.locator(".jumpChoice[data-resume]").count() == 3
    page.fill(".jumpSearch", "ledger")
    page.keyboard.press("Enter")
    wait("document.querySelector('#lensBrief').scrollTop===0")
    assert page.locator("#lensBrief").bounding_box()["y"] >= 0
    before = js("state.read")
    js("window.ledgerFixture=api; void 0")
    project("identity-api")
    js("ledgerFixture.note('첫 구간의 결정')")
    project("ledger-api")
    assert "새 기록 1건" in page.inner_text("#returnStrip")
    project("storefront-web")
    js("ledgerFixture.note('두 번째 구간의 결정')")
    palette("ledger-api")
    page.keyboard.press("Shift+Enter")
    wait("state.name==='ledger-api'")
    assert "새 기록 2건" in page.inner_text("#returnStrip")
    click("#returnStrip")
    assert "판단 기록 추가 2회" in page.inner_text(".recapSteps")
    assert js("document.querySelector('.recapNext').getBoundingClientRect().top < document.querySelector('.recapStats').getBoundingClientRect().top")
    click('.recapNow button')
    assert page.get_attribute('#scopeHere','aria-pressed') == 'true'
    assert page.get_attribute('#queueCount [data-lane=decide]','aria-pressed') == 'true'
    assert page.locator('#inboxRows .issue').count() == 1
    assert js("document.activeElement.matches('#queueCount [data-lane=decide]')")
    assert page.is_visible('#queueOutside')
    assert js("state.read") == before
    click('#close')
    click('#returnStrip')
    assert "다른 프로젝트" in page.inner_text(".recap")
    target = page.locator(".recapSteps button").last.get_attribute("data-seq")
    page.locator(".recapSteps button").last.click()
    page.locator('#timeline .eventTarget[data-seq="' + target + '"]').wait_for()
    assert js("state.read") == before
    print("PASS multiple departures before review, aliases, briefing focus and matching journal row")

    click("#returnStrip")
    page.locator("#actions").get_by_text("건 포함").click()
    snapshot = js("state.seq")
    js("api.note('읽는 동안 추가한 판단')")
    assert "1건 추가" in page.inner_text(".recapRefresh")
    assert "읽는 동안 추가한 판단" not in page.inner_text(".recap")
    click(".recapRead")
    wait("state.read===state.seq-1")
    assert js("state.read") == snapshot
    assert "새 기록 1건" in page.inner_text("#returnStrip")
    click("#returnStrip")
    assert "읽는 동안 추가한 판단" in page.inner_text(".recap")
    js("api.note('한 건 더 추가')")
    click(".recapRefresh")
    assert "한 건 더 추가" in page.inner_text(".recap")
    assert page.is_hidden(".recapRefresh")
    for width, height in [(390, 740), (1030, 700), (1440, 840)]:
        page.set_viewport_size({"width": width, "height": height})
        for query in ["#dialog", ".recap", "#actions"]:
            assert page.locator(query).evaluate("e=>e.scrollWidth<=e.clientWidth+1"), (width, query)
        rect = page.locator(".recapRead").bounding_box()
        assert rect["y"] >= 0 and rect["y"] + rect["height"] <= height
    click("#close")
    click("#mark")
    wait("state.seq===state.read")
    assert page.is_hidden("#returnStrip") and page.is_hidden("#returnInfo")
    print("PASS observed-only acknowledgement, live update, refresh, global mark and three widths")

    click("#subscriptions")
    action("세션 종료")
    click("#choose-codex")
    click("#close")
    for word in ["코덱스", "Codex"]:
        palette(word)
        assert "ledger-api" in page.inner_text(".jumpChoice[data-resume]")
        assert page.locator(".jumpChoice[data-resume]").count() == 1
        page.fill(".jumpSearch", "독립 검토 요청")
        assert page.locator(".jumpChoice").count() == 0
        page.keyboard.press("Escape")
    assert not errors and not network, (errors, network)
    print("PASS Codex aliases, conditional commands and offline isolation")

    # A pending Codex ticket can disappear without moving the read cursor or
    # producing a journal entry. The sheet keeps its original receipt.
    observed = js("""() => {
        const s = {...state, active:true, phase:'approval', pendingPermission:true,
                   pendingPermissionId:'first', pendingPermissionUntil:Date.now()+90000};
        sync(s);
        workUI.recap();
        return [state.seq,state.read];
    }""")
    assert "권한 검토" in page.inner_text(".recapNext")
    js("""sync({...state, phase:'busy', pendingPermission:false,
        pendingPermissionId:null, pendingPermissionUntil:null})""")
    assert "확인할 일 변경" in page.inner_text(".recapRefresh")
    click(".recapRefresh")
    assert "권한 검토" not in page.inner_text(".recapNext")
    assert js("[state.seq,state.read]") == observed
    assert not errors and not network, (errors, network)
    print("PASS live withdrawal without a journal write or acknowledgement")

    page.set_viewport_size({"width": 1240, "height": 900})
    page.reload()
    page.locator("#lensStream .has-fail").first.wait_for()
    js("api.note('검토할 메모')")
    click("#newTeam")
    click("#actions .primary")
    js("workUI.recap()")
    observed = js("[state.seq,state.read,state.director.revision]")
    assert "직접 판단 1건" in page.inner_text(".recapNow")
    wait("!!latestRun?.awaiting")
    assert page.is_visible(".recapRefresh")
    assert "확인할 일 변경" in page.inner_text(".recapRefresh")
    click(".recapRefresh")
    assert "직접 판단 2건" in page.inner_text(".recapNow")
    assert js("[state.seq,state.read,state.director.revision]") == observed
    assert js("!!latestRun.awaiting")
    assert not errors and not network, (errors, network)
    print("PASS pending assignment during recap without approval or acknowledgement")
    browser.close()

# A quota wait can expire without any new journal entry. The clock belongs to
# this offline page only. Exercise both possible orders of wake and heartbeat.
def expiry(pw, immediate):
    browser = pw.chromium.launch(executable_path=os.environ.get('WEAVE_TEST_CHROMIUM'))
    page = browser.new_page(viewport={'width':1280,'height':850}, offline=True)
    page.set_default_timeout(8500)
    errors, network = [], []
    page.on('pageerror',lambda e: errors.append(str(e)))
    page.on('request',lambda req: network.append(req.url))
    page.add_init_script("const clock=Date.now.bind(Date);window.advance=0;Date.now=()=>clock()+advance")
    url = (Path(__file__).resolve().parents[1] / 'dist' / 'Weave-Preview.html').as_uri()
    page.goto(url)
    page.locator('#lensStream .has-fail').first.wait_for()
    page.click('#tryDirector')
    page.select_option('#directorScenario','limited')
    page.click('#directorArm')
    page.click('#directorConfirm')
    page.wait_for_function('()=>state.director.waiting && !state.director.busy')
    page.click('#close')
    page.evaluate('window.trial=api;void 0')
    receipt = '[state.seq,state.read,state.director.history.length,state.policy.charges.length,state.director.armed]'
    before = page.evaluate(receipt)
    assert before[:2] == [0,0] and before[3:]==[0,True]
    page.locator('#workList').get_by_text('ledger-api',exact=True).click()
    page.wait_for_function("()=>state.name==='ledger-api'")
    if immediate:
        page.evaluate('async()=>{window.advance=3700000;await api.switchWork({id:trial.id})}')
    else:
        page.evaluate('window.advance=3700000')
        page.wait_for_function('()=>!trial.inspect().director.armed')
        assert '위임 시간이 끝났습니다' not in page.locator('#workList').inner_text()
        page.locator('#workList').get_by_text('weave-guide-links-demo3',exact=True).click()
    page.wait_for_function("()=>state.name==='weave-guide-links-demo3'")
    assert page.evaluate(receipt) == [0,0,before[2]+1,0,False]
    assert '판단 1건' in page.inner_text('#returnStrip')
    page.click('#returnStrip')
    assert '위임 시간이 끝났습니다' in page.inner_text('.recapDecisions')
    assert '추가 요청을 보내지 않습니다' in page.inner_text('.recapDecisions')
    assert not page.locator('.recapStats').count()
    for width in [320,390,1030,1440]:
        page.set_viewport_size({'width':width,'height':740})
        for selector in ['#dialog','.recap','.recapDecisions','#actions']:
            assert page.locator(selector).evaluate('e=>e.scrollWidth<=e.clientWidth+1'), (selector,width)
    assert page.inner_text('.recapRead') == '판단 요약만 읽음'
    if not immediate:
        page.click('.recapRead')
        assert page.is_hidden('#returnStrip')
        assert page.evaluate(receipt) == [0,0,before[2]+1,0,False]
    else:
        page.evaluate('api.note("요약 중 도착한 대조 결과")')
        page.click('.recapRefresh')
        assert '요약 중 도착한 대조 결과' in page.inner_text('.recap')
        assert page.inner_text('.recapRead') == '여기까지 확인'
        assert page.evaluate(receipt) == [1,0,before[2]+1,0,False]
        page.click('.recapRead')
        assert page.is_hidden('#returnStrip')
        assert page.evaluate(receipt) == [1,1,before[2]+1,0,False]
        page.evaluate('api.note("갱신 전 기록")')
        page.evaluate('workUI.recap()')
        page.evaluate('api.note("갱신 후 기록")')
        page.click('.recapRefresh')
        assert '새 기록 2건' in page.inner_text('.recap')
        assert page.inner_text('.recapRead') == '여기까지 확인'
        page.click('.recapRead')
        assert page.evaluate(receipt) == [3,3,before[2]+1,0,False]
    assert page.evaluate('state.director.needsReview && !state.active && !state.session')
    assert not errors and network == [url], (errors,network)
    print('PASS offline expiry before heartbeat and first journal entry during recap' if immediate
          else 'PASS offline expiry during absence without a journal change, model, approval or grant')
    browser.close()

with sync_playwright() as pw:
    expiry(pw, False)
    expiry(pw, True)
