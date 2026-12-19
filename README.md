# Weave · 0.18.0 offline preview

[한국어 안내](https://github.com/d-j-lee/weave/blob/cf1555fa59f0745c1f2169a589b0947ec388287e/README.ko.md) · [Desktop app and source](https://github.com/d-j-lee/weave/tree/cf1555fa59f0745c1f2169a589b0947ec388287e) · [Download this demo](https://github.com/d-j-lee/weave/archive/refs/heads/preview.zip)

Extract the ZIP and open **Weave-Preview.html** in a desktop browser. Choose **예시 · Tour → English** for a guided walkthrough. The controls remain in Korean. In a narrow window, use **Ctrl+Shift+P** and search for **Tour**.

Trace a failed payment test, find a permission request in another project with **Alt+7**, review a blocked patch and prepare a team update in two languages. This example runs offline with simulated projects. It does not connect to an agent, read your working tree or launch a shell.

## 한국어로 체험하기

압축을 풀고 데스크톱 브라우저에서 **Weave-Preview.html**을 여세요. **예시 · Tour**에서 결제 테스트 실패의 원인, 다른 프로젝트의 권한 요청, 변경 적용을 막은 검토 의견, 팀 공유용 요약을 차례로 살펴볼 수 있습니다.

세 개의 가상 프로젝트를 사용합니다. 계정 연결, 실제 파일 변경, 터미널 명령 실행은 데스크톱 앱에서만 가능합니다.

## Verify the file · 파일 확인

Compare the result with SHA256SUMS.txt in this folder. 아래 명령의 결과를 같은 폴더의 SHA256SUMS.txt와 대조하세요.

```powershell
Get-FileHash -Algorithm SHA256 .\Weave-Preview.html
```

This branch contains a snapshot of the preview for [source commit cf1555fa](https://github.com/d-j-lee/weave/commit/cf1555fa59f0745c1f2169a589b0947ec388287e). The HTML includes the license notices for xterm.js and its fit addon.
