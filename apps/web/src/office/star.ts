/**
 * 별 요정 (순수 함수): 중심별 + 위성별 최대 4개. 그림은 StarView가 한다.
 * 공급자 = 위성별 배치 규칙(family), agentId 해시 = 세션마다 다른 각도·거리·밝기.
 * 값의 기준: .herdr/design/space/station.js (family / sprite / drawSprite).
 */
import type { AgentKind, AgentSource } from '@oma/shared';
import { hashString, STATUS_COLORS } from './palette.ts';

/** 위성별 배치 규칙: claude-code 삼각 · codex 대략 직각 · api 곡선 사슬 · ollama 고리 · webhook/mcp 방사형 */
export type StarFamily = 'tri' | 'grid' | 'chain' | 'ring' | 'hub';

export const PROVIDER_FAMILY: Record<AgentSource, StarFamily> = {
  'claude-code': 'tri',
  codex: 'grid',
  'gemini-cli': 'chain',
  api: 'chain',
  ollama: 'ring',
  webhook: 'hub',
  mcp: 'hub',
};

export function familyFor(source: AgentSource): StarFamily {
  return PROVIDER_FAMILY[source] ?? 'hub';
}

/** agentId → 시드 (31bit 양수) */
export function starSeed(agentId: string): number {
  return hashString(agentId) & 0x7fffffff;
}

/** 쉬는 중 별빛 (STATUS_COLORS.idle은 패널용 회색이라 별에는 흰빛을 쓴다) */
export const STAR_WHITE = 0xf4f0e2;
export const LINK_COLOR = 0x5a6a9c;

/** 별 색: STATUS_COLORS 그대로, 쉬는 중만 흰빛 */
export function starColor(status: AgentKind): number {
  return status === 'idle' ? STAR_WHITE : STATUS_COLORS[status];
}

export function hash3(x: number, y: number, s: number): number {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(s | 0, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function rng(seed: number): () => number {
  let s = Math.imul(seed, 2654435761) >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
}

export interface Constellation {
  /** 점 좌표 (px, 대략 ±17 안) */
  pts: [number, number][];
  edges: [number, number][];
  /** 점마다 밝기 0.55~1 */
  mag: number[];
  /** 중심별 번호 */
  core: number;
}

/** 공급자 규칙 + 시드 → 별자리 (offline 별자리와 위성별 배치의 바탕) */
export function constellation(kind: StarFamily, seed: number): Constellation {
  const r = rng(seed * 7 + kind.length * 131);
  const P: [number, number][] = [];
  const E: [number, number][] = [];
  const J = (v: number) => v + (r() - 0.5) * 2 * 2.2;
  if (kind === 'tri') {
    // 불규칙한 삼각 띠
    const n = 4 + Math.floor(r() * 3);
    let x = -((n - 1) * 6.5) / 2;
    for (let i = 0; i < n; i++) {
      P.push([J(x), J((i % 2 ? -1 : 1) * (5 + r() * 3))]);
      x += 5.5 + r() * 3;
    }
    for (let i = 0; i < n - 1; i++) E.push([i, i + 1]);
    for (let i = 0; i < n - 2; i += 1 + Math.floor(r() * 2)) E.push([i, i + 2]);
  } else if (kind === 'grid') {
    // 거의 직각으로 꺾이는 길 (정확한 90°는 아님)
    const n = 5 + Math.floor(r() * 2);
    let a = r() * Math.PI * 2;
    let px = -8;
    let py = 4;
    let turn = r() < 0.5 ? 1 : -1;
    P.push([px, py]);
    for (let i = 1; i < n; i++) {
      const L = 7 + r() * 5;
      px += Math.cos(a) * L;
      py += Math.sin(a) * L;
      P.push([J(px), J(py)]);
      E.push([i - 1, i]);
      if (r() < 0.75) turn = -turn;
      a += turn * (Math.PI / 2 + (r() - 0.5) * 0.5);
    }
    if (r() < 0.5 && n > 4) E.push([0, 3]);
  } else if (kind === 'chain') {
    // 완만한 곡선 사슬
    const n = 4 + Math.floor(r() * 3);
    const bend = (r() - 0.5) * 1.2;
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1) - 0.5;
      P.push([J(t * 30), J(Math.sin(t * Math.PI) * bend * 10 + t * (r() - 0.5) * 8)]);
      if (i) E.push([i - 1, i]);
    }
  } else if (kind === 'ring') {
    // 불규칙한 고리
    const n = 5 + Math.floor(r() * 3);
    const ra = 11 + r() * 3;
    const rb = 8 + r() * 3;
    const off = r() * 6;
    for (let i = 0; i < n; i++) {
      const th = off + (i / n) * Math.PI * 2 + (r() - 0.5) * 0.5;
      P.push([J(Math.cos(th) * ra), J(Math.sin(th) * rb)]);
      E.push([i, (i + 1) % n]);
    }
  } else {
    // 방사형: 가운데에서 고르지 않은 살 (하나는 가지를 칠 수도)
    const n = 3 + Math.floor(r() * 3);
    P.push([0, 0]);
    const a0 = r() * 6;
    for (let i = 0; i < n; i++) {
      const th = a0 + (i / n) * Math.PI * 2 + (r() - 0.5) * 0.7;
      const d = 9 + r() * 6;
      P.push([J(Math.cos(th) * d), J(Math.sin(th) * d)]);
      E.push([0, P.length - 1]);
    }
    if (r() < 0.6) {
      const b = 1 + Math.floor(r() * n);
      const q = P[b]!;
      P.push([J(q[0] * 1.5), J(q[1] * 1.5 + 3)]);
      E.push([b, P.length - 1]);
    }
  }
  // 자유 회전 + 가운데 맞춤 + 약간의 크기 차
  const rot = (r() - 0.5) * Math.PI * (kind === 'chain' ? 0.6 : 1.2);
  const sc = 0.9 + r() * 0.25;
  let pts = P.map(([x, y]): [number, number] => [(x * Math.cos(rot) - y * Math.sin(rot)) * sc, (x * Math.sin(rot) + y * Math.cos(rot)) * sc]);
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const w = Math.max(...xs) - Math.min(...xs);
  const h = Math.max(...ys) - Math.min(...ys);
  const fit = Math.min(1, 34 / Math.max(w, h, 1));
  const ox = (Math.min(...xs) + Math.max(...xs)) / 2;
  const oy = (Math.min(...ys) + Math.max(...ys)) / 2;
  pts = pts.map(([x, y]): [number, number] => [Math.round((x - ox) * fit), Math.round((y - oy) * fit)]);
  const mag = pts.map(() => 0.55 + r() * 0.45);
  return { pts, edges: E, mag, core: kind === 'hub' ? 0 : Math.floor(r() * pts.length) };
}

/** 위성별 하나: 중심별 기준 위치(px)와 밝기 */
export interface Satellite {
  x: number;
  y: number;
  mag: number;
}

/** 별 요정 모양: 위성별 + 잇는 선 (-1 = 중심별) */
export interface StarShape {
  sats: Satellite[];
  edges: [number, number][];
}

export const MAX_SATELLITES = 4;
/** 가장 먼 위성별까지 최대 거리 (px) */
export const SAT_REACH = 13;

/**
 * 별자리 → 별 요정 모양 (brief-3 v3.1 R1). 중심별에서 가까운 4개를 고르되 비율을 유지하고
 * (가장 먼 별이 13px을 넘을 때만 줄인다, 최대 0.8배, 세로 ×0.85), 선은 family의 원래 edge를 따른다.
 * 남은 별 사이 edge가 없어 끊긴 별은 가장 가까운 별(중심별 포함)에 잇는다.
 */
export function starShape(kind: StarFamily, seed: number): StarShape {
  const f = constellation(kind, seed);
  const core = f.pts[f.core]!;
  const dist = (i: number) => Math.hypot(f.pts[i]![0] - core[0], f.pts[i]![1] - core[1]);
  const idx = f.pts
    .map((_, i) => i)
    .filter((i) => i !== f.core)
    .sort((a, b) => dist(a) - dist(b))
    .slice(0, MAX_SATELLITES);
  const far = idx.reduce((m, i) => Math.max(m, dist(i)), 0);
  const k = far > 0 ? Math.min(0.8, SAT_REACH / far) : 1;
  const sats = idx.map((i) => ({ x: (f.pts[i]![0] - core[0]) * k, y: (f.pts[i]![1] - core[1]) * k * 0.85, mag: f.mag[i]! }));
  const map = new Map<number, number>([[f.core, -1]]);
  idx.forEach((i, j) => map.set(i, j));
  const edges: [number, number][] = [];
  for (const [a, b] of f.edges) if (map.has(a) && map.has(b)) edges.push([map.get(a)!, map.get(b)!]);
  sats.forEach((q, j) => {
    if (edges.some((e) => e[0] === j || e[1] === j)) return;
    let best = -1;
    let bd = Math.hypot(q.x, q.y);
    sats.forEach((o, jj) => {
      if (jj === j) return;
      const d = Math.hypot(o.x - q.x, o.y - q.y);
      if (d < bd) {
        bd = d;
        best = jj;
      }
    });
    edges.push([best, j]);
  });
  return { sats, edges };
}

/** 위성별만 (아이콘·테스트용) */
export function satellites(kind: StarFamily, seed: number): Satellite[] {
  return starShape(kind, seed).sats;
}

// ─── 포즈 ────────────────────────────────────────────────────────

/** dock = 관측창 위에서 쉬며 맴돌기 (brief-3 §3-5), sit = 관측창 자리가 모자라 책상에서 쉬기 */
export type StarPose = 'type' | 'raise' | 'error' | 'walk' | 'sit' | 'dock' | 'sleep';

/** 이만큼 쉬면 잠든다 (`z`) */
export const SLEEP_AFTER_MS = 5 * 60_000;

/** 일하는 상태 (책상에서 type) */
export function isWorking(status: AgentKind): boolean {
  return status === 'thinking' || status === 'tool' || status === 'writing';
}

/** 쉬는 상태 (라운지로 간다): idle · online · done */
export function isResting(status: AgentKind): boolean {
  return status === 'idle' || status === 'online' || status === 'done';
}

/**
 * 상태 → 제자리 포즈 (걷는 중이면 장면이 walk로 덮는다).
 * restMs = 지금 상태로 쉰 시간 (오래 쉬면 sleep).
 */
export function poseFor(status: AgentKind, restMs: number): StarPose {
  if (isWorking(status)) return 'type';
  if (status === 'waiting-user') return 'raise';
  if (status === 'error') return 'error';
  return restMs >= SLEEP_AFTER_MS ? 'sleep' : 'sit';
}

/** 숨쉬기 속도 (rad/s, brief-3 §3-7): 일함 1.8 / 쉼 0.9 / 잠 0.5 */
export function breathSpeed(pose: StarPose): number {
  return pose === 'sleep' ? 0.5 : pose === 'sit' || pose === 'dock' ? 0.9 : 1.8;
}

/** 앉거나 떠서 쉬는 포즈 (바닥 그림자 없음) */
export function isFloating(pose: StarPose): boolean {
  return pose === 'sit' || pose === 'sleep' || pose === 'dock';
}

/** 중심별 글로우 밝기: 0.35 + 0.4·(0.5+0.5·sin(t·v)). reduced-motion이면 0.6 고정 */
export function glowLevel(pose: StarPose, tSec: number, phase: number, reduced: boolean): number {
  if (reduced) return 0.6;
  return 0.35 + 0.4 * (0.5 + 0.5 * Math.sin(tSec * breathSpeed(pose) + phase));
}

/** 몸 위아래 (px): 걷기 1.5, 앉기·잠 0.5, 그 외 1. reduced-motion이면 0 */
export function bobFor(pose: StarPose, tSec: number, phase: number, reduced: boolean): number {
  if (reduced) return 0;
  const amp = pose === 'walk' ? 1.5 : isFloating(pose) ? 0.5 : 1;
  return Math.round(Math.sin(tSec * 1.2 + phase) * amp);
}

export interface PoseFrame {
  /** 위성별 위치 (중심별 기준, 정수 px) */
  sats: { x: number; y: number; mag: number; blink: boolean }[];
  bob: number;
  glow: number;
  /** 바닥 그림자 (서 있을 때만) */
  shadow: boolean;
  /** 상태 글자: 대기 `?`(깜빡임) · 오류 `!` · 잠 `z` */
  glyph: '?' | '!' | 'z' | null;
  /** 글자 y 오프셋 (z가 떠오름) */
  glyphDy: number;
}

/**
 * 포즈 + 시각 → 이번 프레임의 위성별 자리와 보조 신호 (순수 함수).
 * dir = 걷는 방향 (-1 왼쪽 / 1 오른쪽), seed = 위상·흩어짐 시드.
 */
export function poseFrame(base: readonly Satellite[], pose: StarPose, status: AgentKind, tSec: number, seed: number, reduced: boolean, dir: 1 | -1 = 1): PoseFrame {
  const t = reduced ? 0 : tSec;
  const phase = (seed % 1000) / 100;
  const working = isWorking(status);
  const sats = base.map((q, i) => {
    let x = q.x;
    let y = q.y;
    if (pose === 'type') {
      y = y * 0.5 + 2;
      x = x * 0.8 + (i % 2 ? 1 : -1) * (reduced ? 0 : Math.sin(t * 3.5 + i) * 0.8);
      x = Math.max(-12, Math.min(12, x));
      y = Math.max(-10, Math.min(6, y));
    } else if (pose === 'walk') {
      x -= dir * (3 + i * 1.6);
      y += reduced ? 0 : Math.sin(t * 2.5 + i) * 1.2;
    } else if (pose === 'sit' || pose === 'sleep') {
      x *= 1.35;
      y = y * 0.35 + 2;
    } else if (pose === 'error' && !reduced) {
      x += (hash3(i, Math.floor(t * 4), seed) - 0.5) * 4;
      y += (hash3(i + 9, Math.floor(t * 4), seed) - 0.5) * 4;
    }
    if (pose === 'dock') {
      // 위성별이 중심별 둘레에 납작한 고리로 천천히 돈다
      const an = (i / base.length) * Math.PI * 2 + t * 0.35;
      x = Math.cos(an) * 10;
      y = Math.sin(an) * 3;
    }
    const blink = pose === 'type' && working && !reduced && Math.floor(t * 2.5 + i) % 3 === 0;
    return { x: Math.round(x), y: Math.round(y), mag: q.mag, blink };
  });
  if (pose === 'raise' && sats.length > 0) sats[0] = { x: 7, y: -18 + (reduced ? 0 : Math.round(Math.sin(t * 2))), mag: 1, blink: false };
  let glyph: PoseFrame['glyph'] = null;
  let glyphDy = 0;
  if (status === 'waiting-user' && (reduced || Math.floor(t * 1.2) % 2 === 0)) glyph = '?';
  else if (status === 'error') glyph = '!';
  else if (pose === 'sleep') {
    glyph = 'z';
    glyphDy = 2 - (reduced ? 0 : Math.floor(t) % 3);
  }
  return {
    sats,
    bob: bobFor(pose, tSec, phase, reduced),
    glow: glowLevel(pose, tSec, phase, reduced),
    shadow: !isFloating(pose),
    glyph,
    glyphDy,
  };
}

/** reduced-motion에서 자리 이동 = 이 시간 동안 fade (걷지 않는다) */
export const FADE_MS = 150;

/** fade 이동 중 알파: 앞 절반은 옛 자리에서 사라지고, 뒤 절반은 새 자리에서 나타난다 */
export function fadeAlpha(elapsed: number, ms = FADE_MS): { alpha: number; atTarget: boolean } {
  const half = ms / 2;
  if (elapsed >= ms) return { alpha: 1, atTarget: true };
  if (elapsed < half) return { alpha: 1 - Math.max(0, elapsed) / half, atTarget: false };
  return { alpha: (elapsed - half) / half, atTarget: true };
}
