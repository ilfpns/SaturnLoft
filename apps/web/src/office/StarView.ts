import { Container, Graphics, Rectangle, Sprite, Texture } from 'pixi.js';
import type { AgentSource } from '@oma/shared';
import { mixColor, STATUS_COLORS } from './palette.ts';
import { constellation, familyFor, LINK_COLOR, starSeed, starShape, STAR_WHITE, type PoseFrame, type Satellite } from './star.ts';

/**
 * 별 요정 그림 (PixiJS). 중심별·오라·그림자는 미리 구운 텍스처 하나씩을 tint·alpha만 바꿔 쓰고,
 * 위성별은 시드마다 한 번 계산해 두고 포즈마다 위치만 옮긴다. 프레임마다 픽셀을 다시 그리지 않는다.
 */

type Px = (x: number, y: number) => [number, number, number, number] | null;

/** 작은 캔버스에 픽셀 함수로 그린 텍스처. ox/oy = 그림 좌표 (0,0)의 캔버스 위치 */
function bake(w: number, h: number, ox: number, oy: number, fn: Px): Texture {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(w, h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const p = fn(x - ox, y - oy);
      if (!p) continue;
      const i = (y * w + x) * 4;
      img.data[i] = p[0];
      img.data[i + 1] = p[1];
      img.data[i + 2] = p[2];
      img.data[i + 3] = Math.round(Math.max(0, Math.min(1, p[3])) * 255);
    }
  ctx.putImageData(img, 0, 0);
  const t = Texture.from(c);
  t.source.scaleMode = 'nearest';
  return t;
}

const rgb = (c: number, a: number): [number, number, number, number] => [(c >> 16) & 255, (c >> 8) & 255, c & 255, a];

const GLYPHS: Record<'?' | '!' | 'z', readonly string[]> = {
  '?': ['0110', '1001', '0010', '0100', '0000', '0100'],
  '!': ['1', '1', '1', '1', '0', '1'],
  z: ['1111', '0010', '0100', '1000', '1111'],
};
const GLYPH_COLOR = { '?': STATUS_COLORS['waiting-user'], '!': STATUS_COLORS.error, z: 0x9aa0b4 } as const;

interface StarTextures {
  backing: Texture;
  aura: Texture;
  glow: Texture;
  cross: Texture;
  crossHi: Texture;
  shadow: Texture;
  sat: Texture;
  ring: Texture;
  glyph: Record<'?' | '!' | 'z', Texture>;
}

let textures: StarTextures | undefined;

/** 공용 텍스처 (처음 쓸 때 한 번 굽는다) */
function tex(): StarTextures {
  if (textures) return textures;
  const axis = (x: number, y: number) => x === 0 || y === 0;
  const ringPts = new Map<string, number>();
  for (let q = 0; q < 80; q++) {
    const an = (q / 80) * Math.PI * 2;
    const rx = Math.cos(an) * 8.5;
    const ry = Math.sin(an) * 2.6;
    const ux = rx * 0.94 - ry * 0.34;
    const uy = rx * 0.34 + ry * 0.94;
    if (Math.sin(an) < 0 && Math.abs(ux) < 3) continue; // 몸 뒤로 지나가는 부분은 숨김
    ringPts.set(`${Math.round(ux)},${Math.round(uy)}`, Math.sin(an) > 0 ? 0xf5c542 : 0xb07d1e);
  }
  textures = {
    backing: bake(25, 25, 12, 12, (x, y) => {
      const d = Math.hypot(x, y * 1.15) / 12;
      return d < 1 ? rgb(0x10121c, 0.22 * (1 - d * d)) : null;
    }),
    aura: bake(23, 23, 11, 11, (x, y) => {
      const d = Math.hypot(x, y * 1.15) / 11;
      return d < 1 ? rgb(0xffffff, 1 - d) : null;
    }),
    glow: bake(17, 17, 8, 8, (x, y) => {
      const d = Math.hypot(x, y);
      if (d < 1.5 || d > 8) return null;
      return rgb(0xffffff, (axis(x, y) ? 1.2 : 0.45) * Math.pow(1 - d / 8.3, 1.6));
    }),
    cross: bake(5, 5, 2, 2, (x, y) => (Math.abs(x) + Math.abs(y) <= 2 && (x || y) ? rgb(0xffffff, 1) : null)),
    crossHi: bake(5, 5, 2, 2, (x, y) => {
      if (!x && !y) return rgb(0xffffff, 1);
      const m = Math.abs(x) + Math.abs(y);
      if (m === 1) return rgb(0xffffff, 0.45);
      if (m === 2) return rgb(0xffffff, 0.1);
      return null;
    }),
    shadow: bake(19, 2, 9, 0, (x, y) => rgb(0x000000, (y ? 0.15 : 0.3) * (1 - Math.abs(x) / 10))),
    sat: bake(3, 3, 1, 1, (x, y) => (!x && !y ? rgb(STAR_WHITE, 1) : Math.abs(x) + Math.abs(y) === 1 ? rgb(0x8a96c8, 0.45) : null)),
    ring: bake(19, 9, 9, 4, (x, y) => {
      const c = ringPts.get(`${x},${y}`);
      return c === undefined ? null : rgb(c, 0.95);
    }),
    glyph: {
      '?': bake(4, 6, 0, 0, (x, y) => (GLYPHS['?'][y]?.[x] === '1' ? rgb(0xffffff, 1) : null)),
      '!': bake(1, 6, 0, 0, (x, y) => (GLYPHS['!'][y]?.[x] === '1' ? rgb(0xffffff, 1) : null)),
      z: bake(4, 5, 0, 0, (x, y) => (GLYPHS.z[y]?.[x] === '1' ? rgb(0xffffff, 1) : null)),
    },
  };
  return textures;
}

function centered(t: Texture, ax: number, ay: number): Sprite {
  const s = new Sprite(t);
  s.anchor.set(ax / t.width, ay / t.height);
  s.roundPixels = true;
  return s;
}

/** 이전 프레임과 같으면 다시 놓지 않도록 프레임 키 */
function frameKey(f: PoseFrame, color: number, working: boolean): string {
  let k = `${color}|${working ? 1 : 0}|${f.bob}|${f.shadow ? 1 : 0}|${f.glyph ?? ''}${f.glyphDy}`;
  for (const s of f.sats) k += `|${s.x},${s.y},${s.blink ? 1 : 0}`;
  return k;
}

/** 별 요정 하나. root의 위치 = 중심별 (정거장 좌표) */
export class StarView {
  readonly root = new Container();
  private readonly body = new Container();
  private readonly shadow: Sprite;
  private readonly aura: Sprite;
  private readonly glow: Sprite;
  private readonly cross: Sprite;
  private readonly links: Sprite[] = [];
  private readonly sats: Sprite[] = [];
  private readonly glyph: Sprite;
  private readonly select = new Graphics();
  /** 시드별 위성별 (한 번만 계산) */
  readonly base: Satellite[];
  /** 위성별을 잇는 선 (family edge, -1 = 중심별) */
  readonly edges: [number, number][];
  readonly seed: number;
  private key = '';

  constructor(
    readonly agentId: string,
    source: AgentSource,
    readonly master: boolean,
    onSelect: (id: string) => void,
  ) {
    const t = tex();
    this.seed = starSeed(agentId);
    const shape = starShape(familyFor(source), this.seed);
    this.base = shape.sats;
    this.edges = shape.edges;
    this.shadow = centered(t.shadow, 9, 0);
    this.shadow.y = 14;
    const backing = centered(t.backing, 12, 12);
    this.aura = centered(t.aura, 11, 11);
    this.glow = centered(t.glow, 8, 8);
    this.cross = centered(t.cross, 2, 2);
    const hi = centered(t.crossHi, 2, 2);
    this.body.addChild(backing, this.aura);
    for (let i = 0; i < this.edges.length; i++) {
      const l = new Sprite(Texture.WHITE);
      l.anchor.set(0, 0.5);
      l.height = 1;
      this.links.push(l);
      this.body.addChild(l);
    }
    for (let i = 0; i < this.base.length; i++) {
      const s = centered(t.sat, 1, 1);
      this.sats.push(s);
      this.body.addChild(s);
    }
    this.body.addChild(this.glow, this.cross, hi);
    if (master) this.body.addChild(centered(t.ring, 9, 4));
    this.glyph = new Sprite(t.glyph['?']);
    this.glyph.visible = false;
    this.body.addChild(this.glyph);
    // 선택 표시: 오라 둘레 모서리 꺾쇠
    for (const [sx, sy] of [
      [-1, -1],
      [1, -1],
      [-1, 1],
      [1, 1],
    ] as const) {
      this.select.rect(sx < 0 ? -14 : 11, sy < 0 ? -14 : 13, 3, 1).fill(0xffffff);
      this.select.rect(sx < 0 ? -14 : 13, sy < 0 ? -14 : 11, 1, 3).fill(0xffffff);
    }
    this.select.visible = false;
    this.root.addChild(this.shadow, this.body, this.select);
    this.root.eventMode = 'static';
    this.root.cursor = 'pointer';
    this.root.hitArea = new Rectangle(-12, -12, 24, 24);
    this.root.on('pointertap', () => onSelect(agentId));
  }

  setSelected(on: boolean): void {
    this.select.visible = on;
  }

  /** 이번 프레임 모습. glow(숨쉬기)는 alpha만, 위성별·선은 자리가 바뀔 때만 옮긴다 */
  update(f: PoseFrame, color: number, working: boolean): void {
    this.glow.tint = color;
    this.glow.alpha = Math.min(1, f.glow);
    this.aura.alpha = 0.1 + 0.06 * Math.max(0, Math.min(1, (f.glow - 0.35) / 0.4));
    const key = frameKey(f, color, working);
    if (key === this.key) return;
    this.key = key;
    this.aura.tint = color;
    this.cross.tint = color;
    this.body.y = f.bob;
    this.shadow.visible = f.shadow;
    const lc = working ? mixColor(LINK_COLOR, color, 0.4) : LINK_COLOR;
    f.sats.forEach((s, i) => {
      const sp = this.sats[i];
      if (!sp) return;
      sp.position.set(s.x, s.y);
      sp.alpha = s.mag;
      sp.tint = s.blink ? color : 0xffffff;
    });
    const gap = 2.2;
    this.edges.forEach(([a, b], i) => {
      const l = this.links[i]!;
      const p = a < 0 ? { x: 0, y: 0 } : f.sats[a];
      const q = b < 0 ? { x: 0, y: 0 } : f.sats[b];
      if (!p || !q) {
        l.visible = false;
        return;
      }
      const dx = q.x - p.x;
      const dy = q.y - p.y;
      const len = Math.hypot(dx, dy);
      l.visible = len > gap * 2 + 0.5;
      if (!l.visible) return;
      l.position.set(p.x + (dx / len) * gap, p.y + (dy / len) * gap);
      l.rotation = Math.atan2(dy, dx);
      l.width = len - gap * 2;
      l.height = 1;
      l.tint = lc;
      l.alpha = 0.75;
    });
    if (f.glyph) {
      this.glyph.texture = tex().glyph[f.glyph];
      this.glyph.tint = GLYPH_COLOR[f.glyph];
      this.glyph.position.set(f.glyph === '?' ? 11 : f.glyph === '!' ? 10 : 9, -20 + f.glyphDy);
      this.glyph.visible = true;
    } else this.glyph.visible = false;
  }

  destroy(): void {
    this.root.destroy({ children: true });
  }
}

/** offline: 창밖 우주의 희미한 별자리 (점선, 밝기 45%, `z`). root 위치 = 별자리 가운데 */
export class OfflineView {
  readonly root = new Container();
  private readonly select = new Graphics();

  constructor(
    readonly agentId: string,
    source: AgentSource,
    onSelect: (id: string) => void,
  ) {
    const f = constellation(familyFor(source), starSeed(agentId));
    const g = new Graphics();
    const dot = (x: number, y: number, c: number, a: number) => g.rect(Math.round(x), Math.round(y), 1, 1).fill({ color: c, alpha: a });
    f.edges.forEach(([a, b], ei) => {
      if (ei % 2) return;
      const p0 = f.pts[a]!;
      const p1 = f.pts[b]!;
      const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
      const n = Math.ceil(len);
      for (let i = 0; i <= n; i++) {
        const d = (i / n) * len;
        if (d < 2.6 || d > len - 2.6 || Math.floor(d / 2) % 2) continue;
        dot(p0[0] + ((p1[0] - p0[0]) * i) / n, p0[1] + ((p1[1] - p0[1]) * i) / n, 0x2a3048, 0.9);
      }
    });
    f.pts.forEach((p, i) => {
      if (i === f.core) return;
      dot(p[0], p[1], STAR_WHITE, Math.min(1, f.mag[i]! * 0.45 + 0.1));
    });
    const core = f.pts[f.core]!;
    for (const [dx, dy] of [
      [-1, 0],
      [1, 0],
      [0, -1],
      [0, 1],
    ] as const)
      dot(core[0] + dx, core[1] + dy, mixColor(STATUS_COLORS.offline, 0x0b0d16, 0.3), 1);
    dot(core[0], core[1], 0x8a8fa4, 1);
    const z = tex().glyph.z;
    const zs = new Sprite(z);
    zs.tint = STATUS_COLORS.offline;
    zs.position.set(core[0] + 6, core[1] - 11);
    this.select.rect(-19, -19, 38, 38).stroke({ color: 0xffffff, width: 1, alpha: 0.5 });
    this.select.visible = false;
    this.root.addChild(g, zs, this.select);
    this.root.eventMode = 'static';
    this.root.cursor = 'pointer';
    this.root.hitArea = new Rectangle(-18, -18, 36, 36);
    this.root.on('pointertap', () => onSelect(agentId));
  }

  setSelected(on: boolean): void {
    this.select.visible = on;
  }

  destroy(): void {
    this.root.destroy({ children: true });
  }
}
