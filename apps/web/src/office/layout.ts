/** 방 레이아웃 계산 (순수 함수). 모든 좌표는 논리 픽셀(타일 16px). */
import type { RouteInput } from './walk.ts';

export const TILE = 16;
/** 열 수: 컨테이너 너비에 맞춰 MIN_COLS~MAX_COLS */
export const MIN_COLS = 4;
export const MAX_COLS = 8;
/** 이 배율을 지키도록 열 수를 고른다. 화면이 아주 작을 때만 1로 내려간다. */
export const PREFERRED_SCALE = 2;
/** 열 수·배율이 경계에서 왔다 갔다 하지 않게 늘릴 때만 두는 여유 (px) */
export const RESIZE_SLACK = 16;
/** offline이 된 지 이 시간 안이면 오피스에 "자리 비움" 책상으로 남긴다 */
export const OFFLINE_SHOW_MS = 10 * 60_000;
/** 책상 칸: 책상 + 옆 보조 의자 2개 + 이름표 자리 */
export const CELL_W = 5 * TILE;
export const CELL_H = 4 * TILE;
export const WALL_H = 3 * TILE;
export const MARGIN_X = TILE;
/** 벽과 첫 책상 줄 사이 */
export const GAP_TOP = TILE;
export const MARGIN_BOTTOM = TILE;
/** 에이전트가 없어도 이만큼의 줄 높이는 확보 */
export const MIN_ROWS = 2;
/** 부모 책상 하나에 붙일 수 있는 보조 의자 수 */
export const SUB_SEATS = 2;

export function roomWidth(cols: number): number {
  return MARGIN_X * 2 + cols * CELL_W;
}

/** 배율 PREFERRED_SCALE에서 가로로 들어가는 만큼 열을 늘린다 (MIN_COLS~MAX_COLS). */
export function chooseCols(viewW: number, scale = PREFERRED_SCALE): number {
  const fit = Math.floor((viewW / scale - MARGIN_X * 2) / CELL_W);
  return Math.max(MIN_COLS, Math.min(MAX_COLS, fit));
}

/**
 * 히스테리시스가 있는 열 수: 줄일 때는 바로, 늘릴 때는 RESIZE_SLACK만큼 더 넓어야 늘린다.
 * 패널을 끌어 폭이 경계 근처에서 흔들려도 열 수(=레이아웃 재생성)가 왕복하지 않는다.
 */
export function chooseColsStable(viewW: number, current: number, scale = PREFERRED_SCALE): number {
  const fresh = chooseCols(viewW, scale);
  if (current <= 0 || fresh <= current) return fresh;
  return Math.max(current, chooseCols(viewW - RESIZE_SLACK, scale));
}

/** 오피스에 그릴 에이전트인가: 오래된 offline(OFFLINE_SHOW_MS 초과)은 숨긴다. 대시보드에는 남는다. */
export function visibleInOffice(a: { status: string; lastTs: number; statusSince?: number }, now: number): boolean {
  if (a.status !== 'offline') return true;
  return now - (a.statusSince ?? a.lastTs) <= OFFLINE_SHOW_MS;
}

export interface LayoutAgent {
  id: string;
  /** 서브에이전트면 부모 agentId */
  parent?: string;
  offline: boolean;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DeskSlot {
  agentId: string;
  col: number;
  row: number;
  /** 칸 왼쪽 위 */
  x: number;
  y: number;
  /** 메인 에이전트의 큰 책상 (방 앞쪽 가운데, col/row = -1) */
  boss?: boolean;
}

/** 메인 에이전트 책상 칸 (모니터 2대 + 보조 의자 2개) */
export const BOSS_W = 7 * TILE;
/** 큰 책상 칸 안에서 보조 의자 위치 */
export const BOSS_SUB_SEAT_OFFSETS: readonly { x: number; y: number }[] = [
  { x: 91, y: 22 },
  { x: 101, y: 22 },
];

export interface SubSlot {
  agentId: string;
  parentId: string;
  seat: number;
  /** 보조 의자 위치 (칸 기준이 아닌 방 기준) */
  x: number;
  y: number;
}

export interface WallObjects {
  windows: Rect[];
  whiteboard: Rect;
  rack: Rect;
  panel: Rect;
  door: Rect;
  /** 벽시계 (실제 시각) */
  clock: Rect;
  /** 책장 (창문과 화이트보드 사이, 바닥에 섬) */
  shelf: Rect;
  /** 라운지 코너: 정수기 + 커피머신 (랙 오른쪽, 바닥에 섬). 쉬는 캐릭터가 여기로 간다 */
  lounge: Rect;
  /** git 게시판 (시계와 랙 사이 벽) → 저장소 패널 */
  gitBoard: Rect;
}

export interface RoomLayout {
  width: number;
  height: number;
  rows: number;
  /** 책상 줄이 놓이는 바닥 영역 */
  floor: Rect;
  desks: DeskSlot[];
  subs: SubSlot[];
  objects: WallObjects;
}

/** 칸 안에서 보조 의자 위치 (책상 오른쪽) */
export const SUB_SEAT_OFFSETS: readonly { x: number; y: number }[] = [
  { x: 57, y: 22 },
  { x: 68, y: 22 },
];

/**
 * 정렬: 들어온 순서(firstSeen)를 유지하되 offline은 뒤로. 안정 정렬.
 * firstSeen에 없는 id는 맨 뒤(들어온 순서대로).
 */
export function orderAgents<T extends LayoutAgent>(agents: T[], firstSeen: readonly string[]): T[] {
  const rank = new Map(firstSeen.map((id, i) => [id, i]));
  return agents
    .map((a, i) => ({ a, i, r: rank.get(a.id) ?? firstSeen.length + i }))
    .sort((p, q) => Number(p.a.offline) - Number(q.a.offline) || p.r - q.r)
    .map((p) => p.a);
}

export function wallObjects(width: number): WallObjects {
  const y = 6;
  const panel = { x: width - 5 * TILE + 4, y: y + 10, w: 12, h: 16 };
  // 두 번째 창 자리에는 git 게시판이 걸린다
  const windows: Rect[] = [{ x: TILE, y: y + 4, w: 2 * TILE, h: 26 }];
  // 방이 넓어지면 라운지와 배전반 사이에 창문을 더 단다
  for (let x = 18 * TILE; x + 3 * TILE <= panel.x - TILE; x += 5 * TILE) windows.push({ x, y: y + 4, w: 2 * TILE, h: 26 });
  const rack = { x: 13 * TILE, y: y - 2, w: 2 * TILE, h: WALL_H - y + 6 };
  return {
    windows,
    whiteboard: { x: 4 * TILE, y: y + 2, w: 4 * TILE + 8, h: 30 },
    rack,
    panel,
    door: { x: width - 3 * TILE, y: y - 2, w: 2 * TILE, h: WALL_H - y + 2 },
    clock: { x: 8 * TILE + 13, y: y + 6, w: 11, h: 11 },
    shelf: { x: 3 * TILE + 1, y: WALL_H - 26, w: 13, h: 28 },
    lounge: { x: rack.x + rack.w + 4, y: WALL_H - 24, w: 30, h: 28 },
    gitBoard: { x: 10 * TILE - 4, y: y + 3, w: 38, h: 26 },
  };
}

/**
 * 에이전트 목록(이미 정렬됨) → 책상·보조 의자 좌표와 방 크기.
 * 서브에이전트는 부모가 목록에 있고 보조 의자가 남아 있으면 부모 옆에 앉고, 아니면 일반 책상을 받는다.
 */
export function computeLayout(agents: readonly LayoutAgent[], cols: number = MIN_COLS, mainId?: string): RoomLayout {
  const ids = new Set(agents.map((a) => a.id));
  const boss = mainId && ids.has(mainId) ? mainId : undefined;
  const seatCount = new Map<string, number>();
  const seated: { agent: LayoutAgent; parentId: string; seat: number }[] = [];
  const deskAgents: LayoutAgent[] = [];

  for (const a of agents) {
    if (a.id === boss) continue; // 메인은 앞쪽 큰 책상
    const parent = a.parent;
    if (parent && parent !== a.id && ids.has(parent)) {
      const parentAgent = agents.find((p) => p.id === parent);
      // 부모 자신이 보조 의자에 앉은 서브에이전트면 책상이 없으므로 제외
      const parentHasDesk = parentAgent && (parentAgent.id === boss || !(parentAgent.parent && ids.has(parentAgent.parent)));
      const used = seatCount.get(parent) ?? 0;
      if (parentHasDesk && used < SUB_SEATS) {
        seatCount.set(parent, used + 1);
        seated.push({ agent: a, parentId: parent, seat: used });
        continue;
      }
    }
    deskAgents.push(a);
  }

  const width = roomWidth(cols);
  // 메인이 있으면 맨 앞 줄 가운데에 큰 책상, 나머지 그리드는 한 줄 아래부터
  const gridTop = WALL_H + GAP_TOP + (boss ? CELL_H : 0);
  const desks: DeskSlot[] = deskAgents.map((a, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    return { agentId: a.id, col, row, x: MARGIN_X + col * CELL_W, y: gridTop + row * CELL_H };
  });
  if (boss) desks.unshift({ agentId: boss, col: -1, row: -1, x: Math.floor((width - BOSS_W) / 2), y: WALL_H + GAP_TOP, boss: true });
  const deskById = new Map(desks.map((d) => [d.agentId, d]));

  const subs: SubSlot[] = [];
  for (const s of seated) {
    const d = deskById.get(s.parentId);
    if (!d) {
      // 부모가 보조 의자에 앉게 된 경우 등 — 위 검사로 생기지 않지만 방어적으로
      continue;
    }
    const off = (d.boss ? BOSS_SUB_SEAT_OFFSETS : SUB_SEAT_OFFSETS)[s.seat]!;
    subs.push({ agentId: s.agent.id, parentId: s.parentId, seat: s.seat, x: d.x + off.x, y: d.y + off.y });
  }

  const gridDesks = desks.length - (boss ? 1 : 0);
  const rows = Math.max(MIN_ROWS, Math.ceil(gridDesks / cols) + (boss ? 1 : 0));
  const floorTop = WALL_H;
  const height = WALL_H + GAP_TOP + rows * CELL_H + MARGIN_BOTTOM;
  return {
    width,
    height,
    rows,
    floor: { x: 0, y: floorTop, w: width, h: height - floorTop },
    desks,
    subs,
    objects: wallObjects(width),
  };
}

/** 벽 앞 통로 (걷는 캐릭터의 발 y) */
export const WALK_TOP_Y = WALL_H + GAP_TOP - 4;

/**
 * 책상 자리 → 라운지 길의 입력. charX는 그 책상의 캐릭터 x (DeskGeom.charX), slot은 라운지에서 설 자리 번호.
 * 일어선 자리는 책상 윗면 바로 위(몸이 책상에 가리지 않게), 통로는 이 줄 칸 바로 위다.
 */
export function routeInput(l: RoomLayout, d: DeskSlot, charX: number, slot: number): RouteInput {
  const lounge = l.objects.lounge;
  return {
    seat: { x: d.x + charX + 8, y: d.y + 32 },
    corridorY: d.y - 4,
    topY: WALK_TOP_Y,
    aisleXs: [MARGIN_X / 2, l.width - MARGIN_X / 2],
    lounge: { x: lounge.x + Math.floor(lounge.w / 2) + (slot - 1) * 10, y: WALK_TOP_Y },
  };
}

/**
 * 정수 배율과 가운데 정렬 오프셋.
 * 방 전체가 들어가는 배율을 쓰되, 그게 minScale보다 작으면 (가로가 허락하는 한) minScale을 지키고 세로는 스크롤한다.
 */
export function fitScale(
  viewW: number,
  viewH: number,
  roomW: number,
  roomH: number,
  minScale = PREFERRED_SCALE,
): { scale: number; x: number; y: number } {
  const byW = Math.floor(viewW / roomW);
  const both = Math.min(byW, Math.floor(viewH / roomH));
  const scale = Math.max(1, both, Math.min(minScale, byW));
  return {
    scale,
    x: Math.max(0, Math.floor((viewW - roomW * scale) / 2)),
    y: Math.max(0, Math.floor((viewH - roomH * scale) / 2)),
  };
}

/** 레이아웃을 다시 만들어야 하는지 판단하는 키 (에이전트 집합·순서·offline 여부·부모) */
/** fitScale + 히스테리시스: 배율을 올릴 때만 RESIZE_SLACK 여유가 있어야 올린다 (내릴 때는 바로) */
export function fitScaleStable(
  viewW: number,
  viewH: number,
  roomW: number,
  roomH: number,
  prevScale: number,
  minScale = PREFERRED_SCALE,
): { scale: number; x: number; y: number } {
  const fresh = fitScale(viewW, viewH, roomW, roomH, minScale);
  if (prevScale <= 0 || fresh.scale <= prevScale) return fresh;
  const guarded = fitScale(viewW - RESIZE_SLACK, viewH - RESIZE_SLACK, roomW, roomH, minScale);
  const scale = Math.max(prevScale, guarded.scale);
  if (scale === fresh.scale) return fresh;
  return {
    scale,
    x: Math.max(0, Math.floor((viewW - roomW * scale) / 2)),
    y: Math.max(0, Math.floor((viewH - roomH * scale) / 2)),
  };
}

export function layoutKey(agents: readonly LayoutAgent[], cols: number = MIN_COLS, mainId = ''): string {
  return `${cols}|${mainId}\n${agents.map((a) => `${a.id}|${a.offline ? 1 : 0}|${a.parent ?? ''}`).join('\n')}`;
}
