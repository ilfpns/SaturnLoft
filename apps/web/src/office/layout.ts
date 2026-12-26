/** 방 레이아웃 계산 (순수 함수). 모든 좌표는 논리 픽셀(타일 16px). */

export const TILE = 16;
export const COLS = 4;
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

export const ROOM_W = MARGIN_X * 2 + COLS * CELL_W;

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
}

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
  return {
    windows: [
      { x: TILE, y: y + 4, w: 2 * TILE, h: 26 },
      { x: 10 * TILE, y: y + 4, w: 2 * TILE, h: 26 },
    ],
    whiteboard: { x: 4 * TILE, y: y + 2, w: 4 * TILE + 8, h: 30 },
    rack: { x: 13 * TILE, y: y - 2, w: 2 * TILE, h: WALL_H - y + 6 },
    panel: { x: width - 5 * TILE + 4, y: y + 10, w: 12, h: 16 },
    door: { x: width - 3 * TILE, y: y - 2, w: 2 * TILE, h: WALL_H - y + 2 },
  };
}

/**
 * 에이전트 목록(이미 정렬됨) → 책상·보조 의자 좌표와 방 크기.
 * 서브에이전트는 부모가 목록에 있고 보조 의자가 남아 있으면 부모 옆에 앉고, 아니면 일반 책상을 받는다.
 */
export function computeLayout(agents: readonly LayoutAgent[]): RoomLayout {
  const ids = new Set(agents.map((a) => a.id));
  const seatCount = new Map<string, number>();
  const seated: { agent: LayoutAgent; parentId: string; seat: number }[] = [];
  const deskAgents: LayoutAgent[] = [];

  for (const a of agents) {
    const parent = a.parent;
    if (parent && parent !== a.id && ids.has(parent)) {
      const parentAgent = agents.find((p) => p.id === parent);
      // 부모 자신이 보조 의자에 앉은 서브에이전트면 책상이 없으므로 제외
      const parentHasDesk = parentAgent && !(parentAgent.parent && ids.has(parentAgent.parent));
      const used = seatCount.get(parent) ?? 0;
      if (parentHasDesk && used < SUB_SEATS) {
        seatCount.set(parent, used + 1);
        seated.push({ agent: a, parentId: parent, seat: used });
        continue;
      }
    }
    deskAgents.push(a);
  }

  const desks: DeskSlot[] = deskAgents.map((a, i) => {
    const col = i % COLS;
    const row = Math.floor(i / COLS);
    return { agentId: a.id, col, row, x: MARGIN_X + col * CELL_W, y: WALL_H + GAP_TOP + row * CELL_H };
  });
  const deskById = new Map(desks.map((d) => [d.agentId, d]));

  const subs: SubSlot[] = [];
  for (const s of seated) {
    const d = deskById.get(s.parentId);
    if (!d) {
      // 부모가 보조 의자에 앉게 된 경우 등 — 위 검사로 생기지 않지만 방어적으로
      continue;
    }
    const off = SUB_SEAT_OFFSETS[s.seat]!;
    subs.push({ agentId: s.agent.id, parentId: s.parentId, seat: s.seat, x: d.x + off.x, y: d.y + off.y });
  }

  const rows = Math.max(MIN_ROWS, Math.ceil(desks.length / COLS));
  const floorTop = WALL_H;
  const height = WALL_H + GAP_TOP + rows * CELL_H + MARGIN_BOTTOM;
  return {
    width: ROOM_W,
    height,
    rows,
    floor: { x: 0, y: floorTop, w: ROOM_W, h: height - floorTop },
    desks,
    subs,
    objects: wallObjects(ROOM_W),
  };
}

/** 컨테이너 크기에 맞는 정수 배율(최소 1)과 가운데 정렬 오프셋 */
export function fitScale(viewW: number, viewH: number, roomW: number, roomH: number): { scale: number; x: number; y: number } {
  const scale = Math.max(1, Math.floor(Math.min(viewW / roomW, viewH / roomH)));
  return {
    scale,
    x: Math.floor((viewW - roomW * scale) / 2),
    y: Math.max(0, Math.floor((viewH - roomH * scale) / 2)),
  };
}

/** 레이아웃을 다시 만들어야 하는지 판단하는 키 (에이전트 집합·순서·offline 여부·부모) */
export function layoutKey(agents: readonly LayoutAgent[]): string {
  return agents.map((a) => `${a.id}|${a.offline ? 1 : 0}|${a.parent ?? ''}`).join('\n');
}
