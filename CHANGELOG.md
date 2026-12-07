# Changelog

The voight launcher. Releases are tagged `v<version>`.

## 0.1.1

### Changed

- Sign-in and key links point to dashboard.voight.xyz/gateway, the new home of the Gateway pages. Links to the old /router pages still redirect, so 0.1.0 keeps signing in.

## 0.1.0

### Added

- `voight run`: pick a tool (Claude Code, Codex, OpenCode) and a model, then open the tool connected to Voight for that session only.
- `voight login` / `voight logout`: browser sign-in with your Voight account, one key per computer, never shown.
- `voight update`, and a once-a-day notice when a newer version exists.
- `curl -fsSL https://voight.xyz/install | sh`: macOS and Linux binaries, checked against SHA256SUMS, with build provenance.
- Windows: `irm https://voight.xyz/install.ps1 | iex` (PowerShell 7 and Windows PowerShell 5.1), which adds the folder to the user PATH. Tools installed by npm as `.cmd` shims are opened through cmd.exe with escaped arguments.
- OpenCode 2 is opened with `--standalone`, so its background service never keeps Voight's settings after the session.
