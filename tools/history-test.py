"""Measure one-record arrivals in an expanded journal and verify the reader's place."""
import os
from pathlib import Path
import statistics
from playwright.sync_api import sync_playwright

url = (Path(__file__).resolve().parents[1] / "dist/Weave-Preview.html").as_uri()
with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.environ.get("WEAVE_TEST_CHROMIUM"))
    page = browser.new_page(viewport={"width": 1440, "height": 920}, offline=True)
    page.set_default_timeout(10000)
    errors, requests = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("request", lambda r: requests.append(r.url))
    page.goto(url)
    page.locator("#lensStream .has-fail").first.wait_for()
    page.click("[data-tab=log]")
    result = page.evaluate("""() => {
      const now = Date.now(), owner = structuredClone(state);
      const event = seq => ({kind:'Note', time:now - (seq < 200 ? 86400000 : 0),
        message:'내용 ' + seq, seq, provider:owner.provider});
      const rows = Array.from({length:300}, (_,i)=>event(i+1));
      const apply = (seq, read) => sync({...owner, seq, read, events:rows.slice()});
      const row = n => document.querySelector('#timeline [data-seq="'+n+'"]');
      rows.pop();
      apply(299, 110);
      const collapsed = !row(175);
      revealEvent(175);
      const linked = row(175);
      rows.push(event(300));
      apply(300, 110);
      const keptLink = collapsed && linked === row(175) && linked === document.activeElement;
      for (let i=0; i<8 && !$('olderLog').hidden; i++) $('olderLog').click();
      revealEvent(175);
      const target = row(175), y = target.getBoundingClientRect().top;
      const input = $('demoInput');
      input.value = '전송 전 한글 초안';
      const samples = [];
      let retained = 0;
      for(let i=301; i<=322; i++){
        rows.shift();
        rows.push(event(i));
        const start = performance.now();
        apply(i,110);
        const fresh = row(i).getBoundingClientRect();
        if(!fresh.height) throw Error('missing newest row');
        if(i>302) samples.push(performance.now()-start);
        retained += target === row(175);
      }
      const focused = target === document.activeElement;
      const drift = Math.abs(row(175).getBoundingClientRect().top-y);
      const mounted = document.querySelectorAll('#timeline [data-seq]');
      const exact = mounted.length===300 && Array.from(mounted)
        .every((e,i)=>+e.dataset.seq===322-i && e.innerText.includes('내용 '+(322-i)));
      apply(322, 322);
      const marked = document.querySelectorAll('#timeline .muted').length===1 &&
        document.activeElement===target && target.classList.contains('eventTarget');
      const prior = row(175);
      rows[175-23]={...event(175),message:'새로 관측한 기록'};
      rows.shift();rows.push(event(323));
      apply(323,322);
      const replaced = row(175)!==prior && row(175).innerText.includes('새로 관측한 기록');
      const draft = input.value;
      sync({...owner,seq:1,read:0,events:[event(1)]});
      return {samples,keptLink,retained,focused,drift,exact,marked,replaced,draft,
        reset:!row(175) && !!row(1) && !target.isConnected};
    }""")
    values = result.pop("samples")
    print(f"Expanded journal, {len(values)} arrivals after warmup, median {statistics.median(values):.2f} ms")
    assert result["keptLink"] and result["retained"] == 22 and result["focused"] and result["drift"] < 3, result
    assert result["exact"] and result["marked"] and result["replaced"] and result["reset"], result
    assert result["draft"] == "전송 전 한글 초안" and not errors and requests == [url], (errors, requests)
    print("PASS focus, position, read boundary, replacement, reset and draft in a rolling 300-row journal")
    browser.close()
