/**
 * 정거장 오피스 배치 (순수 함수). 모든 좌표는 정거장 논리 px, (0,0) = 헐 바깥 왼쪽 위.
 * 방은 화면이 아니라 에이전트 수에 맞춘다: 왼쪽부터 입구(에어록) · 작업 모듈 · 휴식 구역(관측창) · 갤리.
 * 남는 화면은 정거장 밖 우주다. 값의 기준: brief-3 v3.2, .herdr/design/space/station.js renderF.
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
/** 벽 아래 가로 통로 (금속 판 14 + 경고선 2) */
export const CROSS_AISLE_H = 16;
/** 벽 아래 → 첫 벤치 줄(상판 선) */
export const ROW0 = 52;
export const ROW_PITCH = 74;
/** 상판 선 → 이 줄 위 통로 (앞 줄 다리와 이 줄 모니터 사이) */
export const CORRIDOR_UP = 45;
/** 마지막 벤치 줄 아래 여백 (앞판·다리 포함) */
export const FLOOR_BOTTOM = 30;
/** 바닥 최소 높이 (관측창이 들어가는 만큼) */
export const MIN_FLOOR_H = 130;
/** 입구 모듈 (에어록 문 + 제어 패널) */
export const ENTRY_W = 44;
/** 작업 모듈 좌우 여백 */
export const WORK_PAD = 8;
/** 작업 구역과 휴식 구역 사이 세로 통로 */
export const AISLE_W = 16;
/** 관측창 한 칸 폭 (관측창 + 뒤 난간 + 여백) */
export const VP_UNIT = 172;
export const VP_RX = 70;
export const VP_RY = 28;
/** 관측창 가운데 y (바닥 시작 기준) */
export const VP_CY = 92;
/** 관측창 정원 = 관측창 폭 / 40 */
export const VP_CAP = Math.floor((VP_RX * 2) / 40);
export const MAX_VIEWPORTS = 4;
/** 관측창 하나가 맡는 에이전트 수 (이만큼마다 관측창을 하나 더 원한다) */
export const AGENTS_PER_VIEWPORT = 12;
/** 갤리 (카운터 + 커피 머신 + 서버랙) 고정 폭 */
export const GALLEY_W = 92;
export const MIN_COLS = 3;
export const MAX_COLS = 8;
export const MIN_ROWS = 2;
/** 배율 후보 (큰 것부터) */
export const SCALES = [4, 3, 2] as const;
/** 배율·열 수·관측창 수를 올릴 때만 두는 여유 (CSS px) — 경계에서 왔다 갔다 하지 않게 */
export const FIT_SLACK = 16;
/** offline 별자리 칸 */
export const OUTSIDE_PITCH = 40;
/** 관측창 위 맴돌기 (rad/s): idle 바깥 궤도, sleep 안쪽 궤도 */
export const ORBIT_IDLE = 0.09;
export const ORBIT_SLEEP = 0.05;
/** 유리 위로 떠 있는 높이 */
export const HOVER_UP = 16;

/** 책상 이외 폭 전부 (헐·입구·여백·통로·관측창·갤리) */
export function fixedW(viewports: number): number {
  return 2 * HULL + ENTRY_W + 2 * WORK_PAD + AISLE_W + viewports * VP_UNIT + GALLEY_W;
}
/** 관측창 하나일 때의 고정 폭 */
export const FIXED_W = fixedW(1);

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

export function stationSize(cols: number, rows: number, viewports = 1): { w: number; h: number } {
  return { w: fixedW(viewports) + cols * CELL, h: 2 * HULL + WALL_H + floorHeight(rows) };
}

/** 작업 모듈 열 수: clamp(3, 8, floor((화면너비/배율 − 고정 폭) / 92)) */
export function colsFor(viewW: number, scale: number, viewports = 1): number {
  return Math.max(MIN_COLS, Math.min(MAX_COLS, Math.floor((viewW / scale - fixedW(viewports)) / CELL)));
}

/** 에이전트 수로 정한 열 상한: 두 줄을 채우는 만큼 (작은 팀은 작업 모듈이 넓게 비지 않게) */
export function colsCap(desks: number): number {
  return Math.max(MIN_COLS, Math.ceil(desks / MIN_ROWS));
}

/** 줄 수 = max(2, ceil(책상 수 / cols)) */
export function rowsFor(desks: number, cols: number): number {
  return Math.max(MIN_ROWS, Math.ceil(desks / cols));
}

/** 에이전트 수로 원하는 관측창 수 (12명마다 하나, 1~4) */
export function viewportsWanted(desks: number): number {
  return Math.max(1, Math.min(MAX_VIEWPORTS, Math.ceil(desks / AGENTS_PER_VIEWPORT)));
}

/**
 * 관측창 수: 원하는 만큼, 단 작업 모듈이 최소 열(3)을 지킬 수 있는 폭 안에서만 옆으로 늘린다.
 * (쉬는 인원이 아니라 에이전트 수로 정한다 — 상태가 바뀔 때마다 방이 다시 배치되지 않게)
 */
export function viewportsFor(viewW: number, scale: number, desks: number): number {
  const room = Math.floor((viewW / scale - FIXED_W - MIN_COLS * CELL) / VP_UNIT);
  return Math.max(1, Math.min(viewportsWanted(desks), 1 + room));
}

export interface StationFit {
  scale: number;
  cols: number;
  rows: number;
  viewports: number;
  width: number;
  height: number;
  /** s=2에서도 넘쳐서 스크롤이 필요한가 */
  overflow: boolean;
}

/**
 * 화면(CSS px) + 책상 수 → 배율·관측창·열·줄. 관측창은 viewportsFor, 열은 남는 폭으로 정하되 colsCap(책상 수)를 넘지 않는다.
 * 배율 = 정거장 전체(헐 포함)가 들어가는 가장 큰 s ∈ {4,3,2}. s=2에서도 넘치면 s=2 (스크롤).
 * prev를 주면 올릴 때만 FIT_SLACK 여유를 요구한다 (내릴 때는 바로).
 */
export function stationFit(availW: number, availH: number, desks: number, prev?: { scale: number; cols: number; viewports?: number }): StationFit {
  const W = Math.max(1, availW);
  const H = Math.max(1, availH);
  const at = (s: number, w: number, h: number) => {
    const same = prev && prev.scale === s;
    let vps = viewportsFor(w, s, desks);
    if (same && prev.viewports !== undefined && vps > prev.viewports) vps = Math.max(prev.viewports, viewportsFor(w - FIT_SLACK, s, desks));
    let cols = colsFor(w, s, vps);
    if (same && cols > prev.cols) cols = Math.max(prev.cols, colsFor(w - FIT_SLACK, s, vps));
    cols = Math.min(cols, colsCap(desks));
    const rows = rowsFor(desks, cols);
    const size = stationSize(cols, rows, vps);
    return { scale: s, cols, rows, viewports: vps, width: size.w, height: size.h, fits: size.w * s <= w && size.h * s <= h };
  };
  const pick = (c: ReturnType<typeof at>, overflow: boolean): StationFit => ({ scale: c.scale, cols: c.cols, rows: c.rows, viewports: c.viewports, width: c.width, height: c.height, overflow });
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

export interface Viewport {
  /** 타원 유리 가운데 */
  cx: number;
  cy: number;
  rx: number;
  ry: number;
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
  /** 휴식 구역 (세로 통로 포함) */
  rest: Rect;
  galley: Rect;
  windows: Rect[];
  desks: DeskSlot[];
  viewports: Viewport[];
  /** 관측창 위 자리 수 (관측창 × 정원) */
  restCap: number;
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

/**
 * 정거장 배치. cols·rows·viewports는 stationFit에서.
 * outsideNeeded = offline 수 (창 자리가 모자라면 정거장 아래 우주에 줄을 더한다).
 */
export function computeStation(cols: number, rows: number, viewports = 1, outsideNeeded = 0): Station {
  const { w: width, h: height } = stationSize(cols, rows, viewports);
  const inner = { x: HULL, y: HULL, w: width - 2 * HULL, h: height - 2 * HULL };
  const floorY = HULL + WALL_H;
  const entry = { x: HULL, y: HULL, w: ENTRY_W, h: inner.h };
  const work = { x: entry.x + entry.w, y: HULL, w: 2 * WORK_PAD + cols * CELL, h: inner.h };
  const rest = { x: work.x + work.w, y: HULL, w: AISLE_W + viewports * VP_UNIT, h: inner.h };
  const galley = { x: rest.x + rest.w, y: HULL, w: GALLEY_W, h: inner.h };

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

  const vps: Viewport[] = [];
  for (let i = 0; i < viewports; i++) vps.push({ cx: rest.x + AISLE_W + i * VP_UNIT + VP_UNIT / 2, cy: floorY + VP_CY, rx: VP_RX, ry: VP_RY });

  const board = { x: rest.x + AISLE_W + 6, y: HULL + 34, w: 66, h: 44 };
  const hotspots: Hotspots = {
    whiteboard: board,
    gitScreen: { x: board.x + board.w + 12, y: HULL + 38, w: 58, h: 34 },
    rack: { x: galley.x + galley.w - 30, y: floorY - 66, w: 24, h: 66 },
    airlock: { x: entry.x + 7, y: floorY - 60, w: 30, h: 60 },
    comms: { x: entry.x + 10, y: HULL + 22, w: 24, h: 30 },
  };
  const doorX = hotspots.airlock.x + hotspots.airlock.w / 2;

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
    viewports: vps,
    restCap: viewports * VP_CAP,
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

/** desk = 자기 책상 · rest = 관측창 위 자리 · outside = 창밖 별자리 · door = 에어록 문 안 (드나들 때만) */
export type Place = { kind: 'desk'; desk: number } | { kind: 'rest'; slot: number } | { kind: 'outside'; slot: number } | { kind: 'door' };

export function placeKey(p: Place): string {
  return p.kind === 'desk' ? `d${p.desk}` : p.kind === 'rest' ? `r${p.slot}` : p.kind === 'outside' ? `o${p.slot}` : 'door';
}

/**
 * 쉬는 에이전트에게 관측창 자리를 준다. 이미 있던 자리는 그대로 두고, 새로 쉬는 순서대로 빈자리를 준다.
 * 자리가 모자라면 그 에이전트는 맵에 없다 (책상에서 쉰다).
 */
export function assignSlots(prev: ReadonlyMap<string, number>, resting: readonly string[], seats: number): Map<string, number> {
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

/**
 * 관측창 위 자리의 지금 위치. 자리 번호마다 위상이 고르게 나뉘고 모두 같은 속도라 서로 부딪히지 않는다.
 * idle = 바깥 궤도 0.09rad/s, sleep = 안쪽 궤도 0.05rad/s (위상을 반 칸 어긋나게).
 */
export function restPoint(st: Station, slot: number, sleeping: boolean, tSec: number): Pt {
  const vp = st.viewports[Math.min(st.viewports.length - 1, Math.floor(slot / VP_CAP))]!;
  const i = slot % VP_CAP;
  const phase = (i / VP_CAP) * Math.PI * 2 + (sleeping ? Math.PI / VP_CAP : 0) + 0.6;
  const a = phase + tSec * (sleeping ? ORBIT_SLEEP : ORBIT_IDLE);
  const kx = sleeping ? 0.3 : 0.6;
  const ky = sleeping ? 0.22 : 0.5;
  return { x: Math.round(vp.cx + Math.cos(a) * vp.rx * kx), y: Math.round(vp.cy - HOVER_UP + Math.sin(a) * vp.ry * ky) };
}

/** 자리의 중심별 좌표 (rest는 tSec 시각의 궤도 위치) */
export function placePoint(st: Station, p: Place, tSec = 0, sleeping = false): Pt {
  if (p.kind === 'desk') return { ...st.desks[p.desk]!.seat };
  if (p.kind === 'rest') return restPoint(st, p.slot, sleeping, tSec);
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
  return p.x > st.rest.x + AISLE_W - 2 && p.x < st.galley.x;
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
