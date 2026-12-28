# SaturnLoft

**See your AI coding agents at work — in a pixel space-station office.**

![SaturnLoft space station: agents at desks, a ? when one waits for you, ! on errors, idle agents resting by the aquarium](https://raw.githubusercontent.com/ilfpns/SaturnLoft/main/docs/images/demo-office.png)

[Website](https://saturnloft.pages.dev) · [GitHub](https://github.com/ilfpns/SaturnLoft) · [Report a bug](https://github.com/ilfpns/SaturnLoft/issues/new/choose)

SaturnLoft is a local web app that detects the AI agents you already run — Claude Code sessions, Codex, herdr panes, API-key models, Ollama, or anything that can send a webhook — and shows each one as a character at a desk: thinking, using tools, waiting for your approval, or failing. It adds a control panel (context usage, tokens, today's estimated cost, CPU/memory), a dashboard, git monitoring per repository, and a role-based harness that splits a goal into tasks for your agents.

## Run

```sh
npx saturnloft
```

Opens `http://127.0.0.1:4317` in your browser. Requires Node.js 20.19 or newer.

| Option | |
|---|---|
| `--port <n>`, `-p <n>` | Port to listen on (default 4317; falls back to the next free port) |
| `--no-open` | Don't open the browser |
| `--version`, `--help` | |

## What you get

- **Zero setup** — Claude Code and Codex sessions, herdr panes, Ollama, API keys and webhooks are detected automatically.
- **Who needs you** — waiting and failing agents surface first, with what they're asking.
- **Plain-language panels** — usage, cost estimates and recent activity without digging through logs.
- **Task board** — hand a goal to your agents and approve the risky steps (harness runs agents in herdr panes).
- **Git board** — changes, commits and a recommended next action; every write is previewed and confirmed.
- **English and Korean UI.**

## Privacy

Everything runs on your machine; the server listens on `127.0.0.1` only. No telemetry, no analytics, no account. Transcripts and settings in your home directory are read, never written. See the [privacy notes](https://github.com/ilfpns/SaturnLoft/blob/main/PRIVACY.md) for every case where the app talks to the network.

## License

AGPL-3.0-only (`dist/LICENSE`), except the license-key adapters for team features bundled from the repository's `ee/` directory, which are under the Elastic License 2.0 (`dist/LICENSE-ee.txt`). Bundled third-party licenses are in `dist/THIRD_PARTY_LICENSES.txt`.
