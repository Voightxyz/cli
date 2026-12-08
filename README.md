# voight

Open the coding agent you already use, connected to Voight, with one command.

macOS and Linux:

```bash
curl -fsSL https://voight.xyz/install | sh
```

Homebrew (macOS and Linux):

```bash
brew install voightxyz/tap/voight
```

Windows (PowerShell):

```powershell
irm https://voight.xyz/install.ps1 | iex
```

Then:

```bash
voight run
```

1. **The first time**, your browser opens and you approve this computer in your Voight account. Voight creates a key for this computer only: you never see it, copy it or paste it, and you can revoke it in [dashboard.voight.xyz/gateway/keys](https://dashboard.voight.xyz/gateway/keys).
2. **Pick your tool.** Installed ones are marked; for the others, voight shows the tool's own install command.
3. **Pick a model**, with its price per million tokens and its context window.
4. **The tool opens**, connected to Voight for that session.

## Tools

| Tool | How Voight is set for the session |
|---|---|
| Aider | Its own `AIDER_*` variables (gateway, key, the model for every slot) and a model file with the real context window and prices, in a private folder deleted when the session ends |
| Claude Code | Environment variables (`ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`, the model variables) |
| Codex | `-c` overrides for a `voight` provider, with the key in `VOIGHT_API_KEY` |
| Crush | A session `crushrc` that runs your global one first, then adds a `voight` provider on both model slots, with the key in `VOIGHT_API_KEY`. Crush keeps its state in the same private folder for the session, so a model picked there never stays in your own |
| Goose | Its own variables (`GOOSE_PROVIDER`, `GOOSE_MODEL`, `OPENAI_HOST`, the key in `OPENAI_API_KEY`), which win over its `config.yaml` and keyring; subagents on the same model |
| Oh My Pi | The same session extension as Pi (`-e`), with every role (default, smol, slow, plan) on the chosen model and no first-run setup screen |
| OpenCode | Inline config in `OPENCODE_CONFIG_CONTENT`, with the key in `VOIGHT_API_KEY`. OpenCode 2 also gets `--standalone`, so its background service never keeps Voight's settings after the session |
| Pi | A session extension loaded with `-e` registers a `voight` provider, with the key read from `VOIGHT_API_KEY`; `~/.pi` is not touched |

Open one directly with `voight run codex` (or `aider`, `claude`, `crush`, `goose`, `omp`, `opencode`, `pi`). Anything after the tool name goes to the tool:

```bash
voight run codex exec "fix the failing test"
```

## Commands

```
voight run              choose a tool and a model, then open it
voight run <tool>       open a tool directly
voight login            sign in with your Voight account
voight logout           remove this computer's key
voight update           install the latest version (Homebrew: brew upgrade voight)
voight --version
```

Options for `run`: `--model <id>` skips the model menu, `--url <gateway>` uses another Voight Gateway.

## What it does not do

- **It never edits a tool's own settings** (`~/.claude`, `~/.codex`, `opencode.json`, `~/.config/crush`, `.aider.conf.yml`, `~/.config/goose`, `~/.pi`, `~/.omp`). Close the tool and it is exactly as before. The files a tool needs for the session (Aider, Crush, Pi, Oh My Pi) live in a private folder that is deleted when the session ends, and never hold the key.
- **It never shows the key**, never puts it in a URL or your shell history, and passes it only to the tool it opens.
- **It never sends a key you already have** to Voight: Claude Code gets an empty `ANTHROPIC_API_KEY` for the session, and the `OPENAI_API_KEY` that Aider and Goose see is the Voight key (an inherited `OPENAI_BASE_URL` is dropped, so the Voight key cannot go elsewhere either).
- **No telemetry.** The only requests are to the gateway (models and your key's status) and, once a day, to GitHub to see if a newer voight exists.

The key lives in `~/.config/voight/credentials.json` (`%APPDATA%\voight\credentials.json` on Windows), readable only by your user.

## Servers and CI

Without a browser, set `VOIGHT_API_KEY` to a key from [dashboard.voight.xyz/gateway/keys](https://dashboard.voight.xyz/gateway/keys):

```bash
VOIGHT_API_KEY=vk_... voight run codex --model qwen/qwen3.8-27b exec "run the tests"
```

## Your own gateway

voight works with any [Voight Gateway](https://github.com/Voightxyz/gateway), including one you run yourself:

```bash
voight run --url http://127.0.0.1:4000
```

Or set `VOIGHT_GATEWAY_URL`.

## Install options

| Variable | Default |
|---|---|
| `VOIGHT_VERSION` | the latest release |
| `VOIGHT_INSTALL_DIR` | `~/.local/bin` (Windows: `%USERPROFILE%\.local\bin`) |
| `VOIGHT_NO_MODIFY_PATH` | Windows only: set to `1` to leave PATH alone |

The installers support macOS and Linux (x64 and arm64) and Windows (x64; ARM64 runs it too). They need no sudo or administrator rights, and check every download against the release's `SHA256SUMS`. Each archive also has build provenance: `gh attestation verify voight-macos-arm64.tar.gz --repo Voightxyz/cli`.

On macOS and Linux the installer only prints the line to add `~/.local/bin` to your PATH. On Windows it adds the folder to your user PATH, as Windows installers do, and says so.

To uninstall: `rm ~/.local/bin/voight` and `rm -r ~/.config/voight`. On Windows, delete `voight.exe` from `%USERPROFILE%\.local\bin`, remove that folder from your user PATH, and delete `%APPDATA%\voight`.

## Development

```bash
npm ci
npm test
npm run build:binary   # a standalone binary in bin/
```

A release is a tag `v<version>` matching `package.json`: GitHub Actions builds the binaries for every platform, attaches their provenance and `SHA256SUMS`, and publishes it.

## License

Apache 2.0
