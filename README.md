# Weave · 0.23.0 offline preview

[한국어 안내](https://github.com/d-j-lee/weave/blob/5949155658aab61a8abb636377cea75e72a79608/README.ko.md) · [Desktop app and source](https://github.com/d-j-lee/weave/tree/5949155658aab61a8abb636377cea75e72a79608) · [Download this demo](https://github.com/d-j-lee/weave/archive/refs/heads/preview.zip)

Extract the ZIP and open **Weave-Preview.html** in a desktop browser. Choose **예시 · Tour → English** for a guided walkthrough. The controls remain in Korean. In a narrow window, use **Ctrl+Shift+P** and search for **Tour**.

Trace a failed payment test, find a permission request in another project with **Alt+7**, review a blocked patch and prepare a team update in two languages. This example runs offline with simulated projects. It does not connect to an agent, read your working tree or launch a shell.

## Try the project autopilot

Press **Alt+8** and create an example Claude session. Open **오토파일럿** by the project goal before starting a terminal. Put “Check all guide links” in the direction field and save. Select **AI 브리핑 1회** to see the proposed goal and choose **목표에 반영**. At level 4, delegate five calls with **자동 개입 켜기**. One assessment and the first session request leave three calls. Open the history to inspect the choices and reasons. The demo runs entirely in memory.

## Review exactly what the two personal accounts receive

Open **위임 검토 → 새 작업 → 계정·업무 설정**. Choose **회사 업무**, save, and return to the delegation. The simulated Gmail login can only coordinate a separately approved public task. Enter **Claude · Codex 공통 공개 지시**, review the paths and full files, and confirm external sharing. Start the simulation. Claude plans from the public brief. Check that no Codex worker receives the task until you approve the assignment. The accounts and code are fictional.

To see how one project's reviews affect another project's capacity, choose **세션 오토파일럿 → 오프라인 상황 실험 → 다른 협업의 검토 여유 확보**. Compare held capacity with sent calls awaiting a usage update.

## Try parallel sessions

Press **Alt+8** outside the terminal or text fields. Select **Codex**, type a name and choose **예시 세션 만들기**. Start the session with **새 세션 시작**. Return to **병렬 세션** to compare sample changes or switch between five independent demo projects. A page refresh resets the demo. The Windows app supports Git worktrees and a second window.

## Inspect an automatic return

Open **세션 오토파일럿** and select the last scenario under **오프라인 상황 실험**. Compare **대기 전환** (pause), **복귀 확인** (check) and **진행 재개** (continuation). Set **자동 진행 상한** to 12 to see how the forecast changes when learned costs are applied. The example history stays fixed while you edit the forecast.

## 한국어로 체험하기

압축을 풀고 데스크톱 브라우저에서 **Weave-Preview.html**을 여세요. **예시 · Tour**에서 결제 테스트 실패의 원인, 다른 프로젝트의 권한 요청, 변경 적용을 막은 검토 의견, 팀 공유용 요약을 차례로 살펴볼 수 있습니다.

**Alt+8**로 새 Claude 예시 프로젝트를 만든다. 세션을 시작하기 전에 **오토파일럿**을 열고 방향에 ‘사용 안내의 링크를 확인한다.’를 쓴다. **방향 저장 → AI 브리핑 1회 → 목표에 반영**으로 제안을 채택한다. 완전 자율에서 5회를 맡겨 3회가 남는지 확인한다. **선택과 개입 기록**을 펼치면 사용자와 오토파일럿이 무엇을 왜 결정했는지 볼 수 있다.

**위임 검토 → 새 작업 → 계정·업무 설정**에서 **회사 업무**를 저장하고 위임 화면으로 돌아오세요. 개인 Gmail 예시에서는 **Claude · Codex 공통 공개 지시**와 공유할 파일만 지정합니다. 내부 목표와 제약을 입력하지 않습니다. 공유 조건을 확인하고 파일을 미리 본 뒤 **시뮬레이션 시작**을 누르세요. Claude의 배정을 승인하기 전과 후에 표시되는 Codex 호출 수를 비교할 수 있습니다. 모든 계정과 코드는 예시입니다.

**Alt+8**로 **병렬 세션**을 여세요. 기본 프로젝트 세 개에 두 개를 더 열 수 있습니다. **예시 세션 만들기 → 새 세션 시작**으로 Codex와 Claude Code를 번갈아 쓰면서 각 초안이 남아 있는지 확인하세요. 비교 수치는 가상입니다. 계정 연결, 실제 파일 변경, 터미널 명령 실행은 데스크톱 앱에서만 가능합니다.

**세션 오토파일럿 → 오프라인 상황 실험 → 다른 협업의 검토 여유 확보**에서 이미 전송한 요청과 남은 검토를 위한 보호분을 비교하세요. **한도 대기부터 복귀까지**에서 대기와 복귀 판단을 시점별로 확인하세요. 자동 진행 상한과 안전 여유를 바꾸면 예측이 달라집니다. 예시 이력은 그대로 유지됩니다.

## Verify the file · 파일 확인

Compare the result with SHA256SUMS.txt in this folder. 아래 명령의 결과를 같은 폴더의 SHA256SUMS.txt와 대조하세요.

```powershell
Get-FileHash -Algorithm SHA256 .\Weave-Preview.html
```

This branch contains a snapshot of the preview for [source commit 1c1726c3](https://github.com/d-j-lee/weave/commit/5949155658aab61a8abb636377cea75e72a79608). The HTML includes the license notices for xterm.js and its fit addon.
