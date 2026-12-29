# Harness packages

The harness (roles, tasks, herdr dispatch, worktrees, gates, conflict scan) lives in its own workspace packages.
The server (`packages/server`) wires them into HTTP routes, the event bus and git; the packages never import the server.
All are AGPL-3.0-only and `private` (not published) for now — the `saturnloft` CLI bundles them into `dist/server.js`.

## Package map

| package | path | contents |
|---|---|---|
| `@oma/harness-core` | `packages/harness-core` | `.oma` format: role files (`roleFile`, `roleForm`, `presets`), config validation (`config`), office prefix rules (`prefix`); Task/Role assignment rules (`assign`); `Harness` / `HarnessContext` interfaces (`types`); herdr pane model + `herdr agent list` parser (`herdr`); shared errors (`OmaError`, `CommandFailed`). Pure — no fs, network or processes. |
| `@oma/harness-runtime` | `packages/harness-runtime` | `HarnessRuntime` (task loop), herdr dispatcher, `TaskFileWatcher`, instruction files, worktrees, gates, retry / stall / budget / rate limits, turn state, `.oma` file I/O (`configFile`, `lock`, `exclude`, task state store), `noopHarness`. |
| `@oma/conflict-scanner` | `packages/conflict-scanner` | The 7 detectors and U-codes (`detectors`, `hookScope`), world readers (`world`), conflict store, `ConflictScanner`. Usable without the server (planned: `npx saturnloft-doctor`). |
| `@oma/oma-skill` | `packages/oma-skill` | The `/oma-agent` Claude Code skill source (`oma-agent/SKILL.md`). Served/installed by the server (`/api/skills`); the CLI build copies it to `dist/skill/oma-agent/SKILL.md`. |

Daily budget (`dailyBudgetUsd`, budget-stop): counts API-key usage only — subscription CLIs (Claude Code, Codex, …) and webhook / token-only agents never count toward it.

Stays in the server (`packages/server/src/harness/`): `OMA_HARNESS` plugin loading (`index.ts`), the server's `HarnessContext` (concrete `Bus` / `LlmClient`), `OmaService` (init / status, needs `GitRunner`), `RoleService`, `PaneStarter`, skill install, and `HarnessRuntimes` (per-office registry: lock, bus subscription, redaction).

## Boundaries

```
@oma/shared  ←  harness-core  ←  harness-runtime  ←  conflict-scanner
                     ↑                 ↑                   ↑
                     └──────────── @oma/server ────────────┘
```

- **harness-core** imports only `@oma/shared`, `yaml`, `node:path` and its own files.
- **harness-runtime** depends on core (and `@oma/shared`, `chokidar`); never the server or the scanner.
- **conflict-scanner** depends on core and runtime; never the server.
- No package reaches outside its own `src/` with a relative path.
- Server-only things the harness needs are passed in as interfaces: `GitPort` (the server's `GitRunner`), `HerdrExec`, `HarnessBus` (the server's `Bus`).

Enforced by `packages/harness-core/src/boundary.test.ts` (scans non-test sources and the `package.json` dependencies), which runs in `pnpm -r test` and CI.

Tests live with their code. Tests that need server pieces (real `GitRunner`, `Bus` + transcript adapters, routes) stay in the server as integration tests (`packages/server/src/harness/**/*.test.ts`, `packages/server/src/routes/*.test.ts`).

## Result files and runners (0.5.0)

- Agents are asked for one result format, in both the handshake and every instruction file (`resultFormatText` in `@oma/shared`): a summary `.oma/tasks/<agent>--<N>-result.md` of at most 15 lines (`status / changed / verify / risks / needs-decision / blocking / detail`) ending with `<role> done|failed`, plus long details in `<agent>--<N>-detail.md`.
- What the harness reads today: only the final line (task done / failed), the first 20 lines as the task summary, and a review's `Blocking:` line. Older free-form result files keep working the same way.
- **Planned (not in 0.5.0):** parsing the summary fields into the task (D44–D47), the `audience` role field, linking the detail file in the UI, the 15-line cap check, and token-saving metrics.
- Runners: `auto` and `herdr` work. `headless` and `mcp` are planned; the Roles form marks them "(not yet)", and a task for such a role waits with a "runner not available" notice.

## Commands

```sh
pnpm test:harness        # tests of the three harness packages
pnpm typecheck:harness   # typecheck of the three harness packages
pnpm -r test             # everything (what CI runs)
```

## GitHub labels

Use these area labels on issues and PRs that touch the harness:

| label | scope |
|---|---|
| `area:harness-core` | `packages/harness-core`, `packages/oma-skill` |
| `area:runtime` | `packages/harness-runtime`, `packages/server/src/harness/runtime` |
| `area:conflicts` | `packages/conflict-scanner`, conflict routes / UI |
| `area:gateway` | harness gateway (planned, H8/H9) |
| `area:supervisor` | supervisor (planned, H11) |
