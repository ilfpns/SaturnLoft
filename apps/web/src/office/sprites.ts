import type { Graphics } from 'pixi.js';
import type { AgentKind } from '@oma/shared';
import { mixColor, OFFICE, shade, STATION as S, STATUS_COLORS } from './palette.ts';
import type { Rect } from './layout.ts';
import { DESK_GEOM, DESK_W, HULL, CEIL_H, type PropSlot, type SofaUnit, type Station } from './station.ts';

/**
 * 정거장 오피스 그림 (PixiJS Graphics). 모든 그림은 논리 픽셀 사각형으로 직접 찍는다.
 * 값의 기준: .herdr/design/space/station.js renderC.
 */
function px(g: Graphics, x: number, y: number, w: number, h: number, color: number, alpha = 1): void {
  if (w <= 0 || h <= 0) return;
  g.rect(x, y, w, h).fill({ color, alpha });
}

/** '#'=켜짐인 문자열 비트맵을 찍는다. */
function bitmap(g: Graphics, x: number, y: number, rows: readonly string[], color: number): void {
  rows.forEach((row, j) => {
    for (let i = 0; i < row.length; i++) if (row[i] === '#') px(g, x + i, y + j, 1, 1, color);
  });
}

/** 작은 정수 해시 (배치를 고정하는 데만 쓴다) */
function h2(a: number, b: number): number {
  let x = Math.imul(a, 374761393) + Math.imul(b, 668265263);
  x = Math.imul(x ^ (x >>> 13), 1274126177);
  return (x ^ (x >>> 16)) >>> 0;
}

/** 픽셀마다 색을 정하는 함수로 영역을 칠한다 (-1 = 비움). 같은 색 가로 줄은 사각형 하나로 묶는다 */
export function paintRows(g: Graphics, x0: number, y0: number, w: number, h: number, color: (x: number, y: number) => number): void {
  for (let y = y0; y < y0 + h; y++) {
    let x = x0;
    while (x < x0 + w) {
      const c = color(x, y);
      if (c < 0) {
        x++;
        continue;
      }
      let e = x + 1;
      while (e < x0 + w && color(e, y) === c) e++;
      px(g, x, y, e - x, 1, c);
      x = e;
    }
  }
}

/** 점 목록(소수 좌표)을 픽셀로 찍는다 (겹치는 점은 한 번만) */
function dots(g: Graphics, pts: readonly [number, number, number][], alpha = 1): void {
  const seen = new Set<string>();
  for (const [x, y, c] of pts) {
    const rx = Math.round(x);
    const ry = Math.round(y);
    const k = `${rx},${ry}`;
    if (seen.has(k)) continue;
    seen.add(k);
    px(g, rx, ry, 1, 1, c, alpha);
  }
}

// ─── 숫자 (3×5 픽셀 글꼴) ─────────────────────────────────────────

const DIGITS: Record<string, readonly string[]> = {
  '0': ['###', '#.#', '#.#', '#.#', '###'],
  '1': ['.#.', '##.', '.#.', '.#.', '###'],
  '2': ['###', '..#', '###', '#..', '###'],
  '3': ['###', '..#', '.##', '..#', '###'],
  '4': ['#.#', '#.#', '###', '..#', '..#'],
  '5': ['###', '#..', '###', '..#', '###'],
  '6': ['###', '#..', '###', '#.#', '###'],
  '7': ['###', '..#', '.#.', '.#.', '.#.'],
  '8': ['###', '#.#', '###', '#.#', '###'],
  '9': ['###', '#.#', '###', '..#', '###'],
  '/': ['..#', '..#', '.#.', '#..', '#..'],
};

/** 숫자·'/'를 3×5 글꼴로 찍고 끝 x를 돌려준다 */
export function drawDigits(g: Graphics, x: number, y: number, text: string, color: number): number {
  let cx = x;
  for (const ch of text) {
    const rows = DIGITS[ch];
    if (rows) bitmap(g, cx, y, rows, color);
    cx += 4;
  }
  return cx;
}


/** 3×5 대문자 글꼴 (브랜치 이름용). 숫자는 DIGITS를 쓴다 */
const LETTERS: Record<string, readonly string[]> = {
  A: ['.#.', '#.#', '###', '#.#', '#.#'],
  B: ['##.', '#.#', '##.', '#.#', '##.'],
  C: ['.##', '#..', '#..', '#..', '.##'],
  D: ['##.', '#.#', '#.#', '#.#', '##.'],
  E: ['###', '#..', '##.', '#..', '###'],
  F: ['###', '#..', '##.', '#..', '#..'],
  G: ['.##', '#..', '#.#', '#.#', '.##'],
  H: ['#.#', '#.#', '###', '#.#', '#.#'],
  I: ['###', '.#.', '.#.', '.#.', '###'],
  J: ['..#', '..#', '..#', '#.#', '.#.'],
  K: ['#.#', '#.#', '##.', '#.#', '#.#'],
  L: ['#..', '#..', '#..', '#..', '###'],
  M: ['#.#', '###', '###', '#.#', '#.#'],
  N: ['##.', '#.#', '#.#', '#.#', '#.#'],
  O: ['.#.', '#.#', '#.#', '#.#', '.#.'],
  P: ['##.', '#.#', '##.', '#..', '#..'],
  Q: ['.#.', '#.#', '#.#', '##.', '.##'],
  R: ['##.', '#.#', '##.', '#.#', '#.#'],
  S: ['.##', '#..', '.#.', '..#', '##.'],
  T: ['###', '.#.', '.#.', '.#.', '.#.'],
  U: ['#.#', '#.#', '#.#', '#.#', '###'],
  V: ['#.#', '#.#', '#.#', '#.#', '.#.'],
  W: ['#.#', '#.#', '###', '###', '#.#'],
  X: ['#.#', '#.#', '.#.', '#.#', '#.#'],
  Y: ['#.#', '#.#', '.#.', '.#.', '.#.'],
  Z: ['###', '..#', '.#.', '#..', '###'],
  '-': ['...', '...', '###', '...', '...'],
  _: ['...', '...', '...', '...', '###'],
  '.': ['...', '...', '...', '...', '.#.'],
  '@': ['.#.', '#.#', '###', '#..', '.##'],
  '?': ['##.', '..#', '.#.', '...', '.#.'],
  '~': ['...', '.#.', '#.#', '...', '...'],
  '!': ['.#.', '.#.', '.#.', '...', '.#.'],
};

/** 대문자·숫자·기호를 3×5로 찍고 끝 x를 돌려준다 (모르는 글자는 빈칸) */
export function drawText3x5(g: Graphics, x: number, y: number, text: string, color: number): number {
  let cx = x;
  for (const ch of text) {
    const rows = LETTERS[ch] ?? DIGITS[ch];
    if (rows) bitmap(g, cx, y, rows, color);
    cx += 4;
  }
  return cx;
}


// ─── 헐·벽·창·바닥 ────────────────────────────────────────────────

/** 헐: 둥근 모서리 테두리 + 위 하이라이트 + 리벳 (안쪽은 벽·바닥이 덮는다) */
export function drawHull(g: Graphics, w: number, h: number): void {
  const r = 10;
  for (let j = 0; j < h; j++) {
    const cy = j < r ? r - j : j >= h - r ? j - (h - r - 1) : 0;
    const inset = cy ? Math.ceil(r - Math.sqrt(Math.max(0, r * r - cy * cy))) : 0;
    px(g, inset, j, w - 2 * inset, 1, j < 2 ? S.hullLight : j >= h - 2 ? S.hullDark : S.hull);
  }
  px(g, 0, r, 2, h - 2 * r, S.hullLight);
  px(g, w - 2, r, 2, h - 2 * r, S.hullDark);
  for (let q = 14; q < w - 14; q += 15) {
    px(g, q, 3, 1, 1, S.rivet);
    px(g, q, h - 4, 1, 1, S.hullDark);
  }
  for (let q = 14; q < h - 14; q += 15) {
    px(g, 3, q, 1, 1, S.rivet);
    px(g, w - 4, q, 1, 1, S.rivet);
  }
}

/** 뒷벽: 40px마다 줄, 천장 띠 + 조명 패널, 노출 배관 */
export function drawWall(g: Graphics, st: Station): void {
  const { inner, floorY } = st;
  const x0 = inner.x;
  const top = inner.y;
  px(g, x0, top, inner.w, floorY - top, S.wall);
  for (let x = x0 + 20; x < x0 + inner.w; x += 40) px(g, x, top + CEIL_H, 1, floorY - top - CEIL_H, S.wallLine);
  px(g, x0, top, inner.w, CEIL_H, S.ceiling);
  for (let lx = x0 + 16; lx + 30 <= x0 + inner.w; lx += 60) px(g, lx, top + 2, 30, 3, S.ceilingLight);
  px(g, x0, top + 8, inner.w, 3, S.pipe);
  px(g, x0, top + 8, inner.w, 1, S.pipeLight);
  for (let bx = x0 + 12; bx < x0 + inner.w; bx += 48) px(g, bx, top + 6, 2, 6, S.pipeBracket);
  px(g, x0, top + 12, inner.w, 1, 0x1c2032);
  // 걸레받이
  px(g, x0, floorY - 2, inner.w, 2, 0x1c2032);
}

/** 고리 행성 한 픽셀 색 (창밖·우주 배경 공용). -1 = 행성 밖 */
export function planetColor(x: number, y: number, cx: number, cy: number, pr: number): number {
  const dx = (x - cx) / pr;
  const dy = (y - cy) / pr;
  const d = dx * dx + dy * dy;
  const u = (x - cx) * 0.93 + (y - cy) * 0.37;
  const v = (-(x - cx) * 0.37 + (y - cy) * 0.93) / 0.28;
  const rr = Math.hypot(u, v) / (pr * 1.75);
  const ring = rr > 0.72 && rr < 1 && !(rr > 0.84 && rr < 0.87);
  if (d <= 1 && !(ring && v > 0)) {
    const lit = dx * -0.6 + dy * -0.6 + Math.sqrt(1 - d) * 0.5;
    const band = Math.floor((dy + dx * 0.4 + 1) * 6) % 2;
    return mixColor(band ? S.planetA : S.planetB, S.planetLit, Math.max(0, lit) * 0.5);
  }
  if (ring) return v > 0 ? S.planetRingFront : S.planetRingBack;
  return -1;
}

/** 통창: 창밖 우주(별·성운, 마지막 창엔 고리 행성) + 창틀·창살 + 창 아래 LED 띠 */
export function drawWindows(g: Graphics, st: Station): void {
  st.windows.forEach((w, i) => {
    for (let k = 0; k < 4; k++) px(g, w.x, w.y + Math.floor((k * w.h) / 4), w.w, Math.ceil(w.h / 4) + 1, mixColor(S.spaceTop, S.spaceLow, k / 3));
    // 은은한 성운
    for (let k = 0; k < 5; k++) {
      const r = h2(i + 3, k);
      const nx = w.x + (r % Math.max(1, w.w - 30));
      const ny = w.y + ((r >>> 9) % Math.max(1, w.h - 16));
      g.ellipse(nx + 15, ny + 8, 16 + (r % 9), 6 + (r % 4)).fill({ color: S.nebula, alpha: 0.28 });
    }
    const count = Math.floor((w.w * w.h) / 110);
    for (let k = 0; k < count; k++) {
      const r = h2(i * 131 + 7, k);
      const sx = w.x + 1 + (r % (w.w - 2));
      const sy = w.y + 1 + ((r >>> 8) % (w.h - 2));
      px(g, sx, sy, 1, 1, r % 5 === 0 ? S.star : S.starDim, r % 5 === 0 ? 1 : 0.6);
    }
    if (i === st.windows.length - 1) {
      const pr = 22;
      const cx = w.x + Math.round(w.w * 0.7);
      const cy = w.y + w.h - 10;
      const x0 = Math.max(w.x, Math.floor(cx - pr * 1.8));
      const y0 = Math.max(w.y, Math.floor(cy - pr * 1.2));
      paintRows(g, x0, y0, Math.min(w.x + w.w, Math.ceil(cx + pr * 1.8)) - x0, Math.min(w.y + w.h, Math.ceil(cy + pr * 1.2)) - y0, (x, y) => planetColor(x, y, cx, cy, pr));
    }
    // 창틀 (위·왼쪽 밝게, 아래·오른쪽 어둡게) + 가운데 창살
    px(g, w.x - 3, w.y - 3, w.w + 6, 3, S.frame);
    px(g, w.x - 3, w.y + w.h, w.w + 6, 4, S.frameDark);
    px(g, w.x - 3, w.y, 3, w.h, S.frame);
    px(g, w.x + w.w, w.y, 3, w.h, S.frameDark);
    px(g, w.x + Math.floor(w.w / 2) - 1, w.y, 2, w.h, S.frameDark);
  });
  const first = st.windows[0];
  const last = st.windows[st.windows.length - 1];
  if (first && last) {
    const y = first.y + first.h + 5;
    px(g, first.x - 3, y, last.x + last.w + 3 - (first.x - 3), 1, S.led);
    for (let x = first.x - 3; x < last.x + last.w + 3; x += 3) px(g, x, y, 1, 1, S.ledBright);
  }
}

/** 바닥: 24×16 타일 두 톤 + 줄눈 */
export function drawFloor(g: Graphics, st: Station): void {
  const x0 = st.inner.x;
  const y0 = st.floorY;
  const w = st.inner.w;
  const h = st.inner.y + st.inner.h - y0;
  px(g, x0, y0, w, h, S.tileA);
  for (let j = 0; j * 16 < h; j++)
    for (let i = (j + 1) % 2; i * 24 < w; i += 2) px(g, x0 + i * 24, y0 + j * 16, Math.min(24, w - i * 24), Math.min(16, h - j * 16), S.tileB);
  for (let y = y0; y < y0 + h; y += 16) px(g, x0, y, w, 1, S.grout);
  for (let x = x0; x < x0 + w; x += 24) px(g, x, y0, 1, h, S.grout);
}

/** 펜던트 조명 (작업 열마다): 줄 + 갓 + 전구 */
export function drawPendants(g: Graphics, st: Station): void {
  for (const x of st.pendants) {
    px(g, x, HULL + 13, 1, 104, S.pipeBracket);
    for (let yy = HULL + 117; yy < HULL + 123; yy++) {
      const hw = 2 + (yy - HULL - 117);
      px(g, x - hw, yy, hw * 2 + 1, 1, yy === HULL + 122 ? S.lampBulb : S.pendant);
    }
  }
}

// ─── 책상 ────────────────────────────────────────────────────────

export type DeskProp = 'cactus' | 'lamp' | 'notes';
export const DESK_PROPS: readonly DeskProp[] = ['cactus', 'lamp', 'notes'];

/** 의자 등받이 (책상 기준 좌표, 별 뒤에 그린다) */
export function drawChair(g: Graphics): void {
  const c = DESK_GEOM.chair;
  px(g, c.x, c.y, c.w, c.h, S.chair);
  px(g, c.x + 1, c.y + 1, c.w - 2, c.h - 2, S.chairBack);
}

/** 책상: 상판·앞판·다리, 듀얼 모니터 틀, 키보드·마우스, 소품 하나. empty면 노란 메모지 */
export function drawDesk(g: Graphics, prop: DeskProp, empty: boolean): void {
  px(g, 0, -4, DESK_W, 3, S.deskTop);
  px(g, 0, -1, DESK_W, 12, S.deskFront);
  px(g, 0, 10, DESK_W, 1, S.deskEdge);
  px(g, 3, 11, 3, 6, S.leg);
  px(g, DESK_W - 6, 11, 3, 6, S.leg);
  px(g, 2, 17, DESK_W - 4, 2, S.outline, 0.25);
  for (const m of DESK_GEOM.monitors) {
    px(g, m.x, m.y, m.w, m.h, S.monitor);
    px(g, m.x + 10, m.y + m.h, 4, 3, S.leg);
  }
  px(g, 30, -6, 20, 3, S.keyboard);
  for (let k = 0; k < 9; k++) px(g, 31 + k * 2, -5, 1, 1, S.key);
  px(g, 52, -5, 3, 2, S.mouse);
  if (prop === 'cactus') {
    px(g, 76, -8, 4, 4, S.pot);
    px(g, 77, -13, 2, 5, S.leafLight);
    px(g, 76, -11, 1, 1, S.leafLight);
  } else if (prop === 'lamp') {
    px(g, 76, -5, 6, 1, S.lampMetal);
    px(g, 79, -20, 1, 15, S.lampMetal);
    for (let i = 1; i <= 5; i++) px(g, 79 - i, -20 - Math.round(i * 0.67), 1, 1, S.lampMetal);
    for (let lh = 0; lh < 4; lh++) px(g, 69 - lh, -25 + lh, 6 + lh * 2, 1, lh === 3 ? S.lampBulb : S.lampShade);
  } else {
    px(g, 60, -8, 5, 4, S.memos[0]);
    px(g, 66, -7, 5, 3, S.memos[3]);
  }
  if (empty) px(g, 34, -10, 7, 4, S.note);
}

/** 빈 책상 모니터 (꺼짐) */
export function drawScreensOff(g: Graphics): void {
  g.clear();
  for (const s of DESK_GEOM.screens) {
    px(g, s.x, s.y, s.w, s.h, S.screenOff);
    px(g, s.x + 1, s.y + 1, 2, 1, 0x2a2d33);
  }
}

/**
 * 모니터 화면: 상태별 색과 애니메이션.
 * frame은 상태별 주기로 올라가는 정수.
 */
export function drawScreen(g: Graphics, kind: AgentKind | 'off', frame: number, s: Rect, clear = true): void {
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


// ─── 라운지·커피 바·소품 ──────────────────────────────────────────

function plant(g: Graphics, x: number, y: number): void {
  // (x, y) = 화분 위 가운데
  px(g, x - 7, y, 14, 14, S.potLight);
  px(g, x - 7, y, 14, 1, shade(S.potLight, 1.1));
  const leaves: [number, number, number, number][] = [
    [0, -20, 6, 4],
    [-7, -12, 5, 3],
    [7, -10, 5, 3],
    [-1, -6, 5, 3],
  ];
  leaves.forEach(([lx, ly, rx, ry], i) => paintRows(g, x + lx - rx, y + ly - ry, rx * 2 + 1, ry * 2 + 1, (xx, yy) => ((xx - x - lx) ** 2 / (rx * rx) + (yy - y - ly) ** 2 / (ry * ry) <= 1 ? (i % 2 ? S.leaf : S.leafLight) : -1)));
}

/** 라운지 소파 묶음: 러그, 소파 + 쿠션, 커피 테이블, 플로어 램프, 큰 화분 */
export function drawSofaUnit(g: Graphics, u: SofaUnit, colors: { sofa: number; rug: number }): void {
  const { x, y } = u;
  const rcx = x + 56;
  const rcy = y + 53;
  paintRows(g, rcx - 76, rcy - 30, 153, 61, (xx, yy) => {
    const e = ((xx - rcx) / 76) ** 2 + ((yy - rcy) / 30) ** 2;
    return e > 1 ? -1 : e > 0.82 ? S.rugEdge : e > 0.72 ? shade(colors.rug, 0.87) : colors.rug;
  });
  const sofa = colors.sofa;
  px(g, x, y, u.w, 18, sofa);
  px(g, x, y, u.w, 2, shade(sofa, 1.3));
  px(g, x, y + 18, u.w, 12, shade(sofa, 1.22));
  px(g, x - 6, y + 6, 8, 26, sofa);
  px(g, x + u.w - 2, y + 6, 8, 26, sofa);
  px(g, x + u.w / 2, y + 4, 1, 13, shade(sofa, 0.8));
  px(g, x + 4, y + 4, 10, 9, S.cushionA);
  px(g, x + u.w - 14, y + 4, 10, 9, S.cushionB);
  // 커피 테이블
  px(g, x + 42, y + 48, 40, 4, S.tableTop);
  px(g, x + 44, y + 52, 2, 6, S.tableLeg);
  px(g, x + 78, y + 52, 2, 6, S.tableLeg);
  px(g, x + 50, y + 44, 8, 4, 0x3d6a9c);
  // 플로어 램프 (소파 오른쪽)
  const lx = x + u.w + 14;
  px(g, lx, y - 36, 1, 62, S.floorLamp);
  px(g, lx - 4, y + 26, 9, 2, S.floorLamp);
  for (let yl = y - 48; yl < y - 36; yl++) {
    const hw = 4 + Math.floor((yl - (y - 48)) / 3);
    px(g, lx - hw, yl, hw * 2 + 1, 1, S.floorLampShade);
  }
  // 큰 화분 (소파 왼쪽)
  plant(g, x - 13, y + 18);
}

/** 플로어 램프 갓 아래 따뜻한 빛 자리 (빛 레이어용) */
export function sofaLampPoint(u: SofaUnit): { x: number; y: number } {
  return { x: u.x + u.w + 14, y: u.y - 36 };
}

/** 커피 바: 토성 네온, 머그 선반, 원목 카운터 + 하부장, 커피 머신, 카운터 화분 */
export function drawBar(g: Graphics, st: Station): void {
  const bx = st.bar.x;
  const F = st.floorY;
  const n = neonPoint(st);
  const pts: [number, number, number][] = [];
  for (let q = 0; q < 140; q++) {
    const a = (q / 140) * Math.PI * 2;
    pts.push([n.x + Math.cos(a) * 8, n.y + Math.sin(a) * 8, S.neon]);
  }
  for (let q = 0; q < 120; q++) {
    const b = (q / 120) * Math.PI * 2;
    const rx = Math.cos(b) * 16;
    const ry = Math.sin(b) * 4.5;
    const ux = rx * 0.93 - ry * 0.37;
    const uy = rx * 0.37 + ry * 0.93;
    if (Math.sin(b) < 0 && Math.hypot(ux, uy) < 9) continue;
    pts.push([n.x + ux, n.y + uy, S.neon]);
  }
  dots(g, pts);
  // 머그 선반
  px(g, bx + 14, HULL + 66, 50, 2, S.shelf);
  [S.mug, 0xe0624f, 0x9fd0f0, 0xf2d45c].forEach((c, i) => px(g, bx + 18 + i * 11, HULL + 60, 5, 5, c));
  // 카운터
  px(g, bx + 4, F - 30, 80, 4, S.barTop);
  px(g, bx + 4, F - 26, 80, 26, S.barCabinet);
  px(g, bx + 4, F - 26, 80, 1, S.barEdge);
  px(g, bx + 30, F - 22, 1, 20, S.barEdge);
  px(g, bx + 57, F - 22, 1, 20, S.barEdge);
  // 커피 머신
  px(g, bx + 46, F - 54, 22, 24, S.machine);
  px(g, bx + 48, F - 52, 18, 8, S.machineFace);
  px(g, bx + 51, F - 49, 1, 1, 0x6fd08c);
  px(g, bx + 53, F - 40, 8, 2, 0x1a1c24);
  px(g, bx + 54, F - 38, 6, 8, 0x14161c);
  // 카운터 화분
  px(g, bx + 74, F - 48, 6, 12, S.leaf);
  px(g, bx + 76, F - 52, 3, 6, S.leafLight);
  px(g, bx + 72, F - 38, 10, 8, S.pot);
}

export function neonPoint(st: Station): { x: number; y: number } {
  return { x: st.bar.x + 42, y: HULL + 34 };
}

function stool(g: Graphics, x: number, y: number): void {
  px(g, x, y, 12, 3, S.chairBack);
  px(g, x, y, 12, 1, shade(S.chairBack, 1.2));
  px(g, x + 5, y + 3, 2, 10, S.leg);
  px(g, x + 2, y + 12, 8, 1, S.leg);
}

/** 모듈 안 고정 슬롯 소품 (바닥 빈 곳을 랜덤으로 채우지 않는다) */
export function drawProp(g: Graphics, p: PropSlot): void {
  if (p.kind === 'stools') {
    for (let i = 0; i < 3; i++) stool(g, p.x + i * 26, p.y);
  } else if (p.kind === 'highTable') {
    stool(g, p.x - 18, p.y + 8);
    stool(g, p.x + 50, p.y + 8);
    px(g, p.x, p.y, 44, 4, S.barTop);
    px(g, p.x, p.y + 4, 44, 1, S.barEdge);
    px(g, p.x + 21, p.y + 5, 3, 20, S.leg);
    px(g, p.x + 14, p.y + 25, 17, 2, S.leg);
    px(g, p.x + 8, p.y - 4, 4, 4, S.mug);
  } else {
    plant(g, p.x, p.y);
  }
}

// ─── 핫스팟 ──────────────────────────────────────────────────────

/** 화이트보드 + 포스트잇 (오른쪽은 실제 숫자 drawBoardInfo 자리) */
export function drawWhiteboard(g: Graphics, r: Rect): void {
  px(g, r.x, r.y, r.w, r.h, S.whiteboard);
  px(g, r.x, r.y, r.w, 2, S.whiteboardEdge);
  px(g, r.x, r.y + r.h - 2, r.w, 2, shade(S.whiteboardEdge, 0.85));
  px(g, r.x + 8, r.y + r.h - 3, 4, 1, S.ink[1]);
  px(g, r.x + 14, r.y + r.h - 3, 4, 1, S.ink[0]);
  const notes: [number, number, number][] = [
    [4, 6, S.memos[0]],
    [14, 8, S.memos[1]],
    [4, 18, S.memos[2]],
    [20, 20, S.memos[0]],
    [10, 29, S.memos[3]],
  ];
  for (const [x, y, c] of notes) px(g, r.x + x, r.y + y, 7, 6, c);
  px(g, r.x + 32, r.y + 5, 1, r.h - 10, shade(S.whiteboard, 0.86));
}

export interface BoardInfo {
  tasksDone: number;
  tasksTotal: number;
  working: number;
  waiting: number;
}

const num = (n: number) => String(Math.max(0, Math.min(99, Math.floor(n))));

/** 화이트보드 오른쪽: 작업 완료/전체 + 진행 막대, 일하는 수, 대기 수 */
export function drawBoardInfo(g: Graphics, r: Rect, info: BoardInfo): void {
  g.clear();
  const x = r.x + 36;
  const [blue, red, green] = S.ink;
  bitmap(g, x, r.y + 7, ['..#', '#.#', '.#.'], green);
  drawDigits(g, x + 5, r.y + 6, `${num(info.tasksDone)}/${num(info.tasksTotal)}`, S.boardText);
  const barW = r.w - 40;
  px(g, x, r.y + 13, barW, 2, shade(S.whiteboard, 0.82));
  if (info.tasksTotal > 0) px(g, x, r.y + 13, Math.round((barW * Math.min(info.tasksDone, info.tasksTotal)) / info.tasksTotal), 2, green);
  bitmap(g, x, r.y + 19, ['.#.', '###', '#.#'], blue);
  drawDigits(g, x + 5, r.y + 18, num(info.working), blue);
  if (info.waiting > 0) {
    bitmap(g, x, r.y + 27, ['##', '.#', '#.', '..', '#.'], red);
    drawDigits(g, x + 5, r.y + 27, num(info.waiting), red);
  }
}

/** 벽면 소형 화면 (git 게시판): 베젤 + 어두운 화면 + 벽 고정쇠 */
export function drawGitScreen(g: Graphics, r: Rect): void {
  px(g, r.x + r.w / 2 - 4, r.y - 3, 8, 3, S.pipeBracket);
  px(g, r.x, r.y, r.w, r.h, S.screenBezel);
  px(g, r.x, r.y, r.w, 1, shade(S.screenBezel, 1.5));
  px(g, r.x + 2, r.y + 2, r.w - 4, r.h - 5, S.screenBg);
  px(g, r.x + r.w - 6, r.y + r.h - 2, 2, 1, S.led);
}

/** 화면 위 브랜치 이름 칸에 들어가는 글자 수 */
export function gitBoardChars(r: Rect): number {
  return Math.floor((r.w - 6) / 4);
}

export interface GitBoardInfo {
  /** 없으면 git 저장소가 아님 */
  branch?: string;
  changes: number;
  ci: 'failed' | 'pending' | 'passed' | 'none';
  ahead: number;
  behind: number;
}

/** 소형 화면 내용: 위 줄 브랜치 이름, 아래 줄 변경 수(노랑) · 앞섬/뒤처짐 화살표 · CI 점(빨강/주황/초록) */
export function drawGitScreenInfo(g: Graphics, r: Rect, info: GitBoardInfo): void {
  g.clear();
  if (!info.branch) {
    drawText3x5(g, r.x + 5, r.y + 6, 'NO GIT', shade(S.screenText, 0.6));
    return;
  }
  drawText3x5(g, r.x + 4, r.y + 5, info.branch, S.screenText);
  px(g, r.x + 4, r.y + 12, r.w - 8, 1, shade(S.screenText, 0.35));
  const y = r.y + 16;
  if (info.changes > 0) {
    bitmap(g, r.x + 4, y, ['.#.', '###', '.#.', '...', '###'], STATUS_COLORS['waiting-user']);
    drawDigits(g, r.x + 9, y, String(Math.min(99, info.changes)), STATUS_COLORS['waiting-user']);
  } else {
    bitmap(g, r.x + 4, y + 1, ['....#', '...#.', '#.#..', '.#...'], STATUS_COLORS.done);
  }
  const ax = r.x + 22;
  if (info.ahead > 0) bitmap(g, ax, y, ['.#.', '###', '.#.', '.#.', '.#.'], S.screenText);
  if (info.behind > 0) bitmap(g, ax + 4, y, ['.#.', '.#.', '.#.', '###', '.#.'], STATUS_COLORS.error);
  const ci = info.ci === 'failed' ? STATUS_COLORS.error : info.ci === 'pending' ? 0xe9a23b : info.ci === 'passed' ? STATUS_COLORS.done : -1;
  if (ci >= 0) {
    px(g, r.x + r.w - 10, y, 5, 5, ci);
    px(g, r.x + r.w - 10, y, 2, 1, S.white, 0.5);
  }
}

/** 서버 랙: 위에 작은 대시보드 화면, 아래 슬롯 (LED는 drawRackLeds) */
export function drawRack(g: Graphics, r: Rect): void {
  px(g, r.x, r.y, r.w, r.h, S.rack);
  px(g, r.x + 1, r.y + 1, r.w - 2, 1, shade(S.rack, 1.7));
  px(g, r.x, r.y, 1, r.h, shade(S.rack, 1.4));
  for (let y = r.y + 20; y < r.y + r.h - 6; y += 6) {
    px(g, r.x + 3, y, r.w - 6, 4, S.rackSlot);
    px(g, r.x + r.w - 8, y + 1, 3, 2, shade(S.rackSlot, 0.7));
  }
  px(g, r.x + 3, r.y + 4, r.w - 6, 13, S.monitor);
  px(g, r.x + 4, r.y + 5, r.w - 8, 11, S.screenBg);
  const bars: [number, number, AgentKind][] = [
    [6, 3, 'tool'],
    [9, 5, 'thinking'],
    [12, 7, 'waiting-user'],
    [15, 4, 'tool'],
    [18, 8, 'thinking'],
  ];
  for (const [x, h, k] of bars) px(g, r.x + x, r.y + 15 - h, 2, h, STATUS_COLORS[k]);
  px(g, r.x + 1, r.y + r.h - 2, r.w - 2, 2, shade(S.rack, 0.7));
}

/** 랙의 LED. activity(0~1)가 높을수록 많이 켜진다. frame이 바뀔 때마다 다시 그린다 */
export function drawRackLeds(g: Graphics, r: Rect, frame: number, activity: number): void {
  g.clear();
  const pct = 12 + Math.round(Math.max(0, Math.min(1, activity)) * 80);
  let i = 0;
  for (let y = r.y + 20; y < r.y + r.h - 6; y += 6) {
    for (let k = 0; k < 4; k++, i++) {
      const on = h2(i, frame) % 100 < pct;
      const c = on ? (k === 3 && h2(frame, i) % 5 === 0 ? STATUS_COLORS.thinking : S.rackLed) : S.rackLedOff;
      px(g, r.x + 5 + k * 3, y + 1, 2, 1, c);
    }
  }
}

/** 에어록 문: 원형 창, 가운데 이음매, 아래 경고 줄무늬, 옆 상태등 */
export function drawAirlock(g: Graphics, r: Rect): void {
  px(g, r.x - 2, r.y - 2, r.w + 4, r.h + 2, S.airlockDark);
  px(g, r.x - 2, r.y - 2, r.w + 4, 1, S.hullLight);
  px(g, r.x, r.y, r.w, r.h, S.airlock);
  px(g, r.x, r.y, r.w, 1, shade(S.airlock, 1.25));
  const cx = r.x + Math.floor(r.w / 2);
  const cy = r.y + 17;
  paintRows(g, cx - 8, cy - 8, 17, 17, (x, y) => {
    const d = Math.hypot(x - cx, y - cy);
    return d > 8 ? -1 : d > 6 ? S.airlockDark : S.airlockGlass;
  });
  px(g, cx - 3, cy - 2, 1, 1, S.star);
  px(g, cx + 2, cy + 2, 1, 1, S.starDim);
  px(g, cx, r.y + 27, 1, r.h - 34, S.airlockDark);
  for (let x = r.x; x < r.x + r.w; x += 4) {
    px(g, x, r.y + r.h - 6, 2, 4, S.hazard);
    px(g, x + 2, r.y + r.h - 6, 2, 4, S.airlockDark);
  }
  px(g, r.x + r.w - 5, r.y + 32, 2, 3, S.rackLed);
}

/** 통신 패널: 안테나 아이콘 + LED 6개 자리 (켜짐은 drawCommsLamps) */
export function drawComms(g: Graphics, r: Rect): void {
  px(g, r.x, r.y, r.w, r.h, S.comms);
  px(g, r.x + 1, r.y + 1, r.w - 2, r.h - 2, S.commsFace);
  px(g, r.x + 1, r.y + 1, r.w - 2, 1, shade(S.comms, 1.3));
  const cx = r.x + Math.floor(r.w / 2);
  px(g, cx, r.y + 5, 1, 9, S.screenText);
  px(g, cx - 2, r.y + 13, 5, 1, S.screenText);
  bitmap(g, cx - 5, r.y + 3, ['.#.......#.', '#..#...#..#', '#.#.....#.#', '#..#...#..#', '.#.......#.'], shade(S.screenText, 0.8));
}

export const PANEL_LAMPS = 6;

/** 통신 패널 LED: 연결된 source 종류 수만큼 켠다 */
export function drawCommsLamps(g: Graphics, r: Rect, lit: number): void {
  g.clear();
  for (let i = 0; i < PANEL_LAMPS; i++) {
    const x = r.x + 5 + (i % 3) * 5;
    const y = r.y + 18 + Math.floor(i / 3) * 5;
    px(g, x, y, 3, 2, i < lit ? STATUS_COLORS.tool : S.lampOff);
    if (i < lit) px(g, x, y, 1, 1, 0xd8ffe0);
  }
}

