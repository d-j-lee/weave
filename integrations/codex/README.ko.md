# Windows의 ChatGPT와 Codex에서 위브 비서 열기

Android에서 읽던 개인 프로젝트의 안건을 PC의 ChatGPT에서 다시 보고, 바꾼 선택을 위브의 **PC 검토용 초안**으로 남길 수 있다. 위브가 열려 있는 Windows 호스트에서만 동작하는 선택적 stdio MCP 서버다. Node.js 24를 사용한다. API 키와 추가 패키지는 필요 없다.

## 어떤 경로를 쓸까

| 하고 싶은 일 | 경로 |
| --- | --- |
| Android에서 ChatGPT 기본 음성으로 의논하기 | 위브 비서에서 공유할 요약을 먼저 확인하고 ChatGPT로 보낸다. 같은 대화에서 Voice로 의논한 뒤 합의한 반환 코드 한 줄을 위브에 붙여 넣는다. 이 경로는 아래 설치가 필요 없다. |
| 연결 중인 위브의 최신 상태를 다시 묻거나 선택을 정정하기 | Windows의 개인 프로젝트에 아래 MCP 도구를 등록한다. 로컬 도구가 보이는 ChatGPT 데스크톱 또는 Codex에서 쓴다. |
| 폰에서 PC 작업 이어가기 | [공식 원격 연결 안내](https://learn.chatgpt.com/docs/remote-connections)에 따라 지원되는 계정에서 같은 Windows 호스트의 기존 대화를 이어 간다. 해당 대화에서 위브 도구가 보이는지 확인한다. |

원격 연결은 PC의 다른 파일과 도구에도 접근할 수 있는 별도 권한이다. 위브만 공유하려면 첫 번째 경로가 적합하다. 데스크톱과 CLI의 [로컬 MCP 설정](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)은 같은 호스트에서 공유된다. 휴대폰의 모든 Voice 대화에 로컬 MCP가 등록되지는 않는다. 기기·요금제·워크스페이스에 따라 기능이 다르다. [ChatGPT Voice 안내](https://help.openai.com/en/articles/20001274-chatgpt-voice)에 따르면 웹·모바일에서 승인이 필요할 때는 화면에서 확인해야 한다.

## PC에서 한 번 설정

1. 위브 소스의 이 폴더에서 `node --version`으로 24.x를 확인한다. PowerShell에서 `(Get-Command node.exe).Source`와 `(Resolve-Path .\weave.cjs).Path`로 경로를 확인한다.
2. 이 두 경로로 아래 예시를 교체한다. 신뢰하는 개인 프로젝트의 로컬 `.codex/config.toml`에 이 항목을 추가한다. 기존 설정은 보존하고 설정 파일은 커밋하지 않는다. 계정 전체나 회사 프로젝트에 적용하지 않는다.

```toml
[mcp_servers.weave_assistant]
command = 'C:\Program Files\nodejs\node.exe'
args = ['C:\tools\weave\integrations\codex\weave.cjs']
env_vars = ["SystemRoot"]
tool_timeout_sec = 60
default_tools_approval_mode = "prompt"
```

3. 해당 Windows 호스트의 개인 프로젝트에서 MCP 설정을 다시 불러온다. 도구 목록에 `weave_connect`, `weave_status`, `weave_review`, `weave_disconnect`가 있는지 확인한다. 서버 시작이나 목록 조회는 위브와 연결하지 않는다.

## 같은 안건으로 대화하기

1. PC에서 개인 계정이 확인된 위브 프로젝트 하나를 연다. **위브 비서 → 연결 코드 발급**에서 이 연결에만 쓸 코드 한 개를 받는다.
2. 같은 PC의 ChatGPT 데스크톱 또는 Codex에 “위브 비서의 weave_connect로 연결해 줘”라고 요청한다. 직접 요청한 경우에만 Windows의 **Weave · 개인 비서 연결** 창에 숫자 10자리를 입력한다. 입력창은 45초, 코드는 발급 후 3분간 유효하다. 다른 기기에 사용한 코드는 다시 쓸 수 없다. 채팅, 설정 파일, 명령줄, 화면 공유에 코드를 노출하지 않는다.
3. 연결하면 상태와 선택지 요약이 현재 대화에 전달된다. 다음 예시처럼 사용한다.

   > 위브에서 내가 볼 것 한 건만 말해 줘. 근거와 선택지는 화면에 두고 아직 결정하지 마.
   >
   > 첫 번째를 초안에 남겨 줘. 아니, 두 번째로 바꿔 줘.
   >
   > 그 선택을 위브에서 검토할 수 있게 넘겨 줘. 실행하지 마.

4. 위브에서 검토할 대상을 확인한다. 초안만 넘겨도 실제 권한 요청, 위임, 터미널 입력은 그대로 남는다. 도구 사용 자체에 대한 ChatGPT 확인과 위브의 실행 승인은 별개다.

`weave_status`는 새 판단 근거와 선택지, 현재 초안을 읽는다. `weave_review`는 마지막 조회 결과에 묶인 번호를 고르거나 바꾼다. `stage`는 현재 초안을 PC 검토로 보내고 `discard`는 초안을 비운다. 다른 기기에서 선택이 바뀌거나 판단 근거가 갱신되면 다시 조회하고 사용자 의사를 확인한다. 응답이 끊겼다면 재전송하기 전에 위브에서 결과를 확인한다.

## 연결을 끊거나 복구하기

- `weave_disconnect`는 이 연결만 해제한다. PC의 위브 비서에서 **모든 기기 해제**를 누르면 전체 연결이 종료된다. 설정을 제거하려면 로컬 TOML에서 위 항목만 지우고 다시 불러온다.
- 연결은 최장 8시간이다. 프로세스를 다시 시작하면 새 코드가 필요하다. 사용자 확인 없이 재연결하지 않는다. 코드와 토큰은 파일에 쓰지 않는다. 대화로 보낸 요약은 해당 ChatGPT 계정의 데이터 설정을 따른다.
- 서버는 같은 PC의 `127.0.0.1:43152`에만 요청한다. Windows PowerShell의 로컬 입력창이 조직 정책으로 차단되거나 도구가 보이지 않으면 위브의 직접 공유 경로를 사용한다. 폰에 이 주소를 입력하거나 인터넷에 공개하지 않는다.
- 문제 재현은 저장소 루트에서 `node --test integrations/codex/weave.test.cjs`로 한다. 실제 stdio와 로컬 HTTP를 사용하고 프로젝트 상태와 코드 입력창을 대체한다. Windows 대화상자, 실제 ChatGPT 계정, Android 원격 연결은 기기에서 별도로 점검한다.
