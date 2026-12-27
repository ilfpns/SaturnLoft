#!/usr/bin/env node
// Headless recording of the scripted demo (run.mjs timeline) with playwright recordVideo.
//
//   node scripts/demo/record.mjs [--lang en|ko] [--size 1272x736] [--out scratch] [--speed 1] [--port 4618] [--web-port 5674] [--graph] [--no-sleep-shift]
//
// Output (ffmpeg on PATH): <out>/demo-office-<lang>.{webm,mp4} cropped to the station hull + 24 px, and
// <out>/demo-office-<lang>-social.mp4 — a 1200x630 station-centered crop of the 20–30 s cut (SOCIAL_CUT).
// Without ffmpeg: the raw full-frame webm. Also checks: no console errors, and no real data in the DOM
// (home path, user name, herdr agent names).
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir, tmpdir, userInfo } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LANGS, MARKS, OFFICE_ID, SOCIAL_CUT, runTimeline, startStack } from './run.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
// playwright is a devDependency of apps/web
const { chromium } = createRequire(join(ROOT, 'apps', 'web', 'package.json'))('playwright');

function parseArgs(argv) {
  const o = { size: '1272x736', out: join(ROOT, 'scratch'), speed: 1, port: 4618, webPort: 5674, sleepShift: true, lang: 'en', graph: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--size') o.size = argv[++i];
    else if (a === '--out') o.out = resolve(argv[++i]);
    else if (a === '--speed') o.speed = Number(argv[++i]);
    else if (a === '--port') o.port = Number(argv[++i]);
    else if (a === '--web-port') o.webPort = Number(argv[++i]);
    else if (a === '--no-sleep-shift') o.sleepShift = false;
    else if (a === '--graph') o.graph = true;
    else if (a === '--lang') o.lang = argv[++i];
    else throw new Error(`unknown option ${a}`);
  }
  const m = /^(\d+)x(\d+)$/.exec(o.size);
  if (!m) throw new Error('--size must look like 1440x900');
  o.width = Number(m[1]);
  o.height = Number(m[2]);
  if (!(o.speed > 0)) throw new Error('--speed must be > 0');
  if (!LANGS.includes(o.lang)) throw new Error('--lang must be en or ko');
  return o;
}

const hasFfmpeg = () => spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;

async function launch() {
  const args = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
  try {
    return await chromium.launch({ channel: 'chrome', headless: true, args });
  } catch {
    return await chromium.launch({ headless: true, args });
  }
}

/** Strings that must never show up: real home/user, this checkout's folder and its parent's name, herdr role names of this project */
function forbidden() {
  const user = userInfo().username;
  const list = [homedir(), `/Users/${user}`, ROOT];
  // the folder that holds the checkout (often a private workspace name); a worktree's `<repo>.wt` parent → one more level up
  const parent = basename(dirname(ROOT)).endsWith('.wt') ? basename(dirname(dirname(ROOT))) : basename(dirname(ROOT));
  if (parent.length >= 4 && parent !== basename(homedir())) list.push(parent);
  if (user.length >= 4) list.push(user);
  return list;
}
const HERDR_NAMES = /\boma-(master|dev|git|qa|harness|design|biz|manager)\b/;

async function scanDom(page) {
  const text = await page.evaluate(() => {
    const s = window.__oma?.store.getState();
    // vite dev tags <style> with the source file path (data-vite-dev-id) — never rendered, so not scanned
    const doc = document.documentElement.cloneNode(true);
    for (const el of doc.querySelectorAll('[data-vite-dev-id]')) el.removeAttribute('data-vite-dev-id');
    return {
      html: doc.outerHTML,
      agents: s ? Object.keys(s.agents) : [],
      title: document.title,
    };
  });
  const hits = forbidden().filter((f) => text.html.includes(f));
  if (HERDR_NAMES.test(text.html)) hits.push('herdr agent name');
  const foreign = text.agents.filter((id) => !id.startsWith('demo:'));
  return { hits, foreign, agents: text.agents.length };
}

/** margin around the station hull in the cropped video (CSS px = video px at DPR 1) */
const HULL_MARGIN = 24;
const SOCIAL = { w: 1200, h: 630 };

/** Station hull in page px (roomInfo is in the office host's px; the host sits under the header) */
async function hullRect(page) {
  return page.evaluate(() => {
    const scene = window.__omaScene;
    const host = document.querySelector('.office');
    const r = scene?.roomInfo();
    if (!r || !host || location.hash.startsWith('#/graph')) return null;
    const h = host.getBoundingClientRect();
    return { x: h.left + r.offsetX, y: h.top + r.offsetY, w: r.width * r.scale, h: r.height * r.scale };
  });
}

/** union of hull rects + margin, clamped to the frame, even size (yuv420p) */
function cropBox(rects, fw, fh) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const r of rects) {
    x0 = Math.min(x0, r.x);
    y0 = Math.min(y0, r.y);
    x1 = Math.max(x1, r.x + r.w);
    y1 = Math.max(y1, r.y + r.h);
  }
  if (!Number.isFinite(x0)) return { x: 0, y: 0, w: fw - (fw % 2), h: fh - (fh % 2), cx: fw / 2, cy: fh / 2 };
  const x = Math.max(0, Math.floor(x0 - HULL_MARGIN));
  const y = Math.max(0, Math.floor(y0 - HULL_MARGIN));
  let w = Math.min(fw, Math.ceil(x1 + HULL_MARGIN)) - x;
  let h = Math.min(fh, Math.ceil(y1 + HULL_MARGIN)) - y;
  w -= w % 2;
  h -= h % 2;
  return { x, y, w, h, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 };
}

/** fixed-size crop centered on (cx, cy), kept inside the frame */
function centeredCrop(cx, cy, w, h, fw, fh) {
  const x = Math.round(Math.min(Math.max(0, cx - w / 2), fw - w));
  const y = Math.round(Math.min(Math.max(0, cy - h / 2), fh - h));
  return { x, y, w, h };
}

/**
 * Demo-only page tweaks: the control panel overlays the office instead of shrinking it (so the station stays put
 * inside the hull crop), and a small pointer that shows where the recorder clicks (headless video has no cursor).
 */
const PAGE_CSS = `
  .office, .office-a11y { right: 0 !important; }
  #demo-cursor { position: fixed; z-index: 99999; left: 0; top: 0; width: 22px; height: 26px; pointer-events: none;
    transition: transform 650ms cubic-bezier(.3,.7,.2,1), opacity 250ms; opacity: 0; image-rendering: pixelated; }
  #demo-cursor.on { opacity: 1; }
  #demo-cursor i { position: absolute; left: -9px; top: -9px; width: 18px; height: 18px; border: 2px solid #ffd75e;
    border-radius: 50%; opacity: 0; }
  #demo-cursor.click i { animation: demo-ring 450ms ease-out; }
  @keyframes demo-ring { from { transform: scale(.4); opacity: 1; } to { transform: scale(1.8); opacity: 0; } }
`;
const CURSOR_SVG = `<svg width="22" height="26" viewBox="0 0 11 13" shape-rendering="crispEdges"><path fill="#111" d="M0 0h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1H7v1h1v2H6v-1H5v-2H4v1H3v1H2v1H0z"/><path fill="#fff" d="M1 2h1v1h1v1h1v1h1v1h1v1h1v1h1v1H6v2H5V9H4v1H3v1H2v-1H1z"/></svg><i></i>`;

async function moveCursor(page, x, y, ms = 700) {
  await page.evaluate(({ x, y, svg }) => {
    let c = document.getElementById('demo-cursor');
    if (!c) {
      c = document.createElement('div');
      c.id = 'demo-cursor';
      c.innerHTML = svg;
      document.body.appendChild(c);
      // first appearance: start a bit below-right of the target, then glide in
      c.style.transition = 'none';
      c.style.transform = `translate(${x + 160}px, ${y + 120}px)`;
      void c.offsetWidth;
      c.style.transition = '';
    }
    c.classList.add('on');
    c.style.transform = `translate(${x}px, ${y}px)`;
  }, { x, y, svg: CURSOR_SVG });
  await page.waitForTimeout(ms);
}

async function clickAt(page, x, y) {
  await page.evaluate(() => {
    const c = document.getElementById('demo-cursor');
    c?.classList.remove('click');
    void c?.offsetWidth;
    c?.classList.add('click');
  });
  await page.mouse.click(x, y);
}

const center = (b) => ({ x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) });

/** the lead's desk target on the canvas (keyboard/a11y button over the desk; same as a mouse click there) */
async function openLead(page) {
  const box = await page.locator('.office-target[aria-label*="lead"]').first().boundingBox();
  if (!box) throw new Error('lead target not found');
  const p = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height * 0.45) };
  await moveCursor(page, p.x, p.y);
  await clickAt(page, p.x, p.y);
}

async function closePanel(page) {
  const btn = page.locator('.side.resizable button.close').first();
  const box = await btn.boundingBox();
  if (!box) {
    await page.keyboard.press('Escape');
    return;
  }
  const p = center(box);
  await moveCursor(page, p.x, p.y, 600);
  await clickAt(page, p.x, p.y);
  await page.waitForTimeout(400);
  await page.evaluate(() => document.getElementById('demo-cursor')?.classList.remove('on'));
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  await mkdir(o.out, { recursive: true });
  const videoDir = await mkdtemp(join(tmpdir(), 'oma-demo-video-'));
  const stack = await startStack({ port: o.port, webPort: o.webPort });
  const errors = [];
  const scans = [];
  const hulls = [];
  let browser;
  let sampler;
  try {
    browser = await launch();
    const context = await browser.newContext({
      viewport: { width: o.width, height: o.height },
      deviceScaleFactor: 1,
      reducedMotion: 'no-preference',
      recordVideo: { dir: videoDir, size: { width: o.width, height: o.height } },
    });
    // UI language, and the demo clock: the "sleep" mark moves the page's Date.now 6 min ahead so resting stars
    // fall asleep (the app sleeps a resting agent after 5 min; the server's clock is untouched)
    await context.addInitScript((lang) => {
      localStorage.setItem('oma.lang', lang);
      const real = Date.now.bind(Date);
      window.__demoShift = 0;
      Date.now = () => real() + window.__demoShift;
    }, o.lang);
    const page = await context.newPage();
    const pageStart = Date.now();
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    page.on('pageerror', (e) => errors.push(String(e)));

    await page.goto(stack.url);
    await page.waitForFunction(() => window.__oma?.store.getState().connected && window.__omaScene?.roomInfo(), null, { timeout: 30_000 });
    await page.addStyleTag({ content: PAGE_CSS });
    await page.waitForTimeout(800);
    const leadIn = (Date.now() - pageStart) / 1000;
    console.log(`recording ${o.width}x${o.height} (${o.lang}) — timeline starts at ${leadIn.toFixed(1)}s of the raw video`);

    // the station grows/shrinks with resting agents: sample its hull through the run, crop to the union
    const sample = async () => {
      const r = await hullRect(page).catch(() => null);
      if (r) hulls.push(r);
    };
    await sample();
    sampler = setInterval(sample, 250);

    await runTimeline({
      port: stack.port,
      speed: o.speed,
      lang: o.lang,
      log: (m) => console.log(`  ${m}`),
      onMark: async (mark) => {
        if (mark === 'graphIn' && o.graph) await page.evaluate(() => (location.hash = '#/graph'));
        else if (mark === 'graphOut') {
          scans.push(await scanDom(page));
          if (o.graph) await page.evaluate((id) => (location.hash = `#/office/${id}`), OFFICE_ID);
        } else if (mark === 'leadOpen') await openLead(page);
        else if (mark === 'leadClose') {
          scans.push(await scanDom(page));
          await closePanel(page);
        } else if (mark === 'sleep' && o.sleepShift) await page.evaluate(() => (window.__demoShift = 6 * 60_000));
        else if (mark === 'end') scans.push(await scanDom(page));
      },
    });
    clearInterval(sampler);
    const video = page.video();
    await context.close();
    const raw = await video.path();

    const base = join(o.out, `demo-office-${o.lang}`);
    const files = [];
    const duration = MARKS.end / o.speed;
    const hull = cropBox(hulls, o.width, o.height);
    console.log(`hull crop ${hull.w}x${hull.h}+${hull.x}+${hull.y} (${hulls.length} samples)`);
    if (hasFfmpeg()) {
      // cut the page-load lead-in, keep ~1 s of empty station before the timeline
      const from = Math.max(0, leadIn - 1);
      const cut = ['-y', '-loglevel', 'error', '-ss', from.toFixed(2), '-i', raw, '-t', (duration + leadIn - from).toFixed(2)];
      const crop = `crop=${hull.w}:${hull.h}:${hull.x}:${hull.y}`;
      execFileSync('ffmpeg', [...cut, '-vf', crop, '-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', '30', `${base}.webm`]);
      execFileSync('ffmpeg', [...cut, '-vf', crop, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-movflags', '+faststart', `${base}.mp4`]);
      files.push(`${base}.webm`, `${base}.mp4`);
      if (o.width >= SOCIAL.w && o.height >= SOCIAL.h) {
        // social: SOCIAL_CUT ranges (timeline s → raw video s) joined with hard cuts, station-centered 1200x630
        const sc = centeredCrop(hull.cx, hull.cy, SOCIAL.w, SOCIAL.h, o.width, o.height);
        const parts = SOCIAL_CUT.map(([a, b], i) => {
          const s0 = Math.max(0, leadIn + a / o.speed);
          const s1 = Math.min(leadIn + duration, leadIn + b / o.speed);
          return `[0:v]trim=start=${s0.toFixed(2)}:end=${s1.toFixed(2)},setpts=PTS-STARTPTS,crop=${sc.w}:${sc.h}:${sc.x}:${sc.y}[v${i}]`;
        });
        const graph = `${parts.join(';')};${SOCIAL_CUT.map((_, i) => `[v${i}]`).join('')}concat=n=${SOCIAL_CUT.length}:v=1:a=0[out]`;
        execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', raw, '-filter_complex', graph, '-map', '[out]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-movflags', '+faststart', `${base}-social.mp4`]);
        files.push(`${base}-social.mp4`);
      }
    } else {
      await copyFile(raw, `${base}.webm`);
      files.push(`${base}.webm`);
      console.log(`no ffmpeg: raw full-frame webm kept (timeline starts at ${leadIn.toFixed(1)}s)`);
    }

    for (const f of files) console.log(`saved ${f} (${((await stat(f)).size / 1048576).toFixed(2)} MB)`);
    console.log(`console errors: ${errors.length}`);
    for (const e of errors) console.log(`  ${e}`);
    for (const [i, s] of scans.entries()) console.log(`dom scan ${i + 1}: agents=${s.agents} foreign=${s.foreign.length} hits=${s.hits.length ? s.hits.join(', ') : 'none'}`);
    const bad = errors.length > 0 || scans.some((s) => s.hits.length || s.foreign.length);
    process.exitCode = bad ? 1 : 0;
  } finally {
    clearInterval(sampler);
    await browser?.close();
    await stack.stop();
    await rm(videoDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
