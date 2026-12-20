"""Exercise the local guide through the built, offline UI. No credentials or model calls."""
import os
from pathlib import Path
from playwright.sync_api import sync_playwright

with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.environ.get('WEAVE_TEST_CHROMIUM'))
    p = browser.new_page(offline=True, viewport={'width': 1440, 'height': 900})
    p.set_default_timeout(7500)
    errors, requests = [], []
    p.on('pageerror', lambda e: errors.append(str(e)))
    p.on('request', lambda r: requests.append(r.url))
    p.goto((Path(__file__).resolve().parents[1] / 'dist' / 'Weave-Preview.html').as_uri())
    loc, click, run = p.locator, p.click, p.evaluate
    loc('#lensStream .has-fail').first.wait_for()
    p.fill('#demoInput', '결제 재현 / 미전송')
    run('window.originalTerm=term; window.snapshot=JSON.stringify(state)')
    p.keyboard.press('Alt+6')
    loc('#hbTitle').wait_for()
    assert loc('#openHandbook').get_attribute('aria-pressed') == 'true'
    assert not loc('#monitor').is_visible() and not loc('#board').is_visible()
    assert loc('#hbIndex button').count() == 8
    topics = run('WeaveHandbook.topics.map(t=>t.id)')
    for topic in topics:
        click('[data-topic='+topic+']')
        steps = loc('#hbArticle [data-stop]')
        assert steps.count() >= 3
        for i in range(steps.count()):
            steps.nth(i).click()
            assert steps.nth(i).get_attribute('aria-pressed') == 'true'
            assert loc('#hbDetail .hb-part').inner_text() == steps.nth(i).locator('b').inner_text()
            assert loc('#hbActions .hb-go').is_visible()
        click('.hb-faq summary >> nth=0')
        assert loc('.hb-faq details[open]').count() == 1
        assert not run("document.querySelector('#hbArticle').innerHTML.includes('undefined')")
    assert run('JSON.stringify(state)===window.snapshot')
    print('PASS interactive diagrams, every step, actions, answers and state isolation')

    def choose_option(name, value):
        p.get_by_label(name, exact=True).select_option(str(value))

    click('[data-topic=team]')
    assert loc('.hb-metric strong').all_text_contents() == ['6회','5회','11회','3회','8회']
    choose_option('구현 상한', 1)
    assert loc('.hb-metric strong').all_text_contents() == ['5회','4회','9회','3회','6회']
    choose_option('재작업', 0)
    assert loc('.hb-metric strong').nth(2).inner_text() == '5회'
    choose_option('프로젝트 잔여', 4)
    assert '부족' in loc('.hb-result').inner_text()
    click('[data-topic=autopilot]')
    def outcome(name):
        assert loc('.hb-result').get_attribute('data-kind') == name
    outcome('short')
    choose_option('5시간 잔여', 24)
    outcome('normal')
    choose_option('7일 잔여', 16)
    outcome('wait')
    choose_option('작업 상황', 'approval')
    outcome('hold')
    choose_option('작업 상황', 'stale')
    outcome('wait')
    assert loc('.hb-bar').first.evaluate('e=>e.offsetWidth') > 100
    assert run('JSON.stringify(state)===window.snapshot')
    click('#hbReturn')
    assert run('term===originalTerm && document.activeElement.id==="demoInput"')
    assert p.input_value('#demoInput') == '결제 재현 / 미전송'
    p.keyboard.press('F1')
    assert p.get_by_label('작업 상황', exact=True).input_value() == 'stale'
    assert loc('#hbCrumb').inner_text().endswith('오토파일럿과 한도')
    click('.hb-go')
    loc('#flightPanel').wait_for()
    click('#close')
    print('PASS cost planner and quota controls, no writes, input focus and correct tool destination')

    click('#openHandbook')
    p.keyboard.press('/')
    assert run('document.activeElement.id==="hbSearch"')
    p.fill('#hbSearch', '없는 개념 <img src=x>')
    assert not loc('#hbHits img').count() and '없습니다' in loc('#hbCount').inner_text()
    p.keyboard.press('Escape')
    assert loc('#handbook').is_visible()
    p.fill('#hbSearch', '시각에 앱이')
    p.keyboard.press('Enter')
    assert '초기화' in loc('.hb-faq details[open]').inner_text()
    p.fill('#hbSearch','Ctrl shift P')
    p.keyboard.press('ArrowDown')
    p.keyboard.press('Enter')
    assert run('document.activeElement.id==="hbKeys"')
    p.fill('#hbSearch','ConPTY')
    click('#hbHits .hb-hit >> nth=0')
    assert 'claude.exe' in loc('#hbDetail').inner_text()
    p.keyboard.press('Escape')
    p.keyboard.press('Control+Shift+P')
    p.fill('.jumpSearch','사용 안내')
    p.keyboard.press('Enter')
    loc('#handbook').wait_for()
    click('[data-topic=team]')
    click('#hbActions .hb-go')
    loc('#teamMode').wait_for()
    assert loc('#teamMode').get_attribute('aria-pressed') == 'true'
    click('#close')
    click('#openHandbook')
    click('#hbReturn')
    assert loc('#board').is_visible()
    click('#openMonitor')
    assert loc('#console .xterm').count() == 1
    print('PASS Korean and English search, shortcuts, palette, team setup and board recovery')
    click('#openHandbook')
    run(r"term.write('\r\n● Bash(npm test)\r\nFAIL guide-live-16')")
    p.wait_for_timeout(550)
    click('#hbReturn')
    assert 'guide-live-16' in loc('#tailLine').inner_text()
    assert run('term===originalTerm')
    click('#openHandbook')
    run("window.prevState=state; sync({...state,phase:'approval'})")
    assert loc('#hbContext').inner_text() == '권한 요청 확인'
    click('#hbContext')
    assert loc('#monitor').is_visible()
    run('sync(window.prevState)')
    click('#openHandbook')
    run("sync({...state,flight:{enabled:true,config:WeaveRunway.defaults(),view:WeaveHandbook.rehearsal(10,50,15,'normal').view}})")
    assert loc('#hbContext').inner_text() == '한도 확인'
    run('sync(window.prevState)')
    click('#openMonitor')
    assert loc('#monitor').is_visible()
    click('#openHandbook')
    click('#theme')
    for width in (350,390,760,880,1030,1280,1440,1920):
        p.set_viewport_size({'width':width,'height':855})
        p.wait_for_timeout(75)
        for topic in topics:
            if width<=870:
                choose_option('안내 주제',topic)
            else:
                click('[data-topic='+topic+']')
            gaps=run("""['header','#handbook','#hbPage','#hbArticle','.hb-graph','.hb-bottom','.hb-result','.hb-side']
              .map(id=>document.querySelector(id)).filter(Boolean).map(el=>el.scrollWidth-el.clientWidth)""")
            assert max(gaps)<=2,(width,topic,gaps)
    assert p.input_value('#demoInput')=='결제 재현 / 미전송'
    assert not errors, errors
    assert len(requests)==1 and requests[0].startswith('file:'),requests
    print('PASS live terminal, attention navigation, both themes, eight widths, offline')
    browser.close()
