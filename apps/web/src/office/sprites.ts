import type { Graphics } from 'pixi.js';
import type { AgentKind } from '@oma/shared';
import { OFFICE, STATUS_COLORS, type Look } from './palette.ts';
import type { Rect } from './layout.ts';

/** 모든 그림은 논리 픽셀 사각형으로 직접 찍는다. */
function px(g: Graphics, x: number, y: number, w: number, h: number, color: number, alpha = 1): void {
  g.rect(x, y, w, h).fill({ color, alpha });
}

/** 색을 어둡게/밝게 (factor < 1 어둡게) */
export function shade(color: number, factor: number): number {
  const ch = (s: number) => Math.max(0, Math.min(255, Math.round(((color >> s) & 0xff) * factor)));
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}

/** '#'=켜짐인 문자열 비트맵을 찍는다. */
function bitmap(g: Graphics, x: number, y: number, rows: readonly string[], color: number): void {
  rows.forEach((row, j) => {
    for (let i = 0; i < row.length; i++) if (row[i] === '#') px(g, x + i, y + j, 1, 1, color);
  });
}

// ─── 방 ──────────────────────────────────────────────────────────

export function drawFloor(g: Graphics, area: Rect, tile: number): void {
  for (let ty = 0; ty * tile < area.h; ty++) {
    for (let tx = 0; tx * tile < area.w; tx++) {
      const x = area.x + tx * tile;
      const y = area.y + ty * tile;
      px(g, x, y, tile, tile, (tx + ty) % 2 === 0 ? OFFICE.floorA : OFFICE.floorB);
      // 나무 결: 타일마다 짧은 선 하나
      px(g, x + ((tx * 7 + ty * 3) % 10) + 2, y + 5 + ((tx + ty * 5) % 6), 4, 1, OFFICE.floorLine, 0.6);
    }
  }
}

export function drawWall(g: Graphics, width: number, height: number): void {
  px(g, 0, 0, width, height, OFFICE.wall);
  px(g, 0, 0, width, 2, OFFICE.wallTrim);
  px(g, 0, height - 10, width, 1, OFFICE.wallTrim); // 몰딩
  px(g, 0, height - 3, width, 3, OFFICE.baseboard);
}

export function drawWindow(g: Graphics, r: Rect, seed: number): void {
  px(g, r.x, r.y, r.w, r.h, OFFICE.windowFrame);
  px(g, r.x + 2, r.y + 2, r.w - 4, r.h - 4, OFFICE.windowSky);
  // 별 몇 개 (seed로 고정 배치)
  for (let i = 0; i < 4; i++) {
    const sx = r.x + 3 + ((seed * 7 + i * 11) % (r.w - 6));
    const sy = r.y + 3 + ((seed * 5 + i * 7) % (r.h - 8));
    px(g, sx, sy, 1, 1, OFFICE.windowStar, i % 2 ? 0.6 : 1);
  }
  // 창살
  px(g, r.x + r.w / 2 - 1, r.y + 2, 2, r.h - 4, OFFICE.windowFrame);
  px(g, r.x + 2, r.y + r.h / 2 - 1, r.w - 4, 1, OFFICE.windowFrame);
  px(g, r.x - 1, r.y + r.h, r.w + 2, 2, shade(OFFICE.windowFrame, 0.8)); // 창턱
}

/** 화이트보드: 작업 그래프를 닮은 낙서 */
export function drawWhiteboard(g: Graphics, r: Rect): void {
  px(g, r.x, r.y, r.w, r.h, OFFICE.whiteboardFrame);
  px(g, r.x + 2, r.y + 2, r.w - 4, r.h - 6, OFFICE.whiteboard);
  px(g, r.x + 4, r.y + r.h - 3, r.w - 8, 2, shade(OFFICE.whiteboardFrame, 0.8)); // 펜 받침
  px(g, r.x + 8, r.y + r.h - 4, 4, 1, OFFICE.ink[1]);
  px(g, r.x + 14, r.y + r.h - 4, 4, 1, OFFICE.ink[0]);
  const [blue, red, green] = OFFICE.ink;
  const box = (x: number, y: number, c: number) => {
    px(g, r.x + x, r.y + y, 8, 1, c);
    px(g, r.x + x, r.y + y + 5, 8, 1, c);
    px(g, r.x + x, r.y + y, 1, 6, c);
    px(g, r.x + x + 7, r.y + y, 1, 6, c);
  };
  box(6, 6, blue);
  box(28, 5, green);
  box(28, 16, red);
  box(52, 10, blue);
  px(g, r.x + 14, r.y + 8, 14, 1, shade(blue, 1.2)); // 화살표 선
  px(g, r.x + 14, r.y + 11, 6, 1, shade(blue, 1.2));
  px(g, r.x + 20, r.y + 11, 1, 8, shade(blue, 1.2));
  px(g, r.x + 20, r.y + 18, 8, 1, shade(blue, 1.2));
  px(g, r.x + 36, r.y + 8, 16, 1, shade(green, 1.1));
  px(g, r.x + 36, r.y + 19, 10, 1, shade(red, 1.1));
  px(g, r.x + 45, r.y + 13, 1, 7, shade(red, 1.1));
  px(g, r.x + 45, r.y + 13, 7, 1, shade(red, 1.1));
}

export function drawRack(g: Graphics, r: Rect): void {
  px(g, r.x, r.y, r.w, r.h, OFFICE.rack);
  px(g, r.x + 1, r.y + 1, r.w - 2, 1, shade(OFFICE.rack, 1.6));
  for (let y = r.y + 4; y < r.y + r.h - 6; y += 6) px(g, r.x + 3, y, r.w - 6, 4, OFFICE.rackSlot);
  // 큰 모니터 (대시보드 느낌)
  px(g, r.x + 3, r.y + 4, r.w - 6, 12, OFFICE.monitorFrame);
  px(g, r.x + 4, r.y + 5, r.w - 8, 10, 0x182334);
  px(g, r.x + 6, r.y + 12, 2, 2, STATUS_COLORS.tool);
  px(g, r.x + 9, r.y + 10, 2, 4, STATUS_COLORS.thinking);
  px(g, r.x + 12, r.y + 8, 2, 6, STATUS_COLORS['waiting-user']);
  px(g, r.x + 15, r.y + 11, 2, 3, STATUS_COLORS.tool);
  px(g, r.x + 18, r.y + 7, 2, 7, STATUS_COLORS.thinking);
  px(g, r.x + 1, r.y + r.h - 2, r.w - 2, 2, shade(OFFICE.rack, 0.7));
}

/** 랙의 LED (깜빡임은 매번 다시 그린다) */
export function drawRackLeds(g: Graphics, r: Rect, frame: number): void {
  g.clear();
  let i = 0;
  for (let y = r.y + 22; y < r.y + r.h - 6; y += 6) {
    for (let k = 0; k < 3; k++, i++) {
      const on = ((i * 7 + frame * (k + 1)) % 5) < 3;
      px(g, r.x + 5 + k * 3, y + 1, 1, 1, on ? OFFICE.rackLed : OFFICE.rackLedOff);
    }
  }
}

export function drawPanel(g: Graphics, r: Rect): void {
  px(g, r.x, r.y, r.w, r.h, OFFICE.panelDark);
  px(g, r.x + 1, r.y + 1, r.w - 2, r.h - 2, OFFICE.panel);
  // 번개 표시
  bitmap(g, r.x + 3, r.y + 3, ['..##', '.##.', '####', '.##.', '##..'], STATUS_COLORS['waiting-user']);
  px(g, r.x + 3, r.y + 10, 2, 3, OFFICE.panelDark); // 레버
  px(g, r.x + 7, r.y + 10, 2, 3, OFFICE.panelDark);
  px(g, r.x + 7, r.y + 10, 2, 1, STATUS_COLORS.tool);
  px(g, r.x + r.w / 2 - 1, r.y + r.h, 2, 6, OFFICE.panelDark); // 전선
}

export function drawDoor(g: Graphics, r: Rect): void {
  px(g, r.x - 2, r.y - 2, r.w + 4, r.h + 2, OFFICE.wallTrim);
  px(g, r.x, r.y, r.w, r.h, OFFICE.door);
  px(g, r.x + 3, r.y + 3, r.w - 6, 12, OFFICE.doorDark);
  px(g, r.x + 3, r.y + 18, r.w - 6, r.h - 22, OFFICE.doorDark);
  px(g, r.x + 4, r.y + 4, r.w - 8, 10, OFFICE.door);
  px(g, r.x + 4, r.y + 19, r.w - 8, r.h - 24, OFFICE.door);
  px(g, r.x + r.w - 6, r.y + r.h / 2 + 2, 2, 2, OFFICE.doorKnob);
}

export function drawPlant(g: Graphics, x: number, y: number): void {
  const leaf = 0x4f8a4a;
  const leafDark = 0x3b6b38;
  px(g, x + 3, y + 10, 8, 7, 0xa65a3a);
  px(g, x + 2, y + 10, 10, 2, 0xbd6c47);
  bitmap(g, x, y, ['.....##.....', '..##.##.#...', '.####.####..', '..###.###...', '...#####....', '....###.....'], leaf);
  bitmap(g, x, y + 3, ['#........#..', '.#......#...', '..#....#....'], leafDark);
}

// ─── 책상 ────────────────────────────────────────────────────────

/** 책상 칸 안의 배치 (칸 기준 좌표) */
export interface DeskGeom {
  charX: number;
  charY: number;
  deskX: number;
  deskW: number;
  monitors: readonly Rect[];
  screens: readonly Rect[];
  labelX: number;
  labelY: number;
  /** 클릭 영역 너비 (보조 의자와 겹치지 않게) */
  hitW: number;
}

export const DESK: DeskGeom = {
  charX: 26,
  charY: 12,
  deskX: 4,
  deskW: 48,
  monitors: [{ x: 6, y: 16, w: 18, h: 13 }],
  screens: [{ x: 8, y: 18, w: 14, h: 9 }],
  labelX: 28,
  labelY: 50,
  hitW: 56,
};

/** 메인 에이전트의 큰 책상: 가운데 캐릭터, 양옆 모니터 2대 (칸 너비 BOSS_W = 112) */
export const BOSS_DESK: DeskGeom = {
  charX: 40,
  charY: 12,
  deskX: 4,
  deskW: 84,
  monitors: [
    { x: 9, y: 16, w: 18, h: 13 },
    { x: 65, y: 16, w: 18, h: 13 },
  ],
  screens: [
    { x: 11, y: 18, w: 14, h: 9 },
    { x: 67, y: 18, w: 14, h: 9 },
  ],
  labelX: 46,
  labelY: 50,
  hitW: 90,
};

export function drawChair(g: Graphics, x: number, y: number): void {
  px(g, x + 1, y + 8, 14, 13, OFFICE.chair);
  px(g, x + 2, y + 9, 12, 11, OFFICE.chairSeat);
  px(g, x + 7, y + 21, 2, 4, OFFICE.chair);
}

export function drawDesk(g: Graphics, d: DeskGeom = DESK): void {
  const x = d.deskX;
  const w = d.deskW;
  px(g, x - 1, 29, w + 2, 1, OFFICE.outline, 0.35); // 그림자
  px(g, x, 30, w, 4, OFFICE.deskTop);
  px(g, x, 34, w, 10, OFFICE.desk);
  px(g, x, 34, w, 1, OFFICE.deskDark);
  px(g, x + w - 12, 38, 6, 1, OFFICE.deskDark); // 서랍 손잡이
  if (w > 60) px(g, x + 6, 38, 6, 1, OFFICE.deskDark);
  px(g, x + 1, 44, 3, 4, OFFICE.deskDark);
  px(g, x + w - 4, 44, 3, 4, OFFICE.deskDark);
  // 키보드(캐릭터 앞)·머그
  px(g, d.charX + 1, 31, 13, 2, 0x9aa0a8);
  px(g, d.charX + 2, 31, 11, 1, 0xc4c9cf);
  const mug = w > 60 ? d.charX + 17 : x + w - 7;
  px(g, mug, 29, 3, 4, 0xe8e4da);
  px(g, mug + 3, 30, 1, 2, 0xe8e4da);
}

export function drawMonitorFrame(g: Graphics, m: Rect = DESK.monitors[0]!): void {
  px(g, m.x, m.y, m.w, m.h, OFFICE.monitorFrame);
  px(g, m.x + 7, m.y + m.h, 4, 2, OFFICE.monitorFrame);
  px(g, m.x + 5, m.y + m.h + 1, 8, 1, OFFICE.monitorFrame);
}

/** 메인 에이전트 머리 위 작은 왕관 (7×4). (x, y)는 왕관 왼쪽 위 */
export function drawCrown(g: Graphics, x: number, y: number): void {
  g.clear();
  const gold = 0xf2c14e;
  const dark = 0xb8862a;
  bitmap(g, x, y, ['#..#..#', '##.#.##', '#######'], gold);
  px(g, x + 1, y + 3, 5, 1, dark);
  px(g, x + 3, y + 2, 1, 1, 0xe0533f); // 보석
}

/**
 * 모니터 화면: 상태별 색과 애니메이션.
 * frame은 상태별 주기로 올라가는 정수.
 */
export function drawScreen(g: Graphics, kind: AgentKind | 'off', frame: number, s: Rect = DESK.screens[0]!, clear = true): void {
  if (clear) g.clear();
  const fill = (c: number, a = 1) => px(g, s.x, s.y, s.w, s.h, c, a);
  switch (kind) {
    case 'off':
    case 'offline':
      fill(OFFICE.screenOff);
      px(g, s.x + 1, s.y + 1, 2, 1, 0x2a2d33);
      return;
    case 'idle': {
      // 화면보호기: 어두운 화면에 점 하나가 떠다님
      fill(OFFICE.screenIdle);
      const path = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1];
      const x = path[frame % path.length]!;
      const y = [1, 2, 3, 4, 5, 6, 7, 6, 5, 4, 3, 2][frame % 12]!;
      px(g, s.x + x, s.y + y, 1, 1, 0x56607a);
      return;
    }
    case 'online':
      fill(OFFICE.screenIdle);
      px(g, s.x + 1, s.y + 1, 2, 2, STATUS_COLORS.online);
      px(g, s.x + 1, s.y + 4, 2, 2, STATUS_COLORS.tool, 0.8);
      px(g, s.x, s.y + s.h - 1, s.w, 1, 0x2d3646);
      return;
    case 'thinking': {
      fill(0x14203a);
      const spots = [
        [6, 2],
        [8, 4],
        [6, 6],
        [4, 4],
      ] as const;
      spots.forEach(([x, y], i) => {
        const on = i === frame % 4;
        px(g, s.x + x, s.y + y, 2, 1, on ? STATUS_COLORS.thinking : 0x2a3a5c);
      });
      return;
    }
    case 'tool': {
      fill(0x0f1a12);
      const lens = [7, 10, 5, 8, 11, 4, 9, 6];
      for (let k = 0; k < 4; k++) {
        const len = lens[(k + Math.floor(frame / 2)) % lens.length]!;
        const indent = k % 2;
        const bright = k === frame % 4;
        px(g, s.x + 1 + indent, s.y + 1 + k * 2, len - indent, 1, bright ? 0x8cf0a0 : STATUS_COLORS.tool, bright ? 1 : 0.7);
      }
      if (frame % 2 === 0) px(g, s.x + 12, s.y + 7, 1, 1, 0xd8ffe0); // 커서
      return;
    }
    case 'writing': {
      fill(0x1a1c22);
      // 흰 줄이 위로 스크롤
      const lens = [12, 9, 11, 6, 12, 10, 4, 12, 8];
      const off = frame % 2;
      for (let k = 0; k < 5; k++) {
        const y = 1 + k * 2 - off;
        if (y < 0 || y >= s.h) continue;
        const len = lens[(k + Math.floor(frame / 2)) % lens.length]!;
        px(g, s.x + 1, s.y + y, len, 1, STATUS_COLORS.writing, 0.85);
      }
      return;
    }
    case 'waiting-user':
      fill(frame % 2 === 0 ? STATUS_COLORS['waiting-user'] : shade(STATUS_COLORS['waiting-user'], 0.45));
      bitmap(g, s.x + 5, s.y + 2, ['###', '..#', '.#.', '...', '.#.'], 0x2a2210);
      return;
    case 'error':
      fill(frame % 2 === 0 ? 0x6a1d16 : 0x4a1410);
      bitmap(g, s.x + 4, s.y + 2, ['#...#', '.#.#.', '..#..', '.#.#.', '#...#'], STATUS_COLORS.error);
      return;
    case 'done':
      fill(0x12301c);
      bitmap(g, s.x + 4, s.y + 2, ['....#', '...#.', '#.#..', '.#...'], STATUS_COLORS.done);
      return;
  }
}

// ─── 캐릭터 ──────────────────────────────────────────────────────

export type Arms = 'rest' | 'typeA' | 'typeB' | 'raise' | 'wave' | 'stretch';

export interface Pose {
  arms: Arms;
  /** 숨쉬기: 몸 전체가 1px 내려감 */
  bob: 0 | 1;
  yawn: boolean;
}

export function poseKey(p: Pose): string {
  return `${p.arms}${p.bob}${p.yawn ? 'y' : ''}`;
}

/** 16×24 캐릭터 (정면, 책상 뒤에 앉은 모습). 원점은 캐릭터 상자 왼쪽 위. */
export function drawCharacter(g: Graphics, look: Look, pose: Pose): void {
  g.clear();
  const y0 = pose.bob;
  const { skin, hair, shirt } = look;
  const sleeve = shade(shirt, 0.82);
  const P = (x: number, y: number, w: number, h: number, c: number) => px(g, x, y + y0, w, h, c);

  // 팔 (몸 뒤에 그릴 부분 먼저: 들어 올린 팔)
  if (pose.arms === 'raise' || pose.arms === 'wave') {
    const hx = pose.arms === 'wave' ? 14 : 13;
    P(13, 3, 1, 9, sleeve);
    P(hx, 0, 2, 3, skin);
  }
  if (pose.arms === 'stretch') {
    P(2, 3, 1, 9, sleeve);
    P(13, 3, 1, 9, sleeve);
    P(1, 0, 2, 3, skin);
    P(13, 0, 2, 3, skin);
  }

  // 몸통
  P(4, 10, 8, 14, shirt);
  P(3, 11, 10, 13, shirt);
  P(7, 10, 2, 1, skin); // 목
  // 머리
  P(4, 3, 8, 7, skin);
  P(4, 0, 8, 1, hair);
  P(3, 1, 10, 3, hair);
  P(3, 4, 1, look.hairStyle === 1 ? 7 : 3, hair);
  P(12, 4, 1, look.hairStyle === 1 ? 7 : 3, hair);
  if (look.hairStyle === 2) {
    P(4, -1, 1, 1, hair);
    P(7, -1, 2, 1, hair);
    P(11, -1, 1, 1, hair);
  }
  P(5, 4, 3, 1, hair); // 앞머리
  // 눈·입
  if (pose.yawn) {
    P(6, 6, 1, 1, OFFICE.eye);
    P(9, 6, 1, 1, OFFICE.eye);
    P(7, 8, 2, 2, OFFICE.mouth);
  } else {
    P(6, 6, 1, 2, OFFICE.eye);
    P(9, 6, 1, 2, OFFICE.eye);
  }

  // 아래쪽 팔
  switch (pose.arms) {
    case 'rest':
      P(2, 12, 1, 6, sleeve);
      P(13, 12, 1, 6, sleeve);
      P(2, 18, 1, 1, skin);
      P(13, 18, 1, 1, skin);
      break;
    case 'typeA':
    case 'typeB': {
      const lUp = pose.arms === 'typeA' ? 1 : 0;
      const rUp = pose.arms === 'typeB' ? 1 : 0;
      P(2, 12, 1, 5, sleeve);
      P(13, 12, 1, 5, sleeve);
      P(3, 16 - lUp, 2, 2, sleeve);
      P(11, 16 - rUp, 2, 2, sleeve);
      P(5, 17 - lUp, 2, 1, skin);
      P(9, 17 - rUp, 2, 1, skin);
      break;
    }
    case 'raise':
    case 'wave':
      P(2, 12, 1, 6, sleeve);
      P(2, 18, 1, 1, skin);
      break;
    case 'stretch':
      break;
  }

  // 소품
  switch (look.prop) {
    case 'headset':
      P(3, 0, 10, 1, 0x26272b);
      P(2, 1, 1, 3, 0x26272b);
      P(13, 1, 1, 3, 0x26272b);
      P(2, 4, 2, 3, 0x3a3c42);
      P(12, 4, 2, 3, 0x3a3c42);
      P(4, 8, 2, 1, 0x3a3c42); // 마이크
      break;
    case 'cap':
      P(3, -1, 10, 3, 0x2f7f7a);
      P(5, -1, 3, 1, 0x3f9a94);
      P(3, 2, 12, 1, 0x23625e); // 챙
      break;
    case 'tie':
      P(6, 10, 1, 1, 0xf2efe8);
      P(9, 10, 1, 1, 0xf2efe8);
      P(7, 11, 2, 1, 0xb2322b);
      P(7, 12, 2, 5, 0x9a2a24);
      break;
    case 'glasses':
      P(5, 5, 3, 3, 0x2a2a30);
      P(9, 5, 3, 3, 0x2a2a30);
      P(6, 6, 1, 1, 0xbfe3f0);
      P(10, 6, 1, 1, 0xbfe3f0);
      P(8, 6, 1, 1, 0x2a2a30);
      break;
    case 'badge':
      P(10, 13, 2, 2, 0xf2c14e);
      P(10, 13, 1, 1, 0xfff1b8);
      break;
  }
}

/** 10×14 작은 캐릭터 (서브에이전트, 보조 의자) */
export function drawSmallCharacter(g: Graphics, look: Look, pose: Pose): void {
  g.clear();
  const y0 = pose.bob;
  const { skin, hair, shirt } = look;
  const sleeve = shade(shirt, 0.82);
  const P = (x: number, y: number, w: number, h: number, c: number) => px(g, x, y + y0, w, h, c);
  if (pose.arms === 'raise' || pose.arms === 'wave') {
    P(9, 1, 1, 6, sleeve);
    P(pose.arms === 'wave' ? 9 : 8, -1, 2, 2, skin);
  }
  P(2, 6, 6, 8, shirt);
  P(1, 7, 8, 7, shirt);
  P(2, 1, 6, 5, skin);
  P(2, 0, 6, 1, hair);
  P(1, 1, 8, 2, hair);
  P(1, 3, 1, look.hairStyle === 1 ? 4 : 2, hair);
  P(8, 3, 1, look.hairStyle === 1 ? 4 : 2, hair);
  P(3, 3, 1, 1, OFFICE.eye);
  P(6, 3, 1, 1, OFFICE.eye);
  if (pose.yawn) P(4, 5, 2, 1, OFFICE.mouth);
  if (pose.arms === 'typeA' || pose.arms === 'typeB') {
    P(pose.arms === 'typeA' ? 1 : 2, 10, 2, 1, skin);
    P(pose.arms === 'typeA' ? 7 : 6, 10, 2, 1, skin);
  } else if (pose.arms === 'rest' || pose.arms === 'stretch') {
    P(0, 8, 1, 4, sleeve);
    if (pose.arms === 'rest') P(9, 8, 1, 4, sleeve);
  }
  if (look.prop === 'headset') {
    P(1, 0, 8, 1, 0x26272b);
    P(0, 2, 1, 2, 0x3a3c42);
    P(9, 2, 1, 2, 0x3a3c42);
  } else if (look.prop === 'cap') {
    P(1, -1, 8, 2, 0x2f7f7a);
    P(1, 1, 9, 1, 0x23625e);
  }
}

export function drawStool(g: Graphics, x: number, y: number): void {
  px(g, x, y, 10, 2, OFFICE.chairSeat);
  px(g, x + 1, y + 2, 8, 1, OFFICE.chair);
  px(g, x + 4, y + 3, 2, 4, OFFICE.chair);
  px(g, x + 2, y + 7, 6, 1, OFFICE.chair);
}

// ─── 말풍선 ──────────────────────────────────────────────────────

export type Bubble = 'none' | 'dots0' | 'dots1' | 'dots2' | 'dots3' | 'question' | 'bang' | 'check' | 'checkDim';

/** 13×10 말풍선. (x, y)는 풍선 왼쪽 위. */
export function drawBubble(g: Graphics, bubble: Bubble, x: number, y: number): void {
  g.clear();
  if (bubble === 'none') return;
  let bg = 0xf4f1ea;
  let fg = 0x3a3640;
  let glyph: string[] = [];
  let gx = 4;
  if (bubble.startsWith('dots')) {
    const n = Number(bubble.slice(4));
    glyph = [['.', '.', '.', '.', '.', '.', '.'].map((c, i) => (i % 3 === 0 && i / 3 < n ? '#' : c)).join('')];
    gx = 3;
  } else if (bubble === 'question') {
    bg = STATUS_COLORS['waiting-user'];
    fg = 0x2a2210;
    glyph = ['###', '..#', '.#.', '...', '.#.'];
    gx = 5;
  } else if (bubble === 'bang') {
    bg = STATUS_COLORS.error;
    fg = 0xffffff;
    glyph = ['#', '#', '#', '.', '#'];
    gx = 6;
  } else if (bubble === 'check' || bubble === 'checkDim') {
    bg = bubble === 'check' ? STATUS_COLORS.done : shade(STATUS_COLORS.done, 0.7);
    fg = 0xffffff;
    glyph = ['....#', '...#.', '#.#..', '.#...'];
    gx = 4;
  }
  px(g, x + 1, y, 11, 1, OFFICE.outline);
  px(g, x + 1, y + 8, 11, 1, OFFICE.outline);
  px(g, x, y + 1, 1, 7, OFFICE.outline);
  px(g, x + 12, y + 1, 1, 7, OFFICE.outline);
  px(g, x + 1, y + 1, 11, 7, bg);
  px(g, x + 3, y + 9, 2, 1, OFFICE.outline); // 꼬리
  px(g, x + 3, y + 8, 2, 1, bg);
  bitmap(g, x + gx, y + (glyph.length === 1 ? 4 : 2), glyph, fg);
}
