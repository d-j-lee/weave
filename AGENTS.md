# Weave development context

Read README.md, docs/STATUS.md and docs/Weave-Blueprint.ko.md before changing the product. Keep the Windows-native target with Claude Code and ChatGPT-authenticated Codex. Keep provider sessions, account limits, checkpoints and learning isolated. Do not silently route requests across providers or fall back to API keys. Preserve terminal behavior and Korean text input. Record any changed decision and the test evidence in docs.

- The project workspace (`src/main.cjs`, `src/core`, `src/ui`) is the app. The sessions running on this PC (`src/desk`, `src/sessions`) are one screen in its window. Put new work in the workspace or in a screen of it, never in a second app, window shell or profile.
- Keep the renderer sandboxed. Remote pages must have no desktop bridge.
- Keep terminal data separate from journal metadata. Never infer permission approval from terminal strings.
- A helper must fail closed if its restricted CLI mode is absent. Do not enable autonomous writes as a side effect of a review feature.
- Run npm test and npm run test:ui. On Windows also run npm run smoke:windows and the checks in docs/WINDOWS.md. Distinguish fixture, CLI and OS validation in reports.
- Do not commit live credentials, project histories, machine paths, user code or local runtime bundles.
- Treat toolchains as ordinary dependencies. Support the current stable releases people install, such as the Node.js LTS, in code, CI and docs. Fix or note a version mismatch instead of turning one environment's version into a gate. Decide build and release details by the product's intent and design, and bring to the owner only the choices that change its guarantees, costs or users' data.

## Pull requests

Use a work branch and a pull request for every change to main. Keep the target branch usable on its own. If a change depends on another PR, identify the base, state the merge order and recheck the combined tree against the intended target. The owner pre-approves merging a pull request you opened once its required checks pass on a head that is up to date with the target and its evidence is in the description: finish every change through that merge, confirm the checks on main afterwards and repair main first if they fail. Releases, including candidates, and repository settings still need the owner's approval.

When this computer cannot push, a hand-over takes the place of the pull request. To make one, or when you are given one, follow [the hand-over steps](CONTRIBUTING.md#hand-over-work-from-a-computer-that-cannot-push).

Exercise the affected user journey and add a regression check for a bug. For performance work, use the same harness and data on both revisions and verify output, isolation and input preservation alongside timing. See [the review protocol](CONTRIBUTING.md#review-and-merge) for automated checks, remaining manual evidence and recovery.

## Code Review Rules

- Check project switches, account changes and restart recovery. A pending approval or checkpoint must still match the active project, account and task before use.
- Trace quota exhaustion and retries. Flag a silent switch of provider or billing mode, or reuse of an exhausted allowance after recovery.
- Keep remote content away from the desktop bridge. When a helper cannot start in its restricted mode, surface the failure without granting it broader access.
