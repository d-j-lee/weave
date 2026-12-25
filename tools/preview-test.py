"""Offline HTML acceptance check. Run after npm run preview with Python Playwright."""
from pathlib import Path
from playwright.sync_api import sync_playwright
import os
with sync_playwright() as pw:
    b = pw.chromium.launch(executable_path=os.environ.get('WEAVE_TEST_CHROMIUM'))
    p = b.new_page(offline=True, viewport={'width': 1440, 'height': 920})
    p.set_default_timeout(5000)
    errors = []
    requests = []
    p.on('pageerror', lambda e: errors.append(str(e)))
    p.on('console', lambda m: errors.append(m.text[:220]) if m.type == 'error' else None)
    p.on('request', lambda r: requests.append(r.url))
    p.goto((Path(__file__).resolve().parents[1] / 'dist' / 'Weave-Preview.html').as_uri())

    def click(s):
        p.locator(s).first.click()

    def contains(s, t):
        p.locator(s).get_by_text(t, exact=False).first.wait_for(timeout=8000)

    def press(s, t):
        p.locator(s).get_by_text(t, exact=False).first.click()
    contains('#lensStream', '기대 1 / 실제 4')
    assert p.locator('#modes button').count()==4
    # The sessions of a PC are there only in the desktop app.
    assert p.locator('#openSeat').is_hidden() and p.locator('#nearby').is_hidden()
    assert p.locator('#openHandbook').is_visible()
    # The first page has a single live terminal and sequential sections, without any click.
    order=['#lensStream','#term','#git','#worker','#log']
    assert all(p.locator(k).is_visible() for k in order)
    offsets=[p.locator(k).bounding_box()['y'] for k in order]
    assert offsets == sorted(offsets)
    assert p.locator('#console .xterm').count()==1
    # Keep the first turn, including its failure, above a usable prompt. Checking
    # only the top of the textarea misses a footer covering the submit button.
    for width, height in [(1030,700), (1024,720), (1030,720), (1152,700), (1366,700), (1280,831),
                          (1024,831), (1024,768), (1280,720), (1366,768), (1280,800), (1280,832),
                          (1536,864), (1440,881), (1024,900), (1440,900), (1280,960),
                          (1920,1080), (1440,920)]:
        p.set_viewport_size({'width':width, 'height':height})
        p.evaluate("document.fonts.ready")
        p.evaluate("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))")
        assert p.locator('#prompt').evaluate('''el =>
            el.getBoundingClientRect().bottom <= document.querySelector('footer').getBoundingClientRect().top
        '''), (width, height, 'prompt border')
        for selector in ['#lensStream .has-fail .block-head', '#demoInput', '#demoSubmit', '#allIssues', '#workMenu']:
            assert p.locator(selector).first.evaluate('''el => {
                const r = el.getBoundingClientRect();
                const visible = document.elementFromPoint(r.left+r.width/2, r.top+r.height/2);
                return r.width > 0 && r.height > 0 && r.top >= 0 &&
                       r.bottom <= document.querySelector('footer').getBoundingClientRect().top &&
                       el.contains(visible);
            }'''), (width, height, selector)
        if width in (1024, 1030):
            assert p.locator('#lensStream [data-kind=reply] .group-sub').first.evaluate(
                'el => el.scrollWidth <= el.clientWidth + 1'
            ), (width, height, 'reply clipped')
    print('passed first-turn failure, prompt and submit hit testing at nineteen desktop sizes')
    assert p.locator('.reviewRow .gist').count()==2
    contains('#decisions','24시간')
    p.evaluate('window.originalTerm=term')
    click('#autopilot')
    for step, expected in [('0','normal'),('1','short'),('2','wait'),('3','wait'),('4','normal'),('5','wait'),('6','short')]:
        p.select_option('#flightScenario',step)
        assert p.locator('.flightAdvice').get_attribute('data-level')==expected
    p.fill('#flightFallback','실패 시 재현만')
    click('#flightSubmit')
    contains('.flightOutput','실패 시 재현만')
    click('#close')
    click('#autopilot')
    p.select_option('#flightScenario','2')
    p.check('#flightWake')
    click('#flightSubmit')
    contains('#dialog','자동 복귀 후보')
    click('#close')
    click('#autopilot')
    p.select_option('#flightScenario','5')
    p.check('#flightWake')
    p.select_option('#flightDays','3')
    p.select_option('#flightCycles','2')
    click('#flightSubmit')
    contains('#dialog','자동 복귀 후보')
    click('#close')
    print("PASS subscription, fallback, reset and consent simulations")
    assert p.locator('#journey button').count()==5
    assert p.locator('#journey [aria-current="step"]').inner_text()=='검증'
    assert p.locator('#activityBox .minuteBars b').count()==30
    click('.explainAutomation')
    assert p.locator('.automationRow').count()==4
    contains('.automationSheet','막힌 기준')
    contains('.automationSheet','10 / 10회 남음')
    press('#dialog','개입 설정')
    contains('#dialog','현재 조건 미리보기')
    click('#close')
    assert p.locator('#demoInput').evaluate("e=>e.getBoundingClientRect().bottom<=document.querySelector('footer').getBoundingClientRect().top")
    click('#theme')
    assert p.locator('html').get_attribute('data-theme')=='dark'
    click('#toggleRail')
    assert p.locator('.lens-index').is_hidden()
    click('#toggleRail')
    click('#theme')
    click('#essential')
    assert p.locator('.output-block').count()==5
    assert p.locator('.has-fail').count()==1
    p.fill('#findText','keys.ts')
    contains('#lensStream','keys.ts')
    assert p.locator('#essential').get_attribute('aria-pressed')=='false'
    p.fill('#findText','')
    click('.choiceAction')
    assert p.locator('#dialog .decisionRowLink').count()==5
    assert 'gateway' not in p.locator('.decisionContext').inner_text()
    press('#dialog', '핵심 세션에 이어서 요청')
    assert '실패 단서 1건' in p.locator('#dialog textarea').input_value()
    click('#close')
    assert not p.locator('#demoInput').input_value()
    click('.choiceAction')
    press('#dialog','별도 에이전트로 교차 검토')
    assert p.locator('#dialog select').input_value()=='test'
    helper=p.locator('#dialog textarea').input_value()
    assert '독립 검토' in helper and 'authorize.ts' not in helper
    click('#close')
    assert p.locator('#helpers .agent').count()==2
    click('#dispatchLink')
    contains('#board','적용 차단')
    rows=p.locator('#inspect .code-row').evaluate_all('els=>els.map(e=>e.getBoundingClientRect().y)')
    assert len(rows)>5 and all(x<y for x,y in zip(rows,rows[1:]))
    click('#openMonitor')
    click('#journey [data-stage=read]')
    contains('.output-block.expanded','keys.ts')
    click('.output-block.expanded .block-head')
    click('#openMonitor')
    assert p.evaluate('window.originalTerm===term')
    print('passed first-page stages, priority, theme, filter, review options, draft and diff rows')
    click('#growStory')
    assert p.locator('#growStory').get_attribute('aria-pressed')=='true'
    click('#growStory')
    click('#jumpTerminal')
    p.locator("#demoInput:focus").wait_for()
    assert p.locator('.lens-center').evaluate('e=>e.scrollTop')>0
    p.keyboard.press('Alt+5')
    assert p.locator('.lens-center').evaluate('e=>e.scrollTop')==0
    assert p.evaluate('document.activeElement.id')!='demoInput'
    click('[data-tab=log]')
    click('#handoff')
    draft=p.locator('#dialog textarea').input_value()
    assert all(s in draft for s in ['ledger-api','24시간','4개 파일','실패 단서 1','이어 할 일'])
    assert not any(s in draft for s in ['gateway.charge','authorize.ts','Received','별도 세션','D:'])
    assert '[막힘] 같은 키로 4건' in draft and '단일 프로세스에서 승인' not in draft
    p.fill('#dialog textarea','임시 인계문')
    click('#close')
    assert '임시 인계문' not in p.locator('#timeline').inner_text()
    click('#olderLog')
    assert p.locator('#timeline .event').count()>12
    click('#openMonitor')
    print('passed first-page layout, direct focus, single terminal, handoff exclusions and history')
    assert p.locator('#tailRows').is_hidden()
    assert p.locator('.output-block.expanded').count()==0
    click('.has-fail .block-head')
    contains('#lensStream', 'Received')
    assert p.locator('.value-chart').count() == 1
    assert p.locator('.has-fail .gitEvidence').evaluate('e=>e.getBoundingClientRect().bottom<=e.closest("#lensStream").getBoundingClientRect().bottom+1')
    click('.has-fail .gitEvidence')
    contains('#patch','reuses an approval')
    assert p.locator('#files .active').get_attribute('data-name')=='tests/authorize.spec.ts'
    assert p.locator('#console').is_visible()
    click('#closeDock')
    click('.excerpt-group')
    assert 'Expected' in p.locator('#dialog textarea').input_value()
    click('#close')
    click('#foldGroups')
    assert p.locator('#lensStream .expanded').count() == 6
    p.locator('.lens-tail').first.scroll_into_view_if_needed()
    assert p.locator('#tailLine').is_visible(), 'expanded rows may push the final reply off screen'
    click('#foldGroups')
    assert p.locator('#lensStream .expanded').count() == 0
    p.fill('#findText', 'authorize')
    assert p.locator('mark').count() >= 3
    p.fill('#findText', '')
    p.select_option('#lensList', 'fail')
    assert p.locator('.output-block').count() == 1
    press('#lensBrief', '근거 줄 보기')
    contains('#lensStream', 'Received')
    press('#lensBrief', '브라우저 근거 체험')
    press('#actions', '발췌에 넣기')
    assert 'docs.example.invalid' in p.locator('#dialog textarea').input_value()
    click('#close')
    # A success signal does not overrule an existing blocker or confirm a different criterion.
    contains('#goalChecks','1/3')
    click('#lensPolicy')
    p.locator('#dialog select').nth(1).select_option('prepare')
    assert p.locator('#dialog select').nth(3).is_disabled()
    contains('#dialog','막힌 기준')
    click('#close')
    click('#fixTrace')
    contains('#lensBrief','성공 표시')
    contains('#goalChecks','0/3')
    p.locator('#fixTrace:enabled').wait_for()
    contains('.criteriaBrief','재확인')
    contains('.criteriaBrief','막힘')
    click('.criterionLink')
    click('[data-judgment=verified]')
    contains('.criterionError','근거')
    p.fill('.criteriaForm textarea','한 프로세스에서 호출 1회 확인')
    p.evaluate("() => api.note('새 판단 기록')")
    click('[data-judgment=verified]')
    contains('.criterionError','상태가 바뀌었')
    click('.criterionRebase')
    assert p.locator('.criteriaForm textarea').input_value()=='한 프로세스에서 호출 1회 확인'
    click('.chooseSource')
    p.locator('.criterionSource select').select_option(index=1)
    contains('.sourceDigest','저장 전 재대조')
    click('[data-judgment=verified]')
    contains('.criteriaList','1/3 확인')
    contains('.criteriaList','한 프로세스에서 호출 1회')
    click('#close')
    click('#lensActions .primary')
    assert p.locator('#dialog textarea').input_value()==''
    press('#body','완료 기준 추가')
    excerpt=p.locator('#dialog textarea').input_value()
    assert '재확인' in excerpt and '서버 두 대' in excerpt and '한 프로세스에서' not in excerpt and 'authorize.ts' not in excerpt
    click('#close')
    click('#goalChecks')
    press('#actions','기준 추가')
    assert p.locator('.criterionSeed').count()>0
    click('.criterionSeed')
    assert p.locator('.criteriaForm textarea').input_value()
    p.fill('.criteriaForm textarea','<img src=x> 위임 제안')
    click('#actions .primary')
    assert p.locator('.criterionRow').count()==4 and not p.locator('.criteriaList img').count()
    p.locator('.criterionRow .icon').last.click()
    click('.criterionRemove')
    click('.criterionRemove')
    assert p.locator('.criterionRow').count()==3
    # Intentionally reopen all decisions before exercising an independent scheduled investigation.
    for i in [0,1]:
        p.locator('.criterionName').nth(i).click()
        click('[data-judgment=pending]')
    contains('.criteriaList','미확인 3')
    click('#close')
    assert p.evaluate('term===window.originalTerm')
    print('passed criteria, stale evidence, holds, manual confirmation and optional excerpt')
    click('#lensPolicy')
    p.locator('#dialog select').nth(1).select_option('prepare')
    p.locator('#dialog select').nth(3).select_option('1')
    p.locator('#dialog textarea').fill('동시성 문제가 발생한 경우 테스트 설계를 우선해 줘.')
    p.locator('#dialog input[type=checkbox]').check()
    click('#actions .primary')
    contains('#lensActions', '예약 해제')
    click('#moreTail')
    click('#freezeTail')
    old = p.locator('#tailRows').inner_text()
    click('#playTrace')
    p.wait_for_timeout(1700)
    assert p.locator('#tailRows').inner_text() == old
    contains('#lensBrief', '후속 조사')
    contains('#lensBrief', '완료')
    click('#freezeTail')
    press('#lensBrief', '후속 조사')
    contains('#worker details[open] pre', '상주 AI')
    click('#openMonitor')
    click('#fixTrace')
    contains('#lensBrief', '성공 표시')
    contains('#tailRows', '인스턴스')
    contains('#storyHead','실패 → 통과 표시')
    assert p.locator('.turn.compressed').count()==1
    assert p.locator('.output-block').count()==4
    press('#storyHead','이전 근거')
    contains('.has-fail','Received')
    press('#storyHead','최근 근거')
    contains('.turn:last-child','9 passed')
    assert p.locator('.output-block').count()==10
    click('#openTerm')
    assert p.locator('#lensStream').is_visible() and p.locator('#console').is_visible()
    # Opening the terminal focuses its input on the next frame. Let that land first,
    # or a late frame takes the key press meant for the grip.
    p.wait_for_function("() => document.activeElement?.id === 'demoInput'")
    p.focus('#dockGrip')
    assert p.evaluate('() => document.activeElement.id') == 'dockGrip'
    height=int(p.locator('#dockGrip').get_attribute('aria-valuenow'))
    p.keyboard.press('ArrowDown')
    assert int(p.locator('#dockGrip').get_attribute('aria-valuenow'))==height+5
    # A visible console can still be squeezed below the project rail in a single-column grid.
    prompt = p.locator('#demoInput')
    unsent = '미전송 초안 · 동시 요청부터 검증해 줘'
    sides = [p.locator(s) for s in ('.lens-index', '.lens-insight', '#toggleRail')]
    for w, h in [(1024, 768), (1440, 920)]:
        p.set_viewport_size({'width': w, 'height': h})
        click('#jumpTerminal')
        prompt.fill(unsent)
        prompt.evaluate('e => e.setSelectionRange(0, 6)')
        p.wait_for_function('() => term.rows === fit.proposeDimensions()?.rows')
        visible = [side.is_visible() for side in sides]
        old_y = p.locator('#term').bounding_box()['y']
        rows = p.evaluate('term.rows')
        p.keyboard.press('Alt+f')
        assert p.locator('#lensStream').is_hidden() and p.locator('#console').is_visible()
        assert all(side.is_hidden() for side in sides), (w, h)
        p.wait_for_function('rows => term.rows > rows', arg=rows)
        p.keyboard.press('Alt+f')
        p.wait_for_function('rows => term.rows === rows', arg=rows)
        assert abs(p.locator('#term').bounding_box()['y'] - old_y) < 2
        assert [side.is_visible() for side in sides] == visible
        assert prompt.input_value() == unsent
        assert prompt.evaluate('e => [document.activeElement === e, e.selectionStart, e.selectionEnd]') == [True, 0, 6]
    prompt.fill('')
    # Inside the terminal Alt+F belongs to the CLI (word forward), not the focus toggle.
    # The offline terminal disables stdin. Enable it only to observe what xterm would send.
    p.evaluate("() => { window.altSent = []; term.options.disableStdin = false; term.onData(d => altSent.push(d)); }")
    focused = p.locator('#lensStream').is_hidden()
    p.focus('#console textarea')
    p.keyboard.press('Alt+f')
    p.wait_for_function('() => altSent.length > 0')
    assert p.evaluate('altSent') == ['\x1bf']
    assert p.locator('#lensStream').is_hidden() == focused
    p.evaluate('() => { term.options.disableStdin = true; }')
    click('[data-tab=git]')
    contains('#patch','reuses an approval')
    click('#files button')
    contains('#patch','gateway.charge')
    click('#closeDock')
    assert p.locator('#lensStream').is_visible() and p.locator('#patch').is_visible()
    assert p.locator('.lens-center').evaluate('e=>e.scrollTop')==0
    assert p.evaluate('term===window.originalTerm')
    print('passed chronological summaries, backward/forward evidence links, dock, resize, maximize')
    press('#lensActions', '초안')
    click('#actions .primary')
    assert '동시성' in p.locator('#demoInput').input_value()
    p.keyboard.press('Alt+5')
    contains("#lensStream","다시 실행")
    click('#clearScreen')
    click('#actions .primary')
    contains('#lensStream', '멈췄습니다')
    click('#openTerm')
    contains('.lens-tail','다시 관찰')
    click('#freezeTail')
    contains('#lensStream', '다시 실행')
    contains('.lens-tail','화면 고정')
    click('#closeDock')
    p.wait_for_timeout(300)
    click('#frames')
    assert 1 <= p.locator('.frame-pick').count() <= 12
    click('.frame-pick')
    contains('#liveNote', '고정됨')
    click('#freezeTail')
    print('passed replay, coaching, draft, handoff, search, fold, focus, pause')
    p.evaluate("() => term.write('\\x1b[?1049h\\x1b[H널 테스트 · 1%\\r\\x1b[2K처리 80%')")
    contains('#tailRows', '처리 80%')
    assert '1%' not in p.locator('#tailRows').inner_text()
    p.evaluate("() => term.write('\\x1b[?1049l')")
    contains('#lensOther', '최근 대화형 화면')
    press('#lensOther', '최근 대화형 화면')
    contains('#tailRows', '처리 80%')
    click('#freezeTail')
    print('passed alternate buffer retention')
    print('passing multi-project work between sessions')
    suggestion = p.locator('.lens-advice p').first.inner_text()
    click('.keepAction')
    assert suggestion == p.locator('.taskForm input').first.input_value()
    p.fill('.taskForm input:not([type=checkbox])', '검증 <img src=x> 두 노드')
    p.fill('.taskForm textarea', '공유 DB에서 재시도')
    click('#actions .primary')
    contains('#workTasks','검증 <img')
    assert p.locator('#workTasks img').count()==0
    click('#workTasks .workTask')
    press('.taskActions', '수정')
    click('.taskForm input[type=checkbox]')
    click('#actions .primary')
    assert '동일 키' in p.locator('#workTasks .workTask').first.inner_text()
    press('#workTasks','두 노드')
    press('.taskActions','먼저 하기')
    press('.taskActions','전달 초안')
    assert '공유 DB' in p.locator('#dialog textarea').input_value()
    click('#close')
    click('#workMenu')
    assert 'identity-api' in p.locator('.jumpChoice').first.inner_text()
    p.keyboard.press('ArrowDown')
    assert 'ledger-api' in p.locator('.jumpChoice[aria-selected=true]').inner_text()
    p.keyboard.press('Escape')
    click('#fixTrace')
    p.wait_for_timeout(120)
    press('#workList','identity-api')
    contains('#lensBrief','권한 요청을 직접')
    assert p.locator('.choiceAction').count()==0
    assert '초안' not in p.locator('#lensActions').inner_text()
    assert '두 노드' not in p.locator('#workTasks').inner_text()
    assert '검증 <img' not in p.locator('body').inner_text()
    click('#openTerm')
    p.fill('#demoInput','/deny')
    click('#demoSubmit')
    p.keyboard.press('Control+Shift+p')
    p.fill('.jumpSearch','storefront')
    p.keyboard.press('Enter')
    contains('.taskSheet','키보드')
    click('#close')
    contains('#tailLine','스크린 리더')
    p.wait_for_timeout(3800)
    p.keyboard.press('Control+k')
    p.fill('.jumpSearch','ledger')
    p.keyboard.press('Enter')
    contains('#returnInfo', '새 기록')
    click("#openMonitor")
    contains('#lensBrief','성공 표시와 검증 범위')
    click('#returnInfo')
    contains('.recap','다른 프로젝트')
    assert int(p.locator('.recapStats strong').nth(1).inner_text())>=1
    click('#close')
    press('#workTasks','두 노드')
    press('.taskActions','완료 기록')
    click('#close')
    assert '두 노드' not in p.locator('#workTasks').inner_text()
    click('#openTerm')
    click('[data-tab=log]')
    contains('#log','업무 완료 · 검증')
    click('#arm')
    click('#workMenu')
    click('.stopAll')
    assert p.locator('#arm').get_attribute('aria-checked')=='false'
    click('#openMonitor')
    assert not errors, errors
    print('passed project search, keyboard, task lifecycle, stale view isolation, background return, global disarm')

    p.evaluate(r"() => term.write('\r\n❯ 조사해 줘\r\n● Read(a.ts)\r\n● Bash(ls)\r\n● Read(b.ts)\r\n● Bash(deploy)\r\n● Update(c.ts)\r\n● 결과 확인')")
    contains('.rangeToggle', '3건')
    contains('.turn:last-child', 'deploy')
    assert p.locator('.range .output-block').count() == 0
    click('.rangeToggle')
    assert p.locator('.range .output-block').count() == 3
    click('.rangeToggle')
    p.fill('#findText', 'b.ts')
    contains('.output-block', 'b.ts')
    assert p.locator('.rangeToggle').count() == 0
    p.fill('#findText', '')
    print('passed compact lookups, visible nonlisting command and search within a fold')
    click('#growStory')
    click('#jumpTerminal')
    p.wait_for_timeout(200)
    before=p.locator('#term').bounding_box()['y']
    p.fill('#demoInput','진행 중인 입력')
    p.evaluate(r'''() => term.write('\r\n❯ 추가 점검\r\n● Bash(npm test)\r\nFAIL mismatch\r\n● 결과 확인')''')
    contains("#lensStream","mismatch")
    assert abs(p.locator('#term').bounding_box()['y']-before)<2
    assert p.locator('#demoInput').input_value()=='진행 중인 입력'
    p.keyboard.press('Alt+4')
    last=p.locator('#log').bounding_box()['y']
    p.keyboard.press('Alt+3')
    assert p.locator('#web').is_visible()
    click('#closeDock')
    assert abs(p.locator('#log').bounding_box()['y']-last)<2
    click('#openMonitor')
    click('#growStory')
    print('passed scroll anchor during live output, retained draft and browser return')

    for w, h in [(1030, 700), (1280, 800), (1920, 1080), (390, 844)]:
        p.set_viewport_size({'width': w, 'height': h})
        p.wait_for_timeout(150)
        dims = p.evaluate("['body','#monitor','header'].map(s=>[document.querySelector(s).clientWidth,document.querySelector(s).scrollWidth])")
        print('viewport', w, dims)
        assert all((s[0] >= s[1] - 1 for s in dims))
    p.set_viewport_size({'width': 1280, 'height': 800})
    p.evaluate(r"""async () => {
      const big = Array.from({length:6500}, (_,i) => i%12 === 0
        ? '● Read(path/to/example.ts)' : 'line-'+i+' · 한글 예시').join('\r\n')
      await new Promise(done => term.write('\r\n' + big, done))
    }""")
    contains('#lensStream', '이전 그룹 더 보기')
    click('.rangeToggle')
    assert p.locator('.output-block').count() == 50
    click('.more-rows')
    if p.locator('.rangeToggle[aria-expanded=false]').count():
        click('.rangeToggle[aria-expanded=false]')
    assert p.locator('.output-block').count() > 50
    print('passed 6500 physical rows, first 50 groups and older history')
    click('#jumpTerminal')
    click('#stop')
    assert p.locator('#launch').is_visible() and p.locator('#console').is_visible()
    assert p.locator('#term.ended').count()==1
    assert p.evaluate('term.options.disableStdin')
    click('#start')
    contains('#lensStream','기대 1 / 실제 4')
    assert p.locator('#term.ended').count()==0
    assert p.locator('#console .xterm').count()==1
    print('passed ended session output, restart and single terminal')
    click('#jumpTests')
    click('.projectLimit')
    p.select_option('#autoCap','3')
    click('#enforcePass')
    click('#actions .primary')
    contains('.projectLimit','통과 필수')
    click('.compareRun')
    assert p.locator('#testEntry').input_value().endswith('authorize.spec.ts')
    click('#actions .primary')
    contains('#validation','원본 실행')
    press('#validation','중단')
    contains('#validation','중단')
    p.locator('.compareRun').wait_for()
    click('.compareRun')
    click('#actions .primary')
    contains('#validation','실패 · 3/5 → 3/5')
    contains('#lensBrief','실행한 테스트가 실패했습니다')
    assert '초안' not in p.locator('#lensActions').inner_text()
    click('.fullResult')
    assert p.locator('#dialog .vCase').count()==5
    click('#dialog .vCase summary')
    contains('#dialog','기대 1회')
    click('.ackValidation')
    contains('#validation','결과 검토함')
    click('#lensActions .primary')
    click('.addTestSummary')
    summary=p.locator('#dialog textarea').input_value()
    assert '3/5 → 3/5' in summary and '미적용' in summary and 'authorize.spec.ts' not in summary
    click('#close')
    click('#openBoard')
    click('.judge-actions .primary')
    click('#actions .primary')
    p.locator('.enforceRun').wait_for(timeout=10000)
    click('.enforceRun')
    click('#actions .primary')
    contains('#validation','통과 · 3/5 → 5/5')
    contains('#validation','해소 2')
    contains('#validation','변경안 미적용')
    click('#openBoard')
    contains('.judge-actions','예시 변경안 적용')
    click('.judge-actions .primary')
    click('#actions .primary')
    click('#openMonitor')
    click('#goalChecks')
    click('.criterionName')
    click('.testAttach input')
    p.fill('.criteriaForm textarea','예시 통과 범위 대조')
    click('[data-judgment=verified]')
    contains('.criteriaList','테스트 5건')
    click('#close')
    click('#handoff')
    assert '3/5 → 5/5' in p.locator('#dialog textarea').input_value()
    click('#close')
    click('#jumpTests')
    for width in (390,1030,1440):
        p.set_viewport_size({'width':width,'height':800})
        p.wait_for_timeout(120)
        assert p.evaluate("['#validation','#dockBar','#monitor'].every(x=>{const el=document.querySelector(x);return el.scrollWidth<=el.clientWidth+1})")
    print('passed manual and comparison runs, cancellation, strict gate, reviewed evidence and history')
    assert not errors and len(requests) == 1, (errors, requests)
    print('no external requests, no browser errors')
    b.close()
