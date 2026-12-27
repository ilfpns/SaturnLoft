/**
 * 정거장 오피스 배치 (순수 함수). 모든 좌표는 정거장 논리 px, (0,0) = 헐 바깥 왼쪽 위.
 * 방은 화면이 아니라 에이전트 수에 맞춘다: 왼쪽부터 입구(에어록) · 작업 모듈 · 휴식 구역(관제 모듈: 콘솔·운영 보드·어항, 오른쪽 끝 벽에 갤리).
 * 남는 화면은 정거장 밖 우주다. 값의 기준: brief-3 v3.2/v3.3, brief-6 §3-2, .herdr/design/space/station.js renderF.
 */
import type { Rect } from './layout.ts';
import type { Pt } from './walk.ts';

/** 헐 테두리 두께 */
export const HULL = 6;
/** 자리 한 칸 (금속 벤치 한 자리) */
export const CELL = 92;
export const DESK_W = CELL;
/** 뒷벽 높이 (천장 포함) */
export const WALL_H = 124;
/** 천장 + 케이블 트레이 */
export const CEIL_H = 13;
/** 벽 아래 가로 통로 (금속 판 16 + 경고선 3 + 그림자 1, brief-6 §3-2) */
export const CROSS_AISLE_H = 20;
/** 벽 아래 → 첫 벤치 줄(상판 선) */
export const ROW0 = 56;
export const ROW_PITCH = 74;
/** 상판 선 → 이 줄 위 통로 (앞 줄 다리와 이 줄 모니터 사이) */
export const CORRIDOR_UP = 45;
/** 마지막 벤치 줄 아래 여백 (앞판·다리 포함) */
export const FLOOR_BOTTOM = 30;
/** 입구 모듈 (에어록 문틀 46 + 양옆 6) */
export const ENTRY_W = 58;
/** 에어록 해치 (문틀 5px은 바깥) */
export const AIRLOCK_W = 36;
export const AIRLOCK_H = 58;
export const AIRLOCK_FRAME = 5;
/** 작업 모듈 좌우 여백 */
export const WORK_PAD = 8;
/** 작업 구역과 휴식 구역 사이 세로 통로 (경고선 3 + 판 18 + 경고선 3) */
export const AISLE_W = 24;

// ─── 휴식 구역 = 관제 모듈 (brief-3 v3.3 §3-1) ─────────────────────
/** 관제 모듈 하나 (곡선 콘솔 폭) */
export const CONSOLE_W = 178;
/** 모듈 묶음 좌우 여백 */
export const REST_MARGIN = 24;
/** 콘솔 하나의 자리 수 */
export const SEATS_PER_MODULE = 2;
export const MAX_REST_MODULES = 3;
/** 가로 통로 아래 → 3단 그룹 위 */
export const REST_TOP = 2;
/**
 * 3단 그룹 안 세로 슬롯 (그룹 위 기준). 시안 값(운영 보드 +6~+50, 콘솔 +88/+96, 어항 +124~+158)을
 * 책상 두 줄 높이에 맞춰 보드 다리만 8px 줄였다.
 */
export const REST_SLOT = {
  /** 운영 보드 화면 142×44 (프레임 2px은 바깥) */
  boardY: 4,
  boardH: 44,
  boardW: 142,
  /** 보드 다리 끝 (받침판 위) */
  legEnd: 80,
  /** 콘솔 상판: 가운데 / 양 끝 */
  arcMid: 80,
  arcEnd: 88,
  /** 어항 물 (조명 덮개는 위로 7px, 프레임은 아래로 3px) */
  waterY: 117,
  waterH: 34,
  /** 그룹 높이 (수납장 포함) */
  height: 165,
} as const;
/** 수경 선반 한 칸 최대 높이 */
export const SHELF_MAX_H = 68;
export const SHELF_MIN_H = 30;
/** 바닥 최소 높이 = 가로 통로 + 관제 그룹 */
export const MIN_FLOOR_H = CROSS_AISLE_H + REST_TOP + REST_SLOT.height + 1;
/** 갤리 (카운터 50 + 커피 머신 + 서버랙 24) 고정 폭: 휴식 구역 오른쪽 끝 벽 (바닥은 휴식 구역) */
export const GALLEY_W = 90;
export const MIN_COLS = 3;
export const MAX_COLS = 8;
export const MIN_ROWS = 2;
/** 배율 후보 (큰 것부터) */
export const SCALES = [4, 3, 2] as const;
/** 배율·열 수를 올릴 때만 두는 여유 (CSS px) — 경계에서 왔다 갔다 하지 않게 */
export const FIT_SLACK = 16;
/** offline 별자리 칸 */
export const OUTSIDE_PITCH = 40;

/** 휴식 모듈 수 = clamp(1, 3, ceil(휴식 인원 / 2)) */
export function restModulesFor(resting: number): number {
  return Math.max(1, Math.min(MAX_REST_MODULES, Math.ceil(Math.max(0, resting) / SEATS_PER_MODULE)));
}

/** 휴식 구역 폭 (세로 통로 포함): 통로 + 모듈 × 178 + 좌우 여백 24 */
export function restW(modules: number): number {
  return AISLE_W + Math.max(1, modules) * CONSOLE_W + 2 * REST_MARGIN;
}

/** 책상 이외 폭 전부 (헐·입구·여백·휴식 구역) */
export function fixedW(modules = 1): number {
  return 2 * HULL + ENTRY_W + 2 * WORK_PAD + restW(modules);
}
/** 모듈이 하나일 때의 고정 폭 */
export const FIXED_W = fixedW(1);

/**
 * 콘솔 상판 높이 (콘솔 묶음 왼쪽 기준 dx, 그룹 위 기준): 가운데가 8px 높은 완만한 호.
 * span = 묶음 전체 폭 (모듈 × 178) — 모듈이 여럿이어도 호는 하나다 (W자로 꺼지지 않게).
 */
export function arcY(dx: number, span: number = CONSOLE_W): number {
  const u = (dx - span / 2) / (span / 2);
  return REST_SLOT.arcEnd - Math.round((1 - u * u) * (REST_SLOT.arcEnd - REST_SLOT.arcMid));
}

/** 운영 보드 화면 폭: 모듈 1개면 142, 2개 이상이면 묶음 폭 − 좌우 여백 18 (최대 2배) */
export function opsBoardW(modules: number): number {
  if (modules <= 1) return REST_SLOT.boardW;
  return Math.min(2 * REST_SLOT.boardW, modules * CONSOLE_W - 2 * 18);
}

/** 콘솔 자리 (콘솔 왼쪽 기준): 모니터 x, 별 요정은 모니터 + 52 */
export const CONSOLE_SEATS = [8, 94] as const;
export const SEAT_STAR_DX = 52;

/** 자리 안 기준점 (자리 왼쪽, 상판 선 기준). 모니터는 왼쪽, 별 요정은 오른쪽 (R2) */
export const DESK_GEOM = {
  /** 중심별 (자리 +66) */
  core: { x: 66, y: -15 },
  /** 모니터 베젤 40×26 (자리 +6) */
  monitor: { x: 6, y: -35, w: 40, h: 26 },
  /** 화면 36×20 */
  screen: { x: 8, y: -33, w: 36, h: 20 },
  /** 키보드 28×3 (자리 +48) */
  keyboard: { x: 48, y: -3, w: 28, h: 3 },
  /** 명패 가운데 (앞판) */
  label: { x: 46, y: 5 },
  /** 클릭 영역 (모니터 위 ~ 다리) */
  hit: { x: 0, y: -37, w: CELL, h: 57 },
} as const;

export function floorHeight(rows: number): number {
  return Math.max(MIN_FLOOR_H, ROW0 + (Math.max(MIN_ROWS, rows) - 1) * ROW_PITCH + FLOOR_BOTTOM);
}

export function stationSize(cols: number, rows: number, modules = 1): { w: number; h: number } {
  return { w: fixedW(modules) + cols * CELL, h: 2 * HULL + WALL_H + floorHeight(rows) };
}

/** 작업 모듈 열 수: clamp(3, 8, floor((화면너비/배율 − 고정 폭) / 92)) */
export function colsFor(viewW: number, scale: number, modules = 1): number {
  return Math.max(MIN_COLS, Math.min(MAX_COLS, Math.floor((viewW / scale - fixedW(modules)) / CELL)));
}

/** 에이전트 수로 정한 열 상한: 두 줄을 채우는 만큼 (작은 팀은 작업 모듈이 넓게 비지 않게) */
export function colsCap(desks: number): number {
  return Math.max(MIN_COLS, Math.ceil(desks / MIN_ROWS));
}

/** 줄 수 = max(2, ceil(책상 수 / cols)) */
export function rowsFor(desks: number, cols: number): number {
  return Math.max(MIN_ROWS, Math.ceil(desks / cols));
}

/**
 * 화면 폭에 들어가는 최대 휴식 모듈 수: 가장 작은 배율(2)에서 작업 모듈 최소 3열과 함께 정거장 폭이 화면 안에 들어가는 만큼 (최소 1).
 * 정거장은 세로로만 스크롤되니, 모듈이 화면 밖으로 밀려 갤리·랙(DASHBOARD)이 잘리지 않게 한다. 남는 휴식 인원은 자기 책상에서 쉰다.
 */
export function maxModulesFor(viewW: number): number {
  let m = MAX_REST_MODULES;
  while (m > 1 && (fixedW(m) + MIN_COLS * CELL) * SCALES[SCALES.length - 1]! > viewW) m--;
  return m;
}

export interface StationFit {
  scale: number;
  cols: number;
  rows: number;
  /** 휴식(관제) 모듈 수 */
  modules: number;
  width: number;
  height: number;
  /** s=2에서도 넘쳐서 스크롤이 필요한가 */
  overflow: boolean;
}

/**
 * 화면(CSS px) + 책상 수 + 원하는 휴식 모듈 수 → 배율·열·줄·모듈. 모듈은 화면 폭에 들어가는 만큼만(maxModulesFor),
 * 휴식 구역 폭은 모듈 수로 고정이고(남는 폭은 작업 모듈 열),
 * 열은 남는 폭으로 정하되 colsCap(책상 수)를 넘지 않는다.
 * 배율 = 정거장 전체(헐 포함)가 들어가는 가장 큰 s ∈ {4,3,2}. s=2에서도 넘치면 s=2 (스크롤).
 * prev를 주면 올릴 때만 FIT_SLACK 여유를 요구한다 (내릴 때는 바로).
 */
export function stationFit(availW: number, availH: number, desks: number, prev?: { scale: number; cols: number }, modules = 1): StationFit {
  const W = Math.max(1, availW);
  const H = Math.max(1, availH);
  const m = Math.max(1, Math.min(MAX_REST_MODULES, modules, maxModulesFor(W)));
  const at = (s: number, w: number, h: number) => {
    const same = prev && prev.scale === s;
    let cols = colsFor(w, s, m);
    if (same && cols > prev.cols) cols = Math.max(prev.cols, colsFor(w - FIT_SLACK, s, m));
    cols = Math.min(cols, colsCap(desks));
    const rows = rowsFor(desks, cols);
    const size = stationSize(cols, rows, m);
    return { scale: s, cols, rows, width: size.w, height: size.h, fits: size.w * s <= w && size.h * s <= h };
  };
  const pick = (c: ReturnType<typeof at>, overflow: boolean): StationFit => ({ scale: c.scale, cols: c.cols, rows: c.rows, modules: m, width: c.width, height: c.height, overflow });
  for (const s of SCALES) {
    const up = prev && s > prev.scale;
    const c = at(s, up ? W - FIT_SLACK : W, up ? H - FIT_SLACK : H);
    if (c.fits) return pick(c, false);
  }
  return pick(at(2, W, H), true);
}

/** 정거장을 화면 가운데에 놓는 오프셋 (넘치면 0) */
export function stationOffset(avail: number, size: number, scale: number): number {
  return Math.max(0, Math.floor((avail - size * scale) / 2));
}

export interface DeskSlot {
  index: number;
  col: number;
  row: number;
  /** 자리 왼쪽 x, 상판 선 y */
  x: number;
  y: number;
  /** 앉은 중심별 */
  seat: Pt;
  /** 이 줄 바로 위 통로 y */
  corridorY: number;
  /** 줄 끝 자리 (벤치 끝·다리를 그린다) */
  first: boolean;
  last: boolean;
}

/** 관제 모듈 하나 (곡선 콘솔 자리 2개; 운영 보드는 묶음 위 가운데 하나, 모듈 수에 따라 넓어진다) */
export interface ConsoleModule {
  /** 콘솔 왼쪽 x */
  x: number;
  /** 3단 그룹 위 y */
  y: number;
  board: boolean;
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
  /** 휴식 구역 (세로 통로 포함, 오른쪽 헐까지) */
  rest: Rect;
  /** 갤리 벽 (휴식 구역 오른쪽 끝 위, 바닥은 휴식 구역) */
  galley: Rect;
  windows: Rect[];
  desks: DeskSlot[];
  /** 관제 모듈 (왼쪽부터) */
  consoles: ConsoleModule[];
  /** 운영 보드 화면 (첫 모듈, 프레임 바깥 2px 제외) */
  opsBoard: Rect;
  /** 어항 물 (모듈이 여러 개면 하나로 이어진다) */
  aquarium: Rect;
  /** 수경 선반 (작업 구역이 3줄 이상일 때 관제 그룹 아래) */
  shelves: Rect[];
  /** 콘솔 자리 수 (모듈 × 2) */
  restCap: number;
  /** 콘솔 자리의 중심별 좌표 (자리 번호 순) */
  seats: Pt[];
  hotspots: Hotspots;
  /** 작업 모듈과 휴식 구역 사이 세로 통로 x */
  aisleX: number;
  /** 에어록 문 앞 세로 길 x (입구 모듈 바닥) */
  doorX: number;
  /** 문 안에서 나타나는 자리 (중심별) */
  doorPoint: Pt;
  /** 벽 아래 가로 통로 y (첫 줄 통로) */
  crossY: number;
  /** 토성 네온 가운데 (작업 보드 위) */
  neon: Pt;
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

/** 관제 그룹 아래 남는 휴식 칸을 수경 선반으로 채운다: 책상 줄(3번째부터)마다 한 칸, 높이는 고르게 (최대 68) */
function shelfRows(rows: number, top: number, bottom: number): { y: number; h: number }[] {
  const n = Math.max(0, rows - MIN_ROWS);
  const avail = bottom - top;
  if (n === 0 || avail < SHELF_MIN_H) return [];
  const count = Math.min(n, Math.floor(avail / SHELF_MIN_H));
  const h = Math.min(SHELF_MAX_H, Math.floor(avail / count));
  const gap = count > 1 ? Math.floor((avail - h * count) / (count - 1)) : 0;
  return Array.from({ length: count }, (_, i) => ({ y: top + i * (h + gap), h }));
}

/**
 * 정거장 배치. cols·rows·modules는 stationFit에서.
 * outsideNeeded = offline 수 (창 자리가 모자라면 정거장 아래 우주에 줄을 더한다).
 */
export function computeStation(cols: number, rows: number, modules = 1, outsideNeeded = 0): Station {
  const m = Math.max(1, Math.min(MAX_REST_MODULES, modules));
  const { w: width, h: height } = stationSize(cols, rows, m);
  const inner = { x: HULL, y: HULL, w: width - 2 * HULL, h: height - 2 * HULL };
  const floorY = HULL + WALL_H;
  const entry = { x: HULL, y: HULL, w: ENTRY_W, h: inner.h };
  const work = { x: entry.x + entry.w, y: HULL, w: 2 * WORK_PAD + cols * CELL, h: inner.h };
  const rest = { x: work.x + work.w, y: HULL, w: restW(m), h: inner.h };
  const galley = { x: rest.x + rest.w - GALLEY_W, y: HULL, w: GALLEY_W, h: inner.h };

  // 통창: 작업 모듈 벽에 하나 (창살은 그릴 때)
  const windows: Rect[] = [{ x: work.x + 10, y: HULL + 20, w: work.w - 20, h: 76 }];

  const desks: DeskSlot[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = work.x + WORK_PAD + c * CELL;
      const y = floorY + ROW0 + r * ROW_PITCH;
      desks.push({ index: r * cols + c, col: c, row: r, x, y, seat: { x: x + DESK_GEOM.core.x, y: y + DESK_GEOM.core.y }, corridorY: y - CORRIDOR_UP, first: c === 0, last: c === cols - 1 });
    }
  }

  // 관제 모듈: 세로 통로 오른쪽 + 여백 24부터 178씩, 3단 그룹은 가로 통로 바로 아래
  const gy = floorY + CROSS_AISLE_H + REST_TOP;
  const x0 = rest.x + AISLE_W + REST_MARGIN;
  const consoles: ConsoleModule[] = Array.from({ length: m }, (_, i) => ({ x: x0 + i * CONSOLE_W, y: gy, board: i === 0 }));
  const seats: Pt[] = [];
  const span = m * CONSOLE_W;
  for (const c of consoles) for (const sx of CONSOLE_SEATS) seats.push({ x: c.x + sx + SEAT_STAR_DX, y: c.y + arcY(c.x - x0 + sx + SEAT_STAR_DX, span) - 15 });
  const boardW = opsBoardW(m);
  const opsBoard = { x: x0 + Math.floor((span - boardW) / 2), y: gy + REST_SLOT.boardY, w: boardW, h: REST_SLOT.boardH };
  const aquarium = { x: x0 + 5, y: gy + REST_SLOT.waterY, w: m * CONSOLE_W - 10, h: REST_SLOT.waterH };
  const floorBottom = inner.y + inner.h;
  const shelves: Rect[] = [];
  for (const r of shelfRows(rows, gy + REST_SLOT.height + 4, floorBottom - 3)) for (const c of consoles) shelves.push({ x: c.x + 2, y: r.y, w: CONSOLE_W - 4, h: r.h });

  const board = { x: rest.x + AISLE_W + 6, y: HULL + 34, w: 66, h: 44 };
  const airlock = { x: entry.x + (ENTRY_W - AIRLOCK_W) / 2, y: floorY - AIRLOCK_H, w: AIRLOCK_W, h: AIRLOCK_H };
  const hotspots: Hotspots = {
    whiteboard: board,
    gitScreen: { x: board.x + board.w + 8, y: HULL + 38, w: 58, h: 34 },
    rack: { x: galley.x + galley.w - 30, y: floorY - 66, w: 24, h: 66 },
    airlock,
    comms: { x: entry.x + (ENTRY_W - 24) / 2, y: HULL + 20, w: 24, h: 30 },
  };
  const doorX = airlock.x + airlock.w / 2;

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
    rest,
    galley,
    windows,
    desks,
    consoles,
    opsBoard,
    aquarium,
    shelves,
    restCap: seats.length,
    seats,
    hotspots,
    aisleX: rest.x + AISLE_W / 2,
    doorX,
    doorPoint: { x: doorX, y: floorY - 12 },
    crossY: floorY + ROW0 - CORRIDOR_UP,
    neon: { x: board.x + board.w / 2, y: HULL + 22 },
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

/** desk = 자기 책상 · rest = 콘솔 자리 · outside = 창밖 별자리 · door = 에어록 문 안 (드나들 때만) */
export type Place = { kind: 'desk'; desk: number } | { kind: 'rest'; slot: number } | { kind: 'outside'; slot: number } | { kind: 'door' };

export function placeKey(p: Place): string {
  return p.kind === 'desk' ? `d${p.desk}` : p.kind === 'rest' ? `r${p.slot}` : p.kind === 'outside' ? `o${p.slot}` : 'door';
}

/**
 * 쉬는 에이전트에게 콘솔 자리를 준다 (brief-3 v3.3 §3-2). idle이 먼저, sleep이 그다음.
 * 같은 에이전트는 예전 자리가 남아 있으면 그대로 쓴다 (잠들어도 같은 자리). 자리가 모자라면 남는 에이전트는 맵에 없다 (자기 책상에서 쉰다).
 */
export function assignSlots(prev: ReadonlyMap<string, number>, idle: readonly string[], asleep: readonly string[], seats: number): Map<string, number> {
  const out = new Map<string, number>();
  const used = new Set<number>();
  const order = [...idle, ...asleep];
  const want = new Set(order);
  // 자리가 모자라면 idle부터 앉는다: 앞에서 seats명만 자리 후보
  const seated = new Set(order.slice(0, seats));
  for (const [id, seat] of prev) {
    if (!want.has(id) || !seated.has(id) || seat >= seats || used.has(seat)) continue;
    out.set(id, seat);
    used.add(seat);
  }
  for (const id of order) {
    if (out.has(id) || !seated.has(id)) continue;
    let s = 0;
    while (s < seats && used.has(s)) s++;
    if (s >= seats) break;
    out.set(id, s);
    used.add(s);
  }
  return out;
}

/** 콘솔 자리의 중심별 좌표 */
export function restPoint(st: Station, slot: number): Pt {
  return { ...st.seats[Math.max(0, Math.min(st.seats.length - 1, slot))]! };
}

/** 자리의 중심별 좌표 */
export function placePoint(st: Station, p: Place): Pt {
  if (p.kind === 'desk') return { ...st.desks[p.desk]!.seat };
  if (p.kind === 'rest') return restPoint(st, p.slot);
  if (p.kind === 'door') return { ...st.doorPoint };
  return { ...st.outside[p.slot]! };
}

interface Node {
  /** 작업 쪽(통로망) 또는 휴식 구역 (자유롭게 떠다님) */
  zone: 'work' | 'rest';
  x: number;
  y: number;
  door?: boolean;
}

/** 위치가 휴식 구역 안인가 (세로 통로 오른쪽) */
function inRest(st: Station, p: Pt): boolean {
  return p.x > st.rest.x + AISLE_W - 2 && p.x < st.rest.x + st.rest.w;
}

/** 지금 위치 → 통로망의 점 (가는 길 앞부분) */
function exitFrom(st: Station, place: Place, pos: Pt, moving: boolean): { pts: Pt[]; node: Node } {
  if (!moving) {
    if (place.kind === 'desk') {
      const d = st.desks[place.desk]!;
      return { pts: [pos, { x: pos.x, y: d.corridorY }], node: { zone: 'work', x: pos.x, y: d.corridorY } };
    }
    if (place.kind === 'door') return { pts: [pos, { x: st.doorX, y: st.crossY }], node: { zone: 'work', x: st.doorX, y: st.crossY, door: true } };
  }
  if (place.kind === 'rest' || inRest(st, pos)) return { pts: [pos], node: { zone: 'rest', x: pos.x, y: pos.y } };
  // 걷던 중: 세로 길(문 앞·통로) 위면 그대로, 아니면 바로 위 통로로 올라간다
  if (pos.x === st.aisleX || pos.x === st.doorX) return { pts: [pos], node: { zone: 'work', x: pos.x, y: pos.y } };
  let y = st.crossY;
  for (const d of st.desks) if (d.corridorY <= pos.y && d.corridorY > y) y = d.corridorY;
  return { pts: [pos, { x: pos.x, y }], node: { zone: 'work', x: pos.x, y } };
}

/** 통로망의 점 → 도착 자리 (가는 길 끝부분) */
function enterTo(st: Station, place: Place, to: Pt): { pts: Pt[]; node: Node } {
  if (place.kind === 'desk') {
    const d = st.desks[place.desk]!;
    return { pts: [{ x: to.x, y: d.corridorY }, to], node: { zone: 'work', x: to.x, y: d.corridorY } };
  }
  if (place.kind === 'door') return { pts: [{ x: st.doorX, y: st.crossY }, to], node: { zone: 'work', x: st.doorX, y: st.crossY, door: true } };
  return { pts: [to], node: { zone: 'rest', x: to.x, y: to.y } };
}

/**
 * 두 자리 사이 걷는 길 (꺾이는 점들). 작업 쪽은 통로(줄 위 통로 · 벽 아래 가로 통로)와 세로 길(문 앞 · 세로 통로)로만 다니고,
 * 휴식 구역 안에서는 곧장 떠서 간다. 같은 점이 이어지면 하나로 줄인다.
 */
export function routeBetween(st: Station, from: Place, pos: Pt, to: Place, target: Pt, moving = false): Pt[] {
  const a = exitFrom(st, from, pos, moving);
  const b = enterTo(st, to, target);
  const mid: Pt[] = [];
  const A = a.node;
  const B = b.node;
  if (A.zone === 'work' && B.zone === 'work') {
    if (A.y !== B.y) {
      const lanes = A.door || B.door ? [st.doorX] : [st.doorX, st.aisleX];
      const lane = lanes.sort((p, q) => Math.abs(A.x - p) + Math.abs(B.x - p) - (Math.abs(A.x - q) + Math.abs(B.x - q)))[0]!;
      mid.push({ x: lane, y: A.y }, { x: lane, y: B.y });
    }
  } else if (A.zone === 'work' && B.zone === 'rest') {
    mid.push({ x: st.aisleX, y: A.y }, { x: st.aisleX, y: B.y });
  } else if (A.zone === 'rest' && B.zone === 'work') {
    mid.push({ x: st.aisleX, y: A.y }, { x: st.aisleX, y: B.y });
  }
  const pts = [...a.pts, ...mid, ...b.pts];
  return pts.filter((p, i) => i === 0 || p.x !== pts[i - 1]!.x || p.y !== pts[i - 1]!.y);
}
