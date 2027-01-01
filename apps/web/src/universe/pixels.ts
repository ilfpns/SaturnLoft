/**
 * Universe pixel helpers (brief-25 §3-4): a 1:2 pixel buffer written straight into ImageData,
 * dithered pixel spheres cached as small canvases (drawn as sprites at fractional positions), and dotted rings.
 */

export type RGB = readonly [number, number, number];

const hexCache = new Map<string, RGB>();
export function rgb(hex: string): RGB {
  let c = hexCache.get(hex);
  if (!c) {
    c = [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)] as const;
    hexCache.set(hex, c);
  }
  return c;
}

export function mixHex(a: string, b: string, f: number): string {
  const A = rgb(a);
  const B = rgb(b);
  return `#${A.map((v, i) => Math.round(v + (B[i]! - v) * f).toString(16).padStart(2, '0')).join('')}`;
}

/** 4×4 ordered dither */
export const BAYER = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
].map((r) => r.map((v) => v / 16));

/** a pixel rectangle, inclusive; empty when x1 < x0 */
export interface PixBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
const EMPTY = (): PixBox => ({ x0: Infinity, y0: Infinity, x1: -1, y1: -1 });
export const boxEmpty = (b: PixBox): boolean => b.x1 < b.x0 || b.y1 < b.y0;
export function boxUnion(a: PixBox, b: PixBox): PixBox {
  return { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) };
}

/**
 * Pixel buffer (1 cell = 2 CSS px): plot with alpha blending, then put once per frame.
 * app-4: only what was drawn is cleared and uploaded (the area touched this frame plus last frame's, to erase it),
 * instead of the whole window-sized buffer every frame.
 */
export class PixBuf {
  w = 0;
  h = 0;
  img: ImageData | null = null;
  data: Uint8ClampedArray = new Uint8ClampedArray(0);
  /** touched since the last clear() */
  box: PixBox = EMPTY();
  /** touched in the frame before (still on the canvas until this frame's put()) */
  private prev: PixBox = EMPTY();
  constructor(private ctx: CanvasRenderingContext2D) {}
  resize(w: number, h: number) {
    if (w === this.w && h === this.h && this.img) return;
    this.w = w;
    this.h = h;
    this.img = this.ctx.createImageData(Math.max(1, w), Math.max(1, h));
    this.data = this.img.data;
    // a resized canvas is blank: nothing of the old frame to erase
    this.box = EMPTY();
    this.prev = EMPTY();
  }
  clear() {
    const b = this.box;
    if (!boxEmpty(b)) {
      const row = this.w * 4;
      for (let y = b.y0; y <= b.y1; y++) this.data.fill(0, y * row + b.x0 * 4, y * row + (b.x1 + 1) * 4);
    }
    this.prev = b;
    this.box = EMPTY();
  }
  /** a = 0..1 (anything else is clamped; NaN draws nothing) */
  plot(x: number, y: number, c: RGB, a: number) {
    if (!(a > 0.002)) return;
    const xi = Math.round(x);
    const yi = Math.round(y);
    if (xi < 0 || yi < 0 || xi >= this.w || yi >= this.h) return;
    const bx = this.box;
    if (xi < bx.x0) bx.x0 = xi;
    if (xi > bx.x1) bx.x1 = xi;
    if (yi < bx.y0) bx.y0 = yi;
    if (yi > bx.y1) bx.y1 = yi;
    const i = (yi * this.w + xi) * 4;
    const d = this.data;
    const s = a > 1 ? 1 : a;
    const da = d[i + 3]! / 255;
    const oa = s + da * (1 - s);
    if (oa <= 0) return;
    d[i] = (c[0] * s + d[i]! * da * (1 - s)) / oa;
    d[i + 1] = (c[1] * s + d[i + 1]! * da * (1 - s)) / oa;
    d[i + 2] = (c[2] * s + d[i + 2]! * da * (1 - s)) / oa;
    d[i + 3] = oa * 255;
  }
  /** blit a cached sphere centred at (cx, cy) */
  blit(sp: SphereSprite, cx: number, cy: number, a = 1) {
    const ox = Math.round(cx) - sp.r;
    const oy = Math.round(cy) - sp.r;
    const n = sp.size;
    const px = sp.pixels;
    // app-4: one colour tuple for the whole sprite (plot reads it right away), not a new array per pixel
    const c: [number, number, number] = [0, 0, 0];
    for (let y = 0; y < n; y++)
      for (let x = 0; x < n; x++) {
        const j = (y * n + x) * 4;
        const al = px[j + 3]!;
        if (!al) continue;
        c[0] = px[j]!;
        c[1] = px[j + 1]!;
        c[2] = px[j + 2]!;
        this.plot(ox + x, oy + y, c, (al / 255) * a);
      }
  }
  put() {
    if (!this.img) return;
    const u = boxUnion(this.prev, this.box);
    if (boxEmpty(u)) return;
    this.ctx.putImageData(this.img, 0, 0, u.x0, u.y0, u.x1 - u.x0 + 1, u.y1 - u.y0 + 1);
  }
}

export interface SphereSprite {
  r: number;
  size: number;
  canvas: HTMLCanvasElement;
  pixels: Uint8ClampedArray;
}

const sphereCache = new Map<string, SphereSprite>();
const SPHERE_CACHE_MAX = 600;
/**
 * app-4: spinning sprites keep only their computed pixels per quantized spin step (LRU) and are put into one scratch
 * canvas per size when drawn, as before: no canvas per step (each canvas costs a backing surface in WebKit).
 */
const spinCache = new Map<string, ImageData>();
const spinScratch = new Map<number, HTMLCanvasElement>();
const SPIN_CACHE_MAX = 96;

/**
 * app-4: a spinning surface is redrawn only when it has turned by about half a pixel at the equator (0.5 / r radians),
 * not on every frame: the same picture, a few redraws per second instead of one per frame.
 */
export function spinStep(ri: number): number {
  return 0.5 / Math.max(1, ri);
}
export function spinQuantum(spin: number, ri: number): number {
  return Math.round(spin / spinStep(ri));
}

/**
 * Lit, dithered pixel sphere: bright toward the light (lx, ly), shade on the far side; optional bands.
 * dark = 0..1 fade toward the background (depth). Cached by quantised light angle and darkness.
 */
export function sphere(pal: readonly string[], r: number, lx: number, ly: number, band = 0, dark = 0, spin?: number): SphereSprite {
  const ri = Math.max(1, Math.round(r));
  const la = Math.round((Math.atan2(ly, lx) / (2 * Math.PI)) * 16) & 15;
  const dq = Math.round(Math.max(0, Math.min(1, dark)) * 8);
  const base = `${pal.join('')}|${ri}|${la}|${dq}|${band}`;
  const size = ri * 2 + 1;
  if (spin === undefined) {
    const hit = sphereCache.get(base);
    if (hit) return hit;
  } else {
    // a spinning surface (brief-30 §25-1) is drawn at its quantized spin (app-4)
    const q = spinQuantum(spin, ri);
    spin = q * spinStep(ri);
    const skey = `${base}|s${q}`;
    const scratch = spinScratch.get(size) ?? Object.assign(document.createElement('canvas'), { width: size, height: size });
    spinScratch.set(size, scratch);
    const sctx = scratch.getContext('2d')!;
    const cached = spinCache.get(skey);
    if (cached) {
      spinCache.delete(skey);
      spinCache.set(skey, cached);
      sctx.putImageData(cached, 0, 0);
      return { r: ri, size, canvas: scratch, pixels: cached.data };
    }
    const img = paintSphere(sctx, pal, ri, size, la, dq, band, spin);
    if (spinCache.size >= SPIN_CACHE_MAX) spinCache.delete(spinCache.keys().next().value!);
    spinCache.set(skey, img);
    sctx.putImageData(img, 0, 0);
    return { r: ri, size, canvas: scratch, pixels: img.data };
  }
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = paintSphere(ctx, pal, ri, size, la, dq, band, undefined);
  ctx.putImageData(img, 0, 0);
  const sp = { r: ri, size, canvas, pixels: img.data };
  if (sphereCache.size >= SPHERE_CACHE_MAX) sphereCache.delete(sphereCache.keys().next().value!);
  sphereCache.set(base, sp);
  return sp;
}

function paintSphere(ctx: CanvasRenderingContext2D, pal: readonly string[], ri: number, size: number, la: number, dq: number, band: number, spin: number | undefined): ImageData {
  const img = ctx.createImageData(size, size);
  const ang = (la / 16) * 2 * Math.PI;
  const dx = Math.cos(ang);
  const dy = Math.sin(ang);
  const bg = '#03040a';
  const tones = pal.map((c) => rgb(dq ? mixHex(c, bg, (dq / 8) * 0.28) : c));
  for (let y = -ri; y <= ri; y++)
    for (let x = -ri; x <= ri; x++) {
      const d = (x * x + y * y) / (ri * ri);
      if (d > 1) continue;
      const z = Math.sqrt(1 - d);
      let v = ((x / ri) * dx + (y / ri) * dy) * 0.75 + z * 0.45;
      v = Math.max(0, Math.min(0.999, v * 0.95 + 0.05));
      if (band) v += Math.sin((y / ri) * band + x * 0.05) * 0.06;
      if (spin !== undefined) {
        // brief-30 §25-1: longitude-based blotches flow with the spin; the light (shading above) stays put
        const phi = y / ri;
        const cp = Math.sqrt(Math.max(1e-6, 1 - phi * phi));
        const lam = Math.asin(Math.max(-1, Math.min(1, x / (ri * cp)))) + spin;
        v += 0.055 * Math.sin(3 * lam + 2.2 * phi) + 0.035 * Math.sin(7 * lam - 5.5 * phi) + 0.025 * Math.sin(13 * lam + 9 * phi);
      }
      const th = BAYER[(y + 64) % 4]![(x + 64) % 4]!;
      const idx = Math.min(3, Math.max(0, Math.floor(v * 4 + (th - 0.5) * 0.9)));
      const c = tones[idx]!;
      const j = ((y + ri) * size + (x + ri)) * 4;
      img.data[j] = c[0];
      img.data[j + 1] = c[1];
      img.data[j + 2] = c[2];
      img.data[j + 3] = 255;
    }
  return img;
}

/** Ring of single pixels on a 2D context (sprite canvas) from fraction `from` to `to` (0 = top, clockwise). dash = on/off period */
export function ringPx(g: CanvasRenderingContext2D, cx: number, cy: number, r: number, color: string, from = 0, to = 1, dash = 0, squash = 1) {
  const n = Math.max(8, Math.ceil(2 * Math.PI * r));
  g.fillStyle = color;
  for (let i = 0; i < n; i++) {
    const f = i / n;
    if (f < from || f > to) continue;
    if (dash && i % dash >= dash / 2) continue;
    const a = f * 2 * Math.PI - Math.PI / 2;
    g.fillRect(Math.round(cx + Math.cos(a) * r), Math.round(cy + Math.sin(a) * r * squash), 1, 1);
  }
}

/** Same ring into the pixel buffer */
export function ringBuf(p: PixBuf, cx: number, cy: number, r: number, c: RGB, a: number, from = 0, to = 1, dash = 0) {
  const n = Math.max(8, Math.ceil(2 * Math.PI * r));
  for (let i = 0; i < n; i++) {
    const f = i / n;
    if (f < from || f > to) continue;
    if (dash && i % dash >= dash / 2) continue;
    const ang = f * 2 * Math.PI - Math.PI / 2;
    p.plot(cx + Math.cos(ang) * r, cy + Math.sin(ang) * r, c, a);
  }
}

/** Seeded PRNG (Park–Miller) */
export function prng(seed: number): () => number {
  let s = seed % 2147483647 || 1;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}
