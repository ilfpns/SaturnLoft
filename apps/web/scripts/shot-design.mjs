// 오피스 디자인 확인용 스크린샷 (검증용). 데모 오피스에 상태별 에이전트를 넣고 찍는다.
// 사용: node scripts/shot-design.mjs <office|walk|lobby|sheet|fps|reduced> <출력 경로> [url] [너비]
import { chromium } from 'playwright';

const mode = process.argv[2] ?? 'office';
const out = process.argv[3] ?? `design-${mode}.png`;
const url = process.argv[4] ?? 'http://127.0.0.1:5173/';
const vw = Number(process.argv[5] ?? 1280);
const OFFICE = 'design-demo';

const browser = await chromium.launch({ channel: 'chrome', headless: true }).catch(() => chromium.launch({ headless: true }));
const context = await browser.newContext({
  viewport: mode === 'fps' ? { width: vw, height: 900 } : { width: vw, height: 800 },
  reducedMotion: mode === 'reduced' ? 'reduce' : 'no-preference',
});
const page = await context.newPage();
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(String(e)));

const post = (events) =>
  page.evaluate(async (events) => {
    const r = await fetch('/api/events', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(events) });
    return r.status;
  }, events);

/** 데모 에이전트: 모든 상태 × 여러 source + 메인 + 서브에이전트 */
function demoEvents(n) {
  const meta = { office: OFFICE };
  const kinds = ['tool', 'thinking', 'writing', 'waiting-user', 'error', 'done', 'idle', 'idle', 'online', 'tool', 'offline'];
  const sources = ['claude-code', 'codex', 'api', 'ollama', 'webhook'];
  const ev = [{ agentId: 'design-master', name: 'oma-master', source: 'claude-code', kind: 'tool', detail: 'Edit sprites.ts', meta }];
  for (let i = 0; i < n; i++) {
    const kind = kinds[i % kinds.length];
    const id = `design-${i}`;
    ev.push({ agentId: id, name: `${sources[i % sources.length]}-${i}`, source: sources[i % sources.length], kind: 'online', meta });
    ev.push({ agentId: id, name: `${sources[i % sources.length]}-${i}`, source: sources[i % sources.length], kind, meta });
  }
  ev.push({ agentId: 'design-sub-1', name: 'sub explore', source: 'claude-code', kind: 'thinking', meta: { ...meta, parent: 'design-master' } });
  ev.push({ agentId: 'design-sub-2', name: 'sub test', source: 'claude-code', kind: 'tool', meta: { ...meta, parent: 'design-0' } });
  return ev;
}

await page.goto(url);
await page.waitForFunction(() => window.__oma);
const count = mode === 'fps' ? 50 : 11;
console.log('post', await post(demoEvents(count)));
await page.waitForTimeout(300);
const officeId = await page.evaluate((name) => Object.values(window.__oma.store.getState().agents).find((a) => a.office?.name === name)?.office?.id, OFFICE);

if (mode === 'lobby') {
  await page.goto(`${url}#/lobby`);
  await page.waitForSelector('.office-card');
  await page.waitForTimeout(800);
  await page.screenshot({ path: out });
  console.log(`saved ${out}`);
} else if (mode === 'sheet') {
  // 캐릭터 그림 함수를 직접 불러와 상태 × 사람 시트를 4배로 그린다
  await page.evaluate(async () => {
    const mod = await import('/scripts/sheet-page.ts');
    await mod.renderSheet(document.body);
  });
  await page.waitForTimeout(500);
  const box = await page.evaluate(() => {
    const r = document.querySelector('#oma-sheet').getBoundingClientRect();
    return { x: r.left, y: r.top, width: r.width, height: r.height };
  });
  await page.setViewportSize({ width: Math.ceil(box.width), height: Math.ceil(box.height) });
  await page.waitForTimeout(300);
  await page.screenshot({ path: out, clip: { x: 0, y: 0, width: Math.ceil(box.width), height: Math.ceil(box.height) } });
  console.log(`saved ${out}`);
} else {
  await page.goto(`${url}#/office/${encodeURIComponent(officeId)}`);
  await page.waitForFunction(() => window.__omaScene && document.querySelector('.office canvas'));
  await page.waitForTimeout(mode === 'fps' ? 1500 : 2500);
  if (mode === 'walk' || mode === 'fps' || mode === 'reduced') {
    // 쉬던 별 몇 명에게 일을 줘서 책상으로 걷게 하고, 일하던 몇 명은 쉬게 해서 라운지로 보낸다
    await post([
      { agentId: 'design-6', name: 'ollama-6', source: 'ollama', kind: 'tool', meta: { office: OFFICE } },
      { agentId: 'design-7', name: 'claude-code-7', source: 'claude-code', kind: 'thinking', meta: { office: OFFICE } },
      { agentId: 'design-0', name: 'claude-code-0', source: 'claude-code', kind: 'idle', meta: { office: OFFICE } },
    ]);
    await page.waitForTimeout(1500);
    console.log('walking', await page.evaluate(() => window.__omaScene.walkingCount()));
  }
  if (mode === 'fps') {
    const r = await page.evaluate(
      () =>
        new Promise((resolve) => {
          const times = [];
          const start = performance.now();
          const step = (t) => {
            times.push(t);
            if (t - start < 5000) requestAnimationFrame(step);
            else {
              let worst = 0;
              for (let i = 1; i < times.length; i++) worst = Math.max(worst, times[i] - times[i - 1]);
              const agents = Object.values(window.__oma.store.getState().agents).filter((a) => a.office?.id === window.__oma.store.getState().officeId).length;
              resolve({ agents, fps: Math.round(((times.length - 1) * 1000) / (t - start)), worstFrameMs: Math.round(worst), walking: window.__omaScene.walkingCount?.() });
            }
          };
          requestAnimationFrame(step);
        }),
    );
    console.log(JSON.stringify(r));
  }
  await page.screenshot({ path: out });
  console.log(`saved ${out}`);
  if (mode === 'reduced') console.log('reduced =', await page.evaluate(() => window.__omaScene.reducedMotion?.()));
}
console.log('console errors:', errors.length ? errors : 'none');
await browser.close();
