import type { GraphicsContext } from 'pixi.js';

/**
 * 작은 픽셀 캔버스. 캐릭터처럼 외곽선이 필요한 그림을 먼저 격자에 찍고,
 * 빈 칸 중 그림에 닿은 칸을 외곽선으로 채운 뒤, 같은 색 가로 줄 단위로 사각형을 내보낸다.
 * 좌표는 그림 좌표 (음수 가능) — 생성할 때 준 여백만큼 안쪽으로 옮겨 저장한다.
 */
export class PixelGrid {
  private readonly cells: (number | -1)[];
  readonly w: number;
  readonly h: number;

  constructor(
    w: number,
    h: number,
    /** 그림 좌표 (0,0)이 격자의 어디인지 */
    private readonly ox = 2,
    private readonly oy = 2,
  ) {
    this.w = w;
    this.h = h;
    this.cells = new Array<number>(w * h).fill(-1);
  }

  set(x: number, y: number, c: number): void {
    const gx = x + this.ox;
    const gy = y + this.oy;
    if (gx < 0 || gy < 0 || gx >= this.w || gy >= this.h) return;
    this.cells[gy * this.w + gx] = c;
  }

  get(x: number, y: number): number {
    const gx = x + this.ox;
    const gy = y + this.oy;
    if (gx < 0 || gy < 0 || gx >= this.w || gy >= this.h) return -1;
    return this.cells[gy * this.w + gx]!;
  }

  rect(x: number, y: number, w: number, h: number, c: number): void {
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.set(x + i, y + j, c);
  }

  /** 지우기 (외곽선 계산 전에 구멍을 낼 때) */
  erase(x: number, y: number, w = 1, h = 1): void {
    this.rect(x, y, w, h, -1);
  }

  /** '#' 위치에 색을 찍는다 */
  bitmap(x: number, y: number, rows: readonly string[], c: number): void {
    rows.forEach((row, j) => {
      for (let i = 0; i < row.length; i++) if (row[i] === '#') this.set(x + i, y + j, c);
    });
  }

  /** 그림에 4방향으로 닿은 빈 칸을 외곽선 색으로 채운다 */
  outline(c: number): void {
    const { w, h, cells } = this;
    const add: number[] = [];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (cells[y * w + x] !== -1) continue;
        const near =
          (x > 0 && cells[y * w + x - 1] !== -1) ||
          (x < w - 1 && cells[y * w + x + 1] !== -1) ||
          (y > 0 && cells[(y - 1) * w + x] !== -1) ||
          (y < h - 1 && cells[(y + 1) * w + x] !== -1);
        if (near) add.push(y * w + x);
      }
    }
    for (const i of add) cells[i] = c;
  }

  /** 채워진 칸 수 (테스트용) */
  count(): number {
    return this.cells.reduce<number>((n, c) => n + (c === -1 ? 0 : 1), 0);
  }

  /** 같은 색 가로 줄을 사각형 하나로 묶어 그린다. (dx, dy)만큼 옮겨서. */
  flush(ctx: GraphicsContext, dx = 0, dy = 0, alpha = 1): void {
    const { w, h, cells } = this;
    for (let y = 0; y < h; y++) {
      let x = 0;
      while (x < w) {
        const c = cells[y * w + x]!;
        if (c === -1) {
          x++;
          continue;
        }
        let e = x + 1;
        while (e < w && cells[y * w + e] === c) e++;
        ctx.rect(x - this.ox + dx, y - this.oy + dy, e - x, 1).fill({ color: c, alpha });
        x = e;
      }
    }
  }
}
