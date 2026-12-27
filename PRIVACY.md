# Privacy

Oh-my-Agents runs entirely on your machine. It has **no telemetry, no analytics, no crash reporting, and no account**. This page lists everything it reads, everything it stores, and every case where it talks to the network.

> 🇰🇷 요약: 앱은 내 컴퓨터에서만 돌아가고, 통계·추적을 보내지 않습니다. 아래 "네트워크" 항목의 경우에만, 그리고 대부분 사용자가 직접 켠 기능에서만 외부와 통신합니다.

## What it reads (read-only)

| Source | Path | Why |
|---|---|---|
| Claude Code transcripts | `~/.claude/projects/**/*.jsonl` | Detect sessions, status, token usage |
| Codex sessions | `~/.codex/sessions/**/*.jsonl` | Same, for Codex |
| herdr | `herdr agent list` / `pane process-info` (local CLI) | Live panes, approval waits, CPU/memory |
| Process table | `ps`, `vm_stat` | CPU/memory figures |
| Git repositories you work in | `git status/log/diff/...` (local) | Repo panel, per-session file changes |
| Claude Code settings (only to display) | `~/.claude/settings.json` | Never written — the app only shows a snippet for you to paste |

The app **never writes** to `~/.claude`, `~/.codex`, or your global settings.

## What it stores

| What | Where |
|---|---|
| API keys you add, connection settings, price overrides | `~/.oh-my-agents/config.json` (file mode `600`, directory `700`) |
| Log of git actions you ran from the UI | `~/.oh-my-agents/git-actions.log` |
| Harness files (only in repos where you ran harness onboarding) | `<repo>/.oma/` — excluded from git via `.git/info/exclude`; your `.gitignore` is never modified |
| UI preferences (panel widths, last office) | Your browser's `localStorage` |

Nothing is stored anywhere else. Uninstalling = deleting the app folder, `~/.oh-my-agents/`, and any `.oma/` folders you created.

## Network

The server listens on `127.0.0.1` only. It makes outbound requests **only** in these cases:

| When | To | What is sent |
|---|---|---|
| A repo has a GitHub remote | GitHub, via **your** `gh` CLI login | Read-only queries for PRs, checks and workflow runs (about once a minute while the app runs) |
| You click fetch / push / create PR (or enable auto-fetch) | Your git remote / GitHub | Standard git/gh traffic for that action |
| You add an API key, and once per saved key each time the app starts | The provider you chose (Anthropic, OpenAI, Google, or your custom base URL) | A request to list models, to check the key |
| You use "commit message draft" with an API key connected | That provider | The staged diff (up to 12 KB) |
| *(upcoming)* The harness plans a goal with a server-side model because no orchestrator agent is running | That provider / your local Ollama | The goal text and role names |
| Always, every 5 seconds | `127.0.0.1:11434` (local Ollama), or the host in `OLLAMA_HOST` if you set it | Request for the loaded-model list |

The web UI makes **no third-party requests**: fonts and images are bundled with the app, and the page only talks to its own local server.

There are **no** update checks and no usage statistics in this release. If optional, opt-in anonymous statistics are added later, they will be off by default, show a preview of exactly what would be sent, and never include transcripts, code, keys, paths or repository names.

## Team features (planned)

Team mode is not released yet. When it is, sharing will default to **status and cost only**; session content will be shared only per office/session after you opt in, with automatic redaction of secrets and a preview before anything leaves your machine.

## Contact

Questions or concerns: open an issue on the repository.
