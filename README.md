<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/banner-dark.png">
  <img alt="SATURNLOFT — See your AI agents at work." src="docs/banner-light.png" width="100%">
</picture>

<p align="center">
  <b>A local web app that turns your AI coding agents into a pixel office.</b><br>
  Claude Code · Codex · herdr panes · API keys · Ollama · any webhook
</p>

> 🇰🇷 연결된 AI 에이전트가 지금 무엇을 하는지 픽셀 오피스 캐릭터로 보여 주고, 일을 역할별로 나눠 맡기는 하네스까지 담은 로컬 웹앱입니다. 앱과 소개 사이트는 영어가 기본이고, 오른쪽 위에서 한국어로 바꿀 수 있습니다.

<p align="center">
  <img src="docs/images/demo-office.png" alt="The SaturnLoft space station: agents work at desks, a ? means one is waiting on you, ! means an error; idle agents rest by the aquarium" width="100%">
</p>

## Why

You run several AI agents at once — a few Claude Code sessions, a Codex window, a herdr layout with a planner, a coder and a git keeper. Which one is waiting for your approval? Which one burned through its context? What did each of them actually change?

SaturnLoft watches them **without any setup** and shows the answers at a glance.

## Features

**See**
- **Zero-config detection** — reads Claude Code and Codex transcripts (read-only), herdr panes (incl. "blocked on approval"), Claude Code hooks, Ollama, API-key connections, and a generic webhook.
- **One office per project** — agents are grouped by git repository; a lobby shows every office with alerts.
- **Living characters** — typing, thinking, waiting with a raised hand, errors, coffee breaks; the lead agent gets a crown and the big desk.
- **Control panel** — context-window gauge, tokens by kind, *today's* and cumulative estimated cost, CPU/memory per agent, team table.
- **Dashboard** — "needs attention" strip, grouped/sortable agent table, 30-minute activity swimlanes.

**Track**
- **Git monitoring** — branch, changes, commits, PRs and CI per office, plus *which session touched which file*.
- **Safe git actions** — fetch, branch, stage, commit, push, PR — every write is previewed and confirmed; pushing to the default branch requires typing its name. No destructive commands exist.

**Delegate** *(in progress)*
- **Role-based harness** — define roles in `.oma/roles/*.md`, enter a goal, and the harness splits it into tasks, dispatches them to the right agents, verifies, and merges into an integration branch. Humans approve main merges, pushes and PRs.
- **Coexists with other harnesses** — detects name, hook, instruction, worktree, trigger, permission and rate-limit conflicts; when one can't be resolved automatically it tells you exactly what to remove or change.

<table>
  <tr>
    <td><img src="docs/images/demo-control-panel.png" alt="Control panel with context gauge, token breakdown, cost and team table"></td>
    <td><img src="docs/images/demo-dashboard.png" alt="Dashboard with attention strip, KPIs and grouped agent table"></td>
  </tr>
  <tr>
    <td align="center"><sub>Control panel</sub></td>
    <td align="center"><sub>Dashboard</sub></td>
  </tr>
</table>

<p align="center"><img src="docs/images/demo-lobby.png" alt="Lobby with one card per project office" width="100%"><br><sub>Lobby — one office per repository</sub></p>

## Quick start

```sh
npx saturnloft
```

Opens **http://127.0.0.1:4317** in your browser. Requires **Node.js 20.19+**. Options: `--port <n>`, `--no-open`.

### From source

```sh
git clone https://github.com/ilfpns/SaturnLoft.git && cd SaturnLoft
pnpm i
pnpm dev
```

- Web: **http://127.0.0.1:5173** (use `127.0.0.1`, not `localhost`, if another dev server holds `[::1]:5173`)
- API: http://127.0.0.1:4317 — bound to localhost only; change with `OMA_PORT`
- Development uses Node 24 and pnpm (version pinned in `packageManager`); running the app needs Node 20.19+

Claude Code and Codex sessions active in the last 30 minutes, and every live herdr pane, appear automatically. Transcripts and settings in your home directory are **read, never written**.

### Optional: Claude Code hooks

Hooks make status changes instant and catch permission prompts. Open **Connections** (click the breaker panel in the office), copy the `settings.json` snippet, and paste it into the `"hooks"` section of `~/.claude/settings.json` yourself — the app never edits your settings. Each hook posts to `http://127.0.0.1:4317/api/hooks/claude` and never blocks Claude Code if the server is down.

### Any other agent: webhook

```sh
curl -X POST http://127.0.0.1:4317/api/events \
  -H 'content-type: application/json' \
  -d '{"agentId":"my-bot","name":"My Bot","kind":"thinking","detail":"planning"}'
```

`kind`: `online` `offline` `idle` `thinking` `tool` `writing` `waiting-user` `error` `done`. Add `"meta": {"office": "Research"}` to seat an agent without a working directory in a named office (otherwise it sits in the shared lounge).

## Privacy & safety

- Everything runs on your machine; the server binds to `127.0.0.1`.
- API keys live only in `~/.oh-my-agents/config.json` (mode `600`) and are masked in the UI.
- Git write actions use a whitelist, preview tokens, CSRF checks and an action log (`~/.oh-my-agents/git-actions.log`).
- The harness writes only to `.oma/` in the target repo and excludes it via `.git/info/exclude` — it never edits your `.gitignore`, global hooks, or another harness's files.

## Architecture

```
apps/web          Vite + React + PixiJS — office, panels, dashboard, repo & harness UI
packages/server   Fastify + ws — adapters (claude-code, codex, herdr, ollama, api-key, webhook),
                  event bus, git watcher & safe actions, harness (.oma format, runtime)
packages/shared   Types shared by both (AgentEvent, AgentState, Task, RepoState, …)
```

Adapters turn every source into one `AgentEvent` stream; the bus aggregates `AgentState`, and the web app renders whatever the bus says.

## Development

```sh
pnpm -r typecheck
pnpm -r test
pnpm --filter @oma/web build
```

This project is itself built by a team of agents in [herdr](https://herdr.dev) — a master that talks with the user, plus dev, git, QA, harness, design and schedule agents. See [`CLAUDE.md`](CLAUDE.md) for the workflow and [`PLAN.md`](PLAN.md) for the roadmap.

## License

SaturnLoft is licensed under the **GNU AGPL-3.0-only** — see [`LICENSE`](LICENSE). The exception is the team-features directory [`ee/`](ee/), which is source-available under the [Elastic License 2.0](ee/LICENSE.txt): you may use and modify it, but not offer it as a hosted service or remove or circumvent its license-key checks. Personal features never need a key. Bundled third-party components and their licenses are listed in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md); the pixel font is [Silkscreen](apps/web/src/assets/fonts/OFL.txt) under the SIL Open Font License 1.1.

## Teams — early bird

Shared offices, teammates' sessions, team cost & budgets, approvals for non-developers and conflict diagnosis are coming. **[Reserve early-bird pricing →](https://forms.gle/4UxyjcELrF4mG19MA)** — no payment now.

## Roadmap

- [x] Detection, pixel office, dashboard, offices per repo, cost & resources
- [x] Git monitoring and safe actions
- [x] Harness runtime: dispatch → verify → integration merge → approval gates
- [x] Conflict scanner and resolution guidance
- [x] Space-station office redesign, English/Korean UI
- [ ] Team mode: shared offices, teammates' sessions, team approvals and budgets
- [ ] macOS app (signed and notarized)
