import type { Graphics } from 'pixi.js';
import type { AgentKind } from '@oma/shared';
import { mixColor, OFFICE, shade, STATION as S, STATUS_COLORS } from './palette.ts';
import type { Rect } from './layout.ts';
import { AIRLOCK_FRAME, AISLE_W, CEIL_H, CROSS_AISLE_H, DESK_GEOM, DESK_W, type Station } from './station.ts';

/**
 * 정거장 오피스 그림 (PixiJS Graphics). 모든 그림은 논리 픽셀 사각형으로 직접 찍는다.
 * 값의 기준: brief-3 v3.2, .herdr/design/space/station.js renderF.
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

/** 경고 줄무늬 (노랑·검정 4px 사선). flip = 반대 방향 사선 */
export function hazard(g: Graphics, x: number, y: number, w: number, h: number, flip = false): void {
  paintRows(g, x, y, w, h, (xx, yy) => (Math.floor((xx - x + (flip ? -(yy - y) : yy - y) + 400) / 4) % 2 ? S.hazardDark : S.hazard));
}

function rivet(g: Graphics, x: number, y: number): void {
  px(g, x, y, 1, 1, S.panelRivet);
  px(g, x + 1, y + 1, 1, 1, S.panelRivetShadow);
}

/** 금속 패널: 이음매 1px + 하이라이트(흰색 8%) + 패널 모서리 리벳 */
export function metalPanels(g: Graphics, x0: number, y0: number, w: number, h: number, base: number, pw: number, ph: number): void {
  if (w <= 0 || h <= 0) return;
  px(g, x0, y0, w, h, base);
  const hi = mixColor(base, 0xffffff, 0.08);
  for (let x = x0; x < x0 + w; x += pw) {
    px(g, x, y0, 1, h, S.seam);
    px(g, x + 1, y0, 1, h, hi);
  }
  for (let y = y0; y < y0 + h; y += ph) {
    px(g, x0, y, w, 1, S.seam);
    px(g, x0, y + 1, w, 1, hi);
  }
  for (let y = y0 + 4; y < y0 + h - 2; y += ph)
    for (let x = x0 + 4; x < x0 + w - 2; x += pw) {
      rivet(g, x, y);
      if (x + pw - 7 < x0 + w) rivet(g, x + pw - 7, y);
    }
}

/**
 * 천장(조명 띠 + 케이블 트레이)과 뒷벽(금속 패널). 입구·작업 구역은 40×32 패널, 휴식 구역·갤리는 어두운 격벽(30×42, 30px마다 갈빗대).
 * 벽 아래쪽에 가로 배관(50px마다 브래킷).
 */
export function drawWall(g: Graphics, st: Station): void {
  const { inner, floorY } = st;
  const x0 = inner.x;
  const top = inner.y;
  const wallTop = top + CEIL_H;
  const leftW = st.rest.x - x0;
  metalPanels(g, x0, wallTop, leftW, floorY - wallTop, S.wall, 40, 32);
  metalPanels(g, st.rest.x, wallTop, inner.x + inner.w - st.rest.x, floorY - wallTop, S.bulkhead, 30, 42);
  for (let x = st.rest.x; x < inner.x + inner.w; x += 30) px(g, x, wallTop, 2, floorY - wallTop, S.bulkheadRib);
  // 천장 + 조명 띠
  px(g, x0, top, inner.w, CEIL_H - 3, S.ceiling);
  const n = Math.max(2, Math.round(inner.w / 150));
  const seg = inner.w / n;
  for (let i = 0; i < n; i++) {
    const lx = Math.round(x0 + i * seg + seg * 0.12);
    const lw = Math.round(seg * 0.76);
    px(g, lx - 2, top + 3, lw + 4, 1, S.ceilingLightEdge);
    px(g, lx, top + 4, lw, 2, S.ceilingLight);
  }
  // 케이블 트레이
  px(g, x0, top + CEIL_H - 3, inner.w, 2, S.cableTray);
  for (let x = x0; x < x0 + inner.w; x += 7) px(g, x, top + CEIL_H - 2, 1, 1, S.cableTrayDot);
  // 가로 배관
  const py = floorY - 20;
  px(g, x0, py, inner.w, 3, S.pipe);
  px(g, x0, py, inner.w, 1, S.pipeLight);
  for (let bx = x0 + 10; bx < x0 + inner.w; bx += 50) px(g, bx, py - 1, 4, 5, S.pipeBracket);
  px(g, x0, floorY - 2, inner.w, 2, S.baseboard);
}

/** 통창: 창밖 우주(별·성운·고리 행성) + 두꺼운 프레임(둥근 모서리, 16px마다 리벳) + 3px 창살 */
export function drawWindows(g: Graphics, st: Station): void {
  st.windows.forEach((w, i) => {
    const bands = 8;
    for (let k = 0; k < bands; k++) px(g, w.x, w.y + Math.floor((k * w.h) / bands), w.w, Math.ceil(w.h / bands) + 1, mixColor(S.spaceTop, S.spaceLow, k / (bands - 1)));
    for (let k = 0; k < 6; k++) {
      const r = h2(i + 3, k);
      const nx = w.x + (r % Math.max(1, w.w - 30));
      const ny = w.y + ((r >>> 9) % Math.max(1, w.h - 16));
      g.ellipse(nx + 15, ny + 8, 18 + (r % 11), 6 + (r % 5)).fill({ color: S.nebula, alpha: 0.3 });
    }
    const count = Math.floor((w.w * w.h) / 120);
    for (let k = 0; k < count; k++) {
      const r = h2(i * 131 + 7, k);
      const sx = w.x + 1 + (r % (w.w - 2));
      const sy = w.y + 1 + ((r >>> 8) % (w.h - 2));
      px(g, sx, sy, 1, 1, r % 5 === 0 ? S.star : S.starDim, r % 5 === 0 ? 1 : 0.6);
    }
    // 고리 행성 (창 오른쪽, 아래가 창틀에 걸림)
    const pr = 34;
    const cx = w.x + Math.round(w.w * 0.7);
    const cy = w.y + w.h - 8;
    const x0 = Math.max(w.x, Math.floor(cx - pr * 1.8));
    const y0 = Math.max(w.y, Math.floor(cy - pr * 1.2));
    paintRows(g, x0, y0, Math.min(w.x + w.w, Math.ceil(cx + pr * 1.8)) - x0, Math.min(w.y + w.h, Math.ceil(cy + pr * 1.2)) - y0, (x, y) => planetColor(x, y, cx, cy, pr));
    // 프레임 5px (위·왼쪽 밝게) + 위 하이라이트
    px(g, w.x - 5, w.y - 5, w.w + 10, 5, S.frame);
    px(g, w.x - 5, w.y + w.h, w.w + 10, 6, S.frameDark);
    px(g, w.x - 5, w.y, 5, w.h, S.frame);
    px(g, w.x + w.w, w.y, 5, w.h, S.frameDark);
    px(g, w.x - 5, w.y - 5, w.w + 10, 1, S.frameLight);
    // 둥근 안쪽 모서리
    for (const [cxr, cyr, sx, sy] of [
      [w.x, w.y, 1, 1],
      [w.x + w.w - 1, w.y, -1, 1],
      [w.x, w.y + w.h - 1, 1, -1],
      [w.x + w.w - 1, w.y + w.h - 1, -1, -1],
    ] as const) {
      px(g, Math.min(cxr, cxr + sx * 2), cyr, 3, 1, S.frame);
      px(g, cxr, Math.min(cyr, cyr + sy * 2), 1, 3, S.frame);
      px(g, cxr + sx, cyr + sy, 1, 1, S.frame);
    }
    // 창살: 대략 52px마다 3px
    const n = Math.max(2, Math.round(w.w / 52));
    for (let m = 1; m < n; m++) px(g, w.x + Math.round((w.w * m) / n) - 1, w.y, 3, w.h, S.frameDark);
    for (let x = w.x; x < w.x + w.w; x += 16) {
      rivet(g, x, w.y - 3);
      rivet(g, x, w.y + w.h + 2);
    }
  });
}

/**
 * 바닥: 금속 갑판 48×30 (판마다 두 톤, 이음매 + 하이라이트, 모서리 리벳, 약 14%만 통풍 그릴 — 휴식 구역 제외),
 * 벽 아래 가로 통로와 작업·휴식 사이 세로 통로는 금속 판 + 경고선. 에어록 앞 경고 띠 = 문 폭.
 */
export function drawFloor(g: Graphics, st: Station): void {
  const x0 = st.inner.x;
  const y0 = st.floorY;
  const x1 = st.inner.x + st.inner.w;
  const y1 = st.inner.y + st.inner.h;
  const PW = 48;
  const PH = 30;
  for (let py = y0, row = 0; py < y1; py += PH, row++)
    for (let pxx = x0, col = 0; pxx < x1; pxx += PW, col++) {
      const w = Math.min(PW, x1 - pxx);
      const h = Math.min(PH, y1 - py);
      px(g, pxx, py, w, h, h2(col, row * 7 + 31) % 2 ? S.deckB : S.deckA);
      px(g, pxx, py, w, 1, S.deckSeam);
      px(g, pxx, py, 1, h, S.deckSeam);
      px(g, pxx + 1, py + 1, w - 1, 1, S.deckHi);
      px(g, pxx + 1, py + 1, 1, h - 1, S.deckHi);
      if (h > 4) {
        rivet(g, pxx + 3, py + 3);
        if (w >= PW) rivet(g, pxx + PW - 6, py + 3);
      }
      const vent = h2(col * 3 + 17, row) % 100 < 14 && pxx + PW <= st.rest.x && h >= 20 && w >= 34;
      if (vent) {
        px(g, pxx + 14, py + 11, 20, 9, S.ventLight);
        for (let vx = pxx + 14; vx < pxx + 34; vx += 2) px(g, vx, py + 11, 1, 9, S.ventDark);
      }
    }
  // 세로 통로 (작업 구역 | 휴식 구역): 경고선 3 + 금속 판(32×25) + 경고선 3 (brief-6 §3-2)
  const ax = st.rest.x;
  metalPanels(g, ax + 3, y0, AISLE_W - 6, y1 - y0, S.walkway, 32, 25);
  hazard(g, ax, y0, 3, y1 - y0, true);
  hazard(g, ax + AISLE_W - 3, y0, 3, y1 - y0, true);
  // 가로 통로 (벽 아래): 판 + 경고선 3 + 그림자 1
  metalPanels(g, x0, y0, st.inner.w, CROSS_AISLE_H - 4, S.walkway, 50, 25);
  hazard(g, x0, y0 + CROSS_AISLE_H - 4, st.inner.w, 3);
  px(g, x0, y0 + CROSS_AISLE_H - 1, st.inner.w, 1, S.panelRivetShadow);
  // 에어록 앞 경고 띠 = 문틀 폭, 두께 4
  const a = st.hotspots.airlock;
  hazard(g, a.x - AIRLOCK_FRAME, y0, a.w + 2 * AIRLOCK_FRAME, 4);
}

// ─── 책상 (금속 벤치 한 자리) ─────────────────────────────────────

/**
 * 금속 벤치 한 자리 (자리 기준 좌표): 상판 테두리·앞판(통풍구 점)·다리(줄 끝), 자리 사이 펠트 칸막이,
 * 모니터 1대(왼쪽, 베젤·목·발), 키보드·마우스. empty면 노란 메모지 (화면은 DeskView가 끈다).
 */
export function drawDesk(g: Graphics, slot: { first: boolean; last: boolean }, empty: boolean): void {
  const w = slot.last ? DESK_W - 6 : DESK_W;
  px(g, 0, -2, w, 2, S.benchTop);
  px(g, 0, 0, w, 11, S.benchFront);
  px(g, 0, 11, w, 1, S.benchEdge);
  for (let v = slot.first ? 5 : 0; v < w - 4; v += 5) px(g, v, 5, 1, 1, S.benchVent);
  if (slot.first) px(g, 3, 12, 3, 8, S.leg);
  if (slot.last) px(g, w - 6, 12, 3, 8, S.leg);
  px(g, slot.first ? 2 : 0, 12, w - (slot.first ? 2 : 0) - (slot.last ? 2 : 0), 2, S.outline, 0.25);
  if (!slot.last) {
    px(g, DESK_W - 3, -16, 2, 14, S.divider);
    px(g, DESK_W - 3, -16, 2, 1, S.dividerTop);
  }
  const m = DESK_GEOM.monitor;
  px(g, m.x, m.y, m.w, m.h, S.bezel);
  px(g, m.x, m.y, m.w, 1, S.bezelTop);
  px(g, m.x, m.y, 1, m.h - 1, S.bezelLeft);
  px(g, m.x + 18, m.y + m.h, 4, 5, S.neck);
  px(g, m.x + 13, m.y + m.h + 5, 14, 2, S.monitorBase);
  px(g, m.x + 13, m.y + m.h + 5, 14, 1, S.monitorBaseTop);
  const k = DESK_GEOM.keyboard;
  px(g, k.x, k.y, k.w, k.h, S.keyboard);
  for (let i = 0; i < 13; i++) px(g, k.x + 1 + i * 2, k.y + 1, 1, 1, S.key);
  px(g, k.x + 31, k.y, 4, 3, S.mouse);
  if (empty) px(g, m.x + 4, m.y + 4, 7, 6, S.note);
}

/** 빈 책상 모니터 (꺼짐) */
export function drawScreensOff(g: Graphics): void {
  g.clear();
  const s = DESK_GEOM.screen;
  px(g, s.x, s.y, s.w, s.h, S.screenOff);
  px(g, s.x + 1, s.y + 1, 2, 1, 0x1a1d24);
  const m = DESK_GEOM.monitor;
  px(g, m.x + 20, m.y + 24, 1, 1, S.ledOff);
  px(g, m.x + 4, m.y + 4, 7, 6, S.note);
}

/** 코드 한 줄 (j번째 줄)의 들여쓰기·길이 */
function codeLine(j: number, seed: number): { ind: number; len: number } {
  return { ind: (h2(j * 5 + 1, seed) % 3) * 2, len: 5 + (h2(j * 3 + 7, seed) % 22) };
}

/** 코드 줄 색: 키워드 · 식별자 · 문자열 */
function codeColor(seg: number): number {
  return seg < 0.22 ? S.codeKeyword : seg < 0.58 ? S.codeIdent : S.codeString;
}

/** 편집기 화면 줄 수 (2칸마다 한 줄, 아래 상태 바 위까지) */
export const CODE_LINES = 8;

/**
 * 모니터 화면 (brief-3 §3-4): 줄 번호 거터 + 색 코드 + 아래 2줄 상태 색 상태 바 + 전원 LED.
 * 상태 기호(대기 ?, 오류 ×, 완료 ✓)는 상태 바 위 상자로 — 색만으로 구분하지 않는다.
 * 쉬는 화면(idle)은 어두운 화면보호기, online은 대기 화면. 지금 줄·커서는 drawScreenOverlay.
 */
export function drawScreen(g: Graphics, kind: AgentKind | 'off', frame: number, seed: number): void {
  g.clear();
  const s = DESK_GEOM.screen;
  const m = DESK_GEOM.monitor;
  const led = (c: number) => px(g, m.x + 20, m.y + 24, 1, 1, c);
  if (kind === 'off' || kind === 'offline') {
    px(g, s.x, s.y, s.w, s.h, S.screenOff);
    led(S.ledOff);
    return;
  }
  if (kind === 'idle') {
    px(g, s.x, s.y, s.w, s.h, OFFICE.screenIdle);
    const path = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1];
    const x = path[frame % path.length]! * 2;
    const y = [2, 4, 6, 8, 10, 12, 14, 12, 10, 8, 6, 4][frame % 12]!;
    px(g, s.x + x, s.y + y, 1, 1, 0x56607a);
    led(mixColor(STATUS_COLORS.idle, 0x000000, 0.4));
    return;
  }
  const col = STATUS_COLORS[kind];
  const dim = kind === 'online';
  px(g, s.x, s.y, s.w, s.h, S.screenCode);
  px(g, s.x, s.y, 4, 18, S.gutter);
  for (let j = 0; j < CODE_LINES; j++) {
    px(g, s.x + 1, s.y + j * 2, 2, 1, S.lineNo);
    if (dim && j > 2) continue;
    const { ind, len } = codeLine(j, seed);
    const x0 = s.x + 5 + ind;
    const end = Math.min(s.x + s.w, x0 + len);
    const k1 = Math.round(x0 + len * 0.22);
    const k2 = Math.round(x0 + len * 0.58);
    px(g, x0, s.y + j * 2, Math.min(k1, end) - x0, 1, codeColor(0), dim ? 0.5 : 1);
    px(g, k1, s.y + j * 2, Math.min(k2, end) - k1, 1, codeColor(0.4), dim ? 0.5 : 1);
    px(g, k2, s.y + j * 2, end - k2, 1, codeColor(0.9), dim ? 0.5 : 1);
  }
  px(g, s.x, s.y + 18, s.w, 2, mixColor(S.screenCode, col, 0.55));
  px(g, s.x + 2, s.y + 18, 5, 1, mixColor(col, 0xffffff, 0.3));
  led(col);
  // 상태 기호 상자 (가운데 오른쪽)
  const box = (c: number, rows: readonly string[]) => {
    px(g, s.x + 21, s.y + 3, 11, 11, 0x0a0c12);
    px(g, s.x + 21, s.y + 3, 11, 1, c);
    px(g, s.x + 21, s.y + 13, 11, 1, c);
    px(g, s.x + 21, s.y + 3, 1, 11, c);
    px(g, s.x + 31, s.y + 3, 1, 11, c);
    bitmap(g, s.x + 24, s.y + 6, rows, c);
  };
  if (kind === 'waiting-user') box(frame % 2 === 0 ? col : shade(col, 0.5), ['###', '..#', '.#.', '...', '.#.']);
  else if (kind === 'error') box(frame % 2 === 0 ? col : shade(col, 0.6), ['#...#', '.#.#.', '..#..', '.#.#.', '#...#']);
  else if (kind === 'done') box(col, ['....#', '...#.', '#.#..', '.#...']);
}

/** 화면 위 지금 편집 중인 줄(밝게)과 커서(약 1.1Hz). 일하는 상태에서만 */
export function drawScreenOverlay(g: Graphics, line: number, cursor: boolean, seed: number): void {
  g.clear();
  const s = DESK_GEOM.screen;
  const j = line % CODE_LINES;
  const { ind, len } = codeLine(j, seed);
  const x0 = s.x + 5 + ind;
  const end = Math.min(s.x + s.w, x0 + len);
  px(g, x0, s.y + j * 2, end - x0, 1, 0xffffff, 0.25);
  if (cursor) px(g, Math.min(s.x + s.w - 1, end + 1), s.y + j * 2, 1, 1, 0xffffff);
}

// ─── 갤리 · 네온 ─────────────────────────────────────────────────

/** 갤리: 금속 카운터 상판 + 하부장 3칸, 커피 머신 */
export function drawGalley(g: Graphics, st: Station): void {
  const gx = st.galley.x + 4;
  const F = st.floorY;
  const w = 50;
  px(g, gx, F - 30, w, 3, S.galleyTop);
  px(g, gx, F - 27, w, 25, S.galleyCabinet);
  const dw = Math.floor((w - 4) / 3);
  for (let d = 0; d < 3; d++) {
    const dx = gx + 2 + d * (dw + 1);
    px(g, dx, F - 24, dw, 19, S.galleyDoor);
    px(g, dx, F - 24, dw, 1, S.galleyDoorTop);
    px(g, dx + dw - 3, F - 16, 1, 4, S.galleyTop);
  }
  // 커피 머신
  const mx = gx + 26;
  px(g, mx, F - 52, 18, 22, S.machine);
  px(g, mx + 2, F - 50, 14, 6, S.machineFace);
  px(g, mx + 5, F - 48, 1, 1, 0x6fd08c);
  px(g, mx + 8, F - 48, 1, 1, 0xe0533f);
  px(g, mx + 6, F - 40, 6, 2, 0x111318);
  px(g, mx + 7, F - 38, 4, 8, 0x0d0e12);
}

/** 토성 네온 (작업 보드 위): 몸 원 + 기운 고리 (뒤쪽 반은 몸 뒤로 숨김) */
export function drawNeon(g: Graphics, p: { x: number; y: number }): void {
  const pts: [number, number, number][] = [];
  for (let q = 0; q < 120; q++) {
    const a = (q / 120) * Math.PI * 2;
    pts.push([p.x + Math.cos(a) * 6.5, p.y + Math.sin(a) * 6.5, S.neon]);
  }
  for (let q = 0; q < 160; q++) {
    const b = (q / 160) * Math.PI * 2;
    const rx = Math.cos(b) * 13;
    const ry = Math.sin(b) * 3.8;
    const ux = rx * 0.93 - ry * 0.37;
    const uy = rx * 0.37 + ry * 0.93;
    if (Math.sin(b) < 0 && Math.hypot(ux, uy) < 7.5) continue;
    pts.push([p.x + ux, p.y + uy, S.neon]);
  }
  dots(g, pts);
}

// ─── 핫스팟 ──────────────────────────────────────────────────────

/** 작업 보드 (TASK GRAPH): 어두운 유리 + 색 메모와 연결선 (오른쪽은 실제 숫자 drawBoardInfo 자리) */
export function drawWhiteboard(g: Graphics, r: Rect): void {
  px(g, r.x, r.y, r.w, r.h, S.boardFrame);
  px(g, r.x + 2, r.y + 2, r.w - 4, r.h - 4, S.boardGlass);
  px(g, r.x + 2, r.y + 2, r.w - 4, 1, S.boardGlassTop);
  const [blue, green, red, yellow, cyan] = S.memos;
  px(g, r.x + 5, r.y + 7, 10, 5, blue);
  px(g, r.x + 19, r.y + 7, 10, 5, green);
  px(g, r.x + 15, r.y + 9, 4, 1, S.boardLine);
  for (let i = 0; i < 9; i++) px(g, r.x + 10 + Math.round(i * 0.5), r.y + 12 + i, 1, 1, S.boardLine);
  px(g, r.x + 12, r.y + 21, 10, 5, red);
  px(g, r.x + 6, r.y + 31, 6, 6, yellow);
  px(g, r.x + 16, r.y + 31, 6, 6, cyan);
  px(g, r.x + 33, r.y + 5, 1, r.h - 10, mixColor(S.boardGlass, 0xffffff, 0.12));
}

export interface BoardInfo {
  tasksDone: number;
  tasksTotal: number;
  working: number;
  waiting: number;
}

const num = (n: number) => String(Math.max(0, Math.min(99, Math.floor(n))));

/** 작업 보드 오른쪽: 작업 완료/전체 + 진행 막대, 일하는 수, 대기 수 (어두운 유리 위 밝은 글자) */
export function drawBoardInfo(g: Graphics, r: Rect, info: BoardInfo): void {
  g.clear();
  const x = r.x + 37;
  const green = STATUS_COLORS.done;
  const blue = STATUS_COLORS.thinking;
  const amber = STATUS_COLORS['waiting-user'];
  bitmap(g, x, r.y + 7, ['..#', '#.#', '.#.'], green);
  drawDigits(g, x + 5, r.y + 6, `${num(info.tasksDone)}/${num(info.tasksTotal)}`, S.boardText);
  const barW = r.w - 41;
  px(g, x, r.y + 13, barW, 2, mixColor(S.boardGlass, 0xffffff, 0.15));
  if (info.tasksTotal > 0) px(g, x, r.y + 13, Math.round((barW * Math.min(info.tasksDone, info.tasksTotal)) / info.tasksTotal), 2, green);
  bitmap(g, x, r.y + 19, ['.#.', '###', '#.#'], blue);
  drawDigits(g, x + 5, r.y + 18, num(info.working), blue);
  if (info.waiting > 0) {
    bitmap(g, x, r.y + 27, ['##', '.#', '#.', '..', '#.'], amber);
    drawDigits(g, x + 5, r.y + 27, num(info.waiting), amber);
  }
}

/** 벽 화면 (GIT BOARD): 금속 베젤 + 초록 터미널 + 벽 고정쇠 */
export function drawGitScreen(g: Graphics, r: Rect): void {
  px(g, r.x + r.w / 2 - 4, r.y - 3, 8, 3, S.pipeBracket);
  px(g, r.x, r.y, r.w, r.h, S.boardFrame);
  px(g, r.x, r.y, r.w, 1, S.frameLight);
  px(g, r.x + 2, r.y + 2, r.w - 4, r.h - 4, S.gitBg);
  px(g, r.x + r.w - 6, r.y + r.h - 2, 2, 1, S.gitDot);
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
    drawText3x5(g, r.x + 5, r.y + 6, 'NO GIT', shade(S.gitText, 0.6));
    return;
  }
  drawText3x5(g, r.x + 4, r.y + 5, info.branch, S.gitText);
  px(g, r.x + 4, r.y + 12, r.w - 8, 1, shade(S.gitText, 0.35));
  const y = r.y + 16;
  if (info.changes > 0) {
    bitmap(g, r.x + 4, y, ['.#.', '###', '.#.', '...', '###'], STATUS_COLORS['waiting-user']);
    drawDigits(g, r.x + 9, y, String(Math.min(99, info.changes)), STATUS_COLORS['waiting-user']);
  } else {
    bitmap(g, r.x + 4, y + 1, ['....#', '...#.', '#.#..', '.#...'], STATUS_COLORS.done);
  }
  const ax = r.x + 22;
  if (info.ahead > 0) bitmap(g, ax, y, ['.#.', '###', '.#.', '.#.', '.#.'], S.gitText);
  if (info.behind > 0) bitmap(g, ax + 4, y, ['.#.', '.#.', '.#.', '###', '.#.'], STATUS_COLORS.error);
  const ci = info.ci === 'failed' ? STATUS_COLORS.error : info.ci === 'pending' ? 0xe9a23b : info.ci === 'passed' ? STATUS_COLORS.done : -1;
  if (ci >= 0) {
    px(g, r.x + r.w - 10, y, 5, 5, ci);
    px(g, r.x + r.w - 10, y, 2, 1, S.white, 0.5);
  }
}

/** 서버랙 단 수와 한 단 높이 */
export const RACK_TIERS = 9;
const RACK_PITCH = 7;

/** 서버랙 (DASHBOARD): 몸체 + 9단 (LED는 drawRackLeds) */
export function drawRack(g: Graphics, r: Rect): void {
  px(g, r.x, r.y, r.w, r.h, S.rack);
  px(g, r.x, r.y, r.w, 1, S.rackTop);
  for (let i = 0; i < RACK_TIERS; i++) {
    const y = r.y + 2 + i * RACK_PITCH;
    px(g, r.x + 2, y, r.w - 4, RACK_PITCH - 1, S.rackSlot);
    px(g, r.x + 12, y + 3, 8, 1, S.rackSlotLine);
  }
}

/**
 * 랙 LED: 단마다 2개. 초록은 단마다 다른 속도로 깜빡이고(바쁠수록 빠르게), 하나는 파랑, 5번째 단은 노랑.
 * 반환값 = 지금 켜진 모양 키 (바뀔 때만 다시 그리도록)
 */
export function rackLedKey(tSec: number, activity: number, reduced: boolean): string {
  let k = '';
  const sp = 1 + Math.max(0, Math.min(1, activity));
  for (let i = 0; i < RACK_TIERS; i++) k += reduced ? '1' : Math.floor(tSec * (0.6 + i * 0.13) * sp + i) % 3 ? '1' : '0';
  return k;
}

export function drawRackLeds(g: Graphics, r: Rect, key: string): void {
  g.clear();
  for (let i = 0; i < RACK_TIERS; i++) {
    const y = r.y + 2 + i * RACK_PITCH + 3;
    px(g, r.x + 4, y, 1, 1, key[i] === '1' ? S.rackLed : S.rackLedOff);
    px(g, r.x + 7, y, 1, 1, i === 4 ? 0xf2c14e : 0x5b8def);
  }
}

/** 벽면 제어 패널 (CONNECTIONS): 작은 그래프 화면, 버튼 3개(빨강·노랑·초록), 레버 홈 (레버·램프는 drawCommsLamps) */
export function drawComms(g: Graphics, r: Rect): void {
  px(g, r.x, r.y, r.w, r.h, S.panel);
  px(g, r.x + 1, r.y + 1, r.w - 2, r.h - 2, S.panelFace);
  px(g, r.x + 1, r.y + 1, r.w - 2, 1, mixColor(S.panel, 0xffffff, 0.15));
  px(g, r.x + 3, r.y + 3, 12, 8, S.panelScreen);
  const graph: [number, number][] = [
    [4, 9], [5, 8], [6, 7], [7, 6], [8, 7], [9, 8], [10, 7], [11, 6], [12, 5], [13, 4],
  ];
  for (const [x, y] of graph) px(g, r.x + x, r.y + y, 1, 1, S.gitDot);
  const btn: [number, number][] = [[4, 0xe0533f], [8, 0xf2c14e], [12, 0x6fd08c]];
  for (const [x, c] of btn) px(g, r.x + x, r.y + 14, 2, 2, c);
  px(g, r.x + 17, r.y + 3, 4, 13, S.leverSlot);
}

export const PANEL_LAMPS = 6;

/**
 * 제어 패널 아래 램프(연결된 source 종류 수만큼 켬)와 천천히 움직이는 레버 (lever 0~1).
 * warn: 이 오피스에 해결 불가 충돌이 있으면 패널 위 빨간 경고등 (0 = 없음, 1 = 꺼진 순간, 2 = 켜짐)
 */
export function drawCommsLamps(g: Graphics, r: Rect, lit: number, lever: number, warn: 0 | 1 | 2 = 0): void {
  g.clear();
  for (let i = 0; i < PANEL_LAMPS; i++) {
    const x = r.x + 3 + i * 3;
    px(g, x, r.y + 20, 2, 2, i < lit ? STATUS_COLORS.tool : S.lampOff);
  }
  px(g, r.x + 18, r.y + 4 + Math.round(Math.max(0, Math.min(1, lever)) * 8), 2, 3, S.lever);
  px(g, r.x + 3, r.y + 25, r.w - 6, 2, S.leverSlot);
  if (warn) {
    // 패널 위에 얹힌 경고등: 받침 + 둥근 갓 (켜지면 빨강 + 하이라이트 + 주변 번짐)
    const bx = r.x + r.w / 2 - 4;
    const by = r.y - 7;
    const on = warn === 2;
    const red = on ? 0xff4a36 : 0x6a2a22;
    if (on) {
      px(g, bx - 4, by - 3, 16, 12, 0xff4a36, 0.18);
      px(g, bx - 2, by - 1, 12, 8, 0xff4a36, 0.22);
    }
    px(g, bx, by + 6, 8, 1, S.panel);
    px(g, bx + 1, by + 2, 6, 4, red);
    px(g, bx + 2, by + 1, 4, 1, red);
    px(g, bx + 3, by, 2, 1, red);
    if (on) {
      px(g, bx + 2, by + 2, 1, 2, 0xffd0c8);
      px(g, bx + 3, by + 1, 1, 1, 0xffd0c8);
    }
  }
}

/** 에어록 문틀 (LOBBY): 5px 경고 줄무늬 틀(위·양옆, brief-6 §3-2) + 위 그림자 + 모서리 리벳. 문짝·상태등은 drawAirlockDoor */
export function drawAirlock(g: Graphics, r: Rect): void {
  const f = AIRLOCK_FRAME;
  hazard(g, r.x - f, r.y - f, r.w + 2 * f, f);
  hazard(g, r.x - f, r.y, f, r.h, true);
  hazard(g, r.x + r.w, r.y, f, r.h, true);
  px(g, r.x - f - 1, r.y - f - 1, r.w + 2 * f + 2, 1, S.panelRivetShadow);
  rivet(g, r.x + 2, r.y + 4);
  rivet(g, r.x + r.w - 4, r.y + 4);
  rivet(g, r.x + 2, r.y + r.h - 5);
  rivet(g, r.x + r.w - 4, r.y + r.h - 5);
}

/**
 * 에어록 문 (brief-3 §3-2·3-3): open 0~1 만큼 양쪽 문짝이 미끄러지고, 안쪽은 파란 조명 + 바닥 안내등.
 * 닫혀 있으면 가운데 원형 창(반지름 8.8 = v3.2의 1.35배, 안에 별). 문 위 상태등: 평소 초록 깜빡임, 열릴 때 호박색.
 */
export function drawAirlockDoor(g: Graphics, r: Rect, open: number, ledOn: boolean): void {
  g.clear();
  const half = r.w / 2;
  const cx = r.x + half;
  for (let x = r.x; x < r.x + r.w; x++) {
    const k = Math.max(0, 1 - Math.abs(x + 0.5 - cx) / half) * 0.6;
    for (let b = 0; b < 4; b++) px(g, x, r.y + (b * r.h) / 4, 1, r.h / 4, mixColor(S.doorInA, S.doorInB, k * (0.6 + 0.4 * (b / 3))));
  }
  if (open > 0.05) for (let i = 0; i < 4; i++) px(g, cx - 1 + (i % 2), r.y + r.h - 6 - Math.floor(i / 2), 1, 1, S.doorGuide);
  const slide = Math.round(open * (half - 2));
  const leaf = (x0: number, right: boolean) => {
    const l = Math.max(r.x, x0);
    const e = Math.min(r.x + r.w, x0 + half);
    if (e <= l) return;
    px(g, l, r.y, e - l, r.h, S.door);
    for (let x = x0 + 4; x < x0 + half; x += 9) if (x >= l && x < e) px(g, x, r.y + 1, 1, r.h - 1, S.doorLine);
    const edge = right ? x0 : x0 + half - 1;
    if (edge >= l && edge < e) px(g, edge, r.y, 1, r.h, S.doorSeam);
    px(g, l, r.y, e - l, 1, S.doorTop);
  };
  leaf(r.x - slide, false);
  leaf(cx + slide, true);
  if (open < 0.05) {
    const py = r.y + 23;
    paintRows(g, cx - 11, py - 11, 23, 23, (x, y) => {
      const d = Math.hypot(x - cx + 0.5, y - py);
      if (d < 8.8) return h2(x - cx + 50, y - py + 50) % 100 < 6 ? S.glassStar : mixColor(S.spaceTop, 0x14183a, (y - py + 10) / 20);
      if (d < 10.8) return d < 9.8 ? S.porthole : S.portholeEdge;
      return -1;
    });
  }
  const c = open > 0.05 ? (ledOn ? S.doorLedOpen : S.doorLedOpenDim) : ledOn ? S.doorLedClosed : S.doorLedClosedDim;
  // 문 위 상태등 12×5 (받침 + 등). 문짝 레이어는 문틀 아래라 받침도 여기서 그린다
  px(g, cx - 6, r.y - AIRLOCK_FRAME - 7, 12, 5, S.portholeEdge);
  px(g, cx - 4, r.y - AIRLOCK_FRAME - 6, 8, 3, c);
}

/** 문 앞 빛 고리 (k = 반지름 진행 0~1, 커지거나 줄어든다) */
export function drawSpark(g: Graphics, x: number, y: number, k: number, t: number): void {
  g.clear();
  if (k <= 0) return;
  const r = 3 + k * 10;
  const pts: [number, number, number][] = [];
  for (let q = 0; q < 48; q++) {
    const a = (q / 48) * Math.PI * 2;
    pts.push([x + Math.cos(a) * r, y + Math.sin(a) * r, S.spark]);
  }
  dots(g, pts, 0.9);
  for (let q = 0; q < 6; q++) {
    const a = (q / 6) * Math.PI * 2 + t;
    px(g, Math.round(x + Math.cos(a) * r * 0.6), Math.round(y + Math.sin(a) * r * 0.6), 1, 1, 0xffffff, 0.8);
  }
}
