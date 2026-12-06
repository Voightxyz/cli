# Security policy

## Supported versions

Security fixes go into the latest release. `voight update` installs it.

| Version | Supported |
|---|---|
| 0.1.x (latest) | Yes |
| Older | No |

## Reporting a vulnerability

Please do not open a public issue. Email **team@voight.xyz** with "Security" in the subject, and include:

- the output of `voight --version` and your operating system,
- what an attacker can do, and the steps to reproduce it,
- any logs that show it, with your keys removed.

We will confirm we received your report, keep you updated while we work on a fix, and credit you in the release notes if you wish.

## Scope

In scope:

- The key leaking: to the screen, a URL, shell history, logs, another program than the tool voight opens, or a host other than the gateway.
- The browser sign-in: another program or web page receiving the key, or approving a computer without you.
- The install scripts and `voight update` installing a file that is not the published release.
- voight changing a tool's own settings files, or settings that outlive the session.

Out of scope:

- Problems in the tools voight opens (Claude Code, Codex, OpenCode) or in the models.
- A key you set yourself in `VOIGHT_API_KEY` being visible to other programs you run.
- The hosted Voight Gateway service: report those to the same address, but they are handled outside this repository.
