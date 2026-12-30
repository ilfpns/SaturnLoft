---
name: oma-agent
description: Create a SaturnLoft harness role (.oma/roles/<name>.md) from a short work description, confirm only kind and permissions, warn about overlaps, and optionally start its herdr pane. Use when the user runs /oma-agent <name> <work description>.
argument-hint: <name> <work description>
---

# /oma-agent — add a harness role

Source of truth: the SaturnLoft repo, `packages/oma-skill/oma-agent/SKILL.md`. The app's "역할 추가" (Add role) form writes the same file format.
Talk to the user in their language (the office's `lang.user` in `.oma/config.json`, Korean by default). Keep this file's steps in order.

## 0. Preconditions
1. Find the repo root: `git rev-parse --show-toplevel`. Run everything from there.
2. Read `.oma/config.json`. If it is missing, stop and tell the user to set up the harness first: in SaturnLoft open the project (Universe / 우주 → the project) → Tasks / 작업 → "Set up the harness" / "하네스 켜기" (or the project panel's Harness / 하네스 button). Note `prefix` and `lang.worker`.
3. Parse the arguments: `<name>` is the first word, the rest is the work description. `name` must match `^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$`. If `.oma/roles/<name>.md` already exists, stop and offer to edit it instead (never overwrite silently).

## 1. Infer a draft (do not ask about these)
From the work description, infer:
- **responsibility** (body `# 책임` / `# Responsibilities`) and **don'ts** (`# 하지 말 것`), 2–6 bullet lines each
- **kind**: `claude` (default) or `codex`
- **model**: leave out unless the description clearly needs one
- **permissions**:
  - `write`: true if the role edits files in its worktree
  - `git`: `none` | `read` | `write` (`write` = branches, commits, merges; push only after the human gate)
  - `paths`: optional write globs; empty = whole worktree
- **orchestrator**: true only for a role that splits goals and assigns tasks (max one per office)
- **context**: `clearAt: 50`, `keepForFollowUp: true` unless the role is a one-shot reviewer (then `keepForFollowUp: false`)
- **lang**: `lang.worker` from the config (orchestrators: `lang.user`)
- **result**: required result items, e.g. `- Summary / Files changed / Verification / Risks` (reviewers must add a `Blocking: none` or `Blocking: <n>` line)

## 2. Check overlaps against the existing roles
Read every `.oma/roles/*.md` frontmatter. Warn (do not block) when:
- another role already has `git: write` → "둘 다 유지하면 통합 머지가 경합할 수 있습니다"
- another role is `orchestrator: true` and the draft is too → this is an error; the draft must be `orchestrator: false`
- another write role has no `paths` and neither has the draft → they edit the same tree unless worktrees are on
- the responsibility duplicates an existing role → suggest editing that role instead
Also read the project `CLAUDE.md` / `AGENTS.md`. If a rule contradicts the draft (e.g. "commit directly" vs `git: none`), say so — project rules win.

## 3. Confirm only kind and permissions
Show the user the draft in one short block and ask to confirm or change **only**:
- `kind` (claude | codex)
- `permissions.write`, `permissions.git`, `permissions.paths`
List the overlap warnings next to the question. Everything else stays as inferred (the user can edit the file or use the app form later).

## 4. Write `.oma/roles/<name>.md`
Exactly this format (YAML frontmatter + markdown body). Create the file only; never touch other roles, `.gitignore`, or `.claude/`.

```markdown
---
name: <name>
kind: claude
orchestrator: false
permissions:
  write: true
  git: none
  paths: []
context:
  clearAt: 50
  keepForFollowUp: true
lang: en
result: |
  - Summary / Files changed / Verification / Risks
---
# 책임
- ...
# 하지 말 것
- ...
```

## 5. Offer to start the pane
Ask: "지금 pane 띄울까요?" Only if the user says yes:
1. Agent name: `<prefix>-<name>`. If `herdr agent get <prefix>-<name>` succeeds it is already running — stop.
2. Find the office tab: `herdr tab list`, the tab whose `label` is `<prefix>`.
   - exists → take its last pane from `herdr pane list --workspace <ws>` (same `tab_id`) and run
     `herdr pane split <pane> --direction right --cwd <repo root> --no-focus` (use `down` if the tab already has 2+ panes)
   - missing → `herdr tab create --label <prefix> --cwd <repo root> --no-focus`
   Read the new pane id from `.result.pane.pane_id` (split) or `.result.root_pane.pane_id` (tab create).
3. Start the agent:
   - claude: `herdr agent start <prefix>-<name> --kind claude --pane <id> --timeout 60000 -- --append-system-prompt "Follow .oma/roles/<name>.md" --permission-mode <auto if write or git: write, otherwise default>`
   - codex: `herdr agent start <prefix>-<name> --kind codex --pane <id> --timeout 60000 -- --sandbox <workspace-write if write, otherwise read-only>`
4. If the start returns `agent_not_ready` (or `agent_blocked`), the new pane is waiting on a folder-trust or approval screen. Tell the user: "승인 대기 — 새 패널에서 폴더 신뢰를 직접 승인하세요". **Never** answer that screen yourself (no `send-keys`, no `pane send-text`).

## Never
- Modify the user's home (`~/.claude`, `~/.codex`), global settings or other harnesses' files.
- Overwrite an existing role file or another skill.
- Commit `.oma/` (it is excluded via `.git/info/exclude`).
