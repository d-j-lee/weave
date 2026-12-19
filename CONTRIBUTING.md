# Contributing to Weave

English and Korean reports are welcome. A small, repeatable example is often the most useful contribution. You can investigate the workspace, project switching and review flow without signing in to a model provider.

한국어로 제보하셔도 됩니다. 예시 데이터로 재현한 순서와 예상 결과, 실제 결과를 적어 주세요. 민감한 문제는 [비공개 제보 안내](SECURITY.md)를 먼저 읽어 주세요.

## Reproduce an issue in the preview

Use Node.js 24 and Git. From a trusted checkout, run the following commands.

```powershell
npm ci --ignore-scripts
npm run preview
npm run test:public
Start-Process .\dist\Weave-Preview.html
```

The HTML file runs a simulated payment project. Try **Ctrl+Shift+P**, type `identity-api` and press **Enter** to find the pending permission request. Switch back to `ledger-api` using the project list. This makes it possible to describe a navigation bug without sharing your real project.

For a bug, include the build or commit, environment and the smallest sequence that reproduces it. For a feature, name the decision the user is trying to make and what a successful outcome would look like. Check [existing issues](https://github.com/d-j-lee/weave/issues) first.

## Change the code

Read the [development notes](AGENTS.md), [design](docs/Weave-Blueprint.ko.md) and [validation record](docs/STATUS.md). Keep a change focused on one user-visible outcome. These are useful starting points.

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

For product changes, add a regression test where practical. Run `npm test` and `npm run test:ui`. On Windows x64, use Git for Windows and follow the [Windows checks](docs/WINDOWS.md), including `npm run smoke:windows`. The first desktop run may download Electron.

| Change | Additional check |
| --- | --- |
| First launch or project restoration | `npm run test:startup` and `npm run test:recent` |
| Preview behavior | Rebuild with `npm run preview`. With Python Playwright and Chromium installed, run `python tools/preview-test.py` or the relevant scenario under `tools/`. |
| Terminal input or focus | Check Korean IME composition, Enter and paste on Windows. Confirm that switching projects preserves the draft in the original terminal. |

Describe what passed, what failed and what you could not run. Distinguish simulated responses, native Windows behavior and authenticated CLI sessions. A live subscription is unnecessary for the automated checks. Record changed decisions and evidence in the relevant docs.

Before opening a pull request, inspect the staged diff for real paths, logs, credentials and proprietary code. Leave out generated previews, packaged runtimes and local histories. Use synthetic examples for any screenshots.

The project’s [package metadata](package.json) currently says `UNLICENSED`. No redistribution license has been selected for Weave’s own code. See [third-party notices](THIRD-PARTY.md) for bundled dependencies.
