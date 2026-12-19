# Weave · 0.20.0 offline preview

[한국어 안내](https://github.com/d-j-lee/weave/blob/c96ab424d9091e89111782988131114578eaf8d5/README.ko.md) · [Desktop app and source](https://github.com/d-j-lee/weave/tree/c96ab424d9091e89111782988131114578eaf8d5) · [Download this demo](https://github.com/d-j-lee/weave/archive/refs/heads/preview.zip)

Extract the ZIP and open **Weave-Preview.html** in a desktop browser. Choose **예시 · Tour → English** for a guided walkthrough. The controls remain in Korean. In a narrow window, use **Ctrl+Shift+P** and search for **Tour**.

Trace a failed payment test, find a permission request in another project with **Alt+7**, review a blocked patch and prepare a team update in two languages. This example runs offline with simulated projects. It does not connect to an agent, read your working tree or launch a shell.

## Try parallel sessions

Press **Alt+8** outside the terminal or text fields. Select **Codex**, type a name and choose **예시 세션 만들기**. Start the session with **새 세션 시작**. Return to **병렬 세션** to compare sample changes or switch between five independent demo projects. A page refresh resets the demo. The Windows app supports Git worktrees and a second window.

## Inspect an automatic return

Open **오토파일럿** and select the last scenario under **오프라인 상황 실험**. Compare **대기 전환** (pause), **복귀 확인** (check) and **진행 재개** (continuation). Set **자동 진행 상한** to 12 to see how the forecast changes when learned costs are applied. The example history stays fixed while you edit the forecast.

## 한국어로 체험하기

압축을 풀고 데스크톱 브라우저에서 **Weave-Preview.html**을 여세요. **예시 · Tour**에서 결제 테스트 실패의 원인, 다른 프로젝트의 권한 요청, 변경 적용을 막은 검토 의견, 팀 공유용 요약을 차례로 살펴볼 수 있습니다.

**Alt+8**로 **병렬 세션**을 여세요. 기본 프로젝트 세 개에 두 개를 더 열 수 있습니다. **예시 세션 만들기 → 새 세션 시작**으로 Codex와 Claude Code를 번갈아 쓰면서 각 초안이 남아 있는지 확인하세요. 비교 수치는 가상입니다. 계정 연결, 실제 파일 변경, 터미널 명령 실행은 데스크톱 앱에서만 가능합니다.

**오토파일럿 → 오프라인 상황 실험 → 한도 대기부터 복귀까지**에서 대기와 복귀 판단을 시점별로 확인하세요. 자동 진행 상한과 안전 여유를 바꾸면 예측이 달라집니다. 예시 이력은 그대로 유지됩니다.

## Verify the file · 파일 확인

Compare the result with SHA256SUMS.txt in this folder. 아래 명령의 결과를 같은 폴더의 SHA256SUMS.txt와 대조하세요.

```powershell
Get-FileHash -Algorithm SHA256 .\Weave-Preview.html
```

This branch contains a snapshot of the preview for [source commit c96ab424](https://github.com/d-j-lee/weave/commit/c96ab424d9091e89111782988131114578eaf8d5). The HTML includes the license notices for xterm.js and its fit addon.
