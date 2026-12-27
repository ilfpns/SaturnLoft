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

/** 오피스에 그릴 에이전트인가: 오래된 offline(OFFLINE_SHOW_MS 초과)은 숨긴다. 대시보드에는 남는다. */
export function visibleInOffice(a: { status: string; lastTs: number; statusSince?: number }, now: number): boolean {
  if (a.status !== 'offline') return true;
  return now - (a.statusSince ?? a.lastTs) <= OFFLINE_SHOW_MS;
}

/**
 * 같은 이름의 살아 있는(offline이 아닌) 에이전트가 있으면 offline 쪽(이전 세션)은 오피스에서 숨긴다.
 * 이름표로 둘을 구분할 수 없어서다. 대시보드에는 그대로 남는다. 서브에이전트(parent)는 건드리지 않는다.
 */
export function hideOfflineDuplicates<T extends { name: string; status: string; meta?: Record<string, unknown> }>(agents: readonly T[]): T[] {
  const top = (a: T) => !(typeof a.meta?.parent === 'string' && a.meta.parent);
  const live = new Set(agents.filter((a) => a.status !== 'offline' && top(a)).map((a) => a.name.toLowerCase()));
  return agents.filter((a) => a.status !== 'offline' || !top(a) || !live.has(a.name.toLowerCase()));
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
  /** 창문 사이사이 액자 (넓은 방에서 창 줄을 채운다) */
  frames: Rect[];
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
  /** 책상 그리드 (메인 책상 줄 포함, 비어 있는 줄도 포함). 옆 통로는 이 바로 바깥 */
  grid: Rect;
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
  const frames: Rect[] = [];
  // 방이 넓어지면 라운지와 배전반 사이에 창문을 더 단다 (세 칸마다 하나는 액자)
  for (let x = 18 * TILE, k = 0; x + 3 * TILE <= panel.x - TILE; x += 5 * TILE, k++) {
    if (k % 3 === 2) frames.push({ x: x + 6, y: y + 7, w: 20, h: 16 });
    else windows.push({ x, y: y + 4, w: 2 * TILE, h: 26 });
  }
  const rack = { x: 13 * TILE, y: y - 2, w: 2 * TILE, h: WALL_H - y + 6 };
  return {
    windows,
    frames,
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

export interface SeatPlan {
  /** 메인 에이전트 (큰 책상) */
  boss: string | undefined;
  /** 일반 책상을 받는 에이전트 (순서대로) */
  deskAgents: LayoutAgent[];
  /** 부모 책상 옆 보조 의자에 앉는 서브에이전트 */
  seated: { agent: LayoutAgent; parentId: string; seat: number }[];
}

/**
 * 누가 책상을 받고 누가 보조 의자에 앉는지.
 * 서브에이전트는 부모가 목록에 있고 보조 의자가 남아 있으면 부모 옆에 앉고, 아니면 일반 책상을 받는다.
 */
export function assignSeats(agents: readonly LayoutAgent[], mainId?: string): SeatPlan {
  const ids = new Set(agents.map((a) => a.id));
  const boss = mainId && ids.has(mainId) ? mainId : undefined;
  const seatCount = new Map<string, number>();
  const seated: SeatPlan['seated'] = [];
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
  return { boss, deskAgents, seated };
}

/** 책상 줄 수 (메인 책상 줄 포함, 최소 MIN_ROWS) */
export function rowsFor(deskCount: number, cols: number, boss: boolean): number {
  return Math.max(MIN_ROWS, Math.ceil(deskCount / cols) + (boss ? 1 : 0));
}

/** 책상 줄을 다 담는 방 높이 (논리 px) */
export function contentHeight(rows: number): number {
  return WALL_H + GAP_TOP + rows * CELL_H + MARGIN_BOTTOM;
}

/** 화면을 채우는 방 크기 (타일). roomForViewport가 고른다 */
export interface RoomSize {
  wTiles: number;
  hTiles: number;
}

/**
 * 에이전트 목록(이미 정렬됨) → 책상·보조 의자 좌표와 방 크기.
 * room이 없으면 책상 수에 맞춘 상자 방, 있으면 그 크기(화면)를 채우는 방에 책상 그리드를 가운데 둔다.
 * 책상 줄이 화면보다 길면 방이 아래로 늘어난다 (세로 스크롤).
 */
export function computeLayout(agents: readonly LayoutAgent[], cols: number = MIN_COLS, mainId?: string, room?: RoomSize): RoomLayout {
  const { boss, deskAgents, seated } = assignSeats(agents, mainId);

  const width = room ? Math.max(room.wTiles * TILE, roomWidth(cols)) : roomWidth(cols);
  const gridW = cols * CELL_W;
  // 그리드는 타일 단위로 가운데 (상자 방이면 왼쪽 여백 = MARGIN_X)
  const gridX = room ? Math.max(MARGIN_X, Math.floor((width - gridW) / 2 / TILE) * TILE) : MARGIN_X;
  const top = WALL_H + GAP_TOP;
  // 메인이 있으면 맨 앞 줄 가운데에 큰 책상, 나머지 그리드는 한 줄 아래부터
  const gridTop = top + (boss ? CELL_H : 0);
  const desks: DeskSlot[] = deskAgents.map((a, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    return { agentId: a.id, col, row, x: gridX + col * CELL_W, y: gridTop + row * CELL_H };
  });
  if (boss) desks.unshift({ agentId: boss, col: -1, row: -1, x: gridX + Math.floor((gridW - BOSS_W) / 2), y: top, boss: true });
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

  const rows = rowsFor(deskAgents.length, cols, !!boss);
  const floorTop = WALL_H;
  const height = Math.max(contentHeight(rows), room ? room.hTiles * TILE : 0);
  return {
    width,
    height,
    rows,
    floor: { x: 0, y: floorTop, w: width, h: height - floorTop },
    grid: { x: gridX, y: top, w: gridW, h: rows * CELL_H },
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
    aisleXs: [l.grid.x - MARGIN_X / 2, l.grid.x + l.grid.w + MARGIN_X / 2],
    lounge: { x: lounge.x + Math.floor(lounge.w / 2) + (slot - 1) * 10, y: WALK_TOP_Y },
  };
}

/** 방 논리 폭이 이보다 넓어질 화면이면 배율을 하나 올린다 (큰 모니터에서 책상이 너무 작아지지 않게) */
export const MAX_ROOM_W = 1024;
/** 방 크기는 이 타일 수 단위로만 바뀐다 (패널을 끄는 동안 장식이 매번 다시 배치되지 않게) */
export const ROOM_BUCKET = 2;

/**
 * 화면 폭 → 정수 배율. 기본 PREFERRED_SCALE(책상 칸 160 CSS px),
 * 그 배율로 MIN_COLS 방이 안 들어가면 1, 방이 MAX_ROOM_W보다 넓어지면 더 올린다.
 */
export function chooseScale(availW: number): number {
  if (availW / PREFERRED_SCALE < roomWidth(MIN_COLS)) return 1;
  let s = PREFERRED_SCALE;
  while (availW / s > MAX_ROOM_W) s++;
  return s;
}

/** chooseScale + 히스테리시스: 올릴 때만 RESIZE_SLACK 여유가 있어야 올린다 (내릴 때는 바로) */
export function chooseScaleStable(availW: number, prev: number): number {
  const fresh = chooseScale(availW);
  if (prev <= 0 || fresh <= prev) return fresh;
  return Math.max(prev, chooseScale(availW - RESIZE_SLACK));
}

/** 방 폭(타일)에 들어가는 열 수 (MIN_COLS~MAX_COLS, 양옆 통로 MARGIN_X 포함) */
export function colsForWidth(wTiles: number): number {
  const fit = Math.floor((wTiles * TILE - MARGIN_X * 2) / CELL_W);
  return Math.max(MIN_COLS, Math.min(MAX_COLS, fit));
}

/** 열 수 + 히스테리시스: 줄일 때는 바로, 늘릴 때는 ROOM_BUCKET 타일만큼 더 넓어야 늘린다 */
export function colsForWidthStable(wTiles: number, prev: number): number {
  const fresh = colsForWidth(wTiles);
  if (prev <= 0 || fresh <= prev) return fresh;
  return Math.max(prev, colsForWidth(wTiles - ROOM_BUCKET));
}

export interface RoomFit extends RoomSize {
  scale: number;
  cols: number;
}

/**
 * 화면(CSS px)을 채우는 방: 배율을 먼저 고르고, 방 = 화면 / 배율 (ROOM_BUCKET 타일 단위로 내림).
 * 열 수 = 책상 수 (MIN_COLS 이상, 폭이 허락하는 만큼까지). 책상 줄이 화면보다 길면 hTiles가 늘어난다 (스크롤).
 * prev를 주면 배율·열 수에 히스테리시스.
 */
export function roomForViewport(
  availW: number,
  availH: number,
  deskCount: number,
  opts: { boss?: boolean; prev?: { scale: number; cols: number } } = {},
): RoomFit {
  const w = Math.max(1, availW);
  const h = Math.max(1, availH);
  const prev = opts.prev;
  const scale = prev && prev.scale > 0 ? chooseScaleStable(w, prev.scale) : chooseScale(w);
  const bucket = (n: number) => Math.floor(n / ROOM_BUCKET) * ROOM_BUCKET;
  const viewW = bucket(Math.floor(w / scale / TILE));
  // 배율이 바뀌면 이전 열 수는 의미가 없다
  const fit = prev && prev.scale === scale ? colsForWidthStable(viewW, prev.cols) : colsForWidth(viewW);
  // 책상이 적으면 그만큼만 (그리드가 방 가운데에 모이고 양옆은 장식 자리), 많으면 폭이 허락하는 만큼
  const cols = Math.min(fit, Math.max(MIN_COLS, deskCount));
  const wTiles = Math.max(viewW, Math.ceil(roomWidth(cols) / TILE));
  const rows = rowsFor(deskCount, cols, !!opts.boss);
  const hTiles = Math.max(bucket(Math.floor(h / scale / TILE)), Math.ceil(contentHeight(rows) / TILE));
  return { scale, wTiles, hTiles, cols };
}

/** 방(논리 px)을 화면에 놓는 오프셋: 가로 가운데, 위는 붙인다. 남는 몇 px은 바닥·벽을 캔버스 끝까지 늘려 덮는다 */
export function roomOffset(availW: number, roomW: number, scale: number): number {
  return Math.max(0, Math.floor((availW - roomW * scale) / 2));
}

/** 레이아웃을 다시 만들어야 하는지 판단하는 키 (에이전트 집합·순서·offline 여부·부모) */
export function layoutKey(agents: readonly LayoutAgent[], cols: number = MIN_COLS, mainId = ''): string {
  return `${cols}|${mainId}\n${agents.map((a) => `${a.id}|${a.offline ? 1 : 0}|${a.parent ?? ''}`).join('\n')}`;
}
