# Privacy

SaturnLoft runs entirely on your machine. It has **no telemetry, no analytics, no crash reporting, and no account**. This page lists everything it reads, everything it stores, and every case where it talks to the network.

> 🇰🇷 요약: 앱은 내 컴퓨터에서만 돌아가고, 통계·추적을 보내지 않습니다. 아래 "네트워크" 항목의 경우에만, 그리고 대부분 사용자가 직접 켠 기능에서만 외부와 통신합니다.

## What it reads (read-only)

| Source | Path | Why |
|---|---|---|
| Claude Code transcripts | `~/.claude/projects/**/*.jsonl` | Detect sessions, status, token usage |
| Codex sessions | `~/.codex/sessions/**/*.jsonl` | Same, for Codex |
| Gemini CLI chats (beta) | `~/.gemini/tmp/*/chats/session-*.jsonl`, `~/.gemini/tmp/*/.project_root`, `~/.gemini/projects.json` | Same, for Gemini CLI (project path from `.project_root` / `projects.json`) |
| herdr | `herdr agent list` / `pane process-info` (local CLI) | Live panes, approval waits, CPU/memory |
| Process table | `ps`, `vm_stat` | CPU/memory figures |
| Git repositories you work in | `git status/log/diff/...` (local) | Repo panel, per-session file changes |
| Claude Code settings and hooks | `~/.claude/settings.json`, `<repo>/.claude/settings.json`, `<repo>/.claude/settings.local.json`, and the hook scripts they reference | Harness conflict check: finds hooks that could block or re-trigger harness agents. Never written |
| Agent instruction files | `~/.claude/CLAUDE.md`, `<repo>/CLAUDE.md`, `<repo>/AGENTS.md` | Harness conflict check: finds rules that contradict a role's permissions (e.g. "commit directly" vs. a role without git access). Never written |

The app **never writes** to `~/.claude`, `~/.codex`, `~/.gemini`, or your global settings.

## What it stores

| What | Where |
|---|---|
| API keys you add, connection settings, price overrides | `~/.oh-my-agents/config.json` (file mode `600`, directory `700`) |
| Team license key and last check result (only if you enter one) | `~/.oh-my-agents/license.json` (file mode `600`) |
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
| You add an API key, and once per saved key each time the app starts | The provider you chose (Anthropic, OpenAI, Google Gemini, a preset such as OpenRouter or Groq, a local server such as LM Studio / llama.cpp / vLLM on `127.0.0.1`, or your custom base URL) | A request to list models, to check the key |
| You use "commit message draft" with an API key connected | That provider (local servers stay on your machine) | The staged diff (up to 12 KB) |
| *(upcoming)* The harness plans a goal with a server-side model because no orchestrator agent is running | That provider / your local Ollama | The goal text and role names |
| Only if team features are enabled (`OMA_EE=1`) and you enter a team license key: on entry, then at most once a day | The license provider (Polar) | The key, a random per-install ID and the product's public organization ID — nothing else. If the provider can't be reached, team features keep working for 14 days |
| Always, every 5 seconds | `127.0.0.1:11434` (local Ollama), or the host in `OLLAMA_HOST` if you set it | Request for the loaded-model list |

The web UI makes **no third-party requests**: fonts and images are bundled with the app, and the page only talks to its own local server.

There are **no** update checks and no usage statistics in this release. If optional, opt-in anonymous statistics are added later, they will be off by default, show a preview of exactly what would be sent, and never include transcripts, code, keys, paths or repository names.

## Security protections

- **Local-only access.** The server answers only requests addressed to `127.0.0.1`/`localhost` (DNS-rebinding protection), and only accepts browser connections — including the live WebSocket — from the app's own page. Other websites you visit cannot read your agents' activity or call the API.
- **Session token.** Every action that changes something (git actions, harness, connections) requires a per-launch token that only the app page can obtain. Webhooks (`/api/events`, `/api/hooks/claude`) stay open to local scripts such as Claude Code hooks, but browsers can't call them cross-site.
- **Secret masking.** The dashboard hides obvious secrets (API keys and tokens such as `sk-…`, `ghp_…`, AWS keys, JWTs, private-key blocks, `password=` values) in agent activity, task summaries and the task-file viewer. This is best-effort pattern matching, not a guarantee. The repo diff viewer shows your files as they are, so you can spot a secret before you commit it.
- **Commit drafts.** Clicking ✎ 초안 with an API-key connection sends the staged diff (up to 12 KB) and the staged file names to that provider. Contents of `.env*`, `*.pem`, `*.key` and `id_*` files are never sent, and obvious secrets in the rest are masked. Nothing is sent until you click.
- **Untrusted repositories.** A repository that has a committed `.oma/` folder is treated as untrusted: the harness will not start there, so a cloned repo can't send instructions to your agents or run its own test command. Harness files are always local (`.git/info/exclude`).
- **Harness instructions.** Output from a previous attempt (agent, test or review output) is passed to the next attempt as quoted, untrusted data, and agents are told not to follow instructions inside it.
- **Git.** Read-only git calls disable `core.fsmonitor`, external diff tools and textconv drivers (repos that rely on textconv, e.g. git-crypt, show raw diffs). When the harness commits leftover changes in its own worktrees (`<repo>.oma-wt/`), your git hooks run as they would for your own commits.
- **Shared computers.** Other user accounts on the same machine can still reach `127.0.0.1`. Don't run the app on a machine shared with people you don't trust.

## Team features (planned)

Team mode is not released yet. When it is, sharing will default to **status and cost only**; session content will be shared only per office/session after you opt in, with automatic redaction of secrets and a preview before anything leaves your machine.

## Contact

Questions or concerns: open an issue on the repository.

## Website and early-bird form

The website (saturnloft.pages.dev) is a static page hosted on Cloudflare Pages. It sets no cookies, runs no analytics or trackers, and loads nothing from third parties (enforced by its Content-Security-Policy). Cloudflare, as the host, processes standard request data (such as IP address) to serve the page.

The "Reserve early-bird pricing" button opens a **Google Form** in a new tab. Anything you enter there goes to Google Forms and to us, under Google's privacy policy; the app never sends data to that form.
