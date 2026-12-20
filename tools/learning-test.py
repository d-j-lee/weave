"""Regression checks for project learning in the offline HTML artifact."""
import os
from pathlib import Path
from playwright.sync_api import sync_playwright

with sync_playwright() as pw:
    b=pw.chromium.launch(executable_path=os.environ.get("WEAVE_TEST_CHROMIUM"))
    p=b.new_page(offline=True, viewport={"width":1440,"height":920})
    p.set_default_timeout(6500)
    errors=[]
    requests=[]
    p.on('pageerror',lambda e:errors.append(str(e)))
    p.on('request',lambda r:requests.append(r.url))
    p.goto((Path(__file__).resolve().parents[1]/'dist'/'Weave-Preview.html').as_uri())
    def click(s):
        p.locator(s).first.click()
    def text(s):
        return p.locator(s).first.inner_text()
    def scenario(level):
        click('#autopilot')
        p.select_option('#flightScenario','7')
        assert p.locator('.flightAdvice').get_attribute('data-level')==level
        click('#close')
    click('#learning')
    assert '14%p' in text('.learnNew')
    assert '5.4%p → 1.2%p' in text('.learnOutcome')
    p.press('#learnScrub','Home')
    assert '8%p' in text('.learnNew')
    assert p.evaluate("document.activeElement.id==='learnScrub'")
    p.keyboard.press('End')
    assert '14%p' in text('.learnNew')
    click('#learnToggle')
    assert '기본값 고정' in text('#learnPanel')
    click('#close')
    scenario('normal')
    click('#learning')
    click('#learnToggle')
    click('#close')
    scenario('short')
    print('PASS rewind without mutation, default override and real autopilot threshold')
    click('#learning')
    click('[data-key="flow"]')
    assert '바로 재시도 1/3' in text('.learnOutcome')
    assert '발견한 순서 · 편집 → 셸 실행' in text('.learnOutcome')
    click('#close')
    click('#autopilot')
    assert 'Bash' not in p.input_value('#flightFallback')
    p.get_by_role('button',name='학습 제안 추가').click()
    p.get_by_role('button',name='대처에 추가').click()
    assert 'Bash' in p.input_value('#flightFallback')
    p.select_option('#flightScenario','6')
    click('#flightSubmit')
    assert 'Bash' in text('.flightOutput')
    click('#close')
    print('PASS independent opt-in for learned recovery direction')
    click('.reviewRow[data-id="test"] summary')
    click('.reviewRow[data-id="test"] .learnRate button:nth-child(2)')
    click('#newHelper')
    assert p.locator('#dialog select').first.input_value()=='test'
    click('#close')
    click('.reviewRow[data-id="test"] .learnRate button:first-child')
    click('#newHelper')
    assert p.locator('#dialog select').first.input_value()=='review'
    click('#close')
    print('PASS correction of a single feedback vote changes the first manual role')
    click('#learning')
    p.select_option('#learnMode','observe')
    click('#close')
    scenario('normal')
    click('#learning')
    p.select_option('#learnMode','auto')
    click('.learnExperiment[data-high="0"]')
    click('.learnExperiment[data-high="0"]')
    assert '8%p' in text('.learnNew')
    click('#close')
    scenario('normal')
    click('#theme')
    click('#learning')
    for width in [1280,760,390]:
        p.set_viewport_size({'width':width,'height':800})
        for name in ['cost','check','role','flow','view']:
            click('[data-key="'+name+'"]')
            assert p.evaluate("['#dialog','#learnPanel','.learnDetail'].every(s=>{const e=document.querySelector(s);return e.scrollWidth<=e.clientWidth+1})"),(width,name)
    click('#learnReset')
    assert '관측 0건' in text('.learnHead')
    p.select_option('#learnMode','off')
    assert p.locator('.learnExperiment').first.is_disabled()
    assert not errors,errors
    assert len(requests)==1,requests
    print('PASS observe-only, rollback after drift, all panels at three sizes, dark theme, reset and stop')
    b.close()
