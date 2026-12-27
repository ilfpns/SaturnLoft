# Security policy

SaturnLoft runs locally and reads sensitive data on your machine (Claude Code / Codex transcripts, API keys in `~/.oh-my-agents/config.json`), drives local agents (herdr) and can run git write actions. We take reports seriously.

## Supported versions

Only the latest release on npm (`saturnloft@latest`) and `main` get security fixes.

## Reporting a vulnerability

Please **do not open a public issue**. Report privately via GitHub:
**Security → Report a vulnerability** on https://github.com/ilfpns/SaturnLoft/security/advisories/new

Include: affected version (`npx saturnloft --version`), OS/browser, steps to reproduce, and impact.
**Never include real transcripts, API keys or tokens** — use fake values or redact.

We aim to acknowledge within 72 hours and to ship a fix or mitigation for confirmed high-severity issues within 14 days, then publish an advisory with credit (unless you prefer to stay anonymous).

## In scope (examples)

- Any web page or other origin reaching the local server (DNS rebinding, CSRF, cross-origin WebSocket, missing Host/Origin checks)
- Leaks of transcripts, API keys or secrets through the UI, API, logs or the npm package
- Git actions or harness dispatch triggered without user confirmation, path traversal, command injection
- Prompt injection from repo / transcript / role-file content that makes the app (not the AI tool itself) perform unintended actions

## Out of scope

- Attacks that need an already-compromised local user account or root
- Behaviour of third-party AI tools (Claude Code, Codex, herdr, Ollama) themselves
- Exposing the server beyond `127.0.0.1` against the documentation (e.g. custom reverse proxies)

See [`PRIVACY.md`](PRIVACY.md) for what the app reads, stores and sends.
