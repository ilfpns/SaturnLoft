import { Container, Graphics } from 'pixi.js';
import type { AgentKind } from '@oma/shared';
import { mixColor, shade, STATUS_COLORS } from './palette.ts';
import type { Rect } from './layout.ts';
import { arcY, CONSOLE_SEATS, CONSOLE_W, REST_SLOT, type ConsoleModule, type Station } from './station.ts';

/**
 * 휴식 구역 = 관제 모듈 (brief-3 v3.3 §3-1): 운영 보드(첫 모듈) · 곡선 콘솔(자리 2) · 하나로 이어진 어항, 아래 남는 칸은 수경 선반.
 * 고정 그림은 한 번만 그리고, 움직이는 것(보드 막대·그래프, 빛줄기, 수초, 물고기, 물방울)은 각자의 작은 레이어만 갱신한다.
 * 값의 기준: .herdr/design/space/station.js renderF `style === 'console'`.
 */

function px(g: Graphics, x: number, y: number, w: number, h: number, color: number, alpha = 1): void {
  if (w <= 0 || h <= 0) return;
  g.rect(x, y, w, h).fill({ color, alpha });
}

/** 작은 정수 해시 (배치를 고정하는 데만 쓴다) */
function h2(a: number, b: number): number {
  let x = Math.imul(a, 374761393) + Math.imul(b, 668265263);
  x = Math.imul(x ^ (x >>> 13), 1274126177);
  return (x ^ (x >>> 16)) >>> 0;
}

/** 운영 보드 막대 7줄: 상태별 인원 (idle 줄은 online·done 포함 = 쉬는 인원) */
export const BOARD_ROWS: readonly AgentKind[] = ['tool', 'thinking', 'writing', 'waiting-user', 'error', 'done', 'idle'];
/** 막대 최대 길이 (보드 폭 142 기준) */
export const BAR_MAX = 40;
/** 스파크라인 폭과 기록 길이 (1초마다 한 칸, 최근 1분) */
export const SPARK_W = 56;
export const HISTORY_LEN = 60;

/**
 * 보드 폭에 따른 막대·그래프 칸 (보드 왼쪽 기준). 142보다 넓어진 만큼을 막대와 스파크라인이 반씩 나눠 늘린다.
 * 142일 때: 막대 +15 · 최대 40, 스파크라인 +76 · 폭 56 (오른쪽 여백 10).
 */
export function boardGeom(w: number): { barX: number; barMax: number; sparkX: number; sparkW: number } {
  const extra = Math.max(0, w - 142);
  const barMax = BAR_MAX + Math.floor(extra / 2);
  const sparkW = SPARK_W + (extra - Math.floor(extra / 2));
  return { barX: 15, barMax, sparkX: w - 10 - sparkW, sparkW };
}

/** 막대 길이: 그 상태 인원 / 가장 많은 상태 인원 × 최대 길이 (인원이 있으면 최소 2) */
export function barLength(count: number, max: number, barMax: number = BAR_MAX): number {
  if (count <= 0 || max <= 0) return 0;
  return Math.max(2, Math.round((barMax * Math.min(count, max)) / max));
}

/** 물고기 색 (주황 없음) */
const FISH_COLORS = [0xf2d45c, 0x7fd8ff, 0xff9ad0, 0xf4f0e2, 0xc8a8ff] as const;
/** 물고기 수 = 모듈 × 3, 최대 9 */
export function fishCount(modules: number): number {
  return Math.min(9, Math.max(1, modules) * 3);
}

/** 물고기 i의 위치·방향 (물 기준 좌표). reduced면 서로 겹치지 않는 고정 자리 */
export function fishAt(i: number, n: number, waterW: number, tSec: number, reduced: boolean): { x: number; y: number; dir: 1 | -1 } {
  const speed = 0.07 + ((i * 7) % 7) * 0.01;
  const phase0 = (i * 1.37) % (Math.PI * 2);
  const baseY = 7 + ((i * 5) % 16);
  if (reduced) return { x: Math.round(8 + ((i + 0.5) * (waterW - 16)) / n), y: baseY, dir: i % 2 ? -1 : 1 };
  const ph = tSec * speed + phase0;
  const u = (Math.sin(ph) + 1) / 2;
  return { x: Math.round(8 + u * (waterW - 16)), y: baseY + Math.round(Math.sin(ph * 3 + i) * 1.5), dir: Math.cos(ph) >= 0 ? 1 : -1 };
}

/** 수초 (모듈 하나 기준 물 왼쪽 x, 높이, 색) */
const PLANTS: readonly [number, number, number][] = [
  [10, 16, 0x4f9a4a],
  [18, 11, 0x6fbf58],
  [44, 14, 0x3f8a46],
  [102, 18, 0x4f9a4a],
  [110, 12, 0x6fbf58],
  [160, 15, 0x3f8a46],
];
const ROCKS: readonly [number, number, number][] = [
  [28, 5, 3],
  [122, 6, 4],
  [154, 4, 3],
];

export interface RestInfo {
  /** BOARD_ROWS 순서의 인원 */
  counts: readonly number[];
  /** 최근 활동량 0~1 (오래된 것 → 새것) */
  history: readonly number[];
}

export class RestZoneView {
  readonly root = new Container();
  private readonly board = new Graphics();
  private readonly rays = new Graphics();
  private readonly plants = new Graphics();
  private readonly fish: Graphics[] = [];
  private readonly bubbles: Graphics[] = [];
  private drawn = { board: '', rays: '', plants: '' };

  constructor(private readonly st: Station) {
    this.root.eventMode = 'none';
    const back = new Graphics();
    const first = st.consoles[0]!;
    drawOpsBoard(back, st.opsBoard, first.y);
    drawConsoles(back, st.consoles);
    for (const s of st.shelves) drawShelf(back, s);
    const a = st.aquarium;
    drawAquariumBack(back, a, st.consoles.length);
    this.root.addChild(back, this.board);
    // 물 안: 빛줄기 → 모래·돌 → 수초 → 물고기 → 물방울 → 유리·프레임
    const sand = new Graphics();
    drawSand(sand, a, st.consoles.length);
    this.root.addChild(this.rays, sand, this.plants);
    const n = fishCount(st.consoles.length);
    for (let i = 0; i < n; i++) {
      const f = new Graphics();
      drawFish(f, FISH_COLORS[i % FISH_COLORS.length]!);
      this.fish.push(f);
      this.root.addChild(f);
    }
    const nb = Math.min(15, 7 * st.consoles.length);
    for (let i = 0; i < nb; i++) {
      const b = new Graphics();
      px(b, 0, 0, 1, 1, 0xbfe8ff);
      this.bubbles.push(b);
      this.root.addChild(b);
    }
    const front = new Graphics();
    drawAquariumFront(front, a);
    this.root.addChild(front);
  }

  /** 글로우 자리: 어항 청색(반경 80, 0.07), 운영 보드(반경 60, 0.05) */
  glows(): { x: number; y: number; r: number; color: number; k: number }[] {
    const a = this.st.aquarium;
    const b = this.st.opsBoard;
    const out = this.st.consoles.map((c) => ({ x: c.x + CONSOLE_W / 2, y: a.y + a.h / 2 - 4, r: 80, color: 0x5ac8ff, k: 0.07 }));
    out.push({ x: b.x + b.w / 2, y: b.y + b.h / 2, r: 60, color: 0x6a8ad8, k: 0.05 });
    return out;
  }

  update(tSec: number, reduced: boolean, info: RestInfo): void {
    const t = reduced ? 0 : tSec;
    const a = this.st.aquarium;
    // 물고기: 사인 왕복, 방향이 바뀌면 좌우 반전 (그림은 한 번만, 위치·방향만)
    this.fish.forEach((f, i) => {
      const p = fishAt(i, this.fish.length, a.w, tSec, reduced);
      f.position.set(a.x + p.x, a.y + p.y);
      f.scale.x = p.dir;
    });
    // 물방울: 위로 8px/s, 좌우 ±1px (reduced면 고정)
    this.bubbles.forEach((b, i) => {
      const y = a.y + a.h - 6 - ((t * 8 + i * 9 + (reduced ? i * 5 : 0)) % (a.h - 8));
      b.position.set(a.x + 20 + ((i * 37) % Math.max(1, a.w - 30)) + Math.round(Math.sin(y * 0.3)), Math.round(y));
    });
    // 빛줄기: x 방향 t·0.3
    const rayKey = reduced ? 'r' : String(Math.round(t * 0.3 * 40));
    if (rayKey !== this.drawn.rays) {
      this.drawn.rays = rayKey;
      drawRays(this.rays, a, t);
    }
    const plantKey = reduced ? 'r' : String(Math.floor(t * 8));
    if (plantKey !== this.drawn.plants) {
      this.drawn.plants = plantKey;
      drawPlants(this.plants, a, this.st.consoles.length, t, reduced);
    }
    const boardKey = `${info.counts.join(',')}|${info.history.map((v) => Math.round(v * 12)).join('')}|${reduced ? 'r' : Math.floor(tSec * 3)}`;
    if (boardKey !== this.drawn.board) {
      this.drawn.board = boardKey;
      drawBoardData(this.board, this.st.opsBoard, info, t, reduced);
    }
  }

  /** 디버그·테스트용: 막대 길이 (sway 제외) */
  static bars(counts: readonly number[], barMax: number = BAR_MAX): number[] {
    const max = Math.max(0, ...counts);
    return counts.map((c) => barLength(c, max, barMax));
  }
}

// ─── 고정 그림 ───────────────────────────────────────────────────

/** 운영 보드: 다리 2개(밝은 면 2px) + 받침판, 2px 프레임(위 하이라이트), 어두운 화면. 오른쪽 위 범례 막대 */
function drawOpsBoard(g: Graphics, b: Rect, gy: number): void {
  const legTop = b.y + b.h;
  const legH = gy + REST_SLOT.legEnd - legTop;
  for (const lx of [b.x + 14, b.x + b.w - 20]) {
    px(g, lx, legTop, 6, legH, 0x343c4c);
    px(g, lx, legTop, 2, legH, 0x4a5262);
    px(g, lx - 4, legTop + legH, 14, 3, 0x2a2f3a);
    px(g, lx - 4, legTop + legH, 14, 1, 0x56607a);
  }
  px(g, b.x - 2, b.y - 2, b.w + 4, b.h + 4, 0x2a2f3a);
  px(g, b.x - 2, b.y - 2, b.w + 4, 1, 0x56607a);
  px(g, b.x, b.y, b.w, b.h, 0x15171c);
  px(g, b.x + 3, b.y + 3, b.w - 6, b.h - 6, 0x0b1018);
  const sx = b.x + boardGeom(b.w).sparkX;
  px(g, sx, b.y + 8, 20, 2, 0x9fb0e8);
  px(g, sx + 26, b.y + 8, 12, 2, 0x5a6478);
}

/**
 * 곡선 콘솔 묶음: 모니터 2대씩(회색 코드 줄) + 3단 하이라이트 상판 · 몸통(가운데 줄무늬) · 그림자, 모듈마다 앞판 상태등 9개, 다리 2개 + 발.
 * 상판 호는 묶음 전체 폭에 하나 (arcY span = 모듈 × 178).
 */
function drawConsoles(g: Graphics, consoles: readonly ConsoleModule[]): void {
  const first = consoles[0];
  if (!first) return;
  const x0 = first.x;
  const y0 = first.y;
  const span = consoles.length * CONSOLE_W;
  const arc = (dx: number) => arcY(dx, span);
  for (const c of consoles)
    for (const mx0 of CONSOLE_SEATS) {
      const mx = c.x + mx0;
      const my = y0 + arc(mx - x0 + 20) - 34;
      px(g, mx, my, 40, 26, 0x15171c);
      px(g, mx, my, 40, 1, 0x2e323c);
      px(g, mx, my, 1, 25, 0x2a2e38);
      px(g, mx + 2, my + 2, 36, 20, 0x0d1118);
      for (let j = 1; j < 20; j += 3) px(g, mx + 2, my + 2 + j, 6 + (h2(j, mx0 + c.x) % 24), 1, j % 2 ? 0x5b6a90 : 0x3a4458);
      px(g, mx + 17, my + 26, 6, 5, 0x2a2e38);
      px(g, mx + 17, my + 26, 2, 5, 0x3a3e4a);
      px(g, mx + 11, my + 31, 18, 3, 0x343844);
      px(g, mx + 11, my + 31, 18, 1, 0x4a5060);
    }
  // 상판 높이가 같은 열끼리 묶어 그린다
  let dx = 0;
  while (dx < span) {
    const y = arc(dx);
    let e = dx + 1;
    while (e < span && arc(e) === y) e++;
    const x = x0 + dx;
    const w = e - dx;
    const yT = y0 + y;
    px(g, x, yT, w, 1, 0xa0a8b8);
    px(g, x, yT + 1, w, 1, 0x8a92a4);
    px(g, x, yT + 2, w, 1, 0x6a7284);
    px(g, x, yT + 3, w, 14, 0x3a4050);
    for (let s = dx; s < e; s++) if ((x0 + s) % 8 < 5) px(g, x0 + s, yT + 9, 1, 1, 0x2e3442);
    px(g, x, yT + 17, w, 1, 0x22262e);
    px(g, x, yT + 18, w, 1, 0x14161c);
    dx = e;
  }
  const leds = [0x6fd08c, 0x5b8def, 0xf2c14e];
  for (const c of consoles) {
    const off = c.x - x0;
    for (let i = 0; i < 9; i++) {
      const lx = off + 14 + i * 19;
      px(g, x0 + lx, y0 + arc(lx) + 5, 2, 2, leds[i % 3]!);
    }
    for (const l of [8, CONSOLE_W - 14]) {
      const lx = off + l;
      const ly = y0 + arc(lx) + 19;
      px(g, x0 + lx, ly, 6, 7, 0x2a2f3a);
      px(g, x0 + lx - 3, ly + 7, 12, 2, 0x3a4252);
    }
  }
}

/** 어항 뒤쪽: 수납장(문 38×8 + 손잡이), 물 세로 그라데이션 */
function drawAquariumBack(g: Graphics, a: Rect, modules: number): void {
  const F = 3;
  const cabY = a.y + a.h + F;
  const cabH = REST_SLOT.height - REST_SLOT.waterY - REST_SLOT.waterH - F;
  px(g, a.x - 4, cabY, a.w + 8, cabH, 0x2e3440);
  px(g, a.x - 4, cabY, a.w + 8, 1, 0x56607a);
  for (let dx = a.x + 2; dx < a.x + a.w - 20; dx += 42) {
    px(g, dx, cabY + 2, 38, 8, 0x343a48);
    px(g, dx + 17, cabY + 5, 4, 2, 0x6a7284);
  }
  px(g, a.x - 4, cabY + cabH - 1, a.w + 8, 1, 0x14161c);
  for (let y = 0; y < a.h; y++) px(g, a.x, a.y + y, a.w, 1, mixColor(0x1b5a7a, 0x0a2238, y / a.h));
  void modules;
}

/** 모래(3단 톤, 물결 높이 3±1.5) + 돌 */
function drawSand(g: Graphics, a: Rect, modules: number): void {
  const bottom = a.y + a.h;
  let x = a.x;
  while (x < a.x + a.w) {
    const sh = 3 + Math.round(Math.sin(x * 0.13) * 1.5);
    let e = x + 1;
    while (e < a.x + a.w && 3 + Math.round(Math.sin(e * 0.13) * 1.5) === sh) e++;
    px(g, x, bottom - sh, e - x, 1, 0xd8c49a);
    px(g, x, bottom - sh + 1, e - x, Math.max(0, sh - 2), 0xc8b48a);
    px(g, x, bottom - 1, e - x, 1, 0xb09a72);
    x = e;
  }
  for (let m = 0; m < modules; m++)
    for (const [rx, rw, rh] of ROCKS) {
      const cx = a.x + rx + m * CONSOLE_W;
      if (cx + rw > a.x + a.w) continue;
      for (let yy = -rh; yy <= 0; yy++) {
        const half = Math.floor(rw * Math.sqrt(Math.max(0, 1 - (yy * yy) / (rh * rh))));
        px(g, cx - half, bottom - 3 + yy, half * 2 + 1, 1, yy < -rh / 2 ? 0x8a8f9c : 0x6a6f7c);
      }
    }
}

/** 프레임 3px(왼쪽 밝게·오른쪽 어둡게·아래), 조명 덮개 5px + 아래 흰 띠, 유리 반사광 사선 */
function drawAquariumFront(g: Graphics, a: Rect): void {
  const F = 3;
  const x1 = a.x + a.w;
  const y1 = a.y + a.h;
  px(g, a.x - F, a.y - 6, a.w + 2 * F, 5, 0x3a4252);
  px(g, a.x - F, a.y - 6, a.w + 2 * F, 1, 0x6a7290);
  px(g, a.x - F, a.y - 2, a.w + 2 * F, 1, 0x2a2f3a);
  px(g, a.x + 4, a.y - 1, a.w - 8, 1, 0xdff4ff);
  px(g, a.x - F, a.y - 1, F, a.h + F + 1, 0x56607a);
  px(g, x1, a.y - 1, F, a.h + F + 1, 0x343c4c);
  px(g, a.x - F, y1, a.w + 2 * F, F, 0x3a4252);
  for (let y = a.y + 3; y < a.y + 18; y++) {
    const gx = Math.round(a.x + 6 + (y - a.y) * 0.6);
    px(g, gx, y, 1, 1, 0xffffff, 0.25);
    px(g, gx + 1, y, 1, 1, 0xffffff, 0.12);
  }
}

/** 물고기 한 마리 (오른쪽을 본다, 원점 = 몸 가운데): 5×3 몸 + 꼬리 + 눈 */
function drawFish(g: Graphics, col: number): void {
  px(g, -2, 0, 5, 1, col);
  px(g, -1, -1, 3, 1, col);
  px(g, -1, 1, 3, 1, shade(col, 0.8));
  px(g, -3, -1, 1, 1, shade(col, 0.85));
  px(g, -3, 1, 1, 1, shade(col, 0.85));
  px(g, -3, 0, 1, 1, shade(col, 0.7));
  px(g, 1, -1, 1, 1, 0x0b0d16);
}

/** 수경 선반 상자 3개의 x·폭, 상자 위 y */
function shelfBoxes(r: Rect): { boxY: number; bw: number; xs: number[] } {
  const boxes = 3;
  const gap = 6;
  const bw = Math.floor((r.w - 6 - gap * (boxes + 1)) / boxes);
  return { boxY: r.y + r.h - 12, bw, xs: Array.from({ length: boxes }, (_, b) => r.x + 3 + gap + b * (bw + gap)) };
}

/**
 * 수경 선반 식물 배치 (고정 시드): 상자마다 2~3포기 (예전 4포기의 약 60%),
 * 높이는 상자마다 ±2단(1단 = 잎 간격 3px) + 포기마다 ±1단.
 */
export function shelfPlants(r: Rect): { box: number; x: number; h: number }[] {
  const { boxY, bw, xs } = shelfBoxes(r);
  const maxH = Math.max(6, boxY - (r.y + 8));
  const out: { box: number; x: number; h: number }[] = [];
  xs.forEach((bx, b) => {
    const seed = h2(bx, r.y);
    const n = 2 + (seed % 2);
    const boxDh = ((seed >>> 3) % 5) - 2;
    const base = Math.round(maxH * 0.6) + boxDh * 3;
    for (let p = 0; p < n; p++) {
      const x = bx + 5 + Math.floor(((p + 0.5) * (bw - 12)) / n);
      const jitter = (h2(x, r.y) % 3) - 1;
      out.push({ box: b, x, h: Math.max(6, Math.min(maxH - 2, base + jitter * 3)) });
    }
  });
  return out;
}

/** 수경 선반: 3px 금속 프레임 + 식물등 띠 2px + 화분 상자, 잎은 2~3톤 덩어리 (점 노이즈 없음) */
export function drawShelf(g: Graphics, r: Rect): void {
  const metal = 0x4a5262;
  px(g, r.x, r.y, 3, r.h, metal);
  px(g, r.x, r.y, 1, r.h, 0x5a6478);
  px(g, r.x + r.w - 3, r.y, 3, r.h, 0x3a4252);
  px(g, r.x, r.y, r.w, 3, metal);
  px(g, r.x, r.y, r.w, 1, 0x6a7290);
  px(g, r.x + 3, r.y + 3, r.w - 6, 2, 0xd6a8ff);
  px(g, r.x + 3, r.y + 5, r.w - 6, 6, 0xd6a8ff, 0.07);
  const boardY = r.y + r.h - 4;
  px(g, r.x, boardY, r.w, 3, metal);
  px(g, r.x, boardY, r.w, 1, 0x6a7290);
  px(g, r.x, boardY + 3, r.w, 1, 0x14161c);
  const { boxY, bw, xs } = shelfBoxes(r);
  // 잎은 한 단계 어둡게, 밝은 잎(0x6fbf58)은 꼭대기에만
  const tones = [0x2f7038, 0x3f8a46, 0x4f9a4a];
  const tip = 0x6fbf58;
  // 잎 (상자 뒤로 줄기가 내려간다): 줄기 2px, 3px마다 양쪽 잎 3×2(두 톤 엇갈림), 꼭대기 덩어리 6×4
  shelfPlants(r).forEach(({ box, x: sx, h: hh }, p) => {
    const tone = tones[(p + box) % 3]!;
    const other = tones[(p + box + 1) % 3]!;
    px(g, sx, boxY - hh, 2, hh, shade(tone, 0.7));
    for (let k = 2; k < hh - 3; k += 3) {
      const odd = (k / 3 + p) % 2 === 0;
      px(g, sx - 3, boxY - k - 2, 3, 2, odd ? tone : other);
      px(g, sx + 2, boxY - k - 3, 3, 2, odd ? other : tone);
    }
    px(g, sx - 2, boxY - hh - 3, 6, 4, tone);
    px(g, sx - 1, boxY - hh - 4, 4, 1, tip);
    px(g, sx - 1, boxY - hh - 3, 3, 1, tip);
    px(g, sx - 2, boxY - hh, 6, 1, shade(tone, 0.8));
  });
  for (const bx of xs) {
    px(g, bx, boxY, bw, 8, 0x2e3440);
    px(g, bx, boxY, bw, 1, 0x56607a);
    px(g, bx + 2, boxY + 3, bw - 4, 1, 0x3a4050);
  }
}

// ─── 움직이는 그림 ──────────────────────────────────────────────

/** 빛줄기: sin((x − y·0.5)·0.09 + t·0.3) > 0.86인 사선 띠 (물 위쪽 80%만, 아래로 갈수록 옅게) */
function drawRays(g: Graphics, a: Rect, t: number): void {
  g.clear();
  const lo = 1.0353;
  const hi = 2.1063;
  const k = 0.09;
  for (let y = 0; y < a.h * 0.8; y++) {
    const wy = a.y + y;
    const alpha = 0.18 * (1 - y / a.h);
    const phi = t * 0.3;
    const n0 = Math.floor(((a.x - 0.5 * wy) * k + phi - hi) / (Math.PI * 2));
    for (let n = n0; ; n++) {
      const xs = (lo + Math.PI * 2 * n - phi) / k + 0.5 * wy;
      const xe = (hi + Math.PI * 2 * n - phi) / k + 0.5 * wy;
      if (xs > a.x + a.w) break;
      const l = Math.max(a.x, Math.ceil(xs));
      const r = Math.min(a.x + a.w, Math.floor(xe));
      px(g, l, wy, r - l, 1, 0x7fd0e8, alpha);
    }
  }
}

/** 수초: 2px 줄기(오른쪽 반은 어둡게), 4px마다 잎, 끝으로 갈수록 ±2px 흔들림 */
function drawPlants(g: Graphics, a: Rect, modules: number, t: number, reduced: boolean): void {
  g.clear();
  const bottom = a.y + a.h - 3;
  let pi = 0;
  for (let m = 0; m < modules; m++)
    for (const [ox, len, col] of PLANTS) {
      const x = a.x + ox + m * CONSOLE_W;
      pi++;
      if (x + 3 > a.x + a.w) continue;
      for (let h = 0; h < len; h++) {
        const sway = reduced ? 0 : Math.round(Math.sin(t * 0.8 + pi + h * 0.25) * (h / len) * 2);
        const y = bottom - h;
        px(g, x + sway, y, 1, 1, col);
        px(g, x + sway + 1, y, 1, 1, shade(col, 0.8));
        if (h % 4 === 2) {
          px(g, x + sway - 1, y, 1, 1, col);
          px(g, x + sway + 2, y - 1, 1, 1, col);
        }
      }
    }
}

/** 운영 보드 내용: 상태 LED 4×2 + 막대 2px 7줄(인원 비례, ±3px 흔들림), 오른쪽 초록 스파크라인(2px + 아래 1px 그림자) */
function drawBoardData(g: Graphics, b: Rect, info: RestInfo, t: number, reduced: boolean): void {
  g.clear();
  const max = Math.max(0, ...info.counts);
  const geo = boardGeom(b.w);
  BOARD_ROWS.forEach((kind, i) => {
    const c = STATUS_COLORS[kind];
    const y = b.y + 7 + i * 4;
    px(g, b.x + 8, y, 4, 2, c);
    const len = barLength(info.counts[i] ?? 0, max, geo.barMax);
    const sway = len > 0 && !reduced ? Math.round(Math.sin(t * 0.4 + i) * 3) : 0;
    px(g, b.x + geo.barX, y, Math.max(len > 0 ? 1 : 0, len + sway), 2, mixColor(0x0b1018, c, 0.6));
  });
  const x0 = b.x + geo.sparkX;
  const sparkW = geo.sparkW;
  const base = b.y + 30;
  const hist = info.history;
  for (let sx = 0; sx < sparkW; sx++) {
    // 기록(최근 1분)을 폭에 펼치고, 3px/s로 흐르는 잔물결을 얹는다
    const f = hist.length > 1 ? (sx / (sparkW - 1)) * (hist.length - 1) : 0;
    const i0 = Math.floor(f);
    const v0 = hist[i0] ?? 0;
    const v1 = hist[Math.min(hist.length - 1, i0 + 1)] ?? v0;
    const v = v0 + (v1 - v0) * (f - i0);
    const ripple = reduced ? 0 : Math.round(Math.sin((sx + t * 3) * 0.5) * 1);
    const y = base - Math.round(v * 14) + ripple;
    px(g, x0 + sx, y, 1, 2, 0x6fd08c);
    px(g, x0 + sx, y + 2, 1, 1, 0x2f6a3c);
  }
}
