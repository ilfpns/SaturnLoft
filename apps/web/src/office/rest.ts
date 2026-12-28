import { Container, Graphics } from 'pixi.js';
import type { AgentKind } from '@oma/shared';
import { mixColor, shade, STATION, STATUS_COLORS } from './palette.ts';
import type { Rect } from './layout.ts';
import { arcY, CONSOLE_SEATS, CONSOLE_W, REST_SLOT, type ConsoleModule, type Station } from './station.ts';

/**
 * 휴식 구역 = 관제 모듈 (brief-3 v3.3 §3-1): 운영 보드(첫 모듈) · 곡선 콘솔(자리 2) · 하나로 이어진 어항,
 * 아래 남는 칸은 줄마다 다른 정거장 장비 (brief-11 A: 사물함 → 화물·연료 셀 → 생명 유지 탱크 → 작업대).
 * 한 칸(68)보다 낮게 남는 자리는 낮은 화물 상자만, 40 미만이면 비운다 (눌린 사물함 금지).
 * 고정 그림은 한 번만 그리고, 움직이는 것(보드 막대·그래프, 빛줄기, 수초, 물고기, 물방울, 장비 불빛·액면·게이지)은 각자의 작은 레이어만 갱신한다.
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
  private readonly equipAnim = new Graphics();
  private readonly warnLeds = new Graphics();
  private readonly equipSlots: EquipSlot[];
  private drawn = { board: '', rays: '', plants: '', equip: '-' };

  constructor(private readonly st: Station) {
    this.root.eventMode = 'none';
    const back = new Graphics();
    const first = st.consoles[0]!;
    drawOpsBoard(back, st.opsBoard, first.y);
    drawConsoles(back, st.consoles);
    this.equipSlots = equipSlots(st.shelves);
    for (const s of this.equipSlots) {
      drawEquip(back, s);
      if (s.kind === 'lockers') drawWarnLed(this.warnLeds, s);
    }
    const a = st.aquarium;
    drawAquariumBack(back, a, st.consoles.length);
    this.root.addChild(back, this.board, this.equipAnim, this.warnLeds);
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
    // 장비: 노란 사물함 등은 밝기만, 액면·게이지는 1px 값이 바뀔 때만 다시 그린다
    if (this.equipSlots.length > 0) {
      this.warnLeds.alpha = warnAlpha(tSec, reduced);
      const waves = equipWaves(this.equipSlots, tSec, reduced);
      const equipKey = waves.join(',');
      if (equipKey !== this.drawn.equip) {
        this.drawn.equip = equipKey;
        drawEquipAnim(this.equipAnim, this.equipSlots, waves);
      }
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

// ─── 휴식 구역 아래 남는 칸: 정거장 장비 (brief-11 A) ─────────────────

/** 줄마다 이 순서로 돈다 (인덱스 = 남는 칸 번호 % 4, 위에서부터 0) */
export const EQUIP_KINDS = ['lockers', 'cargo', 'tanks', 'bench'] as const;
export type EquipKind = (typeof EQUIP_KINDS)[number];

export function equipKind(row: number): EquipKind {
  return EQUIP_KINDS[((row % 4) + 4) % 4]!;
}

/** 칸 종류: 순환 장비 4개 + 한 칸보다 낮게 남은 자리의 낮은 화물 상자 줄 */
export type SlotKind = EquipKind | 'crates';
/** 장비 한 칸 = 책상 한 줄 높이 (native) */
export const SLOT_H = 68;
/** 남은 자리가 이보다 낮으면 아무것도 두지 않는다 (낮은 상자 줄의 최소 높이) */
export const LOW_MIN_H = 40;

/** 장비 색 (brief-11 §3-2 = 시안 filler.html 값). 팔레트에 같은 값이 있으면 그 이름을 쓴다 */
const EQ = {
  frame: STATION.boltMid,
  frameHi: STATION.galleyTop,
  frameLo: STATION.walkway,
  gap: 0x1c2029,
  lockerBody: STATION.pipe,
  lockerHi: STATION.frameLight,
  lockerLo: 0x262c38,
  lockerLine: STATION.cableTray,
  handle: 0x8a92a4,
  ledOn: 0x6fcf6a,
  ledWarn: STATION.doorLedOpen,
  crates: [
    [0x4a5a7a, 0x6a7a9a],
    [0x5a4a6a, 0x7a6a8a],
    [0x3f5a52, 0x5f7a72],
  ] as const,
  label: 0xe8eaee,
  pallet: 0x3a3220,
  tape: STATION.doorLedOpen,
  rack: STATION.cableTray,
  glass: 0x1a1e26,
  fuel: 0x7fd8ff,
  fuelHi: 0xc9f0ff,
  pipe: 0x3a404c,
  pipeHi: 0x565e70,
  tankHi: STATION.benchTop,
  tankLo: STATION.cableTray,
  gaugeWin: STATION.deckSeam,
  gauges: [0x6fcf6a, 0x7fd8ff, 0xc8a8ff] as const,
  benchTop: 0x8a92a4,
  benchHi: 0xa0a8b8,
  benchLo: STATION.panelRivet,
  benchLeg: STATION.benchFront,
  tools: [STATION.doorLedOpen, 0x7fd8ff, 0xe0533f] as const,
  pot: 0x5a4a6a,
  potHi: 0x7a6a8a,
  potLo: 0x3a2f46,
  leafDark: 0x2f6b3a,
  leaf: 0x3f8a46,
  leafLight: 0x5fb85a,
  leafShine: 0x7fd07a,
} as const;

/** 반복 단위 간격: 사물함 26, 연료 셀 13, 탱크 54 */
export const LOCKER_PITCH = 26;
export const CELL_PITCH = 13;
export const TANK_PITCH = 54;
/** 화물 줄 왼쪽 상자 묶음(팔레트) 폭과 랙까지 간격 */
const CARGO_W = 70;
const CARGO_GAP = 20;
/** 작업대 줄: 작업대 → 간격 24 → 화분 26 */
const POT_GAP = 24;
const POT_W = 26;

export function lockerCount(w: number): number {
  return Math.max(1, Math.floor((w - 24) / LOCKER_PITCH));
}
/** 탱크 수: 탱크 줄 폭(= 개수 × 54 − 18)이 좌우 여백 6 안에 들어가는 만큼 (모듈 하나 174 → 3, 시안과 같음) */
export function tankCount(w: number): number {
  return Math.max(1, Math.floor((w - 12 + 18) / TANK_PITCH));
}
/** 낮은 상자 줄: 팔레트(70) 묶음 수, 사이 간격 20, 좌우 여백 6 */
export function palletCount(w: number): number {
  return Math.max(1, Math.floor((w - 12 + CARGO_GAP) / (CARGO_W + CARGO_GAP)));
}
/** 연료 셀 수: 랙 폭(= 셀 × 13 + 5)이 상자 묶음 오른쪽 남는 폭(좌우 여백 6)에 들어가게 */
export function fuelCellCount(w: number): number {
  return Math.max(1, Math.floor((w - 12 - CARGO_W - CARGO_GAP - 5) / CELL_PITCH));
}
export function benchLength(w: number): number {
  return Math.round(w * 0.55);
}

/** 같은 줄(y)의 모듈별 칸을 하나로 합친다 (위에서부터). 장비는 줄 전체 폭에 맞춰 반복 단위 개수로 채운다 */
export function equipRows(shelves: readonly Rect[]): Rect[] {
  const byY = new Map<number, Rect>();
  for (const s of shelves) {
    const r = byY.get(s.y);
    if (!r) {
      byY.set(s.y, { ...s });
      continue;
    }
    const x1 = Math.max(r.x + r.w, s.x + s.w);
    r.x = Math.min(r.x, s.x);
    r.w = x1 - r.x;
    r.h = Math.max(r.h, s.h);
  }
  return [...byY.values()].sort((a, b) => a.y - b.y);
}

export interface EquipSlot {
  r: Rect;
  /** 순환 인덱스 (위에서부터 0). 낮은 상자 줄은 마지막 장비 줄 다음 번호 */
  row: number;
  kind: SlotKind;
}

/**
 * 장비 칸 목록. 줄이 모두 68 이상이면 줄마다 순환 장비 그대로.
 * 한 칸(68)보다 낮은 줄이 있으면 (= 사물함이 눌려 보이는 경우) 전체 높이를 위에서부터 68 칸으로 다시 나누고,
 * 맨 아래 남는 자리가 40 이상이면 낮은 화물 상자 줄, 40 미만이면 비워 둔다.
 */
export function equipSlots(shelves: readonly Rect[]): EquipSlot[] {
  const rows = equipRows(shelves);
  if (rows.every((r) => r.h >= SLOT_H)) return rows.map((r, row) => ({ r, row, kind: equipKind(row) }));
  const first = rows[0]!;
  const last = rows[rows.length - 1]!;
  const x = Math.min(...rows.map((r) => r.x));
  const w = Math.max(...rows.map((r) => r.x + r.w)) - x;
  const top = first.y;
  const bottom = last.y + last.h;
  const gap = 1;
  const full = Math.max(0, Math.min(rows.length, Math.floor((bottom - top + gap) / (SLOT_H + gap))));
  const out: EquipSlot[] = Array.from({ length: full }, (_, row) => ({ r: { x, y: top + row * (SLOT_H + gap), w, h: SLOT_H }, row, kind: equipKind(row) }));
  const y = top + full * (SLOT_H + gap);
  if (bottom - y >= LOW_MIN_H) out.push({ r: { x, y, w, h: bottom - y }, row: full, kind: 'crates' });
  return out;
}

export interface EquipLayout {
  kind: SlotKind;
  /** 반복 단위 x (사물함·연료 셀·탱크·팔레트), 작업대 줄은 [작업대, 화분] */
  xs: number[];
  /** 그림이 차지하는 가로 범위 */
  left: number;
  right: number;
}

/** 칸 하나의 장비 배치: 가운데 정렬, 늘이기 없이 반복 단위 개수만 바꾼다 */
export function equipLayout(r: Rect, row: number, kind: SlotKind = equipKind(row)): EquipLayout {
  const at = (span: number) => r.x + Math.floor((r.w - span) / 2);
  if (kind === 'lockers') {
    const n = lockerCount(r.w);
    const span = n * LOCKER_PITCH - 2;
    const x0 = at(span);
    return { kind, xs: Array.from({ length: n }, (_, i) => x0 + i * LOCKER_PITCH), left: x0, right: x0 + span };
  }
  if (kind === 'cargo') {
    const n = fuelCellCount(r.w);
    const span = CARGO_W + CARGO_GAP + n * CELL_PITCH + 5;
    const x0 = at(span);
    const rx = x0 + CARGO_W + CARGO_GAP;
    return { kind, xs: Array.from({ length: n }, (_, i) => rx + 6 + i * CELL_PITCH), left: x0, right: x0 + span };
  }
  if (kind === 'crates') {
    const n = palletCount(r.w);
    const step = CARGO_W + CARGO_GAP;
    const span = n * step - CARGO_GAP;
    const x0 = at(span);
    return { kind, xs: Array.from({ length: n }, (_, i) => x0 + i * step), left: x0, right: x0 + span };
  }
  if (kind === 'tanks') {
    const n = tankCount(r.w);
    const span = n * TANK_PITCH - 18;
    const x0 = at(span);
    // 배관은 칸 폭 전체 (좌우 여백 6)
    return { kind, xs: Array.from({ length: n }, (_, i) => x0 + i * TANK_PITCH), left: r.x + 6, right: r.x + r.w - 6 };
  }
  const len = benchLength(r.w);
  const span = len + POT_GAP + POT_W;
  const x0 = at(span);
  return { kind, xs: [x0, x0 + len + POT_GAP], left: x0, right: x0 + span };
}

/** 연료 셀 채움 비율 (셀마다 다르게, 고정) */
const FILLS = [0.37, 0.76, 0.5, 0.89, 0.63, 0.45, 0.82] as const;
/** 탱크 게이지 길이 (창 안쪽 10 중) */
const GAUGE_LENS = [9, 6, 10, 7, 8] as const;

/** 칸 안으로 잘라서 그린다 (칸이 68보다 낮으면 위쪽이 잘린다) */
function clipPx(g: Graphics, r: Rect): (x: number, y: number, w: number, h: number, c: number, alpha?: number) => void {
  return (x, y, w, h, c, alpha = 1) => {
    const y0 = Math.max(y, r.y);
    px(g, x, y0, w, Math.min(y + h, r.y + r.h) - y0, c, alpha);
  };
}

/** 1px 테두리 상자: 어두운 테두리, 몸, 위·왼쪽 하이라이트 */
function box(R: ReturnType<typeof clipPx>, x: number, y: number, w: number, h: number, body: number, hi: number, lo: number): void {
  R(x, y, w, h, lo);
  R(x + 1, y + 1, w - 2, h - 2, body);
  R(x + 1, y + 1, w - 2, 1, hi);
  R(x + 1, y + 1, 1, h - 2, hi);
}

/** 사물함 높이 (칸 높이 68이면 52) */
function lockerH(r: Rect): number {
  return Math.max(16, Math.min(52, r.h - 16));
}
/** 상태등 y: 사물함 아래에서 10 위, 낮은 칸(사물함 < 36)은 4 위 */
function lockerLedY(r: Rect): number {
  const lh = lockerH(r);
  return r.y + r.h - 8 - (lh >= 36 ? 10 : 4);
}
/** 생명 유지 탱크: 시안 크기 36×28, 아래는 바닥선 (칸 아래 − 8, 사물함·작업대와 같은 선) */
export const TANK_W = 36;
export const TANK_H = 28;
export function tankTop(r: Rect): number {
  return r.y + r.h - 8 - TANK_H;
}
/** 노란 상태등은 한 칸만 (세 번째) */
function warnLocker(n: number): number {
  return Math.min(2, n - 1);
}

/** 장비 고정 그림 (움직이는 상태등·액체·게이지는 drawEquipAnim) */
export function drawEquip(g: Graphics, slot: EquipSlot): void {
  const { r, row } = slot;
  const L = equipLayout(r, row, slot.kind);
  const R = clipPx(g, r);
  const b = r.y + r.h;
  const oy = b - 68; // 시안 좌표 기준 (칸 높이 68)
  if (L.kind === 'lockers') {
    const lh = lockerH(r);
    const ly = b - 8 - lh;
    const warn = warnLocker(L.xs.length);
    L.xs.forEach((x, i) => {
      box(R, x, ly, 24, lh, EQ.lockerBody, EQ.lockerHi, EQ.lockerLo);
      if (lh >= 36) {
        R(x + 3, ly + 6, 18, 1, EQ.lockerLine);
        R(x + 3, ly + lh - 14, 18, 1, EQ.lockerLine);
        for (let v = 0; v < 3; v++) R(x + 6, ly + 10 + v * 3, 12, 1, EQ.gap);
      } else for (let v = 0; v < 2; v++) R(x + 6, ly + 4 + v * 3, 12, 1, EQ.gap);
      R(x + 19, ly + Math.floor(lh / 2) - (lh >= 36 ? 4 : 2), 2, lh >= 36 ? 6 : 4, EQ.handle);
      if (i !== warn) R(x + 4, lockerLedY(r), 2, 2, EQ.ledOn);
    });
    return;
  }
  const crate = (x: number, y: number, w: number, h: number, k: number) => {
    if (y < r.y) return; // 잘린 상자는 그리지 않는다
    const [c, hi] = EQ.crates[k % EQ.crates.length]!;
    box(R, x, y, w, h, c, hi, EQ.gap);
    R(x + 2, y + Math.floor(h / 2), w - 4, 1, EQ.gap);
    R(x + 4, y + 4, 8, 3, EQ.label);
  };
  const pallet = (x: number) => {
    R(x, oy + 58, CARGO_W, 4, EQ.pallet);
    R(x, oy + 62, CARGO_W, 2, EQ.tape);
  };
  if (L.kind === 'crates') {
    // 낮은 상자 줄: 팔레트마다 아래 상자 2개만 (위 상자·연료 랙 없음), 색은 팔레트마다 한 칸씩 밀린다
    L.xs.forEach((x, i) => {
      pallet(x);
      crate(x + 2, oy + 34, 30, 24, i);
      crate(x + 34, oy + 34, 34, 24, i + 1);
    });
    return;
  }
  if (L.kind === 'cargo') {
    const cx = L.left;
    pallet(cx);
    crate(cx + 2, oy + 34, 30, 24, 0);
    crate(cx + 34, oy + 34, 34, 24, 1);
    crate(cx + 12, oy + 12, 34, 22, 2);
    const rx = cx + CARGO_W + CARGO_GAP;
    const rackTop = Math.max(oy + 10, r.y + 2);
    box(R, rx, rackTop, L.right - rx, oy + 60 - rackTop, EQ.rack, EQ.frame, EQ.frameLo);
    for (const x of L.xs) R(x, rackTop + 6, 9, oy + 54 - rackTop - 6, EQ.glass);
    return;
  }
  if (L.kind === 'tanks') {
    // 탱크는 시안 크기 36×28 그대로, 바닥선(칸 아래 − 8)에 놓는다. 배관은 탱크 윗면 기준 (위 18·6) → 짧은 관으로 붙는다
    const ty = tankTop(r);
    R(L.left, ty - 18, L.right - L.left, 4, EQ.pipe);
    R(L.left, ty - 18, L.right - L.left, 1, EQ.pipeHi);
    R(L.left, ty - 6, L.right - L.left, 3, EQ.pipe);
    for (const x of L.xs) {
      R(x + 14, ty - 22, 6, 12, EQ.tankLo);
      R(x + 16, ty - 6, 4, 6, EQ.pipe);
      box(R, x, ty, TANK_W, TANK_H, EQ.frame, EQ.tankHi, EQ.tankLo);
      R(x + 4, ty + 6, 28, 1, EQ.tankLo);
      R(x + 4, ty + TANK_H - 6, 28, 1, EQ.tankLo);
      R(x + 12, ty + 10, 12, 8, EQ.gaugeWin);
    }
    return;
  }
  // 작업대 + 공구 + 로봇 팔, 오른쪽 끝에 화분 하나 (잎 3톤 덩어리)
  const [bx, potX] = L.xs as [number, number];
  const len = potX - POT_GAP - bx;
  box(R, bx, oy + 36, len, 8, EQ.benchTop, EQ.benchHi, EQ.benchLo);
  R(bx + 4, oy + 44, 6, 16, EQ.benchLeg);
  R(bx + len - 10, oy + 44, 6, 16, EQ.benchLeg);
  R(bx + 12, oy + 30, 26, 6, EQ.rack);
  R(bx + 14, oy + 31, 4, 4, EQ.tools[0]);
  R(bx + 20, oy + 31, 6, 4, EQ.tools[1]);
  R(bx + 28, oy + 32, 6, 3, EQ.tools[2]);
  R(bx + 54, oy + 30, 8, 6, EQ.frame);
  R(bx + 57, oy + 14, 3, 16, EQ.frameHi);
  R(bx + 57, oy + 14, 18, 3, EQ.frameHi);
  R(bx + 74, oy + 14, 4, 6, EQ.tools[0]);
  R(bx + 75, oy + 20, 2, 3, EQ.gap);
  box(R, potX, oy + 46, POT_W, 14, EQ.pot, EQ.potHi, EQ.potLo);
  const leaves: readonly [number, number, number, number, number][] = [
    [4, 30, 10, 10, EQ.leafDark],
    [12, 24, 12, 12, EQ.leaf],
    [-2, 36, 10, 9, EQ.leaf],
    [16, 34, 10, 10, EQ.leafDark],
    [8, 34, 10, 10, EQ.leafLight],
    [16, 26, 6, 5, EQ.leafShine],
    [4, 32, 4, 3, EQ.leafShine],
  ];
  for (const [x, y, w, h, c] of leaves) R(potX + x, oy + y, w, h, c);
}

/** 움직임 값 (brief-11 §3-3): 연료 액면 4초 · 게이지 6초 주기 ±1px. reduced면 0 */
export function equipWave(i: number, tSec: number, periodSec: number, reduced: boolean): number {
  if (reduced) return 0;
  return Math.round(Math.sin((tSec / periodSec) * Math.PI * 2 + i * 1.3));
}
/** 노란 사물함 등 밝기: 2.4초 주기 1 ↔ 0.55 (reduced면 1) */
export function warnAlpha(tSec: number, reduced: boolean): number {
  if (reduced) return 1;
  return 0.775 + 0.225 * Math.cos((tSec / 2.4) * Math.PI * 2);
}

/** 노란 상태등 2×2 하나 (사물함 줄마다, 밝기는 alpha로만) */
function drawWarnLed(g: Graphics, { r, row }: EquipSlot): void {
  const L = equipLayout(r, row, 'lockers');
  const x = L.xs[warnLocker(L.xs.length)]!;
  px(g, x + 4, lockerLedY(r), 2, 2, EQ.ledWarn);
}

/** 줄 순서대로 연료 셀(4초)·게이지(6초)의 ±1px 값 */
function equipWaves(slots: readonly EquipSlot[], t: number, reduced: boolean): number[] {
  const out: number[] = [];
  slots.forEach(({ r, row, kind }) => {
    const L = equipLayout(r, row, kind);
    if (L.kind === 'cargo' || L.kind === 'tanks') for (let i = 0; i < L.xs.length; i++) out.push(equipWave(out.length, t, L.kind === 'cargo' ? 4 : 6, reduced));
  });
  return out;
}

/** 연료 액체(표면 1px 하이라이트 포함)와 탱크 게이지 막대 */
function drawEquipAnim(g: Graphics, slots: readonly EquipSlot[], waves: readonly number[]): void {
  g.clear();
  let k = 0;
  slots.forEach(({ r, row, kind }) => {
    const L = equipLayout(r, row, kind);
    const b = r.y + r.h;
    const oy = b - 68;
    if (L.kind === 'cargo') {
      const top = Math.max(oy + 10, r.y + 2) + 6;
      const cellH = oy + 54 - top;
      L.xs.forEach((x, i) => {
        const f = FILLS[(i + row) % FILLS.length]!;
        const lvl = Math.max(2, Math.min(cellH - 1, Math.round(cellH * f) + (waves[k++] ?? 0)));
        px(g, x + 1, oy + 54 - lvl, 7, lvl, EQ.fuel);
        px(g, x + 2, oy + 54 - lvl, 1, lvl, EQ.fuelHi);
        px(g, x + 1, oy + 54 - lvl, 7, 1, EQ.fuelHi);
      });
    } else if (L.kind === 'tanks') {
      const gy = tankTop(r) + 11;
      L.xs.forEach((x, i) => {
        const len = Math.max(1, Math.min(10, GAUGE_LENS[(i + row) % GAUGE_LENS.length]! + (waves[k++] ?? 0)));
        px(g, x + 13, gy, len, 6, EQ.gauges[i % 3]!);
      });
    }
  });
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
