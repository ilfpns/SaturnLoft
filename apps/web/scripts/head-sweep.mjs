// qa-19 B1 e2e: the universe head never overlaps. Sweeps 360–1600 px (step 20) at Space / Project / Agent / Dashboard
// in EN and KO and checks with elementFromPoint that every head control (Universe · Activity tabs, crumb, chips, Find,
// Hand off, ···) is the thing under its own centre, and that no two controls overlap. Exit 1 on any miss.
// Seeds a throwaway project (non-git temp dir) through POST /api/events — run against a dev server, never real data.
// Usage: node scripts/head-sweep.mjs [webUrl=http://127.0.0.1:5173] [serverUrl=http://127.0.0.1:4317]
import { chromium } from 'playwright';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const web = process.argv[2] ?? 'http://127.0.0.1:5173';
const server = process.argv[3] ?? 'http://127.0.0.1:4317';
const cwd = mkdtempSync(join(tmpdir(), 'oma-head-sweep-'));
const post = (b) => fetch(`${server}/api/events`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
await post({ agentId: 'hs-lead', name: 'head-sweep-lead', kind: 'thinking', detail: 'planning', meta: { cwd } });
const KINDS = ['tool', 'waiting-user', 'error', 'idle', 'writing'];
for (let i = 0; i < 5; i++)
  await post({ agentId: `hs-${i}`, name: `head-sweep-agent-${i}`, kind: KINDS[i], detail: `Working on src/module_${i}/a_long_file_name.ts`, meta: { cwd, parent: 'hs-lead', role: 'dev' } });

async function launch() {
  try {
    return await chromium.launch({ channel: 'chrome', headless: true });
  } catch {
    return await chromium.launch({ headless: true });
  }
}

const browser = await launch();
let bad = 0;
let samples = 0;
for (const lang of ['en', 'ko']) {
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 } });
  await ctx.addInitScript((l) => localStorage.setItem('oma.lang', l), lang);
  const page = await ctx.newPage();
  await page.goto(web);
  await page.waitForFunction(() => window.__oma && Object.values(window.__oma.store.getState().agents).some((a) => a.id === 'hs-lead'));
  const officeId = await page.evaluate(() => window.__oma.store.getState().agents['hs-lead'].office.id);
  const views = {
    space: (s) => s.setView('lobby'),
    project: (s, id) => (s.enterOffice(id), s.select(null)),
    agent: (s, id) => (s.enterOffice(id), s.select('hs-0')),
    dashboard: (s) => s.setView('dashboard'),
  };
  for (const [name, fn] of Object.entries(views)) {
    await page.evaluate(([src, id]) => new Function('s', 'id', `(${src})(s, id)`)(window.__oma.store.getState(), id), [fn.toString(), officeId]);
    await page.waitForTimeout(1800);
    for (let w = 360; w <= 1600; w += 20) {
      await page.setViewportSize({ width: w, height: 860 });
      await page.waitForTimeout(140);
      const r = await page.evaluate(() => {
        const vis = (e) => {
          const b = e.getBoundingClientRect();
          const cs = getComputedStyle(e);
          return b.width > 1 && b.height > 1 && cs.visibility !== 'hidden' && cs.display !== 'none' && !e.closest('.sr-only');
        };
        const label = (e) => (e.getAttribute('aria-label') || e.textContent).trim().slice(0, 16);
        const ctl = [...document.querySelectorAll('.head :is(.head-tabs button, .hx-findbox, .head-primary, .head-more button, .hx-seg-btn, .hx-caret, .hx-chip, .head-menu)')].filter(vis);
        // a modal sheet (agent panel on phones) may cover the head on purpose
        const sheet = !!document.querySelector('.side[data-state="open"]') && innerWidth <= 700;
        const miss = sheet
          ? []
          : ctl.flatMap((e) => {
              const b = e.getBoundingClientRect();
              const hit = document.elementFromPoint(b.left + Math.min(b.width / 2, 12), b.top + b.height / 2);
              return hit && (hit === e || e.contains(hit)) ? [] : [`${label(e)} → ${hit?.className?.toString().slice(0, 24)}`];
            });
        const overlap = [];
        for (let i = 0; i < ctl.length; i++)
          for (let j = i + 1; j < ctl.length; j++) {
            const a = ctl[i].getBoundingClientRect();
            const c = ctl[j].getBoundingClientRect();
            if (ctl[i].contains(ctl[j]) || ctl[j].contains(ctl[i])) continue;
            const ox = Math.min(a.right, c.right) - Math.max(a.left, c.left);
            const oy = Math.min(a.bottom, c.bottom) - Math.max(a.top, c.top);
            if (ox > 1 && oy > 1) overlap.push(`${label(ctl[i])} × ${label(ctl[j])} ${Math.round(ox)}px`);
          }
        return { miss, overlap };
      });
      samples++;
      if (r.miss.length || r.overlap.length) {
        bad++;
        console.log(`FAIL ${lang} ${name} ${w}px`, JSON.stringify(r));
      }
    }
  }
  await ctx.close();
}
await browser.close();
console.log(`head-sweep: ${samples} samples, ${bad} failing`);
process.exit(bad ? 1 : 0);
