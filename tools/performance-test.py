"""Measure real xterm refreshes and interaction cost using offline sample data only.
Run with one or more built preview files. No credentials, external requests or model calls.
"""
import argparse
import json
import os
import statistics
from pathlib import Path

from playwright.sync_api import sync_playwright


MEASURE = r"""async ({count}) => {
  const stats = {}, lens = WeaveLens, story = WeaveStory;
  const note = (k,v) => (stats[k] ||= []).push(Math.round(v*100)/100);
  const layout = ()=>document.querySelector('#lensStream').offsetHeight;
  const now = ()=>performance.now();
  const frame = ()=>new Promise(resolve=>requestAnimationFrame(resolve));
  const write = s=>new Promise(done=>term.write(s,done));
  const lines = Array.from({length:6500},(_,i)=>{
    switch(i%12) {
    case 0:return '● Bash(npm test -- group-'+i+')';
    case 1:return 'PASS 1 passed';
    case 2:return '● Read(src/ledger/transaction-'+i+'.ts)';
    case 8:return '● Update(src/api/payment-'+i+'.ts)';
    case 9:return '  + await payments.runOnce(key)';
    default:return 'regel-'+i+' · 요청별 메모 · 처리된 레코드 '+i;
    }
  });
  lines[120]='● Read(src/needle-first.ts)';
  await write('\r\n'+lines.join('\r\n'));
  await new Promise(r=>setTimeout(r,550));
  const start=lens.screen(term.buffer.active);
  if(start.lines.length<6450)throw Error('workload not loaded: '+start.lines.length);
  const input=document.querySelector('#demoInput');
  input.value='전송 전 초안 · 결제 검증';
  let pending=null;
  // Observe elapsed work in the production timer callback. Do not advance
  // or patch the timers. Capture through the next synchronous layout read.
  const screen=lens.screen;
  lens.screen=function(...args){
    const sample=pending, t0=now();
    const result=screen.apply(this,args);
    if(sample){
      pending=null;
      const read=now()-t0;
      queueMicrotask(()=>{
        layout();
        const t1=now();
        if(sample.key){
          note(sample.key,t1-t0);
          note(sample.key+'_screen',read);
          note(sample.key+'_visible',t1-sample.at);
        }
        sample.resolve();
      });
    }
    return result;
  };
  const capture=async (s,key)=>{
    let resolve;
    const completed=new Promise(r=>{resolve=r});
    pending={key,at:now(),resolve};
    await write(s);
    let timeout;
    try{
      await Promise.race([completed,new Promise((_,reject)=>{
        timeout=setTimeout(()=>reject(Error('refresh timed out '+key)),4000);
      })]);
    }finally{clearTimeout(timeout)}
  };
  for(let i=-2;i<count;i++){
    await capture('\r\x1b[2K● 결과 확인 중 '+i,i<0?'':'redraw');
    if(!document.querySelector('#tailLine').textContent.includes('결과 확인 중 '+i))throw Error('stale redraw');
    await capture('\r\n● Bash(gradlew test)\r\nTests run: 9, Failures: 1, Errors: 0, Skipped: 2\r\nFAIL check-'+i,i<0?'':'scroll');
    if(!document.querySelector('#tailLine').textContent.includes('check-'+i))throw Error('stale scroll');
  }
  function act(k,fn,warm){
    const t=now();fn();layout();
    if(!warm)note(k,now()-t);
  }
  const search=document.querySelector('#findText');
  const find=q=>{search.value=q;search.dispatchEvent(new Event('input'))};
  const source=structuredClone(state);
  for(let i=-2;i<count;i++){
    await frame();
    const warm=i<0;
    act('lookup',()=>find('needle-first'),warm);
    if(!document.querySelector('#lensStream').textContent.includes('needle-first'))throw Error('search');
    act('restore',()=>find(''),warm);
    act('return',()=>{monitor.hide();monitor.open()},warm);
    act('state',()=>sync(structuredClone(source)),warm);
  }
  const observe = new MutationObserver(()=>{});
  const root=document.querySelector('#monitor');
  observe.observe(root,{subtree:true,childList:true,attributes:true,characterData:true});
  for(let i=0;i<10;i++)sync(structuredClone(source));
  note('mutations_10',observe.takeRecords().length);
  observe.disconnect();
  if(input.value!=='전송 전 초안 · 결제 검증')throw Error('draft');
  const paths=Array.from({length:5000},(_,i)=>({status:' M',name:'src/modules/패키지-'+i+'.ts'}));
  repo={branch:'benchmark',files:paths};
  api.diff=async name=>'preview '+name;
  for(let i=-1;i<Math.min(count,6);i++){
    await frame();
    act('git',()=>files(paths[4999].name),i<0);
    if(document.querySelector('#files .active')?.dataset.name!==paths[4999].name)throw Error('wrong file');
  }
  note('gitButtons',document.querySelectorAll('#files button').length);
  const last=lens.screen(term.buffer.active);
  const full=story.build(lens.digest(last.lines,last.type));
  return {rows:start.lines.length,groups:full.byId.size,stats};
}"""


def measure(browser, path, count):
    p = browser.new_page(offline=True, viewport={"width": 1440, "height": 920})
    errors, urls = [], []
    p.on("pageerror", lambda e: errors.append(str(e)))
    p.on("request", lambda r: urls.append(r.url))
    p.goto(path.resolve().as_uri())
    p.wait_for_selector("#lensStream .has-fail")
    p.wait_for_timeout(400)
    result = p.evaluate(MEASURE, {"count": count})
    p.close()
    assert not errors, errors
    assert len(urls) == 1 and urls[0].startswith("file:"), urls
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("preview", nargs="*", type=Path,
                        default=[Path(__file__).resolve().parents[1] / "dist/Weave-Preview.html"])
    parser.add_argument("--samples", type=int, default=12)
    parser.add_argument("--rounds", type=int, default=1)
    args = parser.parse_args()
    assert 1 <= args.samples <= 24 and 1 <= args.rounds <= 10
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.environ.get("WEAVE_TEST_CHROMIUM"))
        for k in range(args.rounds):
            for path in (args.preview[::-1] if k % 2 else args.preview):
                result = measure(browser, path, args.samples)
                result["median"] = {key: round(statistics.median(values), 2)
                                    for key, values in result["stats"].items()}
                result.update(file=path.name, browser=browser.version, run=k+1)
                print(json.dumps(result, ensure_ascii=False), flush=True)
        browser.close()


if __name__ == "__main__":
    main()
