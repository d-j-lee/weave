"""Use the real phone transport and dialog on loopback. Facts, voice and the share sheet are fixtures."""
from contextlib import contextmanager
import os
from pathlib import Path
import re
import subprocess
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
SERVER = """
const { createAssistantServer } = require('./src/core/assistant-server.cjs');
const dialog = require('./src/core/assistant-dialog.js').create();
const facts = {
  key: 'not-for-client',
  headline: '검증 결과를 확인해 주세요',
  summary: '완료 기준 2개 중 1개를 확인했어요.',
  advice: '같은 조건에서 다시 검증했는지 살펴보세요.',
  tone: 'warn', phase: 'Claude · 검증 중', deadline: null,
  evidence: ['검증 한 건 실패', '완료 기준 한 건 미확인'],
  progress: {done: 1, total: 2},
  choices: [
    {id: 'check', title: '검증 기록 확인', detail: '실패한 검사와 변경 범위를 대조해요.'},
    {id: 'evidence', title: '근거 대조', detail: '판단과 검증 기록의 연결을 확인해요.'}
  ]
};
const server = createAssistantServer({
  port: 0,
  dispatch: (op, body, client) => dialog.dispatch(op, body, facts, client),
});
server.start().then(port => {
  console.log(port);
  require('node:readline').createInterface({input: process.stdin}).on('line', message => {
    if (message === 'change') {
      facts.headline = '새 판단';
      facts.evidence = ['<b>문자 그대로</b>'];
      console.log('changed');
    } else if (message === 'count') console.log(server.count());
    else console.log(server.pair().code);
  });
});
"""


@contextmanager
def local_assistant(*args):
    proc = subprocess.Popen(["node", *(args or ("-e", SERVER))], cwd=ROOT, stdin=subprocess.PIPE,
                            stdout=subprocess.PIPE, text=True, encoding="utf-8")

    def control(cmd):
        proc.stdin.write(cmd + "\n")
        proc.stdin.flush()
        return proc.stdout.readline().strip()

    try:
        yield "http://127.0.0.1:" + str(int(proc.stdout.readline())) + "/", control
    finally:
        proc.terminate()
        proc.wait(timeout=5)


def fit(width):
    page.set_viewport_size({"width": width, "height": 844})
    for node in page.locator("body, .bar, main, .grid, .panel, footer, dialog").all():
        if node.is_visible():
            assert node.evaluate("el => el.scrollWidth <= el.clientWidth + 1"), (width, node)


def pair():
    code = control("pair")
    page.fill("#code", code[:5] + " " + code[5:])
    page.tap("#connect")
    expect(loc("#desk")).to_be_visible()


def shot(name):
    if target := os.environ.get("WEAVE_MOBILE_SCREENSHOTS"):
        page.screenshot(path=Path(target) / (name + ".png"))


with local_assistant() as (url, control), sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.environ.get("WEAVE_TEST_CHROMIUM"))
    page = browser.new_page(viewport={"width": 390, "height": 844}, locale="ko-KR",
                            has_touch=True, is_mobile=True)
    page.set_default_timeout(8000)
    errors, requests = [], []

    def intercept(route):
        if not route.request.url.startswith(url):
            errors.append("Unexpected resource")
            return route.abort()
        requests.append(route.request.url[len(url):])
        route.continue_()

    page.on("pageerror", lambda error: errors.append(str(error)))
    page.route("**/*", intercept)
    page.add_init_script("""
      window.spoken = [];
      window.hear = (...words) => window.testMic.onresult({
        resultIndex: 0, results: words.map(transcript => Object.assign([{transcript}], {isFinal:true}))
      });
      window.SpeechRecognition = class {
        start() { window.testMic = this; }
        abort() { window.aborted = true; }
      };
      Object.defineProperty(navigator, 'wakeLock', {value:{
        request: async () => {
          window.awake = true;
          return { release: async () => { window.awake = false; } };
        }
      }});
      Object.defineProperty(window, 'speechSynthesis', {value:sessionStorage.noAudio ? undefined : {
        speak(item) { window.testSpoken = item; window.spoken.push(item.text); }, cancel() { window.stopped = true; }
      }});
      Object.defineProperty(navigator,'share',{value:async msg=>{window.shared=msg}});
      Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text}}});
    """)
    loc, tap, js = page.locator, page.tap, page.evaluate
    page.goto(url)
    fit(320)
    fit(390)
    shot("mobile-pair")
    pair()
    for width in (320, 760, 1200, 390):
        fit(width)
    shot("mobile-brief")
    page.emulate_media(color_scheme="dark")
    fit(320)
    fit(390)
    shot("mobile-dark")
    page.emulate_media(color_scheme="light")
    assert js("localStorage.length") == 0 and control("count") == "1"
    page.reload()
    expect(loc("#headline")).to_have_text("검증 결과를 확인해 주세요")
    tap(".choice:first-child")
    expect(loc("#selection")).to_have_text("검증 기록 확인")
    page.fill("#message", "아니 두 번째")
    tap("#send")
    expect(loc("#selection")).to_have_text("근거 대조")
    tap("#confirm")
    expect(loc("#draftState")).to_have_text("PC 검토 대기 중")
    tap("#cancel")
    expect(loc("#draft")).to_be_hidden()
    page.select_option("#watch", "changes")
    expect(loc("#reply")).to_contain_text("알림")

    # Reading never grants implicit microphone consent, and sharing never opens an app by itself.
    tap("#read")
    tap("#allow")
    assert "알림" in js("window.testSpoken.text")
    tap("#read")
    tap("#mic")
    tap("#decline")
    assert not js("!!window.testMic")
    tap("#mic")
    tap("#allow")
    js("window.hear('왜')")
    expect(loc("#read")).to_have_text("멈춤")
    js("window.testSpoken.onend()")
    expect(loc("#mic")).to_have_attribute("aria-pressed", "true")
    tap("#mic")
    assert js("window.aborted")
    # A late result from the cancelled follow-up cannot change the selection.
    js("window.hear('1번')")
    tap("#later")
    expect(loc("#watch")).to_have_value("quiet")
    expect(loc("#draft")).to_be_hidden()
    tap("#delta")
    expect(loc("#reply")).to_contain_text("첫 브리핑")
    tap("#gpt")
    expect(loc("#chat")).to_be_visible()
    prompt = loc("#prompt").input_value()
    assert "not-for-client" not in prompt and not js("!!window.shared || !!window.copied")
    answer = re.search(r"WEAVE-[A-F0-9]{16}-2", prompt).group()
    fit(320)
    fit(390)
    shot("mobile-chat")
    tap("#copy")
    tap("#share")
    assert js("window.copied") == prompt and js("window.shared") == {"text": prompt}
    page.fill("#answer", answer + "\n개인 메모")
    tap("#import")
    expect(loc("#feedback")).to_contain_text("한 줄")
    assert "api/import" not in requests
    page.fill("#answer", answer)
    tap("#import")
    expect(loc("#draftState")).to_have_text("선택 초안")
    expect(loc("#selection")).to_have_text("근거 대조")
    shot("mobile-decision")

    # Simulate returning from another Android app after a second device changed the draft.
    tap("#gpt")
    expect(loc("#chat")).to_be_visible()
    js("""async () => {
      const headers = {Authorization: 'Bearer ' + sessionStorage.getItem(sessionStorage.key(0)),
                       'Content-Type': 'application/json'};
      const send = (op, data) => fetch('/api/' + op, {
        method: 'POST', headers, body: JSON.stringify(data)
      }).then(r => r.json());
      const {revision} = await send('view', {});
      await send('say', {revision, text: '1번'});
      document.dispatchEvent(new Event('visibilitychange'));
    }""")
    expect(loc("#import")).to_be_disabled()
    expect(loc("#copy")).to_be_disabled()
    expect(loc("#share")).to_be_disabled()
    tap("#close")
    expect(loc("#selection")).to_have_text("검증 기록 확인")

    # A competing assistant moved the case. Old text is never replayed for the replacement.
    page.fill("#message", "1번")
    assert control("change") == "changed"
    before = requests.count("api/say")
    tap("#send")
    expect(loc("#headline")).to_have_text("새 판단")
    expect(loc("#evidence")).to_have_text("<b>문자 그대로</b>")
    expect(loc("#draft")).to_be_hidden()
    assert requests.count("api/say") <= before + 1
    tap("#logout")
    tap("#leave")
    expect(loc("#pair")).to_be_visible()
    assert control("count") == "0" and js("sessionStorage.length") == 0
    pair()
    js("sessionStorage.setItem(sessionStorage.key(0),'invalid')")
    page.reload()
    expect(loc("#error")).to_be_visible()
    expect(loc("#pair")).to_be_visible()
    assert js("sessionStorage.length") == 0 and not errors, errors
    print("Phone UI: pairing, layout, drafting, voice, ChatGPT handoff, stale revision and exit passed (fixtures)")

    with local_assistant("tools/assistant-fixture.cjs") as (url, control):
        def hear(text):
            expect(loc("#mic")).to_have_attribute("aria-pressed", "true")
            js("text => window.hear(text)", text)

        def answer(text):
            expect(loc("#read")).to_have_text("멈춤")
            assert text in js("window.testSpoken.text"), js("window.testSpoken.text")
            js("window.testSpoken.onend()")

        page.goto(url)
        pair()
        expect(loc("#device")).to_have_text(re.compile("[A-F0-9]{6}"))
        expect(loc("#grant")).to_be_hidden()
        assert control("delegate") == "ok"
        tap("#refresh")
        expect(loc("#allowed")).to_contain_text("남은 3회")
        tap("#allowed button")
        expect(loc("#run")).to_be_enabled()
        for width in (320, 760, 390):
            fit(width)
        loc("#grant").evaluate("el => el.scrollIntoView({block:'center'})")
        shot("mobile-grant")
        tap("#withdraw")
        expect(loc("#pending")).to_be_hidden()
        assert control("status") == "0"

        # Review-only controls clear the pending delegation without consuming an action.
        tap("#allowed button")
        expect(loc("#run")).to_be_enabled()
        tap(".choice:first-child")
        expect(loc("#pending")).to_be_hidden()
        tap("#confirm")
        expect(loc("#draftState")).to_have_text("PC 검토 대기 중")
        tap("#cancel")
        expect(loc("#draft")).to_be_hidden()

        # After one opt-in and microphone gesture there are no taps through the final report.
        tap("#mic")
        expect(loc("#grantNote")).to_be_visible()
        tap("#allow")
        hear("브리핑")
        answer("위임")
        hear("위임 목록")
        answer("테스트 재실행")
        hear("첫 번째")
        expect(loc("#pending")).to_be_visible()
        expect(loc("#run")).to_be_disabled()
        answer("남은 3회")
        expect(loc("#run")).to_be_enabled()
        hear("아니 두 번째")
        answer("허용된 범위")
        expect(loc("#pending")).to_be_hidden()
        hear("테스트 재실행")
        answer("남은 3회")
        hear("확정")
        answer("실행 확정")
        assert control("status") == "0"
        hear("실행 확정")
        answer("접수")
        expect(loc("#jobStatus")).to_have_text("완료")
        result = "테스트 3개 중 3개 통과했어요."
        expect(loc("#jobSummary")).to_have_text(result)
        assert js("window.awake")
        answer(result)
        assert not js("window.awake")
        expect(loc("#voiceSession")).to_be_hidden()
        expect(loc("#mic")).to_have_attribute("aria-pressed", "false")
        assert control("status") == "1"
        tap("#refresh")
        expect(loc("#allowed")).to_contain_text("남은 2회")
        assert js("window.spoken").count(result) == 1
        loc("#grant").evaluate("el => el.scrollIntoView({block:'center'})")
        shot("mobile-result")
        tap("#repeat")
        answer(result)

        # Losing the confirmation before delivery cannot turn the previous success into this result.
        tap("#mic")
        hear("테스트 재실행")
        answer("남은 2회")
        expect(loc("#jobTitle")).to_contain_text("지난 실행")
        page.route("**/api/say", lambda route: route.abort(), times=1)
        hear("실행 확정")
        expect(loc("#voiceSession")).to_be_hidden()
        assert control("status") == "1"
        expect(loc("#jobStatus")).to_have_text("접수 미확인")
        expect(loc("#repeat")).to_be_hidden()
        tap("#refresh")
        expect(loc("#connection")).to_have_text("PC 연결됨")
        tap("#mic")
        hear("결과 알려줘")
        answer("접수를 확인하지 못했어요")
        expect(loc("#jobStatus")).to_have_text("접수 미확인")
        expect(loc("#repeat")).to_be_hidden()
        expect(loc("#jobSummary")).not_to_contain_text(result)
        assert control("status") == "1" and js("window.spoken").count(result) == 2

        page.reload()
        expect(loc("#jobStatus")).to_have_text("접수 미확인")
        loc("#job").evaluate("el => el.scrollIntoView({block:'center'})")
        shot("mobile-unconfirmed")
        tap("#read")
        tap("#allow")
        answer("접수를 확인하지 못했어요")

        # Do not inherit the last readback after leaving the screen or switching recognition sessions.
        tap("#mic")
        tap("#allow")
        hear("테스트 다시 돌려줘")
        answer("남은 2회")
        js("window.dispatchEvent(new Event('pagehide'))")
        expect(loc("#run")).to_be_disabled()
        before = requests.count("api/say")
        js("window.hear('실행 확정')")
        tap("#mic")
        hear("실행 확정")
        answer("다시 선택")
        assert requests.count("api/say") == before and control("status") == "1"
        hear("테스트 재실행")
        answer("남은 2회")

        # A stale confirmation has no effect and is not automatically replayed.
        assert control("change") == "ok"
        before = requests.count("api/say")
        hear("실행 확정")
        expect(loc("#voiceSession")).to_be_hidden()
        expect(loc("#pending")).to_be_hidden()
        assert requests.count("api/say") == before + 1 and control("status") == "1"

        # A failed readback or expired listening window cannot arm a voice confirmation.
        tap("#mic")
        hear("테스트 재실행")
        expect(loc("#read")).to_have_text("멈춤")
        js("window.testSpoken.onerror(); window.testSpoken.onend()")
        expect(loc("#run")).to_be_disabled()
        expect(loc("#voiceSession")).to_be_hidden()
        tap("#mic")
        hear("테스트 재실행")
        answer("남은 2회")
        js("window.clock = Date.now; Date.now = () => window.clock() + 121000")
        before = requests.count("api/say")
        hear("실행 확정")
        expect(loc("#voiceSession")).to_be_hidden()
        js("Date.now = window.clock")
        assert requests.count("api/say") == before and control("status") == "1"

        # Stopping the conversation leaves the submitted work intact without reading it later.
        assert control("slow") == "ok"
        tap("#mic")
        hear("테스트 재실행")
        answer("남은 2회")
        hear("실행 확정")
        answer("접수")
        expect(loc("#jobStatus")).to_have_text("진행 중")
        expect(loc("#allowed button")).to_be_disabled()
        tap("#end")
        assert control("status") == "2" and control("finish") == "ok"
        tap("#refresh")
        expect(loc("#jobStatus")).to_have_text("완료")
        assert result not in js("window.spoken") and js("sessionStorage.length") == 1

        # The PC received the third confirmation but the phone lost the response. Only poll on recovery.
        assert control("slow") == "ok"
        tap("#mic")
        hear("테스트 재실행")
        answer("남은 1회")

        def lose_ack(route):
            route.fetch()
            route.abort()

        page.route("**/api/say", lose_ack, times=1)
        hear("실행 확정")
        expect(loc("#voiceSession")).to_be_hidden()
        assert not js("window.awake")
        expect(loc("#jobStatus")).to_have_text("접수 미확인")
        before = requests.count("api/say")
        tap("#mic")
        hear("결과 알려줘")
        answer("접수")
        expect(loc("#allowed button")).to_contain_text("사용 불가")
        expect(loc("#jobStatus")).to_have_text("진행 중")
        assert control("finish") == "ok"
        expect(loc("#jobStatus")).to_have_text("완료")
        answer(result)
        assert requests.count("api/say") == before and js("sessionStorage.length") == 1
        assert control("status") == "3" and js("window.spoken").count(result) == 1

        js("sessionStorage.noAudio = '1'")
        page.reload()
        expect(loc("#jobStatus")).to_have_text("완료")
        expect(loc("#mic")).to_be_hidden()
        expect(loc("#voiceHelp")).to_be_visible()
        assert control("revoke") == "ok"
        tap("#refresh")
        expect(loc("#grant")).to_be_hidden()
        assert not errors, errors
        print("Phone delegation: consent, hands-free approval, one report, stale state and stop passed (fixture)")
    browser.close()
