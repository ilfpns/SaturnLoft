/**
 * Small QR code encoder (own code, written from ISO/IEC 18004): byte mode, error correction level M or H, versions 1–10.
 * Enough for the pairing URL (≤ 58 bytes → version 4 at M, version 6 at H). No network, no dependency.
 */

/** error correction level: M (~15 % recoverable) or H (~30 %, room for the centre logo) */
export type QrEcl = 'M' | 'H';

/** error correction codewords per block, index = version (0 unused) */
const ECC_PER_BLOCK: Record<QrEcl, readonly number[]> = {
  M: [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26],
  H: [0, 17, 28, 22, 16, 22, 28, 26, 26, 24, 28],
};
/** number of blocks */
const NUM_BLOCKS: Record<QrEcl, readonly number[]> = {
  M: [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5],
  H: [0, 1, 1, 2, 4, 4, 4, 5, 6, 8, 8],
};
export const MAX_VERSION = 10;
/** format-info level indicator (M = 0b00, H = 0b10) */
const ECL_BITS: Record<QrEcl, number> = { M: 0b00, H: 0b10 };

/** modules a version has for data + ecc (everything that isn't a function pattern) */
function rawDataModules(ver: number): number {
  let n = (16 * ver + 128) * ver + 64;
  if (ver >= 2) {
    const align = Math.floor(ver / 7) + 2;
    n -= (25 * align - 10) * align - 55;
    if (ver >= 7) n -= 36;
  }
  return n;
}

/** data codewords (bytes) a version holds */
export function dataCapacity(ver: number, ecl: QrEcl = 'M'): number {
  return Math.floor(rawDataModules(ver) / 8) - ECC_PER_BLOCK[ecl][ver]! * NUM_BLOCKS[ecl][ver]!;
}

/** bytes of payload that fit (mode 4 bits + count 8/16 bits) */
export function byteCapacity(ver: number, ecl: QrEcl = 'M'): number {
  return Math.floor((dataCapacity(ver, ecl) * 8 - 4 - (ver < 10 ? 8 : 16)) / 8);
}

// ─── Reed–Solomon over GF(256), polynomial 0x11D ─────────────

function gfMul(x: number, y: number): number {
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z & 0xff;
}

/** generator polynomial coefficients (highest power dropped), degree = n */
function rsDivisor(degree: number): number[] {
  const result = new Array<number>(degree).fill(0);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      result[j] = gfMul(result[j]!, root);
      if (j + 1 < degree) result[j] = result[j]! ^ result[j + 1]!;
    }
    root = gfMul(root, 0x02);
  }
  return result;
}

function rsRemainder(data: readonly number[], divisor: readonly number[]): number[] {
  const result = new Array<number>(divisor.length).fill(0);
  for (const b of data) {
    const factor = b ^ result.shift()!;
    result.push(0);
    divisor.forEach((coef, i) => (result[i] = result[i]! ^ gfMul(coef, factor)));
  }
  return result;
}

// ─── codewords ───────────────────────────────────────────────

/** data bytes → final codeword sequence (data + ecc, interleaved) */
function codewords(bytes: Uint8Array, ver: number, ecl: QrEcl): number[] {
  const cap = dataCapacity(ver, ecl);
  const bits: number[] = [];
  const put = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };
  put(0b0100, 4);
  put(bytes.length, ver < 10 ? 8 : 16);
  for (const b of bytes) put(b, 8);
  put(0, Math.min(4, cap * 8 - bits.length));
  put(0, (8 - (bits.length % 8)) % 8);
  for (let pad = 0xec; bits.length < cap * 8; pad ^= 0xec ^ 0x11) put(pad, 8);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) data.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));

  const numBlocks = NUM_BLOCKS[ecl][ver]!;
  const ecc = ECC_PER_BLOCK[ecl][ver]!;
  const total = Math.floor(rawDataModules(ver) / 8);
  const shortBlocks = numBlocks - (total % numBlocks);
  const shortLen = Math.floor(total / numBlocks) - ecc;
  const divisor = rsDivisor(ecc);
  const blocks: { data: number[]; ecc: number[] }[] = [];
  for (let i = 0, k = 0; i < numBlocks; i++) {
    const len = shortLen + (i < shortBlocks ? 0 : 1);
    const d = data.slice(k, k + len);
    k += len;
    blocks.push({ data: d, ecc: rsRemainder(d, divisor) });
  }
  const out: number[] = [];
  for (let i = 0; i <= shortLen; i++) for (const b of blocks) if (i < b.data.length) out.push(b.data[i]!);
  for (let i = 0; i < ecc; i++) for (const b of blocks) out.push(b.ecc[i]!);
  return out;
}

// ─── matrix ──────────────────────────────────────────────────

function alignmentPositions(ver: number): number[] {
  if (ver === 1) return [];
  const n = Math.floor(ver / 7) + 2;
  const size = ver * 4 + 17;
  const step = Math.ceil((ver * 4 + 4) / (n * 2 - 2)) * 2;
  const out = [6];
  for (let pos = size - 7; out.length < n; pos -= step) out.splice(1, 0, pos);
  return out;
}

class Matrix {
  readonly size: number;
  readonly dark: boolean[][];
  readonly fn: boolean[][];
  constructor(
    readonly ver: number,
    readonly ecl: QrEcl = 'M',
  ) {
    this.size = ver * 4 + 17;
    this.dark = Array.from({ length: this.size }, () => new Array<boolean>(this.size).fill(false));
    this.fn = Array.from({ length: this.size }, () => new Array<boolean>(this.size).fill(false));
  }
  setFn(x: number, y: number, dark: boolean) {
    this.dark[y]![x] = dark;
    this.fn[y]![x] = true;
  }
}

function drawFunctionPatterns(m: Matrix): void {
  const { size } = m;
  for (let i = 0; i < size; i++) {
    m.setFn(6, i, i % 2 === 0);
    m.setFn(i, 6, i % 2 === 0);
  }
  const finder = (cx: number, cy: number) => {
    for (let dy = -4; dy <= 4; dy++)
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        if (x < 0 || y < 0 || x >= size || y >= size) continue;
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        m.setFn(x, y, d !== 2 && d !== 4);
      }
  };
  finder(3, 3);
  finder(size - 4, 3);
  finder(3, size - 4);
  const align = alignmentPositions(m.ver);
  const last = align.length - 1;
  align.forEach((ax, i) =>
    align.forEach((ay, j) => {
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) m.setFn(ax + dx, ay + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }),
  );
  drawFormat(m, 0); // reserve; real bits after masking
  if (m.ver >= 7) {
    let rem = m.ver;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const bits = (m.ver << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const bit = ((bits >>> i) & 1) === 1;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      m.setFn(a, b, bit);
      m.setFn(b, a, bit);
    }
  }
}

function drawFormat(m: Matrix, mask: number): void {
  const data = (ECL_BITS[m.ecl] << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  const bits = ((data << 10) | rem) ^ 0x5412;
  const bit = (i: number) => ((bits >>> i) & 1) === 1;
  const { size } = m;
  for (let i = 0; i <= 5; i++) m.setFn(8, i, bit(i));
  m.setFn(8, 7, bit(6));
  m.setFn(8, 8, bit(7));
  m.setFn(7, 8, bit(8));
  for (let i = 9; i < 15; i++) m.setFn(14 - i, 8, bit(i));
  for (let i = 0; i < 8; i++) m.setFn(size - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i++) m.setFn(8, size - 15 + i, bit(i));
  m.setFn(8, size - 8, true);
}

function drawCodewords(m: Matrix, data: readonly number[]): void {
  const { size } = m;
  let i = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++)
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - vert : vert;
        if (m.fn[y]![x] || i >= data.length * 8) continue;
        m.dark[y]![x] = ((data[i >>> 3]! >>> (7 - (i & 7))) & 1) === 1;
        i++;
      }
  }
}

const MASKS: ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0,
  (_x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

function applyMask(m: Matrix, mask: number): void {
  const f = MASKS[mask]!;
  for (let y = 0; y < m.size; y++) for (let x = 0; x < m.size; x++) if (!m.fn[y]![x] && f(x, y)) m.dark[y]![x] = !m.dark[y]![x];
}

/** penalty score (ISO rules N1–N4); lower is easier to scan */
function penalty(dark: readonly (readonly boolean[])[]): number {
  const size = dark.length;
  let score = 0;
  const line = (get: (i: number) => boolean) => {
    let run = 1;
    for (let i = 1; i <= size; i++) {
      if (i < size && get(i) === get(i - 1)) run++;
      else {
        if (run >= 5) score += 3 + (run - 5);
        run = 1;
      }
    }
    // 1:1:3:1:1 finder-like with 4 light modules on one side
    const pat = [true, false, true, true, true, false, true];
    for (let i = 0; i + 7 <= size; i++) {
      if (!pat.every((p, k) => get(i + k) === p)) continue;
      const lightBefore = [1, 2, 3, 4].every((k) => i - k < 0 || !get(i - k));
      const lightAfter = [0, 1, 2, 3].every((k) => i + 7 + k >= size || !get(i + 7 + k));
      if (lightBefore || lightAfter) score += 40;
    }
  };
  for (let y = 0; y < size; y++) line((x) => dark[y]![x]!);
  for (let x = 0; x < size; x++) line((y) => dark[y]![x]!);
  for (let y = 0; y + 1 < size; y++)
    for (let x = 0; x + 1 < size; x++) {
      const c = dark[y]![x];
      if (c === dark[y]![x + 1] && c === dark[y + 1]![x] && c === dark[y + 1]![x + 1]) score += 3;
    }
  const darkCount = dark.reduce((n, row) => n + row.filter(Boolean).length, 0);
  score += Math.floor(Math.abs((darkCount * 100) / (size * size) - 50) / 5) * 10;
  return score;
}

/**
 * Text → QR modules (`true` = dark), smallest version that fits at level `ecl` (default M).
 * Throws if the text is longer than version 10 holds. `mask` forces a mask pattern (tests); otherwise the lowest-penalty one.
 */
export function encodeQr(text: string, ecl: QrEcl = 'M', mask?: number): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  let ver = 1;
  while (ver <= MAX_VERSION && byteCapacity(ver, ecl) < bytes.length) ver++;
  if (ver > MAX_VERSION) throw new Error(`QR: ${bytes.length} bytes is too long`);
  const words = codewords(bytes, ver, ecl);
  const build = (k: number) => {
    const m = new Matrix(ver, ecl);
    drawFunctionPatterns(m);
    drawCodewords(m, words);
    applyMask(m, k);
    drawFormat(m, k);
    return m.dark;
  };
  if (mask !== undefined) return build(mask);
  let best: boolean[][] | undefined;
  let bestScore = Infinity;
  for (let k = 0; k < 8; k++) {
    const d = build(k);
    const s = penalty(d);
    if (s < bestScore) {
      best = d;
      bestScore = s;
    }
  }
  return best!;
}

/** modules → one SVG path (each dark run in a row = one rect), with a `quiet`-module margin (standard: 4) */
export function qrPath(modules: readonly (readonly boolean[])[], quiet = 4): { path: string; size: number } {
  const q = quiet;
  let path = '';
  modules.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      if (!row[x]) continue;
      let end = x;
      while (end + 1 < row.length && row[end + 1]) end++;
      path += `M${x + q} ${y + q}h${end - x + 1}v1h${-(end - x + 1)}z`;
      x = end;
    }
  });
  return { path, size: modules.length + q * 2 };
}

/** error correction level a matrix was encoded with, read back from its format bits (top-left copy) */
export function qrEcl(modules: readonly (readonly boolean[])[]): QrEcl | 'L' | 'Q' {
  // level indicator = format bits 14, 13 (at (0,8) and (1,8)), XOR mask 0x5412 flips bit 14
  const bits = ((modules[8]![0] ? 1 : 0) ^ 1) * 2 + (modules[8]![1] ? 1 : 0);
  return (['M', 'L', 'H', 'Q'] as const)[bits]!;
}

export interface QrArtOptions {
  /** data module shape: dot (r 0.46 module) or plain square */
  modules?: 'dot' | 'square';
  /** finder 3×3 core: circle (r 1.6 module) or square. The 7×7 outer ring always stays a sharp square (brief-23 §3-1) */
  finderCore?: 'circle' | 'square';
  /** clear a centre pad for a logo — only honoured at level H, and only where no function pattern lies */
  logo?: boolean;
}

export interface QrArt {
  /** matrix side in modules (no quiet zone; the caller adds it) */
  size: number;
  /** data, timing, alignment and format modules (everything but the finders and the logo pad) */
  dots: string;
  /** the three 7×7 finder rings, fill-rule evenodd */
  finderRings: string;
  /** the three 3×3 finder cores */
  finderCores: string;
  /** cleared centre pad in modules (light, nothing drawn under it), or null */
  logo: { x: number; y: number; side: number } | null;
}

/** largest centre-logo area the brief allows (share of the matrix) */
const LOGO_MAX_AREA = 0.07;
/** target logo side as a share of the matrix side (9 of 41 at version 6 ≈ 4.8 % area) */
const LOGO_SIDE = 0.22;

const circle = (cx: number, cy: number, r: number) => `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`;

/** odd-sized pad around the centre that covers no function module (finder, timing, alignment, format, version), or null */
function logoPad(size: number): QrArt['logo'] {
  const m = new Matrix((size - 17) / 4);
  drawFunctionPatterns(m);
  let side = Math.floor(size * LOGO_SIDE);
  if (side % 2 === 0) side--;
  for (; side >= 5; side -= 2) {
    if ((side * side) / (size * size) > LOGO_MAX_AREA) continue;
    const at = (size - side) / 2;
    let clear = true;
    for (let y = at; y < at + side && clear; y++) for (let x = at; x < at + side; x++) if (m.fn[y]![x]) clear = false;
    if (clear) return { x: at, y: at, side };
  }
  return null;
}

/**
 * Modules → shaped SVG paths (brief-23 option C): dot modules, sharp square finder rings with round cores, and an
 * optional cleared centre pad for a logo. Coordinates are in modules, origin at the matrix corner (no quiet zone).
 */
export function qrArt(modules: readonly (readonly boolean[])[], opts: QrArtOptions = {}): QrArt {
  const size = modules.length;
  const dot = (opts.modules ?? 'dot') === 'dot';
  const logo = opts.logo && qrEcl(modules) === 'H' ? logoPad(size) : null;
  const corners = [
    [0, 0],
    [size - 7, 0],
    [0, size - 7],
  ] as const;
  const inFinder = (x: number, y: number) => corners.some(([fx, fy]) => x >= fx && x < fx + 7 && y >= fy && y < fy + 7);
  const inLogo = (x: number, y: number) => !!logo && x >= logo.x && x < logo.x + logo.side && y >= logo.y && y < logo.y + logo.side;
  let dots = '';
  modules.forEach((row, y) => {
    for (let x = 0; x < size; x++) {
      if (!row[x] || inFinder(x, y) || inLogo(x, y)) continue;
      if (dot) {
        dots += circle(x + 0.5, y + 0.5, 0.46);
        continue;
      }
      let end = x;
      while (end + 1 < size && row[end + 1] && !inFinder(end + 1, y) && !inLogo(end + 1, y)) end++;
      dots += `M${x} ${y}h${end - x + 1}v1h${-(end - x + 1)}z`;
      x = end;
    }
  });
  const round = (opts.finderCore ?? 'circle') === 'circle';
  let finderRings = '';
  let finderCores = '';
  for (const [fx, fy] of corners) {
    finderRings += `M${fx} ${fy}h7v7h-7zM${fx + 1} ${fy + 1}v5h5v-5z`;
    finderCores += round ? circle(fx + 3.5, fy + 3.5, 1.6) : `M${fx + 2} ${fy + 2}h3v3h-3z`;
  }
  return { size, dots, finderRings, finderCores, logo };
}
