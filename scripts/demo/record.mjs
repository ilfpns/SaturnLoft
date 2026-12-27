#!/usr/bin/env node
// Headless recording of the scripted demo (run.mjs timeline) with playwright recordVideo.
//
//   node scripts/demo/record.mjs [--size 1440x900] [--out scratch] [--speed 1] [--port 4618] [--web-port 5674] [--no-sleep-shift]
//
// Output: <out>/demo-office-<width>.webm, plus .mp4 and a 1200x630 center crop (-social.mp4) when ffmpeg is on PATH.
// Also checks: no console errors, and no real data in the DOM (home path, user name, herdr agent names).
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir, tmpdir, userInfo } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MARKS, OFFICE_ID, runTimeline, startStack } from './run.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
// playwright is a devDependency of apps/web
const { chromium } = createRequire(join(ROOT, 'apps', 'web', 'package.json'))('playwright');

function parseArgs(argv) {
  const o = { size: '1440x900', out: join(ROOT, 'scratch'), speed: 1, port: 4618, webPort: 5674, sleepShift: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--size') o.size = argv[++i];
    else if (a === '--out') o.out = resolve(argv[++i]);
    else if (a === '--speed') o.speed = Number(argv[++i]);
    else if (a === '--port') o.port = Number(argv[++i]);
    else if (a === '--web-port') o.webPort = Number(argv[++i]);
    else if (a === '--no-sleep-shift') o.sleepShift = false;
    else throw new Error(`unknown option ${a}`);
  }
  const m = /^(\d+)x(\d+)$/.exec(o.size);
  if (!m) throw new Error('--size must look like 1440x900');
  o.width = Number(m[1]);
  o.height = Number(m[2]);
  if (!(o.speed > 0)) throw new Error('--speed must be > 0');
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

async function main() {
  const o = parseArgs(process.argv.slice(2));
  await mkdir(o.out, { recursive: true });
  const videoDir = await mkdtemp(join(tmpdir(), 'oma-demo-video-'));
  const stack = await startStack({ port: o.port, webPort: o.webPort });
  const errors = [];
  const scans = [];
  let browser;
  try {
    browser = await launch();
    const context = await browser.newContext({
      viewport: { width: o.width, height: o.height },
      deviceScaleFactor: 1,
      reducedMotion: 'no-preference',
      recordVideo: { dir: videoDir, size: { width: o.width, height: o.height } },
    });
    // demo clock: the "sleep" mark moves the page's Date.now 6 min ahead so resting stars fall asleep
    // (the app sleeps a resting agent after 5 min; the server's clock is untouched)
    await context.addInitScript(() => {
      const real = Date.now.bind(Date);
      window.__demoShift = 0;
      Date.now = () => real() + window.__demoShift;
    });
    const page = await context.newPage();
    const pageStart = Date.now();
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    page.on('pageerror', (e) => errors.push(String(e)));

    await page.goto(stack.url);
    await page.waitForFunction(() => window.__oma?.store.getState().connected && document.querySelector('.office canvas'), null, { timeout: 30_000 });
    await page.waitForTimeout(800);
    const leadIn = (Date.now() - pageStart) / 1000;
    console.log(`recording ${o.width}x${o.height} — timeline starts at ${leadIn.toFixed(1)}s of the raw video`);

    await runTimeline({
      port: stack.port,
      speed: o.speed,
      log: (m) => console.log(`  ${m}`),
      onMark: async (mark) => {
        if (mark === 'graphIn') await page.evaluate(() => (location.hash = '#/graph'));
        else if (mark === 'graphOut') {
          scans.push(await scanDom(page));
          await page.evaluate((id) => (location.hash = `#/office/${id}`), OFFICE_ID);
        } else if (mark === 'sleep' && o.sleepShift) await page.evaluate(() => (window.__demoShift = 6 * 60_000));
        else if (mark === 'end') scans.push(await scanDom(page));
      },
    });
    const video = page.video();
    await context.close();
    const raw = await video.path();

    const base = join(o.out, `demo-office-${o.width}`);
    const files = [];
    const duration = MARKS.end / o.speed;
    if (hasFfmpeg()) {
      // cut the page-load lead-in, keep ~1 s of empty station before the timeline
      const from = Math.max(0, leadIn - 1);
      const cut = ['-y', '-loglevel', 'error', '-ss', from.toFixed(2), '-i', raw, '-t', (duration + leadIn - from).toFixed(2)];
      execFileSync('ffmpeg', [...cut, '-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', '30', `${base}.webm`]);
      execFileSync('ffmpeg', [...cut, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-movflags', '+faststart', `${base}.mp4`]);
      files.push(`${base}.webm`, `${base}.mp4`);
      if (o.width >= 1200 && o.height >= 630) {
        execFileSync('ffmpeg', [...cut, '-vf', 'crop=1200:630', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-movflags', '+faststart', `${base}-social.mp4`]);
        files.push(`${base}-social.mp4`);
      }
    } else {
      await copyFile(raw, `${base}.webm`);
      files.push(`${base}.webm`);
      console.log(`no ffmpeg: raw webm kept (timeline starts at ${leadIn.toFixed(1)}s)`);
    }

    for (const f of files) console.log(`saved ${f} (${((await stat(f)).size / 1048576).toFixed(2)} MB)`);
    console.log(`console errors: ${errors.length}`);
    for (const e of errors) console.log(`  ${e}`);
    for (const [i, s] of scans.entries()) console.log(`dom scan ${i + 1}: agents=${s.agents} foreign=${s.foreign.length} hits=${s.hits.length ? s.hits.join(', ') : 'none'}`);
    const bad = errors.length > 0 || scans.some((s) => s.hits.length || s.foreign.length);
    process.exitCode = bad ? 1 : 0;
  } finally {
    await browser?.close();
    await stack.stop();
    await rm(videoDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
