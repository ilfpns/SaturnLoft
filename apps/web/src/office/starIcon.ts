/**
 * 별 요정 아이콘 (순수 함수): 패널·로비 카드·Task 그래프에 쓰는 작은 정적 그림.
 * 오피스 별과 같은 규칙 — 공급자 family + agentId 시드의 위성별, 상태 색 중심별, 메인은 토성 고리.
 * 15×15 격자의 픽셀 목록을 돌려주고, 그리기(정수 배율)는 StarIcon 컴포넌트가 한다.
 */
import type { AgentKind, AgentSource } from '@oma/shared';
import { STATUS_COLORS } from './palette.ts';
import { familyFor, LINK_COLOR, starColor, starSeed, starShape, STAR_WHITE } from './star.ts';

export const ICON_GRID = 15;
const C = 7;
/** 오피스 위성별 거리(px, 최대 13) → 아이콘 거리: 최대 5~6칸 */
const SAT_SCALE = 0.42;
const RING_FRONT = 0xf5c542;
const RING_BACK = 0xb07d1e;
const OFFLINE_CORE = 0x8a8fa4;

export interface IconPx {
  x: number;
  y: number;
  color: number;
  alpha: number;
}

/** 아이콘 픽셀 (그리는 순서대로, 같은 칸은 뒤에 오는 것이 위) */
export function starIconPixels(source: AgentSource, agentId: string, status: AgentKind, master: boolean): IconPx[] {
  const out: IconPx[] = [];
  const offline = status === 'offline';
  const color = offline ? STATUS_COLORS.offline : starColor(status);
  const put = (x: number, y: number, c: number, a: number) => {
    const px = C + Math.round(x);
    const py = C + Math.round(y);
    if (px < 0 || py < 0 || px >= ICON_GRID || py >= ICON_GRID || a <= 0) return;
    out.push({ x: px, y: py, color: c, alpha: Math.min(1, a) });
  };
  // 오라: 상태 색이 작은 크기에서도 보이게
  if (!offline)
    for (let y = -3; y <= 3; y++)
      for (let x = -3; x <= 3; x++) {
        const d = Math.hypot(x, y);
        if (d < 1.5 || d > 3.5) continue;
        put(x, y, color, 0.28 * (1 - (d - 1.5) / 2.2));
      }
  // 위성별 + family edge 선 (오피스 별 요정과 같은 모양)
  const shape = starShape(familyFor(source), starSeed(agentId));
  const sats = shape.sats.map((s) => {
    let x = Math.round(s.x * SAT_SCALE);
    let y = Math.round(s.y * SAT_SCALE);
    // 중심별 십자와 붙지 않게 최소 3칸
    if (Math.max(Math.abs(x), Math.abs(y)) < 3) {
      const d = Math.hypot(s.x, s.y) || 1;
      x = Math.round((s.x / d) * 3.2);
      y = Math.round((s.y / d) * 3.2);
    }
    return { x: Math.max(-C, Math.min(C, x)), y: Math.max(-C, Math.min(C, y)), mag: s.mag };
  });
  if (!offline) {
    const seen = new Set<string>();
    for (const [a, b] of shape.edges) {
      const p = a < 0 ? { x: 0, y: 0 } : sats[a];
      const q = b < 0 ? { x: 0, y: 0 } : sats[b];
      if (!p || !q) continue;
      const len = Math.hypot(q.x - p.x, q.y - p.y);
      // 끝 간격: 중심별 쪽은 십자를 피해 2칸, 위성별 쪽은 1.2칸
      const g0 = a < 0 ? 2 : 1.2;
      const g1 = b < 0 ? 2 : 1.2;
      if (len < g0 + g1 + 0.3) continue;
      const n = Math.ceil(len * 2);
      for (let i = 0; i <= n; i++) {
        const d = (i / n) * len;
        if (d < g0 || d > len - g1) continue;
        const x = Math.round(p.x + ((q.x - p.x) * d) / len);
        const y = Math.round(p.y + ((q.y - p.y) * d) / len);
        const k = `${x},${y}`;
        if (seen.has(k) || sats.some((s) => s.x === x && s.y === y)) continue;
        seen.add(k);
        put(x, y, LINK_COLOR, 0.75);
      }
    }
  }
  for (const s of sats) put(s.x, s.y, STAR_WHITE, offline ? 0.45 : Math.max(0.75, s.mag));
  // 토성 고리: 뒤쪽 반은 중심별 뒤로 숨는다
  const ring = master ? ringPixels() : [];
  for (const r of ring) if (!r.front) put(r.x, r.y, RING_BACK, 0.95);
  // 중심별: 흰 심 + 상태 색 십자 (+ 바깥 빛)
  for (const [x, y] of [
    [-2, 0],
    [2, 0],
    [0, -2],
    [0, 2],
  ] as const)
    put(x, y, color, offline ? 0.35 : 0.55);
  for (const [x, y] of [
    [-1, 0],
    [1, 0],
    [0, -1],
    [0, 1],
  ] as const)
    put(x, y, color, 1);
  put(0, 0, offline ? OFFLINE_CORE : 0xffffff, 1);
  for (const r of ring) if (r.front) put(r.x, r.y, RING_FRONT, 1);
  return out;
}

/** 기운 고리 (오피스 고리 텍스처와 같은 기울기, 0.7배) */
function ringPixels(): { x: number; y: number; front: boolean }[] {
  const pts = new Map<string, { x: number; y: number; front: boolean }>();
  for (let q = 0; q < 64; q++) {
    const an = (q / 64) * Math.PI * 2;
    const rx = Math.cos(an) * 6;
    const ry = Math.sin(an) * 1.8;
    const x = Math.round(rx * 0.94 - ry * 0.34);
    const y = Math.round(rx * 0.34 + ry * 0.94);
    const front = Math.sin(an) > 0;
    if (!front && Math.abs(x) <= 2) continue; // 몸 뒤로 지나가는 부분
    pts.set(`${x},${y}`, { x, y, front });
  }
  return [...pts.values()];
}
