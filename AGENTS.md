# Weave development context

Read README.md, docs/STATUS.md and docs/Weave-Blueprint.ko.md before changing the product. Keep the Windows-native target with Claude Code and ChatGPT-authenticated Codex. Keep provider sessions, account limits, checkpoints and learning isolated. Do not silently route requests across providers or fall back to API keys. Preserve terminal behavior and Korean text input. Record any changed decision and the test evidence in docs.

- Keep the renderer sandboxed. Remote pages must have no desktop bridge.
- Keep terminal data separate from journal metadata. Never infer permission approval from terminal strings.
- A helper must fail closed if its restricted CLI mode is absent. Do not enable autonomous writes as a side effect of a review feature.
- Run npm test and npm run test:ui. On Windows also run npm run smoke:windows and the checks in docs/WINDOWS.md. Distinguish fixture, CLI and OS validation in reports.
- Do not commit live credentials, project histories, machine paths, user code or local runtime bundles.

## Code Review Rules

- Check project switches, account changes and restart recovery. A pending approval or checkpoint must still match the active project, account and task before use.
- Trace quota exhaustion and retries. Flag a silent switch of provider or billing mode, or reuse of an exhausted allowance after recovery.
- Keep remote content away from the desktop bridge. When a helper cannot start in its restricted mode, surface the failure without granting it broader access.
