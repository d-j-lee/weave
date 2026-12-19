"""Optional offline HTML acceptance check. Run after npm run preview with Python Playwright."""
from pathlib import Path
from playwright.sync_api import sync_playwright
import os
with sync_playwright() as pw:
    b = pw.chromium.launch(executable_path=os.environ.get('WEAVE_TEST_CHROMIUM'))
    p = b.new_page(viewport={'width': 1440, 'height': 920})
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
    contains('#lensStream', 'Received')
    assert p.locator('.value-chart').count() == 1
    click('.excerpt-group')
    assert 'Expected' in p.locator('#dialog textarea').input_value()
    click('#close')
    click('#foldGroups')
    assert p.locator('#lensStream .expanded').count() == 6
    click('#foldGroups')
    assert p.locator('#lensStream .expanded').count() == 0
    p.fill('#findText', 'authorize')
    assert p.locator('mark').count() >= 3
    p.fill('#findText', '')
    press('#lensList', '오류 단서')
    assert p.locator('.output-block').count() == 1
    press('#lensBrief', '근거 줄 보기')
    contains('#lensStream', 'Received')
    press('#lensBrief', '브라우저 근거 체험')
    press('#actions', '발췌에 넣기')
    assert 'docs.example.invalid' in p.locator('#dialog textarea').input_value()
    click('#close')
    click('#lensPolicy')
    p.locator('#dialog select').nth(1).select_option('prepare')
    p.locator('#dialog select').nth(3).select_option('1')
    p.locator('#dialog textarea').fill('동시성 문제가 발생한 경우 테스트 설계를 우선해 줘.')
    p.locator('#dialog input[type=checkbox]').check()
    click('#actions .primary')
    contains('#lensActions', '예약 해제')
    click('#freezeTail')
    old = p.locator('#tailRows').inner_text()
    click('#playTrace')
    p.wait_for_timeout(1700)
    assert p.locator('#tailRows').inner_text() == old
    contains('#lensBrief', '후속 조사')
    contains('#lensBrief', '완료')
    click('#freezeTail')
    press('#lensBrief', '후속 조사')
    contains('#worker', '상주 AI')
    click('#openMonitor')
    click('#fixTrace')
    contains('#lensBrief', '성공 표시')
    contains('#tailRows', '인스턴스')
    assert p.locator('.output-block').count() == 10
    press('#lensActions', '초안')
    click('#actions .primary')
    assert '동시성' in p.locator('#demoInput').input_value()
    p.keyboard.press('Alt+5')
    p.wait_for_function("document.getElementById('lensStream').innerText.includes('다시 실행')")
    click('#clearScreen')
    click('#actions .primary')
    contains('#lensStream', '멈췄습니다')
    click('#freezeTail')
    contains('#lensStream', '다시 실행')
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
    for w, h in [(1030, 700), (1280, 800), (1920, 1080), (390, 844)]:
        p.set_viewport_size({'width': w, 'height': h})
        p.wait_for_timeout(150)
        dims = p.evaluate("['body','#monitor','header'].map(s=>[document.querySelector(s).clientWidth,document.querySelector(s).scrollWidth])")
        print('viewport', w, dims)
        assert all((s[0] >= s[1] - 1 for s in dims))
    assert not errors and len(requests) == 1, (errors, requests)
    print('no external requests, no browser errors')
    b.close()
