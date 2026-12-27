# Scripted launch demo

A reproducible ~56 s story that plays inside the real app, for the landing hero and launch posts.
Everything shown is fake: office `acme-shop`, cwd `/Users/demo/projects/acme-shop`, agents `lead`, `checkout-api`, `cart-ui`, `e2e-tests`, `docs` (mixed `claude-code` / `codex`).

The API server runs with a temporary `HOME` and `OMA_CONFIG`, so it finds no real Claude Code / Codex transcripts and no config. herdr is removed from `PATH`, and `OLLAMA_HOST` points at a dead port. Your real `~/.claude`, `~/.codex` and `~/.oh-my-agents` are never read. The temp home is deleted on exit.
The only real number left on screen is the AI process count in the control panel (`ps`, no names). The office view doesn't show it.

## Timeline (speed 1)

| s | what happens |
|---|---|
| 0–8 | Empty station. `lead` comes online, then 4 workers walk in through the airlock one by one |
| 8–25 | Work (thinking / tool / writing, monitors animate, costs add up). `cart-ui` asks for approval (raised hand + `?`). `e2e-tests` errors (`!`) and then recovers |
| 25–40 | 6 tasks appear in the task graph and complete. The last one, `게이트: main 머지 승인`, waits as "승인 대기" while `lead` is `waiting-user` |
| 40–56 | Work done → workers dock at the viewport. `docs` leaves through the airlock. At 50 s the recorder fast-forwards the page clock so the resting stars fall asleep (Zzz) |

The gate is a plain task plus `lead` in `waiting-user`. The external-harness API (`PUT /api/tasks`) has no real gates, and a real `.oma/` harness would need git worktrees and herdr, so it wouldn't be deterministic.

## Run it (manual screen recording)

```sh
node scripts/demo/run.mjs                 # server :4618, web :5674, starts the timeline after 5 s
node scripts/demo/run.mjs --speed 1.5 --loop --start-delay 8
```

Open the printed URL (`http://127.0.0.1:5674/#/office/o-7f06d9173d`) **before** the timeline starts, and keep it on the office view.
For the 25–40 s part, switch to **작업 그래프** (or open `#/graph`), then go back to the office at ~40 s.
Ctrl+C stops both servers.

Options: `--port`, `--web-port`, `--speed <x>` (>1 = faster), `--loop` (restarts the server between rounds so the station is empty again; agent ids get a `-r<N>` suffix so everyone walks in again), `--start-delay <s>`, `--attach` (drive a server that's already running, no loop), `--verbose` (server/vite logs).

Manual recording has no "sleep" at the end: the app waits 5 real minutes before a resting agent sleeps. Use the recorder for that.

## Record it (headless, preferred)

```sh
node scripts/demo/record.mjs                       # 1440x900 → scratch/demo-office-1440.{webm,mp4} + -social.mp4
node scripts/demo/record.mjs --size 1280x720
node scripts/demo/record.mjs --out /some/dir --speed 1.2 --no-sleep-shift
```

- Starts its own isolated stack, opens the office in headless Chrome (playwright `recordVideo`, `reducedMotion: no-preference`, DPR 1), and drives the timeline. It switches to the task graph at 25.5 s and back at 39.5 s, and shifts the page clock +6 min at 50 s (sleep).
- With `ffmpeg` on `PATH` it trims the page-load lead-in (keeps ~1 s of empty station) and writes:
  - `demo-office-<w>.webm` (VP9)
  - `demo-office-<w>.mp4` (H.264, yuv420p, faststart)
  - `demo-office-<w>-social.mp4`: a centered **1200×630** crop for OG/social posts. It drops the header and frames the station.

  Without ffmpeg you get the raw webm (the timeline starts ~2 s in).
- Checks as it goes: console errors, and a DOM scan for your home path, user name, this checkout's path, and herdr role names (`oma-dev` …), plus any non-`demo:` agent. The exit code is non-zero if anything is found.

Sizes: **1440×900** for the landing hero, **1280×720** for posts/video, and the `-social` 1200×630 crop for link previews.
Playwright video is about 25 fps at a modest bitrate. For a crisper hero, use a native screen recording of `run.mjs` (e.g. macOS ⌘⇧5, window at 1440×900). The trade-off is that you lose the sleep shift.
