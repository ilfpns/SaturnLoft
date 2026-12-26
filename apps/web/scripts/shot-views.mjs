// 대시보드·작업 그래프·연결 뷰 스크린샷 + 오피스 오브젝트 클릭 확인 (검증용)
// 사용: node scripts/shot-views.mjs <출력 접두사> [url]
import { chromium } from 'playwright';

const prefix = process.argv[2] ?? 'shot';
const url = process.argv[3] ?? 'http://127.0.0.1:5173/';

const browser = await chromium.launch({ channel: 'chrome', headless: true }).catch(() => chromium.launch({ headless: true }));
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(String(e)));

const state = () => page.evaluate(() => {
  const s = window.__oma.store.getState();
  return { view: s.view, selected: s.selectedAgentId };
});
const canvasPoint = (fn, arg) =>
  page.evaluate(([fn, arg]) => {
    const r = document.querySelector('.office canvas').getBoundingClientRect();
    const p = window.__omaScene[fn](arg);
    return p && { x: r.left + p.x, y: r.top + p.y };
  }, [fn, arg]);

await page.goto(url);
await page.waitForFunction(() => window.__omaScene && document.querySelector('.office canvas'));
await page.waitForTimeout(1500);
await page.screenshot({ path: `${prefix}-office.png` });
console.log(`saved ${prefix}-office.png`);

const views = [
  ['dashboard', '.kpis'],
  ['graph', '.graph-area'],
  ['connections', '.source-card'],
];
// 타임라인이 비지 않게 페이지를 연 뒤 이벤트 몇 개를 더 넣는다
await page.evaluate(async () => {
  const post = (body) => fetch('/api/events', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  await post([
    { agentId: 'demo-search', name: '검색 봇', kind: 'thinking', detail: '검색 결과 정리' },
    { agentId: 'demo-search', name: '검색 봇', kind: 'tool', detail: 'web_fetch: docs.pixijs.com', tokens: { in: 800, out: 120 } },
    { agentId: 'demo-writer', name: 'writer', kind: 'writing', tokens: { in: 300, out: 900 } },
    { agentId: 'demo-broken', name: 'broken-bot', kind: 'error', detail: '429 rate limited' },
    { agentId: 'demo-review', name: 'CUDA&ROS2 review', kind: 'waiting-user', detail: '권한 요청: Bash(rm -rf build)' },
    { agentId: 'demo-codex', source: 'codex', name: 'new-chat', kind: 'done', detail: '완료! 파일 2개 수정' },
  ]);
});
await page.waitForTimeout(300);

for (const [view, ready] of views) {
  const p = await canvasPoint('hotspotPoint', view);
  await page.mouse.click(p.x, p.y);
  await page.waitForSelector(ready);
  await page.waitForTimeout(500);
  console.log(`office object click → view = ${(await state()).view} (expected ${view})`);
  await page.screenshot({ path: `${prefix}-${view}.png` });
  console.log(`saved ${prefix}-${view}.png`);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  console.log(`  Esc → view = ${(await state()).view}`);
}

// 대시보드 행 클릭 → 오피스 + 사이드 패널
await page.click('.tab:nth-child(2)');
await page.waitForSelector('.agents tbody tr');
const firstName = await page.textContent('.agents tbody tr:first-child .name');
await page.click('.agents tbody tr:first-child');
await page.waitForSelector('.side');
const after = await state();
console.log(`dashboard row "${firstName}" click → view = ${after.view}, panel = ${await page.textContent('.side-name')}`);

// 작업 그래프: 목표 보내기 → 404 토스트
await page.click('.tab:nth-child(3)');
await page.fill('.goal .input', '테스트 목표');
await page.click('.goal .btn');
await page.waitForSelector('.toast');
console.log(`goal send toast = "${await page.textContent('.toast')}"`);

// "← 오피스로" 버튼
await page.click('.back');
console.log(`back button → view = ${(await state()).view}`);

console.log('console errors:', errors.filter((e) => !e.includes('/api/goals')).length ? errors : 'none (except expected 404 on /api/goals)');
await browser.close();
