# Changelog

The voight launcher. Releases are tagged `v<version>`.

## 0.1.4

### Added

- Homebrew: `brew install voightxyz/tap/voight` on macOS and Linux, from the same signed release archives.

### Changed

- A copy installed with Homebrew is updated with `brew upgrade voight`: `voight update` and the daily notice say so, and voight never replaces the file inside the Homebrew Cellar.

## 0.1.3

### Added

- Goose: `voight run goose`. Its own variables (`GOOSE_PROVIDER`, `GOOSE_MODEL`, `OPENAI_HOST`, `OPENAI_API_KEY`) win over its config.yaml and keyring; subagents use the same model.
- Pi: `voight run pi`. A session extension loaded with `-e` registers a `voight` provider, so `~/.pi` is not touched.
- Oh My Pi: `voight run omp`. The same session extension, with every role on the chosen model and no first-run setup screen. The gateway is declared as an OpenRouter-style endpoint, so Oh My Pi does not probe other routes on it.

## 0.1.2

### Added

- Aider: `voight run aider`. Its own `AIDER_*` variables point it at Voight with the chosen model in every slot, and a model file gives it the real context window and prices. An inherited `OPENAI_BASE_URL` is dropped so the Voight key cannot go anywhere else.
- Crush: `voight run crush`. A session `crushrc` runs your global one first, then adds Voight on both model slots. Crush keeps its state apart for the session, and runs without a shared background server.
- Files a tool needs for the session go in a private folder (0700, files 0600) that is deleted when the tool exits. They never hold the key.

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
