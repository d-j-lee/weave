# Weave

[![Windows verification](https://github.com/d-j-lee/weave/actions/workflows/windows.yml/badge.svg?branch=main)](https://github.com/d-j-lee/weave/actions/workflows/windows.yml?query=branch%3Amain)
**Windows x64 · 1.0.0-rc.10 · 2026-12-25** · [한국어 안내](README.ko.md) · [Windows builds and offline demo](https://github.com/d-j-lee/weave/releases) · [Contribute](CONTRIBUTING.md)

**A Windows workspace for Claude Code and Codex.** Weave opens on the **workspace**: open a project, work with Claude Code or Codex in it, follow a failed test back to its output and review a proposed patch before it reaches your working tree. **세션** (Sessions) in the same window gathers every Claude Code session running on this PC, whichever terminal started it. Read the conversation, speak into it and answer its questions without moving, restarting or reconfiguring anything.

## The workspace

Run two sessions side by side, follow a failed test back to its output, and review a proposed patch before it reaches your working tree.

상단에서 현재 작업의 단서와 전체 프로젝트의 권한 요청을 나눠 보고, 터미널 원문과 검증 근거를 따라 변경 여부를 결정하세요.

![Weave desktop showing a payment test that expected one approval and received four, the live terminal, and a linked decision panel](docs/media/workspace.png)

*Offline example · Four concurrent requests produced four approvals. The failed test, original output and incomplete acceptance criteria stay visible together.*

## Use a tablet as a touch display

Extend the Windows desktop to a touch display. On the main window, choose **보기 설정 → 태블릿 모드 · 켜기와 배치 → 화면 채우기**. Check a failed test against its output, review the affected criteria, then draft a follow-up. Inserting a draft leaves the final send to you. Pending Codex requests still require their own confirmation.

You can also open a compatible [Centaur Tower](https://github.com/d-j-lee/centaur-tower) on this PC with a single-use page link. Both builds must include tablet support. Weave works independently. [Windows setup and boundaries in Korean](docs/WINDOWS.md#태블릿에서-관제하고-지시하기). For a local simulation, run `npm run preview:tablet` and open `dist/Weave-Tablet.html`.

## Sessions · reach the Claude Code you already run

![The sessions view on made-up records, under the header of the workspace: the rail with the sessions and the one that waits for you, the conversation in the middle, and on the right your last words, what came of them, the documents the session put before you and the files it changed](docs/media/desk.png)

| To | Do this |
| --- | --- |
| See what runs | Press **세션** in the header (Alt+9). Running sessions are in the rail. Alt+5 goes back to the workspace. Find a closed one under **+ 세션** (Ctrl+T) and carry it on. Ctrl+1–9 switches |
| See where one stands | The first box on the right always holds your last words, what came of them and what is asked now. It comes from the record and calls no model |
| Speak | Type in the box and press Enter. During a turn your words are inserted. `/commands` and `!shell` work the same. Ctrl+S keeps words for later |
| Look over all of them | **한눈에** (Ctrl+H) shows for each session your last words, what it is doing and what it asks, and sends from there |
| Go through what waits for you | **나를 기다리는 것** stands first in the rail of both screens, in one order: sessions and projects that need an answer, what is stuck, what there is to decide, and turns that ended while you were away. Press one to go there, or **Ctrl+0** on either screen for the next (not inside the built-in browser). **내 차례** in the header is how many there are |
| Work on it as a project | **작업실에서 열기** at the head of a session opens its folder in the workspace. The rail lists the projects and the running sessions on both screens and leads to each. A session that the workspace runs stands there as its project. **대화로 읽기** over its terminal opens what was said here, to be read. It is spoken to there |
| Answer a question | The question and its choices stand as a card. Several questions are answered page by page, and you send them yourself at the end |
| Read only what matters | **핵심만** (Ctrl+J) keeps your words, the answers, questions and the work going on. Everything between folds into one line |
| Come back after a while | One line says what came meanwhile, and a mark shows where you stopped reading |
| Read what a session wrote | The first box on the right lists the documents it put before you (**띄운 문서**) and then the ones it only wrote (**쓴 문서**). One opens as a page in the middle while the box you type in stays, so you read and answer in one place. A document read here steps back until it is written on again |
| Look closer | Open what a delegated agent does and the diff of every file a session changed. Ctrl+` shows the terminal itself |
| Get one page of status | Turn on **현황판** for a session. Everything you said, what came of it and the recent work in detail go to Claude under the same login and come back as purpose, what you settled, steps and what to decide. Off by default, with a daily limit |

- **Needs** Windows 11 x64 and a signed-in Claude Code 2.1.355 or later. Reaching a session in another terminal uses the Windows console API. A terminal started as administrator is out of reach and can only be read.
- **Never** approves a permission prompt for you. A permission prompt in your own terminal is answered in the mirrored terminal (Ctrl+`). It sends nothing by itself. These are sessions of Claude Code. Talk to Codex in the workspace.
- **Beside the workspace** a project behind the sessions counts as left alone. It takes no input and no approval, and says what is new when you come back. The scopes and the autopilot of the workspace do not reach these sessions.
- **Keeps** the tab list, unsent words, one status page per session that has it on, and how many instructions you sent each day. Conversations are read from Claude Code's own records and not stored again.
- If you type in that terminal in the same moment Weave sends, within about 0.3 seconds, the words can mix. Words that could not be confirmed are reported as such. See [what is promised and what was checked](docs/STATUS.md).

## Deploy the Windows candidate

[Installation and rollback](docs/INSTALL.ko.md) · [Operator acceptance checks](docs/ACCEPTANCE.ko.md) · [Windows test history](https://github.com/d-j-lee/weave/actions/workflows/windows.yml?query=branch%3Amain)

**세션** is part of the workspace from 1.0.0-rc.10 on. A build up to rc.4 has the workspace only. From [Releases](https://github.com/d-j-lee/weave/releases), download `Weave-Windows-x64.zip`, `Weave-Acceptance.html` and `SHA256SUMS.txt` from the same candidate. Check the ZIP with the acceptance page, then extract the unsigned build to a clean folder. Launch **Weave.exe** there or choose option 2 in **Weave-Setup.cmd** for a per-user Start Menu installation. Setup needs Node.js 24 or later x64 (the current LTS is recommended) and PowerShell. Keep the extracted installer for verification, rollback and removal. The local diagnostic compares the package against its included inventory. Publisher signing and organization-specific deployment approval are separate.

Open **함께 열기** when at least two recent projects are available. Pick up to five in order and confirm their paths. No agent starts automatically. If a view crashes, Weave attempts to restore its host and revokes its automatic reservations. Terminal output lost with the view is not replayed. The private handoff can prepare a status-only restart prompt for your review.

## Review a decision from your phone

Open **비서** in a personal project for an evidence-based briefing. Pairing allows review only. Under **음성 사전 위임**, preauthorize one device to rerun an unchanged test, request one Claude assessment or start one Claude turn. The Korean [Android and ChatGPT guide](docs/ASSISTANT.ko.md) covers wake words, spoken confirmation, result delivery, and local MCP. Voice cannot approve new permissions. Anyone near a listening phone could speak the confirmation.

## Find the decision that needs you

1. Read the line under the goal. Open it for completed, current and remaining work. Select **작업 흐름** to search by turn and jump to the original output. A failure cue helps you find evidence. Only a recorded check can establish the result.
2. Switch projects with **Alt+8**. A pending Codex approval shows its remaining time. Opening the project leaves the decision with you. **Alt+7 → 내 차례** filters for what waits for you, sessions included. **문제 점검** groups problems to investigate and **진행·대기** shows progress and waits. A separate link brings back permission requests outside the active filter. On Windows, **보기 설정 → Codex 권한 대기 알림 → 작업 표시줄 강조** lets the taskbar signal a live, time-limited personal Codex request while you work in another app. It resets on exit.
3. Return to **복귀 요약** after a project or window switch. If a delegation expired without a new terminal event, the card still shows the decision and its reason. Reading it leaves permissions and interruption checkpoints intact. Open **한도 대기 중 만료 예상** to compare the next estimated call with the deadline.
4. Try **▶ 체험 → 예시 상황 → 중단 후 다시 열기 → 자동 개입 켜기 → 위임 시작**. The host disappears during a turn. On return, check the last saved stage and two debits. No grant or automatic retry survives. Compare the files and test results before approving further work.
5. Use **내 판단 남기기** to record your choice, reason and expected impact. Search the last 80 decisions by actor or impact. A handoff can include a status summary. Your private rationale stays out of it.

[See the recovery screen](docs/media/recovery.png) · [Upgrade notes](docs/WINDOWS.md#recovery)

**Upgrading from 0.24.0 or earlier.** Old grants do not survive a restart. Weave keeps classified directions and session checkpoints that lack an account proof on disk and does not import them. Confirm the account, re-enter the direction and explicitly start a new session. Future resumes require a matching owner. Check the original personal Codex account under **구독과 사용량 → 구독 확인** after restarting.

## What should happen while you're away?

Open **오토파일럿** beside the project goal. Write the outcome and the conditions that require your input. The local briefing tracks verified work, the current step and remaining work, even with no terminal open. Review a proposed goal before it takes effect. **Alt+7** takes you to decisions across open projects. Each decision records who acted, the evidence, expected impact and outcome.

![Project autopilot with one assessment and up to four session turns within the five-call grant](docs/media/director.png)

**Try it offline.** Choose **▶ 체험** next to **오토파일럿**, or **예시 · Tour → English → Try autopilot**. A separate project opens with a goal and direction. Keep the default five calls and choose **자동 개입 켜기 → 위임 시작**. Follow the assessment, launch and two follow-up turns. Open **선택과 개입 기록** for decisions and **터미널 확인** for the four internal links checked and the one external link left open. The fifth call stays unused.

To review the first edit, choose **읽기 후 편집** in the demo and set **턴 뒤 인계** to **편집 도구 또는 오류**. The project stops scheduling follow-ups after a turn with a reported edit tool or tool error. The current turn can continue and shell edits may go undetected. This choice applies to one grant. Check the actual files and test results before continuing.

Reload the page to start over. Choose **한도 대기** before approving, then switch to **정상 진행** and watch the quota check release the first request. Try **권한 요청** to see control return to you. The browser shares the project decision engine, consent text and usage calculations with Windows. Model replies, terminal events and usage observations are scripted. Autopilots using the same simulated login share a usage meter. Each project keeps its own approvals, history and call cap.

**On Windows**, level 4 is the default preference. Execution requires a separate approval for up to 60 minutes and 1–10 calls, including assessments and automated session turns. The matching Claude account, recent usage readings, project budget and local encryption must be available. Weave can open or resume a protected session. An existing idle terminal waits for your next request. The host checks fresh evidence at each turn boundary. Permission prompts stay with you. The project director never forwards private work to personal Codex. The separate session controls still support both providers.

The project must remain open in Weave. Closing it cancels the grant. The saved policy and up to 80 decisions are encrypted locally. The accepted goal is part of the ordinary local project journal. Approved Claude sessions can change files and run commands under their current permissions. Natural-language conditions are guidance and cannot guarantee isolation. See the [Windows guide](docs/WINDOWS.md) for the data sent, cold-start behavior and limits.

### Teach the next grant from the actual result

In **오토파일럿 → 개입 조정**, choose **그대로 사용** if you used the result as delivered or **다시 손봄** if you had to rework it. You can correct the result independently of your feedback on timing or direction. Two separate grants requiring rework in the same slot narrow the next automatic request. Several turns of one grant count once. Approval and quota limits still apply.

Open **판단 이후 대조** to compare waits, advice that ended without a session request and confirmed turns. It shows the cumulative calls spent at each decision, subsequent verification and changes to acceptance criteria. These observations cannot establish what would have happened with another choice. In **Alt+7**, a failure opens the actual event and a review signal opens the current revision.

## What happens when two projects need the last reviews?

With 35% remaining, a 15-point safety margin and an estimated four points per request, four Codex calls fit. After assignment approval Weave holds room for the builders, both reviews and Claude’s final decision. A second project sees the remaining capacity before it sends code. Cancel the first run to release the unsent portion. This estimate is local to one running app. Other devices and provider-side consumption can still change the outcome.

Try **세션 오토파일럿 → 오프라인 상황 실험 → 다른 협업의 검토 여유 확보** in the [offline demo](https://github.com/d-j-lee/weave/releases). With repair off, an invalid patch or a definite syntax error stops the run before both reviews and the final decision. Unsupported languages stay marked as unchecked.

## One Claude lead, two account contexts

Open the subscription menu → **계정과 범위**. A new folder opens for local inspection and tests. Choose **계정과 업무 범위** to classify it as personal or work. Verify the Claude profile for Claude sessions. Direct Codex checks the personal ChatGPT login when connecting. Use pre-authorized profiles outside the project with Claude Code 2.1.268 or later. The CLI manages credentials. Weave encrypts the routing settings per folder. A parallel worktree created here inherits the settings, never an approval.

| Project | Direct Codex session | Claude-led team |
| --- | --- | --- |
| Unclassified | Blocked | Blocked |
| Personal | Personal ChatGPT only | Personal Gmail Claude |
| Work | Blocked | One explicitly cleared unit with a recognized Claude account |

Gmail and Googlemail on an individual plan count as personal. On a Team or Enterprise plan they stay unknown, because the organization manages that account. A company login must match the configured non-Gmail domain exactly. Unknown Claude accounts cannot start a team. All Codex paths check ChatGPT account type and individual plan. These signals cannot prove who pays the bill. [Set up separate Claude profiles on Windows](docs/WINDOWS.md#profiles) using [Claude Code’s account instructions](https://code.claude.com/docs/en/authentication#log-in-with-multiple-accounts).

![Preview of a work unit before sharing selected files and a public brief with personal Codex](docs/media/clearance.png)

In a work folder, the interactive Claude session, private delegation and helpers require a verified company profile. For a separately approved public task with personal Gmail, both Claude and Codex get the reviewed brief and selected files. Weave omits internal goals and constraints before creating the plan. With company Claude, only that coordinator gets the internal goal and constraints. Check every file and path in **전송 범위 미리보기**, then approve the request and the assignment separately.

Weave blocks model requests until the project is classified and the relevant account is verified. If Weave detects a login change, it stops accepting input in the existing Claude terminal. It does not check the CLI login on each keystroke. Restart the session after checking the correct account.

```mermaid
flowchart TD
  A["Internal goal and rules"] -->|"Company account only"| B["Claude plans"]
  C["Approved brief and selected files"] --> B
  B -->|"Approved file assignments only"| D["1–2 Codex builders"]
  C -->|"Brief and assigned files"| D
  C -->|"Brief and all selected files"| E["Two independent Codex reviews"]
  D -->|"Proposed edits"| E
  E --> F["Claude decides"]
  B --> F
```

Weave excludes Claude’s private instructions, plan text and prior feedback from these Codex requests. Work units cannot auto-repair or reuse approval. Pattern checks catch some likely secrets. A person must check business sensitivity and permission to share with **each** account, including personal Claude. Weave does not enforce device-wide data loss prevention.

## Try it in 90 seconds

Download **Weave-Preview.html** from [Releases](https://github.com/d-j-lee/weave/releases) and open it in a desktop browser. No install, sign-in or API key is needed. The offline simulation starts with three sample projects. The desktop UI is in Korean. Choose **예시 · Tour → English** for the walkthrough. In narrow windows use **Ctrl+Shift+P** and search for `Tour`.

| Try this | What to look for |
| --- | --- |
| **Trace the test failure** | Expand the red row. Compare the expected and actual counts with the terminal output. |
| **Find the waiting project** | Press **Alt+7** outside a text field. The permission request in `identity-api` comes first. Opening it grants nothing. |
| **Inspect the proposed fix** | Read the review graph. A patch can pass a sequential test and still be blocked by a concurrency finding. |
| **Prepare a team update** | Switch between Korean and English. Both reports use the same snapshot and omit project names, paths, prompts, notes and terminal output. |

<details>
<summary>See the cross-project queue and the review that blocked the patch</summary>

![Pending permission in one project and three independent concerns in a second project](docs/media/attention.png)

![Review graph and diff in the simulated blocked payment change](docs/media/review.png)

</details>

## Work on one repository in parallel

On a personal project, Claude Code can work on a fix while you use Codex to write a regression test in a separate Git worktree. Press **프로젝트** at the top of the rail, press **Alt+8** outside the terminal and text fields, or choose **Ctrl+Shift+P → 병렬 세션 관리**. The offline demo lets you add two simulated sessions and try a sample comparison without touching Git.

![Parallel sessions with a comparison of changed paths between two worktrees](docs/media/sessions.png)

1. In the Windows app, open a trusted personal Git root and select **개인 업무** under **계정과 범위**. Enter a label, choose a provider and click **병렬 세션 만들기**. Check the commit, sibling folder and new branch in the Windows confirmation dialog. The worktree starts at `HEAD` without uncommitted edits. Start the model yourself.
2. Keep up to five projects open. Choose **별도 창** on one additional project to see both terminals. **창 합치기** or the second window’s **×** brings the session back to the main window.
3. Click **변경 비교** on the other worktree to see commits ahead and behind, plus how many changed paths overlap. Counts include local edits and untracked files. Check both diffs before merging. Weave keeps the worktree and branch when you close the project.

For a background Codex permission request, bring that project forward and choose **권한 검토**. You have 120 seconds from the request to decide. Team runs stop if either shared subscription reports a limit or the team's Codex server disconnects.

## How far can the next session go?

Open **세션 오토파일럿** in the offline demo. In **오프라인 상황 실험**, choose **한도 대기부터 복귀까지**. Click **대기 전환** to inspect why the session paused, then **복귀 확인** and **진행 재개** to compare the check with the decision to continue. Change **자동 진행 상한** to 12 to compare the default estimate with the project's learned estimate.

The preview estimates follow-up turns from the current readings. It holds back unreported calls and a safety margin. A future reset adds no capacity until the service reports new usage. The numbers below come from a simulated project.

<details>
<summary>Inspect the forecast and the decision history</summary>

![Weave estimating five ordinary turns and one short check with a previous pause selected](docs/media/autopilot.png)

</details>

## Work with real projects

1. Use Windows 11 x64, Git for Windows, a current Node.js LTS (24 or later) and a provider CLI you have signed in to. Use Windows-native Claude Code or Codex with ChatGPT sign-in. PowerShell 7 is optional.
2. Open a trusted folder and check the project scope and account. Start the session yourself. **Ctrl+K** switches projects, **Ctrl+Shift+P** works inside the terminal, and **Alt+6** opens the in-app guide.
3. For delegated work, select the files and review the assignment. In team mode Claude coordinates one or two Codex implementation sessions, two independent reviews and the final assessment. Applying a change requires a separate confirmation.

**Keep the acceptance decision with the operator.** Open the Korean **Weave-Acceptance.html** from the same build in a local browser and choose the inner Windows ZIP. The page checks the archive digest offline. Record evidence for each scenario and export a plain JSON file to resume your review later. This never changes application permissions or authenticates the publisher.

**Per-commit test build** · From a [successful main run](https://github.com/d-j-lee/weave/actions/workflows/windows.yml?query=branch%3Amain), download **Weave-unsigned-windows-x64**. GitHub sign-in is required and artifacts expire after seven days. Extract the outer ZIP, compare the inner ZIP with `SHA256SUMS.txt`, then extract it and run `Weave\Weave.exe`. The build is unsigned. Follow your organization's software policy.

**Build from a trusted checkout**

```powershell
git clone https://github.com/d-j-lee/weave.git
Set-Location .\weave
npm ci --ignore-scripts
npm test
npm run preview
npm run test:public
npm start
```

### What stays under your control

- **Sessions** · Up to five project views retain their own terminal, work history and tasks. Claude Code runs through Windows ConPTY. Codex uses its app server. Weave keeps the two providers' sessions separate.
- **Continuation** · Set direction, stop conditions and an automatic call budget. Weave checks observed usage and pending reservations again before dispatch. Limits are estimates. Automatic return requires separate permission and the app to stay open.
- **Data** · Recent folder paths are opt-in and encrypted. Local project history can include plaintext goals, notes, tasks, session IDs and file paths. Live providers can receive selected code. Review the scope and your organization's rules before using real data.
- **Validation** · Windows CI exercises the desktop, native terminal and packaged build. Automated provider scenarios use fixtures. Tests that execute project code in a copy still require trusted code.

[Windows guide](docs/WINDOWS.md) · [Design](docs/Weave-Blueprint.ko.md) · [Test evidence and limits](docs/STATUS.md) · [Report a bug or propose a workflow](https://github.com/d-j-lee/weave/issues/new/choose) · [Security](SECURITY.md)

Weave is an independent desktop project. Its source is public. The author has not selected a redistribution license for the project’s own code. [Third-party notices](THIRD-PARTY.md)
