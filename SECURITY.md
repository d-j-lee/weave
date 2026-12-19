# Reporting a security concern

**Keep sensitive reports private.** This includes accidental disclosure between projects, unexpected model requests, lost approval checks and desktop access from a remote page.

보안 문제의 재현 절차나 실제 데이터는 공개 이슈와 PR에 올리지 마세요. 저장소의 **Security → Advisories**에 **Report a vulnerability**가 보일 때만 해당 비공개 양식을 사용하세요. 비공개 경로를 확인할 수 없다면 공개적으로는 연락 방법만 문의해 주세요.

## How to report

1. Check **Security → Advisories** in this repository. If **Report a vulnerability** is available, use that private form.
2. Otherwise, use a verified private contact for the maintainer if you have one. If you need to ask publicly, request a private contact method only. Keep details, affected code and reproductions out of public issues, comments and pull requests.
3. In the private report, include the Weave version or commit, operating system, affected workflow, expected restriction and observed impact. Use a minimal example with invented data. State whether it occurred in the HTML demo, the desktop app or an authenticated CLI session.

Never send credentials, chat transcripts, raw terminal logs, local profile directories or private repository content. A short description of the affected data is enough.

## What to consider when testing

| Surface | What to check |
| --- | --- |
| Desktop app | Use a trusted, disposable project. A test run on file copies can still execute code on the host. Windows test builds are unsigned. |
| Provider sessions | A read-only agent may still send source material to a model. Team workflows can involve both Claude and Codex. Check the selected files and your organization’s policies before using either service. |
| Project history | Goals, notes, tasks, session identifiers and some validation metadata are stored locally in plaintext. The encrypted recent-folder list is separate. Removing a recent entry leaves the project history in place. |
| Screens and exports | Folder and branch names, prompts and selected evidence may appear in the UI or a handoff draft. Reproduce with sample data before sharing anything. |

See the [Windows guide](docs/WINDOWS.md) for local data handling and the [verification record](docs/STATUS.md) for tested scenarios and remaining limits.
