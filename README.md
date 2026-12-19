# Weave

**Claude Code 전용 Windows 작업 환경 · 0.1.0 실험판**

핵심 세션이 코드를 다루는 동안 다른 Claude Code 호출이 별도로 검토한다. 복귀할 때 목표와 이전 판단, 현재 Git 변경, 보조 작업의 결론을 한 화면에서 대조한다. 프로젝트 이름은 가칭이다.

- [Windows 실행과 실제 검증 방법](docs/WINDOWS.md)
- [제품 지향점, 기술 선택 근거, 단계별 검증](docs/Weave-Blueprint.ko.md)
- [현재 검증 결과와 후속 작업](docs/STATUS.md)
- [의존성 고지](THIRD-PARTY.md)

## 상태

Windows x64와 ConPTY를 대상으로 만든 실험판이다. Linux에서 Node 테스트와 헤드리스 Electron UI 검사를 수행했고 Windows 실기 확인은 남아 있다. 원격 저장소 공개, 코드 서명, 무인 변경·병합·배포는 수행하지 않았다.

## 개발 실행

Windows 11 x64, Node.js 24, Git을 사용한다. 실사용에는 로그인된 Windows 네이티브 Claude Code가 필요하다. npm의 설치 스크립트를 건너뛰고 잠금 파일로 설치한다. Electron을 처음 실행할 때 공식 런타임을 다운로드한다.

```powershell
npm ci --ignore-scripts
npm test
npm run test:ui
npm run smoke:windows
npm run doctor
npm start
```

`npm run doctor`는 Windows x64 또는 claude.exe가 없으면 종료 코드 1을 반환한다. `npm run test:ui`는 모델을 호출하지 않는다. `npm run smoke:windows`는 임시 한글 경로에 cmd.exe를 실행해 실제 콘솔의 입력·크기 변경·출력·종료를 점검한다. Windows에서 직접 검증할 때는 터미널 대화와 IME도 별도 점검한다.

## 배포본 재생성

```powershell
npm run preview
npm run pack:win
Compress-Archive -Path .\dist\Weave -DestinationPath .\Weave-local-x64.zip
```

Windows Electron 런타임이 준비된 후 실행한다. 기본 미리보기는 dist/Weave-Preview.html이다. 이 파일은 모든 스크립트를 내장한 오프라인 시뮬레이션이며 실제 CLI·웹 요청을 보내지 않는다. 배포 디렉터리에는 별도 Claude Code, Node.js, PowerShell, Git을 포함하지 않는다.

## 구조

| 경로 | 책임 |
| --- | --- |
| src/main.cjs, src/preload.cjs | 로컬 프로토콜, IPC 경계, 폴더 선택 및 확인 대화상자 |
| src/core/workspace.cjs | 핵심 세션과 제한된 병렬 작업 수명 주기 |
| src/core/hook.cjs, journal.cjs | 이벤트 최소 수집, 프로젝트별 기록 및 1회 예약 |
| src/core/policy.cjs | 실행 파일 탐색, 옵션, URL과 터미널 크기 검증 |
| src/core/git.cjs, browser.cjs | 작업 트리 읽기와 별도 브라우저 파티션 |
| src/ui | Xterm 기반 렌더러와 오프라인 예시 |
| tests, tools | Node 테스트, UI·ConPTY 검사, 빌드 및 패키징 |
| .github/workflows/windows.yml | Windows 검증과 7일 보관 빌드. GitHub Release를 만들지 않는다. |

자체 코드의 공개 라이선스는 결정 전이다. 공개와 재배포 전에 소유자가 선택한다. 제공된 Git 번들은 소스 코드의 초기 이력 복원용이다.
