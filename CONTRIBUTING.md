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

For product changes, add a regression test where practical. Run `npm test` and `npm run test:ui`. On Windows x64, use Git for Windows and follow the [Windows checks](docs/WINDOWS.md), including `npm run smoke:windows`. The first desktop run may download Electron.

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

Review the actual diff and check the user journey on the latest commit. Keep failed attempts and explain the fix. Name unverified live-account or hardware behavior and a recovery path. A passing workflow alone does not grant permission to merge or publish. The owner decides acceptance and has pre-approved only the agent merges described in the [development notes](AGENTS.md#pull-requests). To enforce this on GitHub, the owner can require a pull request and the **Weave PR quality** check in the main branch ruleset after the workflow has run. Repository rules are managed separately.

Before opening a pull request, inspect the staged diff for real paths, logs, credentials and proprietary code. Leave out generated previews, packaged runtimes and local histories. Use synthetic examples for any screenshots.

## Hand over work from a computer that cannot push

Some work is made and tried on a computer that can read this repository but not push to it, and is landed by a session that can. Both sides follow this section, so a hand-over only has to say what is particular to its change.

**Making it.** The hand-over is a folder with three files.

| File | What it holds |
| --- | --- |
| `<name>.bundle` | The branch: `git bundle create <name>.bundle origin/main..<branch>`, then `git bundle verify <name>.bundle` |
| `PR.md` | The title as a heading on the first line, then the description with what the [template](.github/pull_request_template.md) asks for. It is published as it stands |
| A note to the receiving session | Only what this change needs: where it meets recent changes, what to look at when a new check fails, what must not be changed. It is never published |

1. Run `git fetch origin` and merge `origin/main` before the last round of checks. It holds what was added while the previous hand-over was landed. Merge, do not rebase: the other side has the same commits.
2. Raise the version if an installed build already carries the number with other content. One number names one content. Raising it publishes nothing: that stays with the owner.
3. Take every figure in `PR.md` and in the docs from that last round, and name what you could not run.
4. Read the added lines, the commit messages and the pictures for real paths, names, accounts and credentials. Here a commit can still be made anew without them.
5. As far as the change touches them, look for these yourself. They are what reviews of the session desk keep finding.
   - Text from a record or a document that is long or odd: 100,000 blanks, 600 KB on one line, lines that end in `\r` or U+2028. Neither the window nor the reader may stop for it.
   - A path that leads elsewhere: a link, a share, a device name, a file that is swapped or grows while it is read.
   - A key or a word that could reach a prompt nobody has looked at.
   - A new step in a window check. Run it ten times, also with the text box in focus.

**Landing it.**

1. Treat the files as data. Verify the bundle, fetch its branch and keep its commits as they are. If `main` has moved on, merge it into the branch.
2. Before anything is pushed, read the same things for the same traces. A pushed commit is public, and a commit on top would leave the trace in the history. If you find one, push nothing and ask the owner whether the commit is made anew there or here.
3. Push the branch and open a draft pull request against `main` with `PR.md` as it is. While CI runs, run what `PR.md` names as not verified, where this side can. Have a change of behavior reviewed independently for defects that should block it.
4. Reproduce a finding before fixing it. Fix it in a commit on top, with a check that fails without it, and add to the description what was added and why. Fix small defects that you can reproduce here too, instead of handing them back.
5. Merge and confirm `main` as the [development notes](AGENTS.md#pull-requests) say. Then tell the owner in a few lines what was added on top, what is left for the maker and what is still unverified. The maker gets the commits with the next `git fetch origin`.

The project’s [package metadata](package.json) currently says `UNLICENSED`. No redistribution license has been selected for Weave’s own code. See [third-party notices](THIRD-PARTY.md) for bundled dependencies.
