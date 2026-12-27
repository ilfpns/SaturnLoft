# Scripted launch demo

A reproducible ~58 s story that plays inside the real app, for the landing hero and launch posts.
Everything shown is fake: office `acme-shop`, cwd `/Users/demo/projects/acme-shop`, agents `lead`, `checkout-api`, `cart-ui`, `e2e-tests`, `docs` (mixed `claude-code` / `codex`).

The API server runs with a temporary `HOME` and `OMA_CONFIG`, so it finds no real Claude Code / Codex transcripts and no config. herdr is removed from `PATH`, and `OLLAMA_HOST` points at a dead port. Your real `~/.claude`, `~/.codex` and `~/.oh-my-agents` are never read. The temp home is deleted on exit.
The only real numbers left are the AI process CPU/memory in the control panel (`ps`, no names). The office view doesn't show them.

## Timeline (speed 1)

| s | what happens |
|---|---|
| 0–8 | Empty station, the airlock opens in the first 3 s: `lead` comes online, then 4 workers walk in one by one |
| 8–25 | Work (thinking / tool / writing, monitors animate, costs add up). `cart-ui` asks for approval (raised hand + `?`). `e2e-tests` errors (`!`) and then recovers |
| 25–40 | 6 tasks are published and complete (ops board / task monitor count up; `--graph` shows the task graph instead) |
| 40–42 | Three workers are done and rest at the control-module console (ops board, aquarium). `docs` leaves through the airlock |
| 42–48 | `lead` waits for the merge gate (`?`) while `e2e-tests` fails once more (`!`). The recorder clicks `lead` at 44.5 s → control panel, closes it at 48 s |
| 48–58 | Gate approved, e2e green, everyone rests. At 53 s the recorder fast-forwards the page clock so the resting stars fall asleep (Zzz) |

The gate is a plain task plus `lead` in `waiting-user`. The external-harness API (`PUT /api/tasks`) has no real gates, and a real `.oma/` harness would need git worktrees and herdr, so it wouldn't be deterministic.
Details and task titles exist in English and Korean (`--lang en|ko`, default `en`).

## Run it (manual screen recording)

```sh
node scripts/demo/run.mjs                 # server :4618, web :5674, starts the timeline after 5 s
node scripts/demo/run.mjs --lang ko --speed 1.5 --loop --start-delay 8
```

Open the printed URL (`http://127.0.0.1:5674/#/office/o-7f06d9173d`) **before** the timeline starts, and keep it on the office view.
Set the app language with the EN/한국어 toggle to match `--lang`. Click `lead` at ~44 s and close the panel at ~48 s yourself.
Ctrl+C stops both servers.

Options: `--port`, `--web-port`, `--speed <x>` (>1 = faster), `--lang en|ko`, `--loop` (restarts the server between rounds so the station is empty again; agent ids get a `-r<N>` suffix so everyone walks in again), `--start-delay <s>`, `--attach` (drive a server that's already running, no loop), `--verbose` (server/vite logs).

Manual recording has no "sleep" at the end: the app waits 5 real minutes before a resting agent sleeps. Use the recorder for that.

## Record it (headless, preferred)

```sh
node scripts/demo/record.mjs                       # English → scratch/demo-office-en.{webm,mp4} + -social.mp4
node scripts/demo/record.mjs --lang ko             # Korean  → scratch/demo-office-ko.*
node scripts/demo/record.mjs --out /some/dir --speed 1.2 --no-sleep-shift
```

- Starts its own isolated stack, opens the office in headless Chrome (playwright `recordVideo`, `reducedMotion: no-preference`, DPR 1) with the UI language set (`localStorage oma.lang`), and drives the timeline.
- Viewport **1272×736** by default: at that size the station (1224×648 at 2×) fills the office area with exactly 24 px around the hull, and the control panel fits inside the crop. Other `--size`s work; the crop follows the station.
- Demo-only page tweaks (injected CSS, no app change): the control panel overlays the office instead of shrinking it, so the station doesn't jump when `lead` is clicked; a small pixel pointer shows the clicks (headless video has no cursor).
- It samples the station hull (`__omaScene.roomInfo()`) every 250 ms. The station grows/shrinks with resting agents, so the crop is the union.
- With `ffmpeg` on `PATH` it trims the page-load lead-in (keeps ~1 s of empty station) and writes:
  - `demo-office-<lang>.webm` (VP9) and `.mp4` (H.264, yuv420p, faststart): cropped to the **station hull + 24 px** (1272×696 at the default size)
  - `demo-office-<lang>-social.mp4`: **1200×630**, centered on the station, a **~26 s cut** of the `SOCIAL_CUT` ranges in `run.mjs` (arrivals with the door → approval/error → rest + `?`/`!` + lead click → Zzz). At 2× the hull is slightly larger than 1200×630, so the hull frame is just outside the social crop.

  Without ffmpeg you get the raw full-frame webm (the timeline starts ~2 s in).
- `--graph` restores the task-graph detour (25.5–39.5 s). It doesn't fit the hull crop, so it's off by default.
- Checks as it goes: console errors, and a DOM scan for your home path, user name, this checkout's path, and herdr role names (`oma-dev` …), plus any non-`demo:` agent. The exit code is non-zero if anything is found.

The only real number left is the AI process CPU/memory row in the control panel (`ps`, no names). At the default size it's below the visible part of the panel.
Playwright video is about 25 fps at a modest bitrate. For a crisper hero, use a native screen recording of `run.mjs` (e.g. macOS ⌘⇧5). The trade-off is that you lose the sleep shift and the crop.

## Landing loops (pixel-exact, seamless)

```sh
node scripts/demo/loop.mjs --out scratch/loops              # ~2 min; --only station-hero,feat-office to redo some
```

- Same isolated stack as above, but a fixed scene instead of the timeline: 7 agents (`lead` thinking, `checkout-api` tool, `cart-ui` writing, `db-migration` waiting `?`, `test-runner` error `!`, `reviewer` / `changelog` resting at the console). No arrivals or departures, so a loop can start and end in the same state.
- The page clock is frozen (playwright `page.clock`) and stepped 40 ms at a time with one screenshot per step, so frames are exact renders at 3 px (DPR 1.5) or 4 px (DPR 2) per art pixel — never resampled. The loop length is the frame in the clip's range (hero 8–12 s, features 4–6 s) that matches frame 0 best; hard cut, no crossfade. Fish, sparkles and the ops-board sparkline may differ by a pixel at the seam.
- Writes `<name>.webm` (VP9 CRF 22), `.mp4` (H.264 CRF 16, faststart) and `.png` (frame 0, the poster) for `station-hero` (2806×1110), `station-hero-mobile` (1700×1110), `feat-office` (1100×620) and `feat-harness` (650×340). Crops are set in art pixels relative to the station hull (`CLIPS` in the script).
- The DOM leak scan from `record.mjs` runs before each capture; a hit (or any console error) aborts.
