# Contributing to Weave

English and Korean reports are welcome. A small, repeatable example is often the most useful contribution. You can investigate the workspace, project switching and review flow without signing in to a model provider.

한국어로 제보하셔도 됩니다. 예시 데이터로 재현한 순서와 예상 결과, 실제 결과를 적어 주세요. 민감한 문제는 [비공개 제보 안내](SECURITY.md)를 먼저 읽어 주세요.

## Reproduce an issue in the preview

Use a current Node.js LTS (24 or later) and Git. From a trusted checkout, run the following commands.

```powershell
npm ci --ignore-scripts
npm run preview
npm run test:public
Start-Process .\dist\Weave-Preview.html
```

The HTML file runs a simulated payment project. Try **Ctrl+Shift+P**, type `identity-api` and press **Enter** to find the pending permission request. Switch back to `ledger-api` using the project list. This makes it possible to describe a navigation bug without sharing your real project.

For a bug, include the build or commit, environment and the smallest sequence that reproduces it. For a feature, name the decision the user is trying to make and what a successful outcome would look like. Check [existing issues](https://github.com/d-j-lee/weave/issues) first.

## Change the code

Read the [development notes](AGENTS.md), [design](docs/Weave-Blueprint.ko.md) and [validation record](docs/STATUS.md). Start on a work branch and open a pull request for one user-visible outcome. Keep each target branch independently usable, including its documentation and tests. These are useful starting points.

| Area | Start here | Focused check |
| --- | --- | --- |
| Switching projects and returning to work | [Worklist](src/core/worklist.js) | `node --test tests/worklist.test.cjs` |
| Sharing a status update | [Report fields](src/core/share.js) | `node --test tests/share.test.cjs` |
| Project direction, authority and intervention history | [Project director](src/core/director-runtime.cjs) | `node --test tests/director*.test.cjs` and `python tools/director-test.py` after rebuilding the preview |
| Automatic continuation and quota | [Flight controller](src/core/flight.cjs) | `node --test tests/flight.test.cjs tests/codex.test.cjs` |
| Claude and Codex collaboration | [Team coordination](src/core/team.cjs) | `node --test tests/team.test.cjs` |
| Local UI and desktop permissions | [Main process](src/main.cjs) and [preload](src/preload.cjs) | `npm run test:ui` |

Keep provider identities, quotas and checkpoints separate. Keep remote pages isolated from the desktop bridge. A terminal line can help a user locate a problem, but it cannot authorize an action.

## Check a change

For product changes, add a regression test where practical. Run `npm test` and `npm run test:ui`. `npm test` also [type-checks](tools/typecheck.cjs) the JavaScript in the scopes the runtimes load it into. Run `npm run typecheck` for the same check in a few seconds. It fails when a file gains a diagnostic, a comment that turns the checker off or a JSDoc `any` type. Fix the code rather than raising the [baseline](tools/typecheck-baseline.json). If the code is right and TypeScript cannot see the type, state the real type with a JSDoc cast such as `/** @type {HTMLDialogElement} */ (element)`. When a count falls, record it with `npm run typecheck -- --update`. Add `--accept-new` only for a file that moved with its counts unchanged, or after changing TypeScript or the checker, and say why in the pull request. On Windows x64, use Git for Windows and follow the [Windows checks](docs/WINDOWS.md), including `npm run smoke:windows`. The first desktop run may download Electron.

| Change | Additional check |
| --- | --- |
| First launch or project restoration | `npm run test:startup` and `npm run test:recent` |
| Preview behavior | Rebuild with `npm run preview`. Run `python tools/browser-check.py preview` or a focused scenario under `tools/` with Playwright and Chromium installed. |
| Terminal input or focus | Check Korean IME composition, Enter and paste on Windows. Confirm that switching projects preserves the draft in the original terminal. |
| Markdown links or headings | `npm run preview`, then `npm run test:public`. It checks file links, section anchors and the guides packaged into the ZIP. |

Describe what passed, what failed and what you could not run. Distinguish simulated responses, native Windows behavior and authenticated CLI sessions. A live subscription is unnecessary for the automated checks. Record changed decisions and evidence in the relevant docs.

## Review and merge

All changes to `main` go through a pull request. For dependent work, target the prerequisite branch and identify it in the description. After the prerequisite lands, confirm the final base, inspect the diff again and wait for checks on the new candidate. If retargeting alone did not start fresh checks, reopen the PR or push the next reviewed change. A manual branch run only tests the selected ref. Keep one reversible change per review. Never include a partial migration that requires a later PR to keep existing projects usable.

[Windows verification](.github/workflows/windows.yml) runs on pull requests, merge groups, pushes to main and manual dispatches. **Weave PR quality** requires all three jobs to succeed.

| Check | Evidence |
| --- | --- |
| `test` · Windows x64 | Node and Electron scenarios, five-project load, ConPTY, install and rollback, unpacked executable, actual ZIP and offline acceptance sheet |
| `preview` · Linux | Rebuilt HTML and its asset parity, followed by the Chromium scenarios under `tools/` with browser networking disabled |
| `assistant` · Linux | Home Assistant Core integration test against the real loopback Weave server, with phone registration, notifications and the task runner simulated |

To reproduce the browser checks in a Python 3.13 virtual environment, run these commands after building the preview. The acceptance suite also needs the ZIP and its matching acceptance HTML in `dist` from the same Windows build.

```powershell
python -m pip install --only-binary=:all: -r tools/browser-requirements.txt
python -m playwright install --only-shell chromium
python tools/browser-check.py preview
python tools/browser-check.py acceptance
```

Keep Python assertions enabled. New `tools/*-test.py` files run in the preview suite, except for the paired archive test. For a timing change, run `npm run test:load` with the same harness on both revisions. Compare the paired switch and lookup, the first lookup after switching and the other queries separately. Report repeated p50 and p95 observations with their environment. A wrong view, an out-of-order terminal line or a mixed journal fails the run regardless of speed.

Review the actual diff and check the user journey on the latest commit. Keep failed attempts and explain the fix. Name unverified live-account or hardware behavior and a recovery path. A passing workflow does not grant permission to merge or publish. The owner decides acceptance. To enforce this on GitHub, the owner can require a pull request and the **Weave PR quality** check in the main branch ruleset after the workflow has run. Repository rules are managed separately.

Before opening a pull request, inspect the staged diff for real paths, logs, credentials and proprietary code. Leave out generated previews, packaged runtimes and local histories. Use synthetic examples for any screenshots.

The project’s [package metadata](package.json) currently says `UNLICENSED`. No redistribution license has been selected for Weave’s own code. See [third-party notices](THIRD-PARTY.md) for bundled dependencies.
