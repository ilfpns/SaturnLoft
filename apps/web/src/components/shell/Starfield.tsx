import { useEffect, useRef } from 'react';

/**
 * 우주 바탕 (brief-13 §3-6): 세로 그라데이션 + 성운 빛(CSS) 위에 정적 별 캔버스 한 장 + 반짝이는 별 9개(DOM, CSS 움직임).
 * 별은 화면 크기가 바뀔 때만 다시 그린다. reduced-motion이면 반짝임이 멈춘다 (CSS).
 */

export const STAR_COUNT = 520;

/** 같은 화면 크기면 같은 별 (시드 고정 Park–Miller) */
export function starPoints(w: number, h: number, n = STAR_COUNT, seed = 7): { x: number; y: number; size: 1 | 2; color: string }[] {
  let s = seed;
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const out: { x: number; y: number; size: 1 | 2; color: string }[] = [];
  for (let i = 0; i < n; i++) {
    const x = Math.round(rnd() * w);
    const y = Math.round(rnd() * h);
    const r = rnd();
    const a = (0.15 + r * 0.7).toFixed(2);
    const color = r > 0.92 ? `rgba(200,180,255,${a})` : r > 0.8 ? `rgba(170,210,255,${a})` : `rgba(255,255,255,${(Number(a) * 0.8).toFixed(2)})`;
    out.push({ x, y, size: r > 0.97 ? 2 : 1, color });
  }
  return out;
}

/** 반짝이는 별 자리 (화면 %), 움직임 시작 시각을 엇갈린다 */
const TWINKLES: [left: number, top: number, delay: number][] = [
  [18, 14, 0],
  [37, 33, 1.1],
  [71, 9, 2.3],
  [88, 27, 0.6],
  [55, 62, 1.8],
  [12, 71, 2.7],
  [79, 78, 0.3],
  [46, 88, 1.4],
  [93, 56, 2.1],
];

export function Starfield() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    let frame = 0;
    const draw = () => {
      frame = 0;
      const w = window.innerWidth;
      const h = window.innerHeight;
      const dpr = Math.max(1, Math.round(window.devicePixelRatio || 1));
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      for (const p of starPoints(w, h)) {
        ctx.fillStyle = p.color;
        ctx.fillRect(p.x, p.y, p.size, p.size);
      }
      // 옅은 은하수 띠 (대각 5%)
      const g = ctx.createLinearGradient(0, h, w, 0);
      g.addColorStop(0.35, 'rgba(160,170,255,0)');
      g.addColorStop(0.5, 'rgba(160,170,255,0.05)');
      g.addColorStop(0.65, 'rgba(160,170,255,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    };
    const onResize = () => {
      if (!frame) frame = requestAnimationFrame(draw);
    };
    draw();
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);
  return (
    <div className="cosmos-bg" aria-hidden="true">
      <canvas ref={ref} className="cosmos-stars" />
      {TWINKLES.map(([left, top, delay], i) => (
        <span key={i} className="twinkle" style={{ left: `${left}%`, top: `${top}%`, animationDelay: `${delay}s` }} />
      ))}
    </div>
  );
}
