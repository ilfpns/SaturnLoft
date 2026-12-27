#!/usr/bin/env node
// Pixel-exact seamless loops of the demo office for the landing page (hero + two feature rows).
//
//   node scripts/demo/loop.mjs [--out scratch/loops] [--port 4618] [--web-port 5674] [--seconds 13] [--fps 25] [--only station-hero,feat-office] [--keep-frames]
//
// Unlike record.mjs (real-time playwright video at DPR 1), this freezes the page clock (playwright page.clock) and
// steps it 1/fps at a time with a screenshot per step, so every frame is a whole-pixel render (3 or 4 px per art
// pixel) with no dropped frames. The office animations are functions of the clock, so the loop end is the frame in
// the clip's [min, max] range closest to frame 0 (a hard cut, no crossfade), and the poster PNG is frame 0 itself.
// A steady scene: all agents present, no arrivals/departures, so start and end states match.
// Same isolated stack as run.mjs (temp HOME, no herdr, demo: agents only); the DOM leak scan from record.mjs runs
// before capture and a hit aborts. Needs ffmpeg (libvpx-vp9 + libx264) on PATH.
//
// Output per clip (CLIPS below): <name>.webm (VP9), <name>.mp4 (H.264, yuv420p, faststart), <name>.png (poster = frame 0).
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir, tmpdir, userInfo } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OFFICE, startStack } from './run.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const req = createRequire(join(ROOT, 'apps', 'web', 'package.json'));
const { chromium } = req('playwright');

/** the landing hero cast (7 agents, 1 waiting, 1 error, 2 resting at the console), in desk order */
const CWD = `/Users/demo/projects/${OFFICE}`;
const AGENTS = [
  ['lead', 'lead', 'claude-code', 'thinking', 'Splitting work across the team'],
  ['rev', 'reviewer', 'claude-code', 'idle', ''],
  ['log', 'changelog', 'codex', 'idle', ''],
  ['api', 'checkout-api', 'claude-code', 'tool', 'Edit src/checkout/payment.ts'],
  ['ui', 'cart-ui', 'codex', 'writing', 'Writing CartSummary component'],
  ['db', 'db-migration', 'claude-code', 'waiting-user', 'Apply migration 0042_orders? (y/n)'],
  ['test', 'test-runner', 'claude-code', 'error', 'Tests failed: 3 of 128 (checkout.spec.ts)'],
];

/**
 * Clips. w/h = output size in px (same as the stills in site/src/assets). dpr = capture device scale: the office draws
 * at 2 CSS px per art pixel, so dpr 1.5 → 3 px per art pixel, dpr 2 → 4 (always whole pixels, nothing is resampled).
 * at = top-left in art pixels relative to the station hull ('center' = centred on the hull).
 * loop = [min, max] seconds for the loop length.
 */
const CLIPS = [
  { name: 'station-hero', w: 2806, h: 1110, dpr: 1.5, at: 'center', loop: [8, 12] },
  { name: 'station-hero-mobile', w: 1700, h: 1110, dpr: 1.5, at: [-8, -23], loop: [8, 12] },
  { name: 'feat-office', w: 1100, h: 620, dpr: 1.5, at: [66, 109], loop: [4, 6] },
  { name: 'feat-harness', w: 650, h: 340, dpr: 2, at: [72, 145], loop: [4, 6] },
];
/** viewport (CSS px) per capture dpr: wide enough for the clip, narrow enough that the office stays at scale 2 */
const VIEWPORT = { 1.5: { width: 1960, height: 900 }, 2: { width: 1600, height: 900 } };

function parseArgs(argv) {
  const o = { out: join(ROOT, 'scratch', 'loops'), port: 4618, webPort: 5674, seconds: 13, fps: 25, keep: false, only: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out') o.out = resolve(argv[++i]);
    else if (a === '--port') o.port = Number(argv[++i]);
    else if (a === '--web-port') o.webPort = Number(argv[++i]);
    else if (a === '--seconds') o.seconds = Number(argv[++i]);
    else if (a === '--fps') o.fps = Number(argv[++i]);
    else if (a === '--only') o.only = argv[++i].split(',');
    else if (a === '--keep-frames') o.keep = true;
    else throw new Error(`unknown option ${a}`);
  }
  if (!(o.seconds > 0 && o.fps > 0)) throw new Error('--seconds and --fps must be > 0');
  return o;
}

/** the same leak strings record.mjs refuses (home, user name, checkout path, its parent folder, herdr role names) */
function forbidden() {
  const user = userInfo().username;
  const list = [homedir(), `/Users/${user}`, ROOT];
  const parent = basename(dirname(ROOT)).endsWith('.wt') ? basename(dirname(dirname(ROOT))) : basename(dirname(ROOT));
  if (parent.length >= 4 && parent !== basename(homedir())) list.push(parent);
  if (user.length >= 4) list.push(user);
  return list;
}
const HERDR_NAMES = /\boma-(master|dev|git|qa|harness|design|biz|manager)\b/;

async function leakScan(page) {
  const r = await page.evaluate(() => {
    const doc = document.documentElement.cloneNode(true);
    for (const el of doc.querySelectorAll('[data-vite-dev-id]')) el.removeAttribute('data-vite-dev-id');
    return { html: doc.outerHTML, agents: Object.keys(window.__oma?.store.getState().agents ?? {}) };
  });
  const hits = forbidden().filter((f) => r.html.includes(f));
  if (HERDR_NAMES.test(r.html)) hits.push('herdr agent name');
  const foreign = r.agents.filter((id) => !id.startsWith('demo:'));
  return { hits, foreign, agents: r.agents.length };
}

async function post(port, body) {
  const res = await fetch(`http://127.0.0.1:${port}/api/events`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`POST /api/events → ${res.status} ${await res.text()}`);
}

const ev = ([id, name, source, kind, detail]) => ({
  agentId: `demo:${id}`, name, source, kind, ...(detail ? { detail } : {}),
  meta: { office: OFFICE, cwd: CWD, ...(id === 'lead' ? {} : { parent: 'demo:lead' }) },
  ...(kind === 'thinking' || kind === 'tool' || kind === 'writing' ? { model: source === 'codex' ? 'gpt-5-codex' : 'claude-sonnet-5-5', usage: { input: 2400, output: 800, cacheRead: 18_000 } } : {}),
});

/** station hull in page CSS px and the office scale (CSS px per art pixel) */
async function hullRect(page) {
  return page.evaluate(() => {
    const r = window.__omaScene?.roomInfo();
    const host = document.querySelector('.office');
    if (!r || !host) return null;
    const h = host.getBoundingClientRect();
    return { x: h.left + r.offsetX, y: h.top + r.offsetY, w: r.width * r.scale, h: r.height * r.scale, scale: r.scale };
  });
}

/** crop rect in screenshot (device) px */
function cropFor(c, hull) {
  const px = hull.scale * c.dpr; // device px per art pixel
  let x, y;
  if (c.at === 'center') {
    x = (hull.x + hull.w / 2) * c.dpr - c.w / 2;
    y = (hull.y + hull.h / 2) * c.dpr - c.h / 2;
  } else {
    x = hull.x * c.dpr + c.at[0] * px;
    y = hull.y * c.dpr + c.at[1] * px;
  }
  return { x: Math.round(x), y: Math.round(y), w: c.w, h: c.h };
}

/** mean absolute difference of two raw rgb24 buffers */
function diff(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
  return s / a.length;
}

const frameName = (i) => `f${String(i).padStart(4, '0')}.png`;

/** one capture: open the office at this dpr, settle, freeze the clock, screenshot every 1/fps s */
async function capture(browser, o, dpr, dir) {
  const errors = [];
  const ctx = await browser.newContext({ viewport: VIEWPORT[dpr], deviceScaleFactor: dpr, reducedMotion: 'no-preference' });
  try {
    await ctx.addInitScript(() => localStorage.setItem('oma.lang', 'en'));
    const page = await ctx.newPage();
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    page.on('pageerror', (e) => errors.push(String(e)));
    // the server turns busy agents idle after 90 s without events: refresh them so a capture (~60 s) stays inside that
    await post(o.port, AGENTS.map(ev));
    await page.clock.install({ time: Date.now() });
    await page.goto(o.url);
    await page.waitForFunction(() => window.__oma?.store.getState().connected && window.__omaScene?.roomInfo(), null, { timeout: 30_000 });
    // settle in real time: resting stars reach the console, bubbles are up; then the clock only moves when we step it
    await page.waitForTimeout(6000);
    await page.clock.pauseAt(Date.now() + 1000);
    await page.clock.runFor(200);
    const scan = await leakScan(page);
    console.log(`dpr ${dpr}: dom scan agents=${scan.agents} foreign=${scan.foreign.length} hits=${scan.hits.length ? scan.hits.join(', ') : 'none'}`);
    if (scan.hits.length || scan.foreign.length || scan.agents !== AGENTS.length) throw new Error('leak check failed');
    const hull = await hullRect(page);
    if (!hull || hull.scale !== 2) throw new Error(`office not at scale 2: ${JSON.stringify(hull)}`);
    console.log(`dpr ${dpr}: hull ${hull.w}x${hull.h} at ${hull.x},${hull.y} (css px)`);
    const total = Math.round(o.seconds * o.fps);
    for (let i = 0; i < total; i++) {
      if (i) await page.clock.runFor(1000 / o.fps);
      await page.screenshot({ path: join(dir, frameName(i)) });
    }
    if (errors.length) throw new Error(`console errors:\n${errors.join('\n')}`);
    return { hull, total };
  } finally {
    await ctx.close();
  }
}

async function encode(c, o, dir, hull, total) {
  const r = cropFor(c, hull);
  const crop = `crop=${r.w}:${r.h}:${r.x}:${r.y}`;
  // loop end: the frame in [min, max] s closest to frame 0 (compared at 1/4 size); frames 0..n-1 play, frame n ≈ frame 0
  const probe = (i) => execFileSync('ffmpeg', ['-loglevel', 'error', '-i', join(dir, frameName(i)), '-vf', `${crop},scale=iw/4:-1:flags=area`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 64 << 20 });
  const f0 = probe(0);
  const lo = Math.round(c.loop[0] * o.fps);
  const hi = Math.min(total - 1, Math.round(c.loop[1] * o.fps));
  let best = { n: hi, d: Infinity };
  for (let i = lo; i <= hi; i++) {
    const d = diff(f0, probe(i));
    if (d < best.d) best = { n: i, d };
  }
  const base = join(o.out, c.name);
  const input = ['-y', '-loglevel', 'error', '-framerate', String(o.fps), '-i', join(dir, 'f%04d.png'), '-frames:v', String(best.n)];
  execFileSync('ffmpeg', [...input, '-vf', crop, '-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', '22', '-row-mt', '1', '-pix_fmt', 'yuv420p', '-an', `${base}.webm`]);
  execFileSync('ffmpeg', [...input, '-vf', crop, '-c:v', 'libx264', '-preset', 'slow', '-tune', 'animation', '-crf', '16', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-an', `${base}.mp4`]);
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', join(dir, frameName(0)), '-vf', crop, `${base}.png`]);
  const size = async (ext) => `${((await stat(`${base}.${ext}`)).size / 1048576).toFixed(2)} MB`;
  console.log(`${c.name}: ${r.w}x${r.h}+${r.x}+${r.y}, loop ${(best.n / o.fps).toFixed(2)} s (${best.n} frames, seam diff ${best.d.toFixed(2)}) — webm ${await size('webm')}, mp4 ${await size('mp4')}, poster ${await size('png')}`);
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  const clips = CLIPS.filter((c) => !o.only || o.only.includes(c.name));
  await mkdir(o.out, { recursive: true });
  const stack = await startStack({ port: o.port, webPort: o.webPort });
  o.url = stack.url;
  let browser;
  const dirs = [];
  try {
    await post(o.port, AGENTS.map(([id, name, source]) => ev([id, name, source, 'online', 'Session started'])));
    browser = await chromium.launch({ channel: 'chrome', headless: true }).catch(() => chromium.launch({ headless: true }));
    for (const dpr of [...new Set(clips.map((c) => c.dpr))]) {
      const dir = await mkdtemp(join(tmpdir(), `oma-loop-${dpr}-`));
      dirs.push(dir);
      const { hull, total } = await capture(browser, o, dpr, dir);
      for (const c of clips.filter((x) => x.dpr === dpr)) await encode(c, o, dir, hull, total);
    }
  } finally {
    await browser?.close();
    await stack.stop();
    if (o.keep) console.log(`frames kept in ${dirs.join(', ')}`);
    else for (const d of dirs) await rm(d, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
