import { Container, Graphics, Sprite, Texture, TilingSprite } from 'pixi.js';
import { mixColor, STATION as S } from './palette.ts';
import { hash3 } from './star.ts';
import type { Viewport } from './station.ts';

/**
 * 관측창 (brief-3 v3.2 §3-5): 바닥의 타원 유리. 안은 천천히 흐르는 별(정거장 회전, 1.5px/s),
 * 가장자리로 갈수록 어둡고, 왼쪽 위 곡면 반사광. 5px 금속 링 + 안쪽 청색 띠 + 볼트 16개, 뒤쪽 반원에 얇은 난간(기둥 5개).
 * 유리·링은 미리 구운 텍스처 두 장(아래·위), 흐르는 별은 반복 타일 하나를 타원으로 가린다. 프레임마다 다시 그리지 않는다.
 */

/** 흐르는 별 속도 (px/s) */
export const GLASS_DRIFT = 1.5;

/** 픽셀 버퍼 (source-over로 섞어 칠한 뒤 텍스처로 굽는다) */
class PixBuf {
  readonly d: Float32Array;
  constructor(
    readonly w: number,
    readonly h: number,
  ) {
    this.d = new Float32Array(w * h * 4);
  }

  add(x: number, y: number, c: number, a: number): void {
    x = Math.round(x);
    y = Math.round(y);
    if (x < 0 || y < 0 || x >= this.w || y >= this.h || a <= 0) return;
    const i = (y * this.w + x) * 4;
    const k = Math.min(1, a);
    const oa = this.d[i + 3]!;
    const na = k + oa * (1 - k);
    const ch = (v: number, o: number) => (na > 0 ? (v * k + o * oa * (1 - k)) / na : 0);
    this.d[i] = ch((c >> 16) & 255, this.d[i]!);
    this.d[i + 1] = ch((c >> 8) & 255, this.d[i + 1]!);
    this.d[i + 2] = ch(c & 255, this.d[i + 2]!);
    this.d[i + 3] = na;
  }

  texture(): Texture {
    const c = document.createElement('canvas');
    c.width = this.w;
    c.height = this.h;
    const ctx = c.getContext('2d')!;
    const img = ctx.createImageData(this.w, this.h);
    for (let i = 0; i < this.d.length; i += 4) {
      img.data[i] = Math.round(this.d[i]!);
      img.data[i + 1] = Math.round(this.d[i + 1]!);
      img.data[i + 2] = Math.round(this.d[i + 2]!);
      img.data[i + 3] = Math.round(this.d[i + 3]! * 255);
    }
    ctx.putImageData(img, 0, 0);
    const t = Texture.from(c);
    t.source.scaleMode = 'nearest';
    return t;
  }
}

/** 텍스처 칸 (관측창 가운데 기준 여백): 난간까지 담는다 */
function frameOf(vp: Viewport): { ox: number; oy: number; w: number; h: number } {
  const left = vp.rx + 14;
  const top = vp.ry + 30;
  return { ox: left, oy: top, w: left * 2 + 1, h: top + vp.ry + 8 };
}

let starTile: Texture | undefined;

/** 유리 안 별밭 타일 (반복) */
function glassStars(): Texture {
  if (starTile) return starTile;
  const W = 128;
  const H = 64;
  const b = new PixBuf(W, H);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const h = hash3(x, y, 41);
      if (h < 0.006) b.add(x, y, S.glassStar, 1);
      else if (h < 0.016) b.add(x, y, 0x7a82b0, 0.5);
    }
  starTile = b.texture();
  starTile.source.addressMode = 'repeat';
  return starTile;
}

function bolt(b: PixBuf, x: number, y: number): void {
  b.add(x, y, S.bolt, 1);
  b.add(x + 1, y, S.boltMid, 1);
  b.add(x, y + 1, S.boltMid, 1);
  b.add(x + 1, y + 1, S.rimOuter, 1);
}

/** 아래 텍스처: 뒤쪽 난간 + 유리 바탕(세로 그라데이션 + 아래에서 비치는 행성 가장자리) */
function underTexture(vp: Viewport): Texture {
  const f = frameOf(vp);
  const b = new PixBuf(f.w, f.h);
  const cx = f.ox;
  const cy = f.oy;
  const { rx, ry } = vp;
  // 난간 (뒤쪽 반원) + 기둥 5개
  const ry2 = ry + 8;
  const rx2 = rx + 10;
  for (let k = 0; k < 300; k++) {
    const a = Math.PI + (k / 300) * Math.PI;
    b.add(cx + Math.cos(a) * rx2, cy - 20 + Math.sin(a) * ry2, S.rail, 1);
  }
  for (const q of [-1, -0.5, 0, 0.5, 1]) {
    const a = Math.PI * 1.5 + q * Math.PI * 0.5;
    const x = Math.round(cx + Math.cos(a) * rx2);
    const y = Math.round(cy - 20 + Math.sin(a) * ry2);
    const len = 20 + Math.round(Math.sin(a) * 6);
    for (let j = 1; j < len; j++) b.add(x, y + j, S.railPost, 1);
  }
  for (let y = cy - ry; y <= cy + ry; y++)
    for (let x = cx - rx; x <= cx + rx; x++) {
      const e = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2;
      if (e > 1) continue;
      let c = mixColor(S.glassTop, S.glassLow, (y - cy + ry) / (2 * ry));
      const d = Math.hypot(x - cx - 40, (y - cy - 60) * 1.6);
      if (d < 70) c = mixColor(c, d > 66 ? S.glassPlanetRim : S.glassPlanet, 0.85);
      b.add(x, y, c, 1);
    }
  return b.texture();
}

/** 위 텍스처: 가장자리 어둡게 + 곡면 반사광 + 금속 링·청색 띠 + 볼트 16개 */
function overTexture(vp: Viewport): Texture {
  const f = frameOf(vp);
  const b = new PixBuf(f.w, f.h);
  const cx = f.ox;
  const cy = f.oy;
  const { rx, ry } = vp;
  for (let y = cy - ry; y <= cy + ry; y++)
    for (let x = cx - rx; x <= cx + rx; x++) {
      const e = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2;
      if (e <= 1) b.add(x, y, 0x000000, Math.pow(e, 3) * 0.5);
    }
  for (let q = 0; q < 50; q++) {
    const a = Math.PI * (1.1 + (q / 50) * 0.5);
    b.add(cx + Math.cos(a) * (rx - 10), cy + Math.sin(a) * (ry - 6), 0xffffff, 0.22);
  }
  for (let k = 0; k < 520; k++) {
    const an = (k / 520) * Math.PI * 2;
    for (let th = 0; th < 5; th++) {
      const col = th === 0 ? S.rimOuter : th < 3 ? (Math.sin(an) < 0 ? S.rimTop : S.rimLow) : S.rimInner;
      b.add(cx + Math.cos(an) * (rx + th), cy + Math.sin(an) * (ry + th * 0.45), col, 1);
    }
    b.add(cx + Math.cos(an) * (rx - 1), cy + Math.sin(an) * (ry - 0.5), S.rimLight, 0.35);
  }
  for (let q = 0; q < 16; q++) {
    const a = (q / 16) * Math.PI * 2;
    bolt(b, Math.round(cx + Math.cos(a) * (rx + 2.5)), Math.round(cy + Math.sin(a) * (ry + 1.2)));
  }
  return b.texture();
}

const cache = new Map<string, { under: Texture; over: Texture }>();

/** 관측창 하나 (정거장 좌표). root를 정적 레이어에 넣고 tick마다 drift(t)를 부른다 */
export class ViewportView {
  readonly root = new Container();
  private readonly stars: TilingSprite;
  private last = NaN;

  constructor(readonly vp: Viewport) {
    const key = `${vp.rx}x${vp.ry}`;
    let tex = cache.get(key);
    if (!tex) {
      tex = { under: underTexture(vp), over: overTexture(vp) };
      cache.set(key, tex);
    }
    const f = frameOf(vp);
    const under = new Sprite(tex.under);
    const over = new Sprite(tex.over);
    for (const s of [under, over]) s.position.set(vp.cx - f.ox, vp.cy - f.oy);
    this.stars = new TilingSprite({ texture: glassStars(), width: vp.rx * 2 + 1, height: vp.ry * 2 + 1 });
    this.stars.position.set(vp.cx - vp.rx, vp.cy - vp.ry);
    const mask = new Graphics().ellipse(vp.cx + 0.5, vp.cy + 0.5, vp.rx, vp.ry).fill(0xffffff);
    this.stars.mask = mask;
    this.root.addChild(under, this.stars, mask, over);
    this.root.eventMode = 'none';
  }

  /** 별이 천천히 흐른다 (정수 px만 옮긴다, reduced-motion이면 멈춤) */
  drift(tSec: number, reduced: boolean): void {
    const x = reduced ? 0 : -Math.floor(tSec * GLASS_DRIFT);
    if (x === this.last) return;
    this.last = x;
    this.stars.tilePosition.x = x;
  }
}
