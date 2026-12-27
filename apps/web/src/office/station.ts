/**
 * 정거장 오피스 배치 (순수 함수). 모든 좌표는 정거장 논리 px, (0,0) = 헐 바깥 왼쪽 위.
 * 방은 화면이 아니라 에이전트 수에 맞춘다: 왼쪽부터 입구(에어록) · 작업 모듈 · 라운지 · 커피 바.
 * 남는 화면은 정거장 밖 우주다.
 */
import type { Rect } from './layout.ts';
import type { Pt, RouteInput } from './walk.ts';

/** 헐 테두리 두께 */
export const HULL = 6;
/** 책상 칸 (책상 84 + 사이 8) */
export const CELL = 92;
export const DESK_W = 84;
/** 뒷벽 높이 (천장 띠 포함) */
export const WALL_H = 124;
export const CEIL_H = 8;
/** 벽 아래 → 첫 책상 줄(상판 선) */
export const ROW0 = 42;
export const ROW_PITCH = 70;
/** 마지막 책상 줄 아래 여백 (앞판·다리 포함) */
export const FLOOR_BOTTOM = 30;
/** 입구 모듈 (에어록 문 + 통신 패널) */
export const ENTRY_W = 44;
/** 작업 모듈 좌우 여백 */
export const WORK_PAD = 8;
/** 라운지·커피 바는 고정 폭 */
export const LOUNGE_W = 156;
export const BAR_W = 120;
/** 책상 열이 아닌 폭 전부 (헐·입구·여백·라운지·커피 바) */
export const FIXED_W = 2 * HULL + ENTRY_W + 2 * WORK_PAD + LOUNGE_W + BAR_W;
export const MIN_COLS = 3;
export const MAX_COLS = 8;
export const MIN_ROWS = 2;
/** 배율 후보 (큰 것부터) */
export const SCALES = [4, 3, 2] as const;
/** 배율·열 수를 올릴 때만 두는 여유 (CSS px) — 경계에서 왔다 갔다 하지 않게 */
export const FIT_SLACK = 16;
/** 소파 묶음 하나의 높이 (바닥이 길어지면 묶음이 늘어난다) */
export const LOUNGE_UNIT_H = 140;
export const SOFA_SEATS = 3;
/** offline 별자리 칸 */
export const OUTSIDE_PITCH = 40;

/** 책상 칸 안 기준점 (책상 왼쪽, 상판 선 기준) */
export const DESK_GEOM = {
  /** 중심별 (앉은 자리) */
  core: { x: 41, y: -17 },
  /** 듀얼 모니터 (24×17) */
  monitors: [
    { x: 4, y: -24, w: 24, h: 17 },
    { x: 54, y: -24, w: 24, h: 17 },
  ],
  /** 화면 (모니터 안쪽) */
  screens: [
    { x: 6, y: -22, w: 20, h: 13 },
    { x: 56, y: -22, w: 20, h: 13 },
  ],
  chair: { x: 26, y: -28, w: 22, h: 20 },
  /** 명패 가운데 (앞판) */
  label: { x: 42, y: 5 },
  /** 클릭 영역 (의자 위 ~ 다리) */
  hit: { x: 0, y: -30, w: DESK_W, h: 48 },
} as const;

export function floorHeight(rows: number): number {
  return ROW0 + (Math.max(MIN_ROWS, rows) - 1) * ROW_PITCH + FLOOR_BOTTOM;
}

export function stationSize(cols: number, rows: number): { w: number; h: number } {
  return { w: FIXED_W + cols * CELL, h: 2 * HULL + WALL_H + floorHeight(rows) };
}

/** 작업 모듈 열 수: clamp(3, 8, floor((화면너비/배율 − 고정 폭) / 92)) */
export function colsFor(viewW: number, scale: number): number {
  return Math.max(MIN_COLS, Math.min(MAX_COLS, Math.floor((viewW / scale - FIXED_W) / CELL)));
}

/** 에이전트 수로 정한 열 상한: 두 줄을 채우는 만큼 (작은 팀은 작업 모듈이 넓게 비지 않게) */
export function colsCap(desks: number): number {
  return Math.max(MIN_COLS, Math.ceil(desks / MIN_ROWS));
}

/** 줄 수 = max(2, ceil(책상 수 / cols)) */
export function rowsFor(desks: number, cols: number): number {
  return Math.max(MIN_ROWS, Math.ceil(desks / cols));
}

export interface StationFit {
  scale: number;
  cols: number;
  rows: number;
  width: number;
  height: number;
  /** s=2에서도 넘쳐서 스크롤이 필요한가 */
  overflow: boolean;
}

/**
 * 화면(CSS px) + 책상 수 → 배율·열·줄. 열은 화면 폭으로 정하되 colsCap(책상 수)를 넘지 않는다.
 * 배율 = 정거장 전체(헐 포함)가 들어가는 가장 큰 s ∈ {4,3,2}. s=2에서도 넘치면 s=2 (스크롤).
 * prev를 주면 올릴 때만 FIT_SLACK 여유를 요구한다 (내릴 때는 바로).
 */
export function stationFit(availW: number, availH: number, desks: number, prev?: { scale: number; cols: number }): StationFit {
  const W = Math.max(1, availW);
  const H = Math.max(1, availH);
  const at = (s: number, w: number, h: number) => {
    let cols = colsFor(w, s);
    if (prev && prev.scale === s && cols > prev.cols) cols = Math.max(prev.cols, colsFor(w - FIT_SLACK, s));
    cols = Math.min(cols, colsCap(desks));
    const rows = rowsFor(desks, cols);
    const size = stationSize(cols, rows);
    return { scale: s, cols, rows, width: size.w, height: size.h, fits: size.w * s <= w && size.h * s <= h };
  };
  for (const s of SCALES) {
    const up = prev && s > prev.scale;
    const c = at(s, up ? W - FIT_SLACK : W, up ? H - FIT_SLACK : H);
    if (c.fits) return { scale: s, cols: c.cols, rows: c.rows, width: c.width, height: c.height, overflow: false };
  }
  const c = at(2, W, H);
  return { scale: 2, cols: c.cols, rows: c.rows, width: c.width, height: c.height, overflow: true };
}

/** 정거장을 화면 가운데에 놓는 오프셋 (넘치면 0) */
export function stationOffset(avail: number, size: number, scale: number): number {
  return Math.max(0, Math.floor((avail - size * scale) / 2));
}

export interface DeskSlot {
  index: number;
  col: number;
  row: number;
  /** 책상 왼쪽 x, 상판 선 y */
  x: number;
  y: number;
  /** 앉은 중심별 */
  seat: Pt;
  /** 이 줄 바로 위 통로 y */
  corridorY: number;
}

export interface LoungeSeat {
  /** 앉은 중심별 */
  x: number;
  y: number;
  /** 소파 앞 통로 y */
  frontY: number;
}

export interface SofaUnit {
  /** 소파 왼쪽 위 */
  x: number;
  y: number;
  w: number;
}

export type SlotKind = 'stools' | 'highTable' | 'plant';

export interface PropSlot {
  kind: SlotKind;
  x: number;
  y: number;
}

export interface Hotspots {
  whiteboard: Rect;
  gitScreen: Rect;
  rack: Rect;
  airlock: Rect;
  comms: Rect;
}

export interface Station {
  cols: number;
  rows: number;
  width: number;
  height: number;
  /** 헐 안쪽 */
  inner: Rect;
  /** 벽 아래 = 바닥 시작 y */
  floorY: number;
  entry: Rect;
  work: Rect;
  lounge: Rect;
  bar: Rect;
  windows: Rect[];
  /** 펜던트 조명 x (작업 열마다) */
  pendants: number[];
  desks: DeskSlot[];
  sofas: SofaUnit[];
  loungeSeats: LoungeSeat[];
  props: PropSlot[];
  hotspots: Hotspots;
  /** 작업 모듈과 라운지 사이 세로 통로 x */
  aisleX: number;
  /** offline 별자리 자리: 창 안 먼저, 모자라면 정거장 밖 (아래) */
  outside: Pt[];
  /** 창 안 자리 수 (outside 앞부분) */
  windowSlots: number;
}

/** 창 영역 안 OUTSIDE_PITCH 격자 */
function windowSlots(windows: readonly Rect[]): Pt[] {
  const out: Pt[] = [];
  for (const w of windows) {
    const nx = Math.max(1, Math.floor((w.w - 8) / OUTSIDE_PITCH));
    const ny = Math.max(1, Math.floor((w.h - 8) / OUTSIDE_PITCH));
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) out.push({ x: Math.round(w.x + ((i + 0.5) * w.w) / nx), y: Math.round(w.y + ((j + 0.5) * w.h) / ny) });
  }
  return out;
}

/**
 * 정거장 배치. cols·rows는 stationFit에서, desks = 책상을 받는 에이전트 수.
 * outsideNeeded = offline 수 (창 자리가 모자라면 정거장 아래 우주에 줄을 더한다).
 */
export function computeStation(cols: number, rows: number, outsideNeeded = 0): Station {
  const { w: width, h: height } = stationSize(cols, rows);
  const inner = { x: HULL, y: HULL, w: width - 2 * HULL, h: height - 2 * HULL };
  const floorY = HULL + WALL_H;
  const fh = floorHeight(rows);
  const entry = { x: HULL, y: HULL, w: ENTRY_W, h: inner.h };
  const work = { x: entry.x + entry.w, y: HULL, w: 2 * WORK_PAD + cols * CELL, h: inner.h };
  const lounge = { x: work.x + work.w, y: HULL, w: LOUNGE_W, h: inner.h };
  const bar = { x: lounge.x + lounge.w, y: HULL, w: BAR_W, h: inner.h };

  // 통창: 작업 모듈 벽 (창 하나 ~140px)
  const winArea = { x: work.x + 10, w: work.w - 20 };
  const n = Math.max(1, Math.round(winArea.w / 140));
  const gap = 14;
  const ww = Math.floor((winArea.w - gap * (n - 1)) / n);
  const windows: Rect[] = [];
  for (let i = 0; i < n; i++) windows.push({ x: winArea.x + i * (ww + gap), y: HULL + 18, w: ww, h: 82 });

  const desks: DeskSlot[] = [];
  const pendants: number[] = [];
  for (let c = 0; c < cols; c++) pendants.push(work.x + WORK_PAD + c * CELL + CELL / 2);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = work.x + WORK_PAD + c * CELL + (CELL - DESK_W) / 2;
      const y = floorY + ROW0 + r * ROW_PITCH;
      desks.push({ index: r * cols + c, col: c, row: r, x, y, seat: { x: x + DESK_GEOM.core.x, y: y + DESK_GEOM.core.y }, corridorY: y - 40 });
    }
  }

  // 라운지: 소파 묶음 (바닥 길이에 따라 1개 이상)
  const units = Math.max(1, Math.floor((fh - 6) / LOUNGE_UNIT_H));
  const sofas: SofaUnit[] = [];
  const loungeSeats: LoungeSeat[] = [];
  for (let k = 0; k < units; k++) {
    const sy = floorY + 54 + k * LOUNGE_UNIT_H;
    const sofa = { x: lounge.x + 22, y: sy, w: 112 };
    sofas.push(sofa);
    for (let i = 0; i < SOFA_SEATS; i++) loungeSeats.push({ x: sofa.x + 24 + i * 32, y: sy + 8, frontY: sy + 44 });
  }

  // 커피 바 바닥: 카운터 앞 스툴, 그 아래 하이 테이블 (묶음마다)
  const props: PropSlot[] = [{ kind: 'stools', x: bar.x + 12, y: floorY + 6 }];
  for (let k = 0; k < units; k++) props.push({ kind: 'highTable', x: bar.x + 30, y: floorY + 70 + k * LOUNGE_UNIT_H });
  // 입구 바닥: 화분 하나
  props.push({ kind: 'plant', x: entry.x + 18, y: floorY + fh - 40 });

  const hotspots: Hotspots = {
    whiteboard: { x: lounge.x + 8, y: HULL + 24, w: 70, h: 42 },
    gitScreen: { x: lounge.x + 88, y: HULL + 28, w: 58, h: 34 },
    rack: { x: bar.x + bar.w - 30, y: floorY - 62, w: 24, h: 66 },
    airlock: { x: entry.x + 7, y: floorY - 60, w: 30, h: 60 },
    comms: { x: entry.x + 10, y: HULL + 20, w: 24, h: 30 },
  };

  const inWindows = windowSlots(windows);
  const outside = [...inWindows];
  for (let k = 0; outside.length < outsideNeeded; k++) {
    const per = Math.max(1, Math.floor((width - 16) / OUTSIDE_PITCH));
    outside.push({ x: 8 + OUTSIDE_PITCH / 2 + (k % per) * OUTSIDE_PITCH, y: height + 28 + Math.floor(k / per) * OUTSIDE_PITCH });
  }

  return {
    cols,
    rows,
    width,
    height,
    inner,
    floorY,
    entry,
    work,
    lounge,
    bar,
    windows,
    pendants,
    desks,
    sofas,
    loungeSeats,
    props,
    hotspots,
    aisleX: work.x + work.w - 5,
    outside,
    windowSlots: inWindows.length,
  };
}

/** 정거장 + 바깥 별자리 줄까지 담는 높이 (스크롤 범위) */
export function contentHeight(st: Station, outsideUsed: number): number {
  if (outsideUsed <= st.windowSlots) return st.height;
  const last = st.outside[Math.min(outsideUsed, st.outside.length) - 1];
  return Math.max(st.height, (last?.y ?? 0) + OUTSIDE_PITCH / 2 + 4);
}

// ─── 자리 (위치 = 상태) ───────────────────────────────────────────

export type Place = { kind: 'desk'; desk: number } | { kind: 'lounge'; seat: number } | { kind: 'outside'; slot: number };

export function placeKey(p: Place): string {
  return p.kind === 'desk' ? `d${p.desk}` : p.kind === 'lounge' ? `l${p.seat}` : `o${p.slot}`;
}

/**
 * 쉬는 에이전트에게 라운지 자리를 준다. 이미 앉아 있던 자리는 그대로 두고, 새로 쉬는 순서대로 빈자리를 준다.
 * 자리가 모자라면 그 에이전트는 맵에 없다 (책상에서 쉰다).
 */
export function assignLounge(prev: ReadonlyMap<string, number>, resting: readonly string[], seats: number): Map<string, number> {
  const out = new Map<string, number>();
  const used = new Set<number>();
  const want = new Set(resting);
  for (const [id, seat] of prev) {
    if (want.has(id) && seat < seats && !used.has(seat)) {
      out.set(id, seat);
      used.add(seat);
    }
  }
  let next = 0;
  for (const id of resting) {
    if (out.has(id)) continue;
    while (next < seats && used.has(next)) next++;
    if (next >= seats) break;
    out.set(id, next);
    used.add(next);
  }
  return out;
}

/** 자리의 중심별 좌표 */
export function placePoint(st: Station, p: Place): Pt {
  if (p.kind === 'desk') return { ...st.desks[p.desk]!.seat };
  if (p.kind === 'lounge') {
    const s = st.loungeSeats[p.seat]!;
    return { x: s.x, y: s.y };
  }
  return { ...st.outside[p.slot]! };
}

/** 책상 ↔ 라운지 길: 자리 → 이 줄 위 통로 → 작업 모듈 오른쪽 통로 → 소파 앞 → 소파 */
export function routeFor(st: Station, desk: number, seat: number): RouteInput {
  const d = st.desks[desk]!;
  const s = st.loungeSeats[seat]!;
  return { seat: d.seat, corridorY: d.corridorY, topY: s.frontY, aisleXs: [st.aisleX], lounge: { x: s.x, y: s.y } };
}

/** 오피스(시드)마다 라운지 소파·러그 색 (0번 = 브리프 기본: 세이지 소파 + 테라코타 러그) */
export const SOFA_COLORS = [0x5a7a6a, 0x5a6a8a, 0x7a5a6a, 0x6a6a52] as const;
export const RUG_COLORS = [0xb06a50, 0x8a6a9a, 0x5a8a8a, 0xa08048] as const;

export function loungeColors(seed: number): { sofa: number; rug: number } {
  const s = seed >>> 0;
  return { sofa: SOFA_COLORS[s % SOFA_COLORS.length]!, rug: RUG_COLORS[(s >>> 3) % RUG_COLORS.length]! };
}
