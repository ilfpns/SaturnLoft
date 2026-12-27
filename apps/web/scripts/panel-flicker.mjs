// 오른쪽 패널 드래그 중 오피스 캔버스 깜빡임 측정 (검증용)
// 사용: node scripts/panel-flicker.mjs <officeId> [에이전트 이름=oma-master] [단계=30]
// - 매 단계 마우스를 옮긴 직후(대기 없이)와 다음 프레임 뒤에 캔버스 영역을 캡처해 "빈 프레임"(방 픽셀이 없음)을 센다
// - 드래그 동안 rAF FPS와 long task(50ms 초과)를 잰다
import { chromium } from 'playwright';

const officeId = process.argv[2];
const agentName = process.argv[3] ?? 'oma-master';
const steps = Number(process.argv[4] ?? 30);
// 캔버스 배경 = 우주 (STATION.spaceTop)
const BG = [0x07, 0x09, 0x12];

const b = await chromium.launch({ channel: 'chrome', headless: true });
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
await p.goto(`http://127.0.0.1:5173/#/office/${officeId}`);
await p.waitForFunction(() => window.__omaScene && document.querySelector('.office canvas'));
await p.waitForTimeout(2000);
const pt = await p.evaluate((name) => {
  const a = Object.values(window.__oma.store.getState().agents).find((x) => x.name === name);
  const r = document.querySelector('.office canvas').getBoundingClientRect();
  const q = a && window.__omaScene.agentPoint(a.id);
  return q && { x: r.left + q.x, y: r.top + q.y };
}, agentName);
await p.mouse.click(pt.x, pt.y);
await p.waitForSelector('.resize-handle');
await p.waitForTimeout(500);

// 캡처한 PNG에서 배경색이 아닌 픽셀 비율 (브라우저 안에서 디코딩)
const nonBgRatio = async (png) =>
  p.evaluate(
    async ({ b64, bg }) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      let non = 0;
      let n = 0;
      for (let i = 0; i < d.length; i += 4 * 7) {
        n++;
        if (Math.abs(d[i] - bg[0]) + Math.abs(d[i + 1] - bg[1]) + Math.abs(d[i + 2] - bg[2]) > 12) non++;
      }
      return non / n;
    },
    { b64: png.toString('base64'), bg: BG },
  );

await p.evaluate(() => {
  window.__flick = { frames: 0, longTasks: 0, longest: 0, t0: performance.now(), resizes: 0, rebuilds: 0, blankPainted: 0 };
  // 빈 프레임 감지: renderer.resize()는 캔버스를 비운다. 같은 프레임의 ResizeObserver 단계가 끝날 때까지
  // render()가 다시 불리지 않으면 그 프레임은 빈 캔버스로 화면에 나간다.
  const scene = window.__omaScene;
  const r = scene.app.renderer;
  let pending = false;
  const resize = r.resize.bind(r);
  r.resize = (...a) => {
    window.__flick.resizes++;
    pending = true;
    return resize(...a);
  };
  const render = r.render.bind(r);
  r.render = (...a) => {
    pending = false;
    return render(...a);
  };
  const rebuild = scene.rebuild.bind(scene);
  scene.rebuild = (force) => {
    const before = scene.key;
    rebuild(force);
    if (scene.key !== before) window.__flick.rebuilds++;
  };
  // 장면의 ResizeObserver보다 나중에 만든 관찰자 → 같은 프레임에서 그 다음에 불린다
  new ResizeObserver(() => {
    if (pending) window.__flick.blankPainted++;
  }).observe(document.querySelector('.office'));
  const tick = () => {
    window.__flick.frames++;
    window.__flick.raf = requestAnimationFrame(tick);
  };
  tick();
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      window.__flick.longTasks++;
      window.__flick.longest = Math.max(window.__flick.longest, e.duration);
    }
  }).observe({ type: 'longtask', buffered: false });
});

const h = await p.$eval('.resize-handle', (e) => {
  const r = e.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + 300 };
});
await p.mouse.move(h.x, h.y);
await p.mouse.down();
let blank = 0;
let samples = 0;
let minRatio = 1;
for (let i = 1; i <= steps; i++) {
  // 왼쪽으로 넓혔다가 다시 좁히기 (열·배율 경계를 여러 번 지나게)
  const dx = i <= steps / 2 ? -i * 22 : -(steps - i) * 22;
  await p.mouse.move(h.x + dx, h.y, { steps: 2 });
  for (const wait of [0, 1]) {
    if (wait) await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => r())));
    const box = await p.$eval('.office', (e) => {
      const r = e.getBoundingClientRect();
      return { x: r.left, y: r.top, width: Math.max(1, r.width), height: Math.max(1, r.height) };
    });
    const ratio = await nonBgRatio(await p.screenshot({ clip: box }));
    samples++;
    minRatio = Math.min(minRatio, ratio);
    if (ratio < 0.02) blank++;
  }
}
await p.mouse.up();
const perf = await p.evaluate(() => {
  cancelAnimationFrame(window.__flick.raf);
  const sec = (performance.now() - window.__flick.t0) / 1000;
  const f = window.__flick;
  return { fps: Math.round(f.frames / sec), longTasks: f.longTasks, longestMs: Math.round(f.longest), rendererResizes: f.resizes, layoutRebuilds: f.rebuilds, blankPaintedFrames: f.blankPainted };
});
console.log(JSON.stringify({ steps, screenshotSamples: samples, blankScreenshots: blank, minNonBgRatio: Number(minRatio.toFixed(3)), ...perf }));
await b.close();
