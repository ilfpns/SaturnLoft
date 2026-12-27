import type { Graphics } from 'pixi.js';
import type { AgentKind } from '@oma/shared';
import { OFFICE, STATUS_COLORS } from './palette.ts';
import type { Rect } from './layout.ts';
import type { DecorItem } from './decor.ts';
import { mixColor, shade } from './people.ts';

export { shade };

/** 모든 그림은 논리 픽셀 사각형으로 직접 찍는다. */
function px(g: Graphics, x: number, y: number, w: number, h: number, color: number, alpha = 1): void {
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

// ─── 방 ──────────────────────────────────────────────────────────

/** 나무 판자 바닥: 판자 높이 8px, 줄마다 이음매를 어긋나게, 결은 은은하게 */
export function drawFloor(g: Graphics, area: Rect): void {
  const PH = 8;
  px(g, area.x, area.y, area.w, area.h, OFFICE.plank[0]);
  for (let j = 0; j * PH < area.h; j++) {
    const y = area.y + j * PH;
    const h = Math.min(PH, area.y + area.h - y);
    let x = area.x - ((j * 29) % 56);
    for (let k = 0; x < area.x + area.w; k++) {
      const len = 40 + (h2(j, k) % 4) * 8;
      const x0 = Math.max(area.x, x);
      const x1 = Math.min(area.x + area.w, x + len);
      px(g, x0, y, x1 - x0, h, OFFICE.plank[h2(k, j) % OFFICE.plank.length]!);
      if (x > area.x) px(g, x, y, 1, h, OFFICE.plankSeam, 0.5);
      // 결: 판자마다 짧은 선 하나 (없는 판자도 있다)
      const r = h2(j + 7, k + 3);
      if (r % 3 !== 0) {
        const gx = x + 4 + (r % Math.max(1, len - 14));
        const gx0 = Math.max(area.x, gx);
        const gw = Math.min(6 + (r % 5), area.x + area.w - gx0);
        if (gw > 0) px(g, gx0, y + 2 + (r % 4), gw, 1, OFFICE.plankGrain, 0.55);
      }
      x += len;
    }
    px(g, area.x, y, area.w, 1, OFFICE.plankSeam, 0.4);
  }
}

/** 벽: 천장 몰딩, 벽면, 징두리 + 걸레받이 */
export function drawWall(g: Graphics, width: number, height: number): void {
  px(g, 0, 0, width, height, OFFICE.wall);
  px(g, 0, 0, width, 1, OFFICE.moldingDark);
  px(g, 0, 1, width, 2, OFFICE.molding);
  px(g, 0, 1, width, 1, shade(OFFICE.molding, 1.2));
  px(g, 0, 3, width, 1, OFFICE.moldingDark);
  px(g, 0, 4, width, 1, OFFICE.wallTrim);
  // 징두리
  px(g, 0, height - 12, width, 1, OFFICE.molding);
  px(g, 0, height - 11, width, 1, OFFICE.moldingDark);
  px(g, 0, height - 10, width, 6, OFFICE.wallLow);
  for (let x = 6; x < width; x += 24) px(g, x, height - 9, 1, 4, OFFICE.wallTrim, 0.6);
  // 걸레받이
  px(g, 0, height - 4, width, 1, OFFICE.baseboardTop);
  px(g, 0, height - 3, width, 3, OFFICE.baseboard);
}

/** 창문 안쪽 (하늘이 보이는 부분) */
export function windowInner(r: Rect): Rect {
  return { x: r.x + 2, y: r.y + 2, w: r.w - 4, h: r.h - 4 };
}

/** 창틀·창살·창턱 (하늘 위에 덮는다) */
export function drawWindowFrame(g: Graphics, r: Rect): void {
  px(g, r.x, r.y, r.w, 2, OFFICE.windowFrame);
  px(g, r.x, r.y + r.h - 2, r.w, 2, OFFICE.windowFrame);
  px(g, r.x, r.y, 2, r.h, OFFICE.windowFrame);
  px(g, r.x + r.w - 2, r.y, 2, r.h, OFFICE.windowFrame);
  px(g, r.x + 2, r.y + 2, r.w - 4, 1, OFFICE.windowFrameDark, 0.6); // 안쪽 그늘
  px(g, r.x + r.w / 2 - 1, r.y + 2, 2, r.h - 4, OFFICE.windowFrame);
  px(g, r.x + 2, r.y + r.h / 2 - 1, r.w - 4, 1, OFFICE.windowFrame);
  px(g, r.x - 2, r.y + r.h, r.w + 4, 2, OFFICE.windowFrameDark); // 창턱
  px(g, r.x - 2, r.y + r.h, r.w + 4, 1, OFFICE.windowFrame);
}

/** 그린 사각형을 창 안쪽으로 잘라서 찍는다 */
function clipPx(g: Graphics, c: Rect, x: number, y: number, w: number, h: number, color: number, alpha = 1): void {
  const x0 = Math.max(c.x, x);
  const y0 = Math.max(c.y, y);
  const x1 = Math.min(c.x + c.w, x + w);
  const y1 = Math.min(c.y + c.h, y + h);
  if (x1 > x0 && y1 > y0) px(g, x0, y0, x1 - x0, y1 - y0, color, alpha);
}

/**
 * 창밖 밤하늘: 두 단 하늘, 반짝이는 별, 두 번째 창에 달, 가끔 지나가는 구름.
 * now는 ms. still이면 반짝임·구름 없이 고정.
 */
export function drawSky(g: Graphics, windows: readonly Rect[], now: number, still: boolean): void {
  g.clear();
  windows.forEach((w, i) => {
    const c = windowInner(w);
    px(g, c.x, c.y, c.w, c.h, OFFICE.skyTop);
    px(g, c.x, c.y + Math.floor(c.h * 0.55), c.w, Math.ceil(c.h * 0.45), OFFICE.skyLow);
    for (let x = c.x + (i % 2); x < c.x + c.w; x += 2) px(g, x, c.y + Math.floor(c.h * 0.55) - 1, 1, 1, OFFICE.skyLow); // 경계 디더
    for (let k = 0; k < 6; k++) {
      const r = h2(i + 11, k);
      const sx = c.x + 1 + (r % (c.w - 2));
      const sy = c.y + 1 + ((r >>> 8) % (c.h - 6));
      const level = still ? 2 : (Math.floor(now / 600) + k * 3 + i) % 7;
      if (level === 0) continue;
      px(g, sx, sy, 1, 1, level < 3 ? OFFICE.starDim : OFFICE.windowStar);
      if (level === 6 && k % 2 === 0) {
        // 가장 밝을 때 십자 반짝
        clipPx(g, c, sx - 1, sy, 3, 1, OFFICE.windowStar, 0.5);
        clipPx(g, c, sx, sy - 1, 1, 3, OFFICE.windowStar, 0.5);
      }
    }
    if (i === 1) {
      // 초승달
      bitmap(g, c.x + c.w - 9, c.y + 2, ['.##.', '##..', '##..', '.##.'], OFFICE.moon);
    }
    if (!still) {
      // 구름: 창마다 50~76초에 한 번 2.5px/s로 지나간다
      const period = 50_000 + i * 13_000;
      const u = (((now + i * 17_771) % period) / 1000) * 2.5;
      const cx = Math.round(c.x - 14 + u);
      if (cx < c.x + c.w) {
        const cy = c.y + 3 + (i % 3) * 3;
        clipPx(g, c, cx + 2, cy, 6, 1, OFFICE.cloudLight);
        clipPx(g, c, cx, cy + 1, 12, 2, OFFICE.cloud);
        clipPx(g, c, cx + 1, cy + 1, 7, 1, OFFICE.cloudLight);
      }
    }
  });
}

/** 화이트보드: 왼쪽은 작업 그래프를 닮은 낙서, 오른쪽은 실제 숫자(drawBoardInfo)가 들어갈 자리 */
export function drawWhiteboard(g: Graphics, r: Rect): void {
  px(g, r.x, r.y, r.w, r.h, OFFICE.whiteboardFrame);
  px(g, r.x + 2, r.y + 2, r.w - 4, r.h - 6, OFFICE.whiteboard);
  px(g, r.x + 2, r.y + 2, r.w - 4, 1, shade(OFFICE.whiteboard, 0.9));
  px(g, r.x + 4, r.y + r.h - 3, r.w - 8, 2, shade(OFFICE.whiteboardFrame, 0.8)); // 펜 받침
  px(g, r.x + 8, r.y + r.h - 4, 4, 1, OFFICE.ink[1]);
  px(g, r.x + 14, r.y + r.h - 4, 4, 1, OFFICE.ink[0]);
  const [blue, red, green] = OFFICE.ink;
  const box = (x: number, y: number, c: number) => {
    px(g, r.x + x, r.y + y, 7, 1, c);
    px(g, r.x + x, r.y + y + 4, 7, 1, c);
    px(g, r.x + x, r.y + y, 1, 5, c);
    px(g, r.x + x + 6, r.y + y, 1, 5, c);
  };
  box(5, 6, blue);
  box(21, 5, green);
  box(21, 16, red);
  px(g, r.x + 12, r.y + 8, 9, 1, blue);
  px(g, r.x + 9, r.y + 11, 1, 7, blue);
  px(g, r.x + 9, r.y + 18, 12, 1, blue);
  px(g, r.x + 32, r.y + 4, 1, r.h - 10, shade(OFFICE.whiteboard, 0.86)); // 칸막이 선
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
  const [blue, red, green] = OFFICE.ink;
  // ✓ 완료/전체
  bitmap(g, x, r.y + 5, ['..#', '#.#', '.#.'], green);
  drawDigits(g, x + 5, r.y + 4, `${num(info.tasksDone)}/${num(info.tasksTotal)}`, OFFICE.boardText);
  const barW = r.w - 40;
  px(g, x, r.y + 11, barW, 2, shade(OFFICE.whiteboard, 0.82));
  if (info.tasksTotal > 0) px(g, x, r.y + 11, Math.round((barW * Math.min(info.tasksDone, info.tasksTotal)) / info.tasksTotal), 2, green);
  // 사람 아이콘 + 일하는 수
  bitmap(g, x, r.y + 16, ['.#.', '###', '#.#'], blue);
  drawDigits(g, x + 5, r.y + 15, num(info.working), blue);
  if (info.waiting > 0) {
    bitmap(g, x + 15, r.y + 15, ['##', '.#', '#.', '..', '#.'], red);
    drawDigits(g, x + 18, r.y + 15, num(info.waiting), red);
  }
}

// ─── git 게시판 ───────────────────────────────────────────────────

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

/** 게시판 위 브랜치 이름 칸에 들어가는 글자 수 */
export function gitBoardChars(r: Rect): number {
  return Math.floor((r.w - 6) / 4);
}

/** git 게시판 틀: 나무 테두리 + 코르크 (내용은 drawGitBoardInfo) */
export function drawGitBoard(g: Graphics, r: Rect): void {
  px(g, r.x, r.y, r.w, r.h, OFFICE.corkFrame);
  px(g, r.x, r.y, r.w, 1, OFFICE.corkFrameLight);
  px(g, r.x, r.y, 1, r.h, OFFICE.corkFrameLight);
  px(g, r.x + 2, r.y + 2, r.w - 4, r.h - 4, OFFICE.cork);
  // 코르크 결: 고정된 점무늬
  for (let i = 0; i < 26; i++) {
    const hx = h2(i, 7) % (r.w - 6);
    const hy = h2(7, i) % (r.h - 6);
    px(g, r.x + 3 + hx, r.y + 3 + hy, 1, 1, OFFICE.corkDot);
  }
  px(g, r.x + 2, r.y + r.h - 2, r.w - 4, 1, shade(OFFICE.corkFrame, 0.75));
}

export interface GitBoardInfo {
  /** 없으면 git 저장소가 아님 */
  branch?: string;
  changes: number;
  ci: 'failed' | 'pending' | 'passed' | 'none';
  ahead: number;
  behind: number;
}

/** 압정 + 메모지 (그림자 포함) */
function memo(g: Graphics, x: number, y: number, w: number, h: number, color: number): void {
  px(g, x + 1, y + 1, w, h, shade(OFFICE.cork, 0.7)); // 그림자
  px(g, x, y, w, h, color);
  px(g, x, y + h - 1, w, 1, shade(color, 0.85));
  px(g, x + w - 2, y + h - 2, 2, 2, shade(color, 0.8)); // 접힌 귀퉁이
  px(g, x + Math.floor(w / 2) - 1, y - 1, 2, 2, OFFICE.pin);
  px(g, x + Math.floor(w / 2) - 1, y - 1, 1, 1, 0xf6a89c);
}

/** git 게시판 내용: 위쪽 종이에 브랜치 이름, 아래에 변경 메모(노랑)·CI 메모(빨강=실패, 주황=진행, 초록=통과) */
export function drawGitBoardInfo(g: Graphics, r: Rect, info: GitBoardInfo): void {
  g.clear();
  const ink = OFFICE.boardText;
  // 브랜치 종이 (압정 두 개)
  px(g, r.x + 3, r.y + 3, r.w - 6, 8, OFFICE.paper);
  px(g, r.x + 3, r.y + 10, r.w - 6, 1, shade(OFFICE.paper, 0.85));
  px(g, r.x + 4, r.y + 2, 1, 1, OFFICE.pin);
  px(g, r.x + r.w - 5, r.y + 2, 1, 1, OFFICE.pin);
  if (!info.branch) {
    drawText3x5(g, r.x + 5, r.y + 5, 'NO GIT', shade(ink, 1.8));
    return;
  }
  drawText3x5(g, r.x + 4, r.y + 5, info.branch, ink);
  // 변경 메모: 변경이 있으면 노란 메모 + 숫자, 깨끗하면 작은 초록 체크 카드
  const my = r.y + 14;
  if (info.changes > 0) {
    const label = String(Math.min(99, info.changes));
    const w = Math.max(9, label.length * 4 + 4);
    memo(g, r.x + 4, my, w, 9, OFFICE.memoYellow);
    drawDigits(g, r.x + 6, my + 2, label, ink);
  } else {
    memo(g, r.x + 4, my, 9, 8, OFFICE.paper);
    bitmap(g, r.x + 6, my + 2, ['....#', '...#.', '#.#..', '.#...'], OFFICE.ink[2]);
  }
  // upstream보다 앞섬/뒤처짐: 가운데 작은 화살표
  const ax = r.x + 17;
  if (info.ahead > 0) bitmap(g, ax, my + 1, ['.#.', '###', '.#.', '.#.'], OFFICE.ink[0]);
  if (info.behind > 0) bitmap(g, ax + 4, my + 1, ['.#.', '.#.', '###', '.#.'], OFFICE.ink[1]);
  // CI 메모
  const cx = r.x + r.w - 13;
  if (info.ci === 'failed') {
    memo(g, cx, my, 9, 9, OFFICE.memoRed);
    bitmap(g, cx + 3, my + 2, ['#.#', '.#.', '#.#'], OFFICE.white);
    px(g, cx + 2, my + 6, 5, 1, shade(OFFICE.memoRed, 0.7));
  } else if (info.ci === 'pending') {
    memo(g, cx, my, 9, 9, OFFICE.memoAmber);
    bitmap(g, cx + 2, my + 3, ['#.#.#'], ink);
  } else if (info.ci === 'passed') {
    memo(g, cx, my, 9, 9, OFFICE.memoGreen);
    bitmap(g, cx + 2, my + 2, ['....#', '...#.', '#.#..', '.#...'], OFFICE.white);
  }
}

export function drawRack(g: Graphics, r: Rect): void {
  px(g, r.x, r.y, r.w, r.h, OFFICE.rack);
  px(g, r.x + 1, r.y + 1, r.w - 2, 1, shade(OFFICE.rack, 1.7));
  px(g, r.x, r.y, 1, r.h, shade(OFFICE.rack, 1.4));
  for (let y = r.y + 20; y < r.y + r.h - 6; y += 6) {
    px(g, r.x + 3, y, r.w - 6, 4, OFFICE.rackSlot);
    px(g, r.x + r.w - 9, y + 1, 4, 2, shade(OFFICE.rackSlot, 0.7)); // 환기구
  }
  // 큰 모니터 (대시보드 느낌)
  px(g, r.x + 3, r.y + 4, r.w - 6, 13, OFFICE.monitorFrame);
  px(g, r.x + 4, r.y + 5, r.w - 8, 11, 0x152031);
  px(g, r.x + 6, r.y + 12, 2, 3, STATUS_COLORS.tool);
  px(g, r.x + 9, r.y + 10, 2, 5, STATUS_COLORS.thinking);
  px(g, r.x + 12, r.y + 8, 2, 7, STATUS_COLORS['waiting-user']);
  px(g, r.x + 15, r.y + 11, 2, 4, STATUS_COLORS.tool);
  px(g, r.x + 18, r.y + 7, 2, 8, STATUS_COLORS.thinking);
  px(g, r.x + 21, r.y + 9, 2, 6, STATUS_COLORS.tool);
  px(g, r.x + 1, r.y + r.h - 2, r.w - 2, 2, shade(OFFICE.rack, 0.7));
}

/** 랙의 LED. activity(0~1)가 높을수록 많이 켜진다. frame이 바뀔 때마다 다시 그린다 */
export function drawRackLeds(g: Graphics, r: Rect, frame: number, activity: number): void {
  g.clear();
  const pct = 12 + Math.round(Math.max(0, Math.min(1, activity)) * 80);
  let i = 0;
  for (let y = r.y + 20; y < r.y + r.h - 6; y += 6) {
    for (let k = 0; k < 4; k++, i++) {
      const on = h2(i, frame) % 100 < pct;
      const c = on ? (k === 3 && h2(frame, i) % 5 === 0 ? STATUS_COLORS.thinking : OFFICE.rackLed) : OFFICE.rackLedOff;
      px(g, r.x + 5 + k * 3, y + 1, 2, 1, c);
    }
  }
}

/** 배전반: 번개 표시 + 램프 6개(연결된 source 수만큼 켬은 drawPanelLamps) + 전선 */
export function drawPanel(g: Graphics, r: Rect): void {
  px(g, r.x, r.y, r.w, r.h, OFFICE.panelDark);
  px(g, r.x + 1, r.y + 1, r.w - 2, r.h - 2, OFFICE.panel);
  px(g, r.x + 1, r.y + 1, r.w - 2, 1, shade(OFFICE.panel, 1.15));
  bitmap(g, r.x + 4, r.y + 2, ['..##', '.##.', '####', '.##.', '##..'], STATUS_COLORS['waiting-user']);
  px(g, r.x + r.w / 2 - 1, r.y + r.h, 2, 6, OFFICE.cable); // 전선
}

export const PANEL_LAMPS = 6;

/** warn: 이 오피스에 해결 불가 충돌이 있으면 오른쪽 위 경고등 (빨강) */
export function drawPanelLamps(g: Graphics, r: Rect, lit: number, warn = false): void {
  g.clear();
  for (let i = 0; i < PANEL_LAMPS; i++) {
    const x = r.x + 2 + (i % 3) * 3;
    const y = r.y + 9 + Math.floor(i / 3) * 3;
    px(g, x, y, 2, 2, i < lit ? STATUS_COLORS.tool : OFFICE.lampOff);
    if (i < lit) px(g, x, y, 1, 1, 0xd8ffe0);
  }
  if (warn) {
    px(g, r.x + r.w - 5, r.y + 2, 3, 3, 0xe0533f);
    px(g, r.x + r.w - 5, r.y + 2, 1, 1, 0xffd0c8);
  }
}

export function drawDoor(g: Graphics, r: Rect): void {
  px(g, r.x - 2, r.y - 2, r.w + 4, r.h + 2, OFFICE.wallTrim);
  px(g, r.x - 1, r.y - 1, r.w + 2, 1, OFFICE.molding);
  px(g, r.x, r.y, r.w, r.h, OFFICE.door);
  px(g, r.x + 3, r.y + 3, r.w - 6, 12, OFFICE.doorDark);
  px(g, r.x + 3, r.y + 18, r.w - 6, r.h - 22, OFFICE.doorDark);
  px(g, r.x + 4, r.y + 4, r.w - 8, 10, OFFICE.door);
  px(g, r.x + 4, r.y + 19, r.w - 8, r.h - 24, OFFICE.door);
  px(g, r.x + r.w - 6, r.y + r.h / 2 + 2, 2, 2, OFFICE.doorKnob);
  // 문틈 빛 (복도 조명)
  px(g, r.x, r.y + r.h - 1, r.w, 1, 0xf2d8a0, 0.35);
}

/** 화분 3종: 0 잎이 넓은 화분, 1 길쭉한 산세베리아, 2 동그란 덤불. (x, y)는 그림 왼쪽 위, 바닥은 y+18 */
export function drawPlant(g: Graphics, x: number, y: number, kind = 0): void {
  if (kind === 1) {
    px(g, x + 2, y + 12, 8, 6, OFFICE.potB);
    px(g, x + 1, y + 12, 10, 1, shade(OFFICE.potB, 1.2));
    px(g, x + 9, y + 13, 1, 5, shade(OFFICE.potB, 0.75));
    bitmap(g, x + 2, y, ['...#....', '.#.#..#.', '.#.##.#.', '##.##.#.', '##.##.##', '##.##.##', '##.##.##', '########', '########', '.######.', '.######.', '..####..'], OFFICE.leafDark);
    bitmap(g, x + 2, y, ['........', '........', '.......', '.#..#...', '.#..#..#', '.#..#..#', '.#..#...'], OFFICE.leafLight);
    return;
  }
  if (kind === 2) {
    px(g, x + 3, y + 12, 7, 6, OFFICE.potC);
    px(g, x + 3, y + 12, 7, 1, shade(OFFICE.potC, 0.8));
    px(g, x + 9, y + 13, 1, 5, shade(OFFICE.potC, 0.8));
    bitmap(g, x + 1, y + 3, ['...#####...', '..#######..', '.#########.', '###########', '###########', '.#########.', '..#######..', '...#####...'], OFFICE.leaf);
    bitmap(g, x + 1, y + 3, ['....##.....', '...#..#....', '..#........', '.#....#....', '........#..'], OFFICE.leafLight);
    bitmap(g, x + 1, y + 3, ['...........', '...........', '.........#.', '..........#', '.#.......##', '..#....###.', '...#####...'], OFFICE.leafDark);
    return;
  }
  px(g, x + 3, y + 11, 8, 7, OFFICE.potA);
  px(g, x + 2, y + 11, 10, 2, shade(OFFICE.potA, 1.15));
  px(g, x + 10, y + 13, 1, 5, shade(OFFICE.potA, 0.75));
  bitmap(g, x, y, ['.....##.....', '..##.##.#...', '.####.####..', '..###.###...', '...#####....', '....###.....'], OFFICE.leaf);
  bitmap(g, x, y + 3, ['#........#..', '.#......#...', '..#....#....'], OFFICE.leafDark);
  bitmap(g, x, y, ['......#.....', '..#.....#...', '.#..........'], OFFICE.leafLight);
}

/** 책장: 칸 3개, 높이·색이 다른 책들 */
export function drawShelf(g: Graphics, r: Rect): void {
  px(g, r.x, r.y, r.w, r.h, OFFICE.shelfDark);
  px(g, r.x + 1, r.y + 1, r.w - 2, r.h - 2, OFFICE.shelf);
  px(g, r.x, r.y, r.w, 1, shade(OFFICE.shelf, 1.25));
  const rows = 3;
  const rowH = Math.floor((r.h - 4) / rows);
  for (let k = 0; k < rows; k++) {
    const by = r.y + 2 + k * rowH;
    px(g, r.x + 2, by, r.w - 4, rowH - 1, OFFICE.shelfDark);
    let bx = r.x + 2;
    for (let n = 0; bx < r.x + r.w - 3; n++) {
      const v = h2(k + 3, n);
      const bw = 1 + (v % 2);
      const bh = rowH - 2 - ((v >>> 4) % 3);
      if (k === 1 && n === 3) {
        // 비스듬히 기댄 책 하나
        px(g, bx, by + rowH - 3, 3, 2, OFFICE.book[v % OFFICE.book.length]!);
        bx += 4;
        continue;
      }
      px(g, bx, by + (rowH - 1 - bh), bw, bh, OFFICE.book[v % OFFICE.book.length]!);
      bx += bw + (v % 5 === 0 ? 1 : 0);
    }
    px(g, r.x + 1, by + rowH - 1, r.w - 2, 1, shade(OFFICE.shelf, 1.15)); // 선반
  }
}

/** 벽시계 판 (바늘은 drawClockHands) */
export function drawClockFace(g: Graphics, r: Rect): void {
  bitmap(g, r.x, r.y, ['...#####...', '.##.....##.', '.#.......#.', '#.........#', '#.........#', '#.........#', '#.........#', '#.........#', '.#.......#.', '.##.....##.', '...#####...'], OFFICE.clockRim);
  bitmap(g, r.x, r.y, ['...........', '...#####...', '..#######..', '.#########.', '.#########.', '.#########.', '.#########.', '.#########.', '..#######..', '...#####...', '...........'], OFFICE.clockFace);
  px(g, r.x + 5, r.y + 1, 1, 1, OFFICE.boardText);
  px(g, r.x + 9, r.y + 5, 1, 1, OFFICE.boardText);
  px(g, r.x + 5, r.y + 9, 1, 1, OFFICE.boardText);
  px(g, r.x + 1, r.y + 5, 1, 1, OFFICE.boardText);
}

/** 시계 바늘: 시·분 (+ 초). date는 실제 시각 */
export function drawClockHands(g: Graphics, r: Rect, date: Date, seconds: boolean): void {
  g.clear();
  const cx = r.x + 5;
  const cy = r.y + 5;
  const hand = (turn: number, len: number, color: number) => {
    const a = turn * Math.PI * 2;
    for (let k = 1; k <= len; k++) px(g, Math.round(cx + Math.sin(a) * k), Math.round(cy - Math.cos(a) * k), 1, 1, color);
  };
  const m = date.getMinutes() + date.getSeconds() / 60;
  hand(((date.getHours() % 12) + m / 60) / 12, 2, OFFICE.boardText);
  hand(m / 60, 4, OFFICE.boardText);
  if (seconds) hand(date.getSeconds() / 60, 4, STATUS_COLORS.error);
  px(g, cx, cy, 1, 1, OFFICE.boardText);
}

/** 라운지 코너: 정수기 + 카운터 위 커피머신과 머그 */
export function drawLounge(g: Graphics, r: Rect): void {
  const b = r.y + r.h; // 바닥 줄
  // 정수기
  const wx = r.x;
  px(g, wx + 1, b - 26, 7, 9, OFFICE.water);
  px(g, wx + 2, b - 25, 2, 7, OFFICE.waterLight);
  px(g, wx + 3, b - 27, 3, 1, OFFICE.metalLight);
  px(g, wx, b - 17, 9, 17, OFFICE.metalLight);
  px(g, wx + 8, b - 17, 1, 17, OFFICE.metal);
  px(g, wx, b - 17, 9, 1, OFFICE.metal);
  px(g, wx + 2, b - 13, 1, 2, STATUS_COLORS.error);
  px(g, wx + 6, b - 13, 1, 2, STATUS_COLORS.thinking);
  px(g, wx + 1, b - 9, 7, 1, OFFICE.metalDark);
  px(g, wx, b - 1, 9, 1, OFFICE.metalDark);
  // 카운터
  const cx = r.x + 11;
  const cw = r.w - 11;
  px(g, cx, b - 12, cw, 12, OFFICE.shelf);
  px(g, cx, b - 12, cw, 2, OFFICE.deskTop);
  px(g, cx + 2, b - 8, cw - 4, 6, OFFICE.shelfDark);
  px(g, cx + cw / 2, b - 8, 1, 6, OFFICE.shelf);
  // 커피머신
  const mx = cx + 2;
  px(g, mx, b - 24, 11, 12, OFFICE.metalDark);
  px(g, mx + 1, b - 23, 9, 3, shade(OFFICE.metalDark, 0.7));
  px(g, mx + 8, b - 22, 1, 1, STATUS_COLORS.error);
  px(g, mx + 2, b - 19, 7, 5, shade(OFFICE.metalDark, 0.55));
  px(g, mx + 4, b - 19, 2, 1, OFFICE.metal);
  px(g, mx + 4, b - 16, 3, 2, OFFICE.shirtWhite); // 컵
  px(g, mx, b - 24, 11, 1, OFFICE.metal);
  // 머그 두 개
  px(g, cx + cw - 6, b - 15, 3, 3, OFFICE.book[0]);
  px(g, cx + cw - 3, b - 14, 1, 1, OFFICE.book[0]);
  px(g, cx + cw - 10, b - 15, 3, 3, OFFICE.shirtWhite);
}

/** 액자: 나무 틀 + 원본 추상 풍경 (variant로 하늘색·언덕 모양이 다르다) */
export function drawPicture(g: Graphics, r: Rect, variant: number): void {
  px(g, r.x - 1, r.y - 1, r.w + 2, r.h + 2, OFFICE.outline, 0.35);
  px(g, r.x, r.y, r.w, r.h, OFFICE.shelfDark);
  px(g, r.x, r.y, r.w, 1, shade(OFFICE.shelf, 1.3));
  const ix = r.x + 2;
  const iy = r.y + 2;
  const iw = r.w - 4;
  const ih = r.h - 4;
  const skies = [0xd9a66a, 0x8fb4c9, 0xc98a8a, 0xa9c48f];
  px(g, ix, iy, iw, ih, skies[variant % skies.length]!);
  px(g, ix + iw - 5, iy + 2, 3, 3, OFFICE.memoYellow); // 해
  for (let i = 0; i < iw; i++) {
    const hill = Math.round(ih * 0.55 + Math.sin((i + variant * 3) / 3) * 2);
    px(g, ix + i, iy + hill, 1, ih - hill, i % 5 === 0 ? OFFICE.leafDark : OFFICE.leaf);
  }
}

// ─── 바닥 장식 ───────────────────────────────────────────────────

function floorShadow(g: Graphics, x: number, y: number, w: number): void {
  px(g, x, y, w, 2, OFFICE.outline, 0.28);
}

/** 회의 공간: 러그 + 긴 테이블 + 위아래 의자 3개씩 + 노트북·서류 */
function drawMeeting(g: Graphics, d: DecorItem): void {
  drawRug(g, { x: d.x + 2, y: d.y + 4, w: d.w - 4, h: d.h - 6 }, OFFICE.rugs[d.variant % OFFICE.rugs.length]!);
  const tw = d.w - 32;
  const tx = d.x + 16;
  const ty = d.y + 24;
  const chair = (cx: number, cy: number, back: boolean) => {
    px(g, cx, cy, 10, 8, OFFICE.chairSeat);
    px(g, cx, back ? cy : cy + 6, 10, 2, OFFICE.chair);
    px(g, cx + 1, cy + 1, 8, 1, shade(OFFICE.chairSeat, 1.2));
  };
  for (let k = 0; k < 3; k++) {
    const cx = tx + 6 + k * Math.floor((tw - 22) / 2);
    chair(cx, ty - 10, true);
    chair(cx, ty + 16, false);
  }
  floorShadow(g, tx, ty + 14, tw);
  px(g, tx, ty, tw, 14, OFFICE.meetingTable);
  px(g, tx, ty, tw, 10, OFFICE.meetingTableTop);
  px(g, tx, ty, tw, 1, shade(OFFICE.meetingTableTop, 1.15));
  px(g, tx + 2, ty + 10, 2, 4, shade(OFFICE.meetingTable, 0.7));
  px(g, tx + tw - 4, ty + 10, 2, 4, shade(OFFICE.meetingTable, 0.7));
  // 노트북, 서류, 머그
  px(g, tx + 8, ty + 2, 10, 6, OFFICE.metalDark);
  px(g, tx + 9, ty + 3, 8, 4, OFFICE.screenIdle);
  px(g, tx + 9, ty + 4, 5, 1, STATUS_COLORS.tool, 0.7);
  px(g, tx + tw / 2 - 4, ty + 3, 8, 5, OFFICE.paper);
  px(g, tx + tw / 2 - 3, ty + 4, 6, 1, OFFICE.metal);
  px(g, tx + tw - 12, ty + 3, 3, 3, OFFICE.shirtWhite);
  px(g, tx + tw - 12, ty + 3, 3, 1, OFFICE.coffee);
}

/** 휴게 소파: 러그 + 소파(등받이·팔걸이·쿠션) + 앞 낮은 탁자 */
function drawSofa(g: Graphics, d: DecorItem): void {
  drawRug(g, { x: d.x + 2, y: d.y + 6, w: d.w - 4, h: d.h - 8 }, OFFICE.rugs[(d.variant + 1) % OFFICE.rugs.length]!);
  const c = OFFICE.sofa[d.variant % OFFICE.sofa.length]!;
  const sx = d.x + 10;
  const sw = d.w - 20;
  const sy = d.y + 8;
  floorShadow(g, sx, sy + 22, sw);
  px(g, sx, sy, sw, 12, shade(c, 0.85)); // 등받이
  px(g, sx + 1, sy + 1, sw - 2, 1, shade(c, 1.15));
  px(g, sx, sy + 10, sw, 12, c); // 앉는 면
  px(g, sx + 4, sy + 11, sw - 8, 1, shade(c, 1.2));
  px(g, sx + Math.floor(sw / 2), sy + 10, 1, 9, shade(c, 0.7)); // 쿠션 이음매
  px(g, sx - 3, sy + 6, 5, 16, shade(c, 0.75)); // 팔걸이
  px(g, sx + sw - 2, sy + 6, 5, 16, shade(c, 0.75));
  px(g, sx - 3, sy + 6, 5, 1, shade(c, 1.05));
  px(g, sx + sw - 2, sy + 6, 5, 1, shade(c, 1.05));
  px(g, sx + 5, sy + 6, 8, 6, OFFICE.memoAmber); // 쿠션
  px(g, sx + 5, sy + 6, 8, 1, shade(OFFICE.memoAmber, 1.15));
  // 낮은 탁자 + 잡지·머그
  const tx = d.x + Math.floor(d.w / 2) - 14;
  const ty = sy + 30;
  floorShadow(g, tx, ty + 9, 28);
  px(g, tx, ty, 28, 9, OFFICE.shelfDark);
  px(g, tx, ty, 28, 6, OFFICE.shelf);
  px(g, tx, ty, 28, 1, shade(OFFICE.shelf, 1.25));
  px(g, tx + 4, ty + 1, 7, 4, OFFICE.book[(d.variant + 1) % OFFICE.book.length]!);
  px(g, tx + 20, ty + 1, 3, 3, OFFICE.shirtWhite);
  px(g, tx + 20, ty + 1, 3, 1, OFFICE.coffee);
}

/** 사물함 줄: 문 4개, 환기 홈과 손잡이, 이름표 */
function drawLockers(g: Graphics, d: DecorItem): void {
  const n = 4;
  const lw = Math.floor((d.w - 4) / n);
  const top = d.y + 2;
  const h = d.h - 4;
  floorShadow(g, d.x + 2, top + h, lw * n);
  for (let i = 0; i < n; i++) {
    const x = d.x + 2 + i * lw;
    px(g, x, top, lw, h, OFFICE.lockerDark);
    px(g, x + 1, top + 1, lw - 2, h - 2, OFFICE.locker);
    px(g, x + 1, top + 1, lw - 2, 1, shade(OFFICE.locker, 1.25));
    for (let k = 0; k < 3; k++) px(g, x + 4, top + 4 + k * 2, lw - 8, 1, OFFICE.lockerDark);
    px(g, x + lw - 4, top + h / 2, 1, 3, OFFICE.metalLight);
    px(g, x + 4, top + h - 9, 5, 3, (i + d.variant) % 3 === 0 ? OFFICE.paper : shade(OFFICE.locker, 0.85));
  }
}

/** 프린터: 낮은 장 위 복합기, 종이 받침 */
function drawPrinter(g: Graphics, d: DecorItem): void {
  const x = d.x + 3;
  const w = d.w - 6;
  const b = d.y + d.h - 2;
  floorShadow(g, x, b, w);
  px(g, x, b - 12, w, 12, OFFICE.shelfDark);
  px(g, x + 1, b - 11, w - 2, 10, OFFICE.shelf);
  px(g, x + w / 2, b - 10, 1, 8, OFFICE.shelfDark);
  px(g, x - 1, b - 24, w + 2, 12, OFFICE.printerDark);
  px(g, x, b - 24, w, 10, OFFICE.printer);
  px(g, x, b - 24, w, 1, shade(OFFICE.printer, 1.1));
  px(g, x + 3, b - 21, w - 10, 2, OFFICE.metalDark); // 스캐너 덮개 홈
  px(g, x + w - 5, b - 21, 2, 2, STATUS_COLORS.tool);
  px(g, x + 4, b - 28, w - 8, 4, OFFICE.paper); // 나온 종이
  px(g, x + 5, b - 27, w - 12, 1, OFFICE.metal);
}

/** 바닥 화분 모음: 크기가 다른 화분 2~3개 */
function drawPlants(g: Graphics, d: DecorItem): void {
  const b = d.y + d.h;
  floorShadow(g, d.x + 2, b - 2, d.w - 4);
  drawPlant(g, d.x + 1, b - 20, d.variant % 3);
  drawPlant(g, d.x + 15, b - 22, (d.variant + 1) % 3);
  if (d.variant % 2 === 0) drawPlant(g, d.x + 9, b - 14, (d.variant + 2) % 3);
}

/** 스탠드 조명: 받침·기둥·갓 + 바닥에 번지는 빛 */
function drawLamp(g: Graphics, d: DecorItem): void {
  const cx = d.x + Math.floor(d.w / 2);
  const b = d.y + d.h - 2;
  px(g, cx - 7, b - 3, 14, 4, OFFICE.lampGlow, 0.12);
  px(g, cx - 4, b - 1, 8, 2, OFFICE.metalDark);
  px(g, cx, b - 22, 1, 21, OFFICE.metalDark);
  px(g, cx - 4, b - 28, 9, 7, OFFICE.lampShade);
  px(g, cx - 3, b - 29, 7, 1, OFFICE.lampShade);
  px(g, cx - 4, b - 22, 9, 1, shade(OFFICE.lampShade, 0.8));
  px(g, cx - 6, b - 21, 13, 3, OFFICE.lampGlow, 0.18);
}

/** 바닥 장식 하나 (decor.ts packDecor가 고른 자리·크기) */
export function drawDecor(g: Graphics, d: DecorItem): void {
  switch (d.kind) {
    case 'meeting':
      return drawMeeting(g, d);
    case 'sofa':
      return drawSofa(g, d);
    case 'lockers':
      return drawLockers(g, d);
    case 'printer':
      return drawPrinter(g, d);
    case 'bookcase':
      floorShadow(g, d.x + 2, d.y + d.h - 2, d.w - 4);
      return drawShelf(g, { x: d.x + 2, y: d.y + 2, w: d.w - 4, h: d.h - 4 });
    case 'plants':
      return drawPlants(g, d);
    case 'lamp':
      return drawLamp(g, d);
  }
}

/** 걸레받이를 따라 가는 케이블: 랙 → 배전반 */
export function drawCables(g: Graphics, fromX: number, toX: number, y: number): void {
  for (let x = Math.min(fromX, toX); x < Math.max(fromX, toX); x++) {
    const sag = Math.round(Math.sin((x / 22) * Math.PI) * 0.6 + 0.4);
    px(g, x, y + sag, 1, 1, OFFICE.cable);
  }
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
  /** 명패 가운데 (책상 앞판) */
  labelX: number;
  labelY: number;
  /** 클릭 영역 너비 (보조 의자와 겹치지 않게) */
  hitW: number;
  /** 책상 구역 러그 */
  rug: Rect;
  boss: boolean;
}

/** 책상 윗면 y. 캐릭터는 이 줄 위로 보인다 */
export const DESK_TOP = 32;

export const DESK: DeskGeom = {
  charX: 26,
  charY: 8,
  deskX: 4,
  deskW: 48,
  monitors: [{ x: 6, y: 17, w: 18, h: 13 }],
  screens: [{ x: 8, y: 19, w: 14, h: 9 }],
  labelX: 28,
  labelY: 41,
  hitW: 56,
  rug: { x: 1, y: 6, w: 54, h: 52 },
  boss: false,
};

/** 메인 에이전트의 큰 책상: 가운데 캐릭터, 양옆 모니터 2대, 높은 의자 (칸 너비 BOSS_W = 112) */
export const BOSS_DESK: DeskGeom = {
  charX: 40,
  charY: 8,
  deskX: 2,
  deskW: 88,
  monitors: [
    { x: 8, y: 17, w: 18, h: 13 },
    { x: 66, y: 17, w: 18, h: 13 },
  ],
  screens: [
    { x: 10, y: 19, w: 14, h: 9 },
    { x: 68, y: 19, w: 14, h: 9 },
  ],
  labelX: 46,
  labelY: 41,
  hitW: 90,
  rug: { x: 0, y: 2, w: 92, h: 58 },
  boss: true,
};

/** 러그: 테두리 + 안쪽 선 + 위아래 술 */
export function drawRug(g: Graphics, r: Rect, color: number): void {
  const edge = shade(color, 0.72);
  const line = mixColor(color, 0xe8e4da, 0.22);
  px(g, r.x, r.y + 1, r.w, r.h - 2, edge);
  px(g, r.x + 1, r.y + 2, r.w - 2, r.h - 4, color);
  px(g, r.x + 3, r.y + 4, r.w - 6, 1, line, 0.4);
  px(g, r.x + 3, r.y + r.h - 5, r.w - 6, 1, line, 0.4);
  px(g, r.x + 3, r.y + 4, 1, r.h - 8, line, 0.4);
  px(g, r.x + r.w - 4, r.y + 4, 1, r.h - 8, line, 0.4);
  for (let x = r.x + 2; x < r.x + r.w - 1; x += 3) {
    px(g, x, r.y, 1, 1, line, 0.6);
    px(g, x, r.y + r.h - 1, 1, 1, line, 0.6);
  }
}

/** 모니터 빛이 바닥·책상에 번지는 모양 (흰색, tint·alpha로 상태 색을 입힌다) */
export function drawGlow(g: Graphics, d: DeskGeom): void {
  for (const m of d.monitors) {
    px(g, m.x - 2, m.y - 2, m.w + 4, m.h + 4, OFFICE.white, 0.22);
    px(g, m.x - 1, m.y - 1, m.w + 2, m.h + 2, OFFICE.white, 0.22);
  }
  // 책상 앞 바닥: 책상 가운데를 중심으로 칸 밖으로 넘치지 않게
  const cx = d.deskX + d.deskW / 2;
  const max = d.deskW - 4;
  const rows: [number, number, number][] = [
    [47, 0.75, 0.3],
    [49, 0.9, 0.24],
    [51, 1, 0.18],
    [53, 0.85, 0.12],
    [55, 0.6, 0.08],
  ];
  for (const [y, f, a] of rows) {
    const w = Math.round(max * f);
    px(g, Math.round(cx - w / 2), y, w, 2, OFFICE.white, a);
  }
}

export function drawChair(g: Graphics, d: DeskGeom): void {
  const x = d.charX;
  const y = d.charY;
  if (d.boss) {
    // 등받이가 높은 가죽 의자: 머리 위까지 올라오고 단추 장식
    const c = OFFICE.bossChair;
    const l = OFFICE.bossChairLight;
    px(g, x - 1, y - 6, 18, 2, c);
    px(g, x - 2, y - 5, 20, 30, c);
    px(g, x - 1, y - 4, 18, 1, l);
    for (let k = 0; k < 3; k++) for (let i = 0; i < 4; i++) px(g, x + 1 + i * 4, y - 2 + k * 6, 1, 1, l);
    px(g, x - 2, y - 5, 1, 30, shade(c, 0.7));
    px(g, x + 17, y - 5, 1, 30, shade(c, 0.7));
    px(g, x + 1, y - 6, 14, 1, OFFICE.bossTrim);
    return;
  }
  // 둥근 등받이
  px(g, x + 2, y + 8, 12, 1, OFFICE.chair);
  px(g, x + 1, y + 9, 14, 17, OFFICE.chair);
  px(g, x + 2, y + 9, 12, 16, OFFICE.chairSeat);
  px(g, x + 3, y + 10, 10, 1, shade(OFFICE.chairSeat, 1.2));
  px(g, x + 7, y + 26, 2, 6, OFFICE.chair);
}

export function drawDesk(g: Graphics, d: DeskGeom = DESK): void {
  const x = d.deskX;
  const w = d.deskW;
  const top = DESK_TOP;
  const wood = d.boss ? OFFICE.bossDesk : OFFICE.desk;
  const woodTop = d.boss ? OFFICE.bossDeskTop : OFFICE.deskTop;
  const woodDark = d.boss ? OFFICE.bossDeskDark : OFFICE.deskDark;
  px(g, x - 1, top + 14, w + 2, 4, OFFICE.outline, 0.3); // 바닥 그림자
  px(g, x, top, w, 4, woodTop);
  px(g, x, top, w, 1, shade(woodTop, 1.12));
  px(g, x, top + 4, w, 10, wood);
  px(g, x, top + 4, w, 1, woodDark);
  px(g, x + 1, top + 14, 3, 4, woodDark);
  px(g, x + w - 4, top + 14, 3, 4, woodDark);
  if (d.boss) {
    px(g, x, top + 5, w, 1, OFFICE.bossTrim);
    px(g, x, top + 13, w, 1, OFFICE.bossTrim);
    // 양쪽 서랍
    for (const dx of [3, w - 15]) {
      px(g, x + dx, top + 7, 12, 5, woodDark);
      px(g, x + dx + 1, top + 8, 10, 3, wood);
      px(g, x + dx + 5, top + 9, 2, 1, OFFICE.bossTrim);
    }
  } else {
    px(g, x + w - 12, top + 8, 6, 1, woodDark); // 서랍 손잡이
  }
  // 키보드(캐릭터 앞)·머그·종이
  px(g, d.charX + 1, top + 1, 14, 2, OFFICE.metal);
  px(g, d.charX + 2, top + 1, 12, 1, OFFICE.metalLight);
  const mug = d.boss ? d.charX + 20 : x + w - 7;
  px(g, mug, top - 3, 3, 4, OFFICE.shirtWhite);
  px(g, mug + 3, top - 2, 1, 2, OFFICE.shirtWhite);
  px(g, mug, top - 3, 3, 1, OFFICE.coffee);
  if (d.boss) {
    px(g, d.charX - 12, top, 8, 3, OFFICE.shirtWhite); // 서류
    px(g, d.charX - 11, top + 1, 6, 1, OFFICE.metal);
    drawPlant(g, x + w - 13, top - 15, 2); // 책상 위 작은 화분
  }
  // 모니터 뒤 케이블
  for (const m of d.monitors) px(g, m.x + m.w - 3, top + 1, 1, 2, OFFICE.cable);
}

export function drawMonitorFrame(g: Graphics, m: Rect = DESK.monitors[0]!): void {
  px(g, m.x, m.y, m.w, m.h, OFFICE.monitorFrame);
  px(g, m.x, m.y, m.w, 1, shade(OFFICE.monitorFrame, 1.5));
  px(g, m.x + 7, m.y + m.h, 4, 2, OFFICE.monitorFrame);
  px(g, m.x + 5, m.y + m.h + 1, 8, 1, OFFICE.monitorFrame);
}

/** 메인 에이전트 머리 위 왕관 (11×7). (x, y)는 왕관 왼쪽 위, frame으로 반짝이가 돈다 */
export function drawCrown(g: Graphics, x: number, y: number, frame: number): void {
  g.clear();
  bitmap(g, x, y, ['#....#....#', '##..###..##', '###########', '###########'], OFFICE.crown);
  bitmap(g, x, y, ['#.........#', '.....#.....', '...........', '###########'], OFFICE.crownLight);
  px(g, x, y + 4, 11, 1, OFFICE.crownDark);
  px(g, x + 5, y + 2, 1, 1, OFFICE.gem);
  px(g, x + 2, y + 3, 1, 1, OFFICE.gemBlue);
  px(g, x + 8, y + 3, 1, 1, OFFICE.gemBlue);
  // 외곽선
  px(g, x - 1, y + 1, 1, 4, OFFICE.outline);
  px(g, x + 11, y + 1, 1, 4, OFFICE.outline);
  px(g, x, y + 5, 11, 1, OFFICE.outline);
  // 반짝이 (왕관 둘레를 돈다)
  const spots: [number, number][] = [
    [-2, -1],
    [5, -3],
    [12, -1],
    [12, 5],
  ];
  const [sx, sy] = spots[frame % spots.length]!;
  px(g, x + sx, y + sy, 1, 1, OFFICE.white);
  px(g, x + sx - 1, y + sy, 3, 1, OFFICE.crownLight, 0.6);
  px(g, x + sx, y + sy - 1, 1, 3, OFFICE.crownLight, 0.6);
}

/** 왕관 뒤 후광 (흰색, add 블렌드로 금빛을 입힌다) */
export function drawCrownGlow(g: Graphics, x: number, y: number): void {
  g.clear();
  px(g, x - 3, y - 2, 17, 9, OFFICE.crown, 0.18);
  px(g, x - 1, y - 3, 13, 11, OFFICE.crown, 0.18);
  px(g, x + 1, y - 1, 9, 7, OFFICE.crown, 0.2);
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

export function drawStool(g: Graphics, x: number, y: number): void {
  px(g, x, y, 10, 2, OFFICE.chairSeat);
  px(g, x, y, 10, 1, shade(OFFICE.chairSeat, 1.2));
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
