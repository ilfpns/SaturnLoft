import { Container, Graphics, Sprite, Texture, TilingSprite } from 'pixi.js';
import { mixColor, STATION as S } from './palette.ts';
import { hash3 } from './star.ts';
import { paintRows, planetColor } from './sprites.ts';

/** 별밭 타일 한 장 (반복해서 깐다) */
const TILE = 256;
const PLANET_R = 30;

function starTile(): Texture {
  const c = document.createElement('canvas');
  c.width = TILE;
  c.height = TILE;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(TILE, TILE);
  const dim = mixColor(S.spaceLow, S.starDim, 0.6);
  for (let y = 0; y < TILE; y++)
    for (let x = 0; x < TILE; x++) {
      const h = hash3(x, y, 5);
      const col = h < 0.0025 ? S.star : h < 0.008 ? dim : -1;
      if (col < 0) continue;
      const i = (y * TILE + x) * 4;
      img.data[i] = (col >> 16) & 255;
      img.data[i + 1] = (col >> 8) & 255;
      img.data[i + 2] = col & 255;
      img.data[i + 3] = 255;
    }
  ctx.putImageData(img, 0, 0);
  const t = Texture.from(c);
  t.source.scaleMode = 'nearest';
  t.source.addressMode = 'repeat';
  return t;
}

/**
 * 정거장 밖 우주: 세로 그라데이션 + 은은한 성운 + 별밭(반복 타일) + 오른쪽 아래 고리 행성.
 * 화면(캔버스) 좌표에 깔고 정거장과 같은 배율로 확대한다. 스크롤해도 움직이지 않는다.
 */
export class SpaceBackdrop {
  readonly root = new Container();
  private readonly sky = new Graphics();
  private readonly stars: TilingSprite;
  private readonly planet = new Graphics();
  private size = '';

  constructor() {
    this.stars = new TilingSprite({ texture: starTile(), width: TILE, height: TILE });
    const pr = PLANET_R;
    const w = Math.ceil(pr * 3.6);
    const h = Math.ceil(pr * 2.4);
    paintRows(this.planet, -Math.floor(w / 2), -Math.floor(h / 2), w, h, (x, y) => planetColor(x, y, 0, 0, pr));
    this.root.addChild(this.sky, this.stars, this.planet);
    this.root.eventMode = 'none';
  }

  /** 캔버스 크기(CSS px)와 배율에 맞춘다. 크기가 같으면 아무것도 하지 않는다 */
  fit(w: number, h: number, scale: number): void {
    const key = `${w}x${h}@${scale}`;
    if (key === this.size) return;
    this.size = key;
    const lw = Math.ceil(w / scale);
    const lh = Math.ceil(h / scale);
    this.root.scale.set(scale);
    const g = this.sky;
    g.clear();
    const bands = 8;
    for (let k = 0; k < bands; k++) g.rect(0, Math.floor((k * lh) / bands), lw, Math.ceil(lh / bands) + 1).fill(mixColor(S.spaceTop, S.spaceLow, k / (bands - 1)));
    // 성운: 화면 비율로 고정된 큰 타원 몇 개
    const blobs: [number, number, number, number][] = [
      [0.18, 0.3, 0.22, 0.12],
      [0.3, 0.75, 0.18, 0.1],
      [0.78, 0.22, 0.2, 0.09],
      [0.62, 0.62, 0.16, 0.08],
    ];
    for (const [fx, fy, rx, ry] of blobs) {
      for (let i = 0; i < 3; i++) g.ellipse(fx * lw, fy * lh, rx * lw * (1 - i * 0.3), ry * lh * (1 - i * 0.3)).fill({ color: S.nebula, alpha: 0.18 });
    }
    this.stars.width = lw;
    this.stars.height = lh;
    this.planet.position.set(lw - PLANET_R * 2.2, lh - PLANET_R * 1.4);
  }
}

let glowTex: Texture | undefined;

/** 부드러운 빛 텍스처 (흰색, 가운데에서 (1-d)² 로 옅어진다). tint·alpha로 색과 세기를 준다 */
function glowTexture(): Texture {
  if (glowTex) return glowTex;
  const N = 64;
  const c = document.createElement('canvas');
  c.width = N;
  c.height = N;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(N, N);
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      const d = Math.hypot(x + 0.5 - N / 2, y + 0.5 - N / 2) / (N / 2);
      const i = (y * N + x) * 4;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = 255;
      img.data[i + 3] = d >= 1 ? 0 : Math.round(255 * (1 - d) * (1 - d));
    }
  ctx.putImageData(img, 0, 0);
  glowTex = Texture.from(c);
  glowTex.source.scaleMode = 'linear';
  return glowTex;
}

/** 빛 웅덩이 하나 (가로 반지름 r, 세로는 r/1.2). k = 가운데 세기 */
export function glowSprite(cx: number, cy: number, r: number, color: number, k: number): Sprite {
  const s = new Sprite(glowTexture());
  s.anchor.set(0.5);
  s.position.set(cx, cy);
  s.width = r * 2;
  s.height = (r * 2) / 1.2;
  s.tint = color;
  s.alpha = k;
  s.eventMode = 'none';
  return s;
}
