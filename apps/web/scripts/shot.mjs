// 오피스 스크린샷 (검증용). 사용: node scripts/shot.mjs <출력 접두사> [url]
// 시스템 Chrome을 headless로 쓰고, 없으면 playwright 기본 chromium을 쓴다.
import { chromium } from 'playwright';

const prefix = process.argv[2] ?? 'shot';
const url = process.argv[3] ?? 'http://127.0.0.1:5173/';

async function launch() {
  try {
    return await chromium.launch({ channel: 'chrome', headless: true });
  } catch {
    return await chromium.launch({ headless: true });
  }
}

const browser = await launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(String(e)));

await page.goto(url);
await page.waitForFunction(() => window.__omaScene && document.querySelector('.office canvas'));
await page.waitForTimeout(1500);
await page.screenshot({ path: `${prefix}-office.png` });
console.log(`saved ${prefix}-office.png`);

// 눈에 띄는 에이전트 하나를 실제로 클릭해서 사이드 패널을 연다
const target = await page.evaluate(() => {
  const s = window.__oma.store.getState();
  const agents = Object.values(s.agents);
  const pick = agents.find((a) => a.id.startsWith('cc:') && !a.meta?.parent && a.status !== 'offline') ?? agents.find((a) => a.status !== 'offline') ?? agents[0];
  if (!pick) return null;
  const p = window.__omaScene.agentPoint(pick.id);
  const r = document.querySelector('.office canvas').getBoundingClientRect();
  return p && { id: pick.id, x: r.left + p.x, y: r.top + p.y };
});
if (target) {
  await page.mouse.click(target.x, target.y);
  await page.waitForTimeout(600);
  const selected = await page.evaluate(() => window.__oma.store.getState().selectedAgentId);
  console.log(`clicked ${target.id} → selected ${selected}`);
  await page.screenshot({ path: `${prefix}-panel.png` });
  console.log(`saved ${prefix}-panel.png`);
}

// 화이트보드: hover 라벨 → 클릭하면 graph 뷰
await page.keyboard.press('Escape');
const wb = await page.evaluate(() => {
  const r = document.querySelector('.office canvas').getBoundingClientRect();
  const p = window.__omaScene.hotspotPoint('graph');
  return p && { x: r.left + p.x, y: r.top + p.y };
});
if (wb) {
  await page.mouse.move(wb.x, wb.y);
  await page.waitForTimeout(300);
  const afterEsc = await page.evaluate(() => window.__oma.store.getState().selectedAgentId);
  console.log(`after Esc selected = ${afterEsc}`);
  await page.screenshot({ path: `${prefix}-hover.png`, clip: { x: wb.x - 200, y: wb.y - 80, width: 400, height: 200 } });
  console.log(`saved ${prefix}-hover.png`);
  await page.mouse.click(wb.x, wb.y);
  await page.waitForTimeout(200);
  console.log(`whiteboard click → view = ${await page.evaluate(() => window.__oma.store.getState().view)}`);
}
console.log('console errors:', errors.length ? errors : 'none');
await browser.close();
