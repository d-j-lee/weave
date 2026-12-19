# Weave

**Windows 네이티브 Claude Code 작업 환경 · 0.4.0 alpha · 2026-12-17**

**여러 프로젝트를 열어 둔 채 먼저 판단할 일을 찾는다.** 각 프로젝트는 별도의 터미널, 문서, 검토 상태와 할 일을 유지한다. 업무 찾기에서 권한 요청이나 실패 근거로 이동한다. 복귀한 뒤에는 작업을 바꾼 동안 들어온 이벤트를 확인한다.

Claude Code의 원본 터미널과 **세션 흐름**, **에이전트** 화면을 함께 사용한다. 세션 흐름은 출력 그룹·근거·실시간 브리핑을 보여준다. 에이전트 화면에서는 독립적인 설계와 구현, 병렬 검토에 파일을 위임한다. 사용자가 개입 방향을 정하면 턴 상태에 따라 다음 행동을 제안하거나 검토할 초안을 준비한다.

**빠른 체험**은 세션 흐름에서 시작한다. 오른쪽 브리핑을 할 일로 저장하고 수정 턴을 재생한다. 왼쪽의 identity-api로 이동해 권한 요청을 확인하고 몇 초 뒤 ledger-api로 돌아온다. 복귀 요약을 확인한다. 다시 흐름을 재생해 오류 구간을 읽고 화면을 고정한다. 수정 턴을 재생해 고정된 근거와 새 브리핑을 비교한다. 개입 설정에서 자동 준비와 예약 1회를 고르면 실패 턴이 끝날 때의 제안도 볼 수 있다. 오프라인 예시는 모델을 호출하지 않는다.

[Windows 사용 안내](docs/WINDOWS.md) · [설계와 의사결정](docs/Weave-Blueprint.ko.md) · [검증 기록과 SHA-256](docs/STATUS.md) · [의존성 고지](THIRD-PARTY.md)

## 시작 경로

| 상황 | 선택 | 확인하는 내용 |
| --- | --- | --- |
| 설치 전 | 오프라인 HTML 또는 앱의 **예시 둘러보기** | 턴 재생, 근거로 이동, 화면 고정, 상주 AI 설정과 모의 개입 |
| 병행 업무 | **업무 찾기** 또는 Ctrl + Shift + P | 최대 5개 프로젝트 전환, 우선 확인 순서, 프로젝트별 할 일 24개, 전체 호출 예약 해제 |
| 작업 중 | **세션 흐름** 또는 Alt + 5 | 출력 검색·접기, 최근 네 줄과 이전 화면, 로컬 판단, 선택한 문서 근거 |
| 파일 위임 | **에이전트** 또는 Alt + 0 | 동시 요청 실험, 검토 차단, 수정과 이전 판 비교, 모의 적용·복원 |
| Windows 환경 확인 | 톱니바퀴 → **자체 진단** | ConPTY 및 임시 Git 프로젝트에서 고정 응답 9회, 로컬 암호화와 패치 왕복 |
| 실제 위임을 처음 시도할 때 | **실습 저장소 만들기** | 업무 코드 없이 테스트 5건이 있는 저장소를 만든다. once.cjs만 선택한 다음 모델 전송을 별도로 승인한다. |
| 기존 업무 | **프로젝트 열기** | 에이전트 화면에서 범위를 정해 위임하거나 작업 공간에서 Claude Code 터미널을 직접 사용한다. |

**세션 자문**은 기본적으로 로컬에서 제안한다. 일회성 AI 브리핑은 목표·방향·최근 Hooks와 사용자가 확인한 발췌를 보낸다. 30분짜리 예약은 조건을 만족한 새 턴에 최대 1회 또는 3회 동작하며 터미널이나 브라우저 원문을 자동 전송하지 않는다. 별도로 허용한 후속 조사 한 건은 프로젝트 파일을 읽고 모델에 전송할 수 있다. 입력과 제출은 분리되며 Enter를 자동으로 보내지 않는다.

**파일 위임**은 설계 → 구현 → 병렬 검토 두 건 → 종합 판단을 한 번에 실행한다. 차단 시 자동 수정은 요청당 한 차례까지다. 선택한 파일 전체가 모델에 전송되며 요청당 최대 9회의 CLI 호출에 요금이 발생할 수 있다. 테스트 설계 의견, JS·TS 구문 검사, 실제 테스트 결과를 구분한다. 변경안 적용과 되돌리기는 사용자의 최종 확인이 필요하다.

목표, 할 일과 조건, 메모, 세션 ID와 최근 이벤트는 로컬 평문으로 저장한다. 기밀은 입력하지 않는다. 폴더를 바꿔도 승인한 세션과 예약은 계속될 수 있다. 실험판의 대상은 Windows 11 x64다. Windows 실기, 실제 계정의 모델 응답과 비용은 아직 확인하지 않았다. 배포본은 서명 전이다. 신뢰하는 로컬 저장소에서 사용하고 첫 시험에는 실습 저장소를 권장한다. GitHub 공개와 자체 코드의 배포 라이선스는 미정이다.

## 소스에서 개발하기

소스 ZIP에는 작업 트리와 이력 복원용 Git 번들이 함께 있다. 이력이 필요하면 ZIP을 푼 위치에서 아래 명령으로 별도 사본을 만든다. 이미 Git으로 복제한 경우 이 단계는 생략한다.

```powershell
git clone .\Weave-0.4.0.bundle Weave-dev
Set-Location .\Weave-dev
```

Windows x64, Node.js 24, Git for Windows가 기준이다. 실사용에는 Windows용 claude.exe와 로그인된 계정이 필요하다. pwsh.exe는 선택할 수 있다. npm 설치 스크립트는 건너뛰며 Electron은 처음 실행할 때 런타임이 필요하다.

```powershell
npm ci --ignore-scripts
npm test
npm run test:ui
npm run smoke:windows
npm run doctor
npm start
```

doctor는 대상 OS나 claude.exe가 없으면 종료 코드 1을 반환한다. 자동 검사는 모델과 외부 프로젝트를 사용하지 않는다. 실기 점검 항목은 docs/WINDOWS.md에 있다.

## 미리보기와 배포본 생성

```powershell
npm run preview
npm run pack:win
npm run verify:win
Compress-Archive -Path .\dist\Weave -DestinationPath .\Weave-local-x64.zip
```

미리보기는 dist/Weave-Preview.html이다. pack:win은 Windows용 Electron 런타임이 준비된 환경에서 실행한다. verify:win은 패키지의 모듈 경로를 대조하고 복사된 코드로 두 자체 진단을 실행한다. GitHub Actions의 Windows 워크플로는 검사를 거친 임시 빌드를 7일 보관하도록 구성했다. 공개 릴리스를 생성하지 않는다.

추가로 Python Playwright와 Chromium을 사용할 수 있는 환경에서는 `python tools/preview-test.py`로 오프라인 미리보기 상호작용을 확인한다. Playwright에 설치된 Chromium을 기본 사용하고 이미 준비된 브라우저는 WEAVE_TEST_CHROMIUM 환경 변수로 경로를 지정할 수 있다.

## 코드를 읽는 순서

| 파일 | 책임 |
| --- | --- |
| src/core/lens.js, src/ui/monitor.js | 터미널 재구성, 검색, 근거와 로컬 브리핑 |
| src/core/coach.cjs | 전역·세션 방향, 조건부 자문과 후속 조사, 취소와 전송 범위 |
| src/core/flow.js | 역할, 입력, 응답 스키마, 원문 일치, 병렬 검토와 재작업 |
| src/core/batch.cjs, syntax.cjs | Git 상태 고정, 자식 프로세스, 로컬 구문 검사, 승인과 역패치 |
| src/core/workspace.cjs, hook.cjs, journal.cjs | 핵심 터미널, 보조 요청, 편집 관찰, 인계 기준 |
| src/main.cjs, src/preload.cjs, src/core/browser.cjs | IPC 발신자 검사, 사용자 확인, 격리 브라우저 |
| src/core/worklist.js, projects.cjs, src/ui/work.js | 우선순위, 폴더 중복 검사, 호출 예약 제어, 할 일과 복귀 요약 |
| src/core/recall.cjs, pilot.cjs, selftest.cjs | 명시적 보관, 실습 저장소 생성, 자체 진단 |
| src/ui | 에이전트 화면, 변경 구간, 작업 공간과 오프라인 시나리오 |
| tests, tools | 회귀 테스트, 실기 검사 및 패키징 |

Weave는 가칭이며 자체 코드 공개 라이선스는 아직 결정하지 않았다. Claude Code, PowerShell, Git, 독립 Node.js 실행 파일은 포함하지 않는다.
