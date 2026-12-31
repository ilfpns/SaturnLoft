# Oh-my-Agents

Local web app that shows connected AIs (Claude Code, Codex, API keys, Ollama, webhook/MCP) as pixel-office characters.
Design and phased plan: `PLAN.md`.

## Orchestration (herdr)
Three Claude Code sessions split the work inside one herdr tab. Roles are identified by **herdr agent name** (`oma-` prefix + role);
`.claude/hooks/role-guard.sh` blocks out-of-role actions. Sessions outside herdr or unnamed panes are unrestricted.

| herdr name | pane | definition | job |
|---|---|---|---|
| `oma-master` | left, large | this file | Talks with the user (in Korean), splits work, delegates to `dev`/`git`, reviews, reports. Doesn't edit code or run git writes. |
| `oma-dev` | top right | `.claude/agents/developer.md` (`claude --agent developer`) | Implements and verifies one task. No git writes. |
| `oma-git` | bottom right | `.claude/agents/git-keeper.md` (`claude --agent git-keeper`) | Repo, branches, local commits, merges. No code edits. Push only when the user asks. |
| `oma-harness` | tab "Harness" | `.claude/agents/harness-architect.md` | Designs the harness with the user (Korean), writes `.herdr/harness/plan-<N>.md`, notifies master. No code. |
| `oma-design` | tab "Design" | `.claude/agents/designer.md` | Discusses design with the user (Korean), writes `.herdr/design/brief-<N>.md` (+ static mockups), notifies master. No code. |

| `oma-qa` | Developer tab, right column (middle) | `.claude/agents/qa.md` | Isolated app instance (server 4417, web 5373), e2e + suites, bug reports `.herdr/tasks/qa-<N>-result.md`. No code edits, no git writes. |
| `oma-onboard` | tab "Onboarding" (worktree `../Oh-my-Agents.wt/onboard`) | `.claude/agents/onboarding.md` | First-run onboarding page/flow for non-developers. Tasks `onb-<N>.md`. No git writes. |
| `oma-app` | tab "App" (worktree `../Oh-my-Agents.wt/app`) | `.claude/agents/app-builder.md` | Downloadable desktop app (Tauri v2 + same web UI + server sidecar), full parity and responsive. Tasks `app-<N>.md`. No git writes; git-keeper commits after each step. |
| `oma-manager` | tab "Manager" | `.claude/agents/manager.md` | Schedule manager on Notion Calendar (Korean with the user). Writes to calendars only after user confirmation. |

herdr tabs: **Developer** (master/dev/git), **Harness**, **Design**, plus private tabs kept outside the repo. Harness/design agents never task dev/git directly — they hand plans/briefs to the master, who turns them into dev tasks.
When a message starting with `[harness]` or `[design]` arrives, the master reads the referenced file, asks the user to confirm scope if needed, and schedules dev work.

**Schedules (all agents):** never handle calendar/scheduling yourself. Send it to the manager: `herdr agent prompt oma-manager "[schedule] <who is asking> — <request>"` (wait if it's working). The manager confirms with the user and replies with `[schedule-reply]`.

**Language:** everything the user doesn't manage directly is in **English** (token savings): dev/git/qa work, task files, reports, internal docs (`.herdr/harness/impl-plan.md`, backlog), and agent-to-agent messages (including master → harness/design/biz/manager). Only conversations with the user (master, harness, design, manager tabs), user-facing docs they read (plans/briefs written for them, README Korean note), and app UI strings are Korean.

### Task files
Instructions and results go through `.herdr/tasks/` (git-ignored).
- Instruction: master writes `.herdr/tasks/<role>-<N>.md` and sends `herdr agent prompt oma-<role> "Read and do .herdr/tasks/<role>-<N>.md"`. `N` increments per role.
- Result: the worker writes `.herdr/tasks/<role>-<N>-result.md`, last line `<role> done` (or `<role> failed`), and prints the same line.
- Master runs `herdr agent wait oma-<role>` then reads the result file; if missing, `herdr agent read oma-<role> --source recent-unwrapped`.

### Flow
1. Master picks the next task from `PLAN.md`, writes scope and done-criteria, hands it to `dev`.
2. Master reviews dev's result (reads the diff/screenshots, re-runs tests).
3. If it passes, master hands `git` a branch name and commit message to commit and merge.
4. Master briefly reports to the user and checks direction before the next task.
5. **QA cadence (master-owned, user delegated it):** after each user-visible feature merge (or a batch of small ones), send `oma-qa` a scoped regression task. QA runs in parallel with dev (isolated ports, fixture repos only). Blocker/major bugs become the next dev task (`fix:`); minor/cosmetic are batched. Periodically run a full regression (like qa-1).

Rebuild a pane: in an empty shell pane, `herdr agent start oma-dev --kind claude --pane <id> -- --agent developer --permission-mode auto` (same for git).

## Dev rules
- pnpm monorepo: `apps/web` (Vite + React + PixiJS), `packages/server` (Fastify + ws), `packages/shared` (types).
- Server port 4317, web 5173 (open `http://127.0.0.1:5173`).
- AI tool config/transcripts in the user home (`~/.claude`, `~/.codex`) are read-only.
- API keys live only in `~/.oh-my-agents/config.json` (mode 600), never in the repo.
- Pixel art is original and drawn in code. Don't imitate any specific game's characters or style.
