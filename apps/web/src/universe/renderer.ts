import { alpha01, ease, GATE_END, groupOf, FOCUS_SEGMENTS, GALAXY, PLANET_PALETTES, stepDepth, tagFade, TONE_HEX, type FocusModel, type GalaxyStar, type Planet, type SystemModel } from './model.ts';
import { BAYER, PixBuf, prng, rgb, ringBuf, ringPx, sphere, type RGB } from './pixels.ts';
import type { Tone } from '../components/ui.tsx';
import { statusSvg } from './icons.tsx';
import { chipWord, type ChipKey } from './chips.ts';
import { t as tr } from '../i18n/index.ts';
import { HOP, hopAt, hopColor, hopDuration, hopTurn, type HopPath } from './hop.ts';
import { avoidPass, PROTECTED_PRI, pushApart, TAG_PRI, tonePri, type TagBox } from './tagAvoid.ts';

/**
 * Universe renderer (brief-25 §3-4, from the cosmos3 mock): three stacked canvases —
 * back (hi-res: stars, orbit dust, planets behind the sun) · pixel buffer ×2 pixelated (galaxy dust, office stars, sun, gate) ·
 * front (hi-res: planets in front, the close-up planet). Planets are drawn into small sprites on an integer grid and placed
 * with drawImage at fractional positions (crisp but smooth). One clock, one continuous depth d (0 galaxy … 1 system … 2 close-up),
 * tags are DOM nodes created once, measured, relaxed and eased into place.
 */

export type Hit = { kind: 'office'; id: string } | { kind: 'planet'; id: string } | { kind: 'sun'; id: string } | { kind: 'gate' };

export interface RendererCallbacks {
  /** close-up planet position (CSS px in the root) once it has settled, null while moving / not in close-up */
  onAnchor?: (a: { x: number; y: number; r: number } | null) => void;
  /** a planet landed on its new orbit (screen-reader line, announced once — brief-30 §39-4) */
  onArrive?: (label: string) => void;
}

/** 1 pixel-buffer cell = 2 CSS px */
const K = 2;
/** revolutions per second of a working planet on the inner orbit */
const BASE_REV = 0.022;
const SPR = 72;
const SPR_BIG = 200;
const BG = '#03040a';
const TAG_LERP = 0.08;
const RELAX_ITERS = 90;
const SUN_PAL = ['#6a76b8', '#a9b6ee', '#dfe6ff', '#ffffff'] as const;
const CORE_PAL = ['#8a7a60', '#d8c6a0', '#fff1d6', '#ffffff'] as const;
const MOON_DONE = ['#2a4a30', '#3f7a48', '#7fd08a', '#d8f5dc'] as const;
const MOON_OPEN = ['#2b2f3d', '#4a5068', '#8a91a8', '#cfd4e2'] as const;
const OFFICE_PAL: Record<Tone, readonly string[]> = {
  wait: ['#6e5122', '#b88c3c', '#f2d79a', '#ffffff'],
  err: ['#5e2a20', '#a2503c', '#f0b39e', '#ffffff'],
  work: ['#1f5a4b', '#3f9a7e', '#9fe0c6', '#ffffff'],
  think: ['#1f2f5a', '#3f5a9a', '#9fb6e0', '#ffffff'],
  rest: ['#2f3546', '#5a6278', '#b8c0d4', '#ffffff'],
  done: ['#2f3546', '#5a6278', '#b8c0d4', '#ffffff'],
};
const AMBER: RGB = rgb('#f2c14e');
/** qa-28 M1: how far outside the outer orbit a just-added planet starts its fly-in (logical px) */
const ARRIVE_FROM = 90;
/** dev-85: a new renderer snaps to the level it's asked for during its first moments (page opened at a URL) */
const SETTLE_MS = 1500;
const SETTLE_AFTER_SYS_MS = 400;
const clock = (): number => (typeof performance !== 'undefined' ? performance.now() : 0);
/** app-4: how long after a pointer / wheel / key input the picture keeps drawing every frame */
const BOOST_MS = 1200;
/** app-4: steady-state frame rates (the picture moves slowly: full rate only while something moves or the user acts) */
export const FPS_STEADY = 30;
export const FPS_UNFOCUSED = 12;
export const FPS_REDUCED = 4;

/**
 * app-4: minimum ms between drawn frames. 0 = every animation frame (a zoom, pan, orbit hop or user input in progress).
 * Otherwise 30 fps in a focused window, 12 fps when the window is not focused (another app in front) and 4 fps under
 * reduced motion (nothing animates then; data changes still show within a quarter second).
 */
export function frameInterval(s: { moving: boolean; focused: boolean; reduced: boolean }): number {
  if (s.moving) return 0;
  if (s.reduced) return 1000 / FPS_REDUCED;
  return 1000 / (s.focused ? FPS_STEADY : FPS_UNFOCUSED);
}

const pageFocused = (): boolean => (typeof document !== 'undefined' && typeof document.hasFocus === 'function' ? document.hasFocus() : true);
const RED: RGB = rgb('#e0533f');
const WHITE: RGB = [255, 255, 255];
/** merge marker colours (brief-30 §37 v2) */
const GATE_CORE: RGB = rgb('#14100a');
const GATE_HI: RGB = rgb('#f2c14e');
const GATE_MID: RGB = rgb('#c99a3a');
const GATE_LO: RGB = rgb('#8a6a24');
const GATE_LIGHT: RGB = [255, 236, 170];
/** the 16 pixels of a radius-3 ring */
const GATE_RING: readonly (readonly [number, number])[] = [
  [3, 0], [-3, 0], [0, 3], [0, -3],
  [3, 1], [3, -1], [-3, 1], [-3, -1], [1, 3], [-1, 3], [1, -3], [-1, -3],
  [2, 2], [2, -2], [-2, 2], [-2, -2],
];

interface PState {
  ang: number;
  /** orbit index it sits on or is flying to */
  orb: number;
  /** current orbit radius (logical px, unscaled) */
  R: number;
  r: number;
  /** what is drawn and tagged: the old planet until a hop lands (brief-30 §39-4) */
  shown: Planet;
  /** latest model planet (shown on arrival) */
  next: Planet;
  hop: Hop | null;
}

/** one orbit hop (brief-30 §39). Path fields are filled when it begins (after the stagger) */
interface Hop extends HopPath {
  to: number;
  /** orbit it left from (cancel before take-off = stay) */
  from: number;
  col: RGB;
  /** reduced motion: 150 ms fade out, 150 ms fade in */
  rm: boolean;
  began: boolean;
  done: boolean;
}

interface Tag {
  el: HTMLDivElement;
  /** leader: elbow polyline + 4 px status pin (brief-30 §40-1) */
  line: SVGGElement | null;
  key: string;
  w: number;
  h: number;
  /** §40-5 crowding: 0 full · 1 name only · 2 hidden, and when it last changed (ms) */
  level: 0 | 1 | 2;
  levelT: number;
  /** since when it has kept overlapping / kept having room for its bigger box (0 = not now) — hysteresis */
  hitT: number;
  clearT: number;
  /** last measured full-size box (kept while the tag is small / hidden) */
  fw: number;
  fh: number;
  x: number;
  y: number;
  placed: boolean;
  shown: boolean;
  dirty: boolean;
  /** qa-25 N1: faded this frame because it crosses a higher-priority tag; when it last overlapped (ms) */
  faded?: boolean;
  fadeT?: number;
  /** the position last written to the DOM transform */
  wx?: number;
  wy?: number;
}

interface Placed {
  x: number;
  y: number;
  r: number;
  z: number;
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/** a box in the tag layout (root CSS px). ax/ay/ar = the body it points at */
interface TagRect {
  x: number;
  y: number;
  w: number;
  h: number;
  fixed?: boolean;
  key?: string;
  ax?: number;
  ay?: number;
  ar?: number;
  flipped?: boolean;
  /** §40-5 crowding priority (higher keeps its full tag) */
  pri?: number;
}
const svgNS = 'http://www.w3.org/2000/svg';

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export class UniverseRenderer {
  private back: HTMLCanvasElement;
  private px: HTMLCanvasElement;
  private front: HTMLCanvasElement;
  private bctx: CanvasRenderingContext2D;
  private fctx: CanvasRenderingContext2D;
  private buf: PixBuf;
  private svg: SVGSVGElement;
  private groups: { g: HTMLDivElement; s: HTMLDivElement; f: HTMLDivElement };
  private spr: CanvasRenderingContext2D;
  private sprBig: CanvasRenderingContext2D;
  private W = 0;
  private H = 0;
  private dpr = 1;
  private stage = { x: 0, y: 0, w: 0, h: 0 };
  /** the root's part inside the window (root CSS px) and the zoom switch box — §40-5 */
  private visible = { l: 0, t: 0, r: 1e5, b: 1e5 };
  private dialBox: { x: number; y: number; w: number; h: number } | null = null;
  /** other fixed chrome over the stage ("Add agent", the docked hand-off card), same coordinates (qa-24 N6) */
  private chromeBoxes: { x: number; y: number; w: number; h: number }[] = [];
  private boundsAt = 0;
  private panelW = 0;
  /** eased side-panel width the system level makes room for (Master panel at the Project level, qa-19 B9) */
  private inset = 0;
  private galaxy: GalaxyStar[] = [];
  private sys: SystemModel | null = null;
  /** next office's system while the camera backs out of the current one (undefined = none waiting) */
  private pendingSys: SystemModel | null | undefined = undefined;
  private focus: FocusModel | null = null;
  private focusId: string | null = null;
  private target = 0;
  private d = 0;
  /**
   * dev-85: a renderer that hasn't shown a system yet starts where it's asked to be (no galaxy → system flight on a page
   * opened at an office URL: the hash lands a moment after the first target, and the first system after that)
   */
  private fresh = true;
  private settleUntil = clock() + SETTLE_MS;
  private T = 0;
  private last = 0;
  /** app-4: user input keeps full frame rate until then (clock ms) */
  private busyUntil = 0;
  /** app-4: between steady-state frames the loop sleeps on a timer instead of waking every animation frame */
  private sleepTimer: ReturnType<typeof setTimeout> | 0 = 0;
  private raf = 0;
  private active = true;
  private inView = true;
  private reduced = false;
  private narrow = false;
  private u = 1;
  private uT = 1;
  private pan = { x: 0, y: 0 };
  private panT = { x: 0, y: 0 };
  private hoverKey: string | null = null;
  /** status highlight: other planets 22 %, other tags 20 % */
  private filter: 'work' | 'wait' | 'err' | 'rest' | null = null;
  private kbdKey: string | null = null;
  /** brief-30 §23: pointer in pixel-buffer coords — speed (decays ×0.6 per 50 ms) and turning direction around the galaxy core */
  private gm = { x: 0, y: 0, v: 0, sx: 1, on: false };
  private gCore = { x: 0, y: 0 };
  /** per-dust displacement (x, y) pushed by the pointer; springs back ×0.93 per frame */
  private dustOff = new Float32Array(0);
  private states = new Map<string, PState>();
  /** hop clock (s): runs under reduced motion too (the fade needs it) */
  private hopT = 0;
  /** hops waiting for a flight slot (seat order) and the last take-off time (stagger) */
  private hopQ: string[] = [];
  private hopLast = -1;
  private tags = new Map<string, Tag>();
  private stars: [number, number, number, number][] = [];
  private dust: [number, number, number][] = [];
  /** this frame's screen positions (CSS px) for hit tests */
  private hits: { planets: Map<string, Placed>; offices: Map<string, Placed>; sun: Placed | null; gate: Placed | null; tagRects: Map<string, { x: number; y: number; w: number; h: number }> } = {
    planets: new Map(),
    offices: new Map(),
    sun: null,
    gate: null,
    tagRects: new Map(),
  };
  private anchor: { x: number; y: number; r: number } | null = null;
  private ro: ResizeObserver | null = null;
  private io: IntersectionObserver | null = null;
  private fitEl: HTMLElement | null = null;
  private fileTags: HTMLDivElement[] = [];
  private moonTags: HTMLDivElement[] = [];
  private fpsFrames = 0;
  private fpsT0 = 0;
  /** measured frames per second (dev checks) */
  fps = 0;

  constructor(
    private root: HTMLElement,
    private cb: RendererCallbacks = {},
  ) {
    const mk = (cls: string) => {
      const c = document.createElement('canvas');
      c.className = cls;
      c.setAttribute('aria-hidden', 'true');
      root.appendChild(c);
      return c;
    };
    this.back = mk('u-cv u-back');
    this.px = mk('u-cv u-px');
    this.front = mk('u-cv u-front');
    this.bctx = this.back.getContext('2d')!;
    this.fctx = this.front.getContext('2d')!;
    this.buf = new PixBuf(this.px.getContext('2d')!);
    const tagLayer = document.createElement('div');
    tagLayer.className = 'u-tags';
    tagLayer.setAttribute('aria-hidden', 'true');
    this.svg = document.createElementNS(svgNS, 'svg');
    this.svg.setAttribute('class', 'u-lines');
    tagLayer.appendChild(this.svg);
    const grp = (cls: string) => {
      const g = document.createElement('div');
      g.className = `u-group ${cls}`;
      tagLayer.appendChild(g);
      return g;
    };
    this.groups = { g: grp('u-g'), s: grp('u-s'), f: grp('u-f') };
    root.appendChild(tagLayer);
    const sc = (n: number) => {
      const c = document.createElement('canvas');
      c.width = c.height = n;
      const g = c.getContext('2d')!;
      g.imageSmoothingEnabled = false;
      return g;
    };
    this.spr = sc(SPR);
    this.sprBig = sc(SPR_BIG);
    const r = prng(7);
    for (let i = 0; i < 420; i++) this.stars.push([r(), r(), r(), r()]);
    const q = prng(11);
    // brief-30 §24-2: four arms 90° apart, 4200 grains, spread 0.42; arms trail the clockwise spin (angle = −r/34 + arm·90°)
    for (let i = 0; i < 4200; i++) {
      const arm = i % 4;
      const rr = Math.pow(q(), 0.7) * 150;
      this.dust.push([rr, -rr / 34 + arm * (Math.PI / 2) + q() * 0.42, q()]);
    }
    if (typeof ResizeObserver === 'function') {
      this.ro = new ResizeObserver(() => this.resize());
      this.ro.observe(root);
    }
    if (typeof IntersectionObserver === 'function') {
      this.io = new IntersectionObserver((es) => {
        this.inView = es.some((e) => e.isIntersecting);
        this.kick();
      });
      this.io.observe(root);
    }
    document.addEventListener('visibilitychange', this.kick);
    window.addEventListener('focus', this.onFocus);
    this.resize();
    this.kick();
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    if (this.sleepTimer) clearTimeout(this.sleepTimer);
    this.sleepTimer = 0;
    this.ro?.disconnect();
    this.io?.disconnect();
    document.removeEventListener('visibilitychange', this.kick);
    window.removeEventListener('focus', this.onFocus);
    this.root.replaceChildren();
  }

  // ─── inputs ───────────────────────────────────────────

  /** the unobstructed area (shell chrome excluded) — the picture is centred and fitted here */
  setFitElement(el: HTMLElement | null) {
    this.fitEl = el;
    if (el) this.ro?.observe(el);
    this.resize();
  }

  setPanelWidth(px: number) {
    this.panelW = px;
    this.kick();
  }

  setOptions(o: { reduced: boolean; narrow: boolean; active: boolean }) {
    const was = this.reduced;
    this.reduced = o.reduced;
    this.narrow = o.narrow;
    this.active = o.active;
    this.kick();
  }

  setGalaxy(stars: GalaxyStar[]) {
    this.galaxy = stars;
    const keep = new Set(stars.map((s) => `g:${s.id}`));
    for (const s of stars) this.tagContent(`g:${s.id}`, this.groups.g, s.tone, s.name, s.summary);
    this.dropTags((k) => k.startsWith('g:') && !keep.has(k));
  }

  /** this office's system. A different office while zoomed in: the camera first backs out to the galaxy, then flies in */
  setSystem(sys: SystemModel | null) {
    const cur = this.pendingSys !== undefined ? this.pendingSys : this.sys;
    if (cur && sys && cur.officeId !== sys.officeId && this.d > 0 && !this.reduced) {
      this.pendingSys = sys;
      return;
    }
    if (this.pendingSys !== undefined && sys && this.pendingSys && this.pendingSys.officeId === sys.officeId) {
      this.pendingSys = sys;
      return;
    }
    this.pendingSys = undefined;
    this.applySystem(sys);
  }

  setFocus(f: FocusModel | null) {
    // brief-30 §31: leaving the close-up keeps the last picture (planet, moons, file trail) so it shrinks back onto
    // its orbit while the system fades in — the same flight as going in, reversed. Labels already hide below e 0.8
    if (!f) return;
    this.focus = f;
    this.focusId = f.id;
  }

  /** wanted depth: 0 galaxy · 1 system · 2 close-up */
  setTarget(level: number) {
    if (level !== this.target) {
      this.uT = 1;
      this.panT = { x: 0, y: 0 };
      if (this.reduced) {
        this.u = 1;
        this.pan = { x: 0, y: 0 };
      }
    }
    this.target = level;
    if (this.settling()) this.snapToTarget();
    this.boost();
  }

  /** still opening: no system shown yet, or the first moments after mount / after the first system (the URL's level lands just after) */
  private settling(): boolean {
    return this.fresh || clock() < this.settleUntil;
  }

  private snapToTarget() {
    this.d = this.target;
    this.u = this.uT = 1;
    this.pan = { x: 0, y: 0 };
    this.panT = { x: 0, y: 0 };
  }

  setStatusFilter(f: 'work' | 'wait' | 'err' | 'rest' | null) {
    this.filter = f;
    this.kick();
  }

  /** pointer over the canvas (CSS px in the host), or null when it leaves / a touch ends. Off under reduced motion */
  pointer(p: { x: number; y: number } | null) {
    const g = this.gm;
    if (!p || this.reduced) {
      g.on = false;
      return;
    }
    const nx = p.x / K;
    const ny = p.y / K;
    const dx = nx - g.x;
    const dy = ny - g.y;
    g.v = Math.min(40, g.on ? Math.hypot(dx, dy) : 0);
    g.sx = (g.x - this.gCore.x) * dy - (g.y - this.gCore.y) * dx > 0 ? 1 : -1;
    g.x = nx;
    g.y = ny;
    g.on = true;
    this.boost();
  }

  setHover(key: string | null) {
    if (key !== this.hoverKey) this.boost();
    this.hoverKey = key;
  }

  /** keyboard focus (hidden list): planet / sun id, or `o:<officeId>` */
  setKeyboardFocus(key: string | null) {
    if (key !== this.kbdKey) this.boost();
    this.kbdKey = key;
  }

  private onFocus = () => this.boost();

  /** app-4: the user is acting — draw every frame for a moment (hover rings, the galaxy's pull, pan/zoom feel) */
  private boost() {
    this.busyUntil = clock() + BOOST_MS;
    this.kick();
  }

  /** wheel / buttons: zoom inside the level. Returns -1 / +1 when already at the limit (the caller changes level) */
  zoomBy(f: number, at?: { x: number; y: number }): -1 | 0 | 1 {
    const MIN = 0.6;
    const MAX = 2.4;
    if (f < 1 && this.uT <= MIN + 1e-6) return -1;
    if (f > 1 && this.uT >= MAX - 1e-6) return 1;
    const next = Math.max(MIN, Math.min(MAX, this.uT * f));
    const c = this.center();
    const p = at ? { x: at.x / K, y: at.y / K } : c;
    const k = next / this.uT;
    this.panT = { x: p.x - c.x - (p.x - c.x - this.panT.x) * k, y: p.y - c.y - (p.y - c.y - this.panT.y) * k };
    this.uT = next;
    this.boost();
    return 0;
  }

  panBy(dx: number, dy: number) {
    this.panT = { x: this.panT.x + dx / K, y: this.panT.y + dy / K };
    this.pan = { ...this.panT };
    this.boost();
  }

  resetView() {
    this.uT = 1;
    this.panT = { x: 0, y: 0 };
    this.boost();
  }

  /** zoom inside the level, 100 = fitted */
  get zoomPercent(): number {
    return Math.round(this.uT * 100);
  }

  get depth(): number {
    return this.d;
  }

  /** what is under (x, y) CSS px in the root */
  hitTest(x: number, y: number): Hit | null {
    // brief-25 picking rules (logical px): tags first, then the nearest body within its radius —
    // planet r+18 (ring and moons included), gate 16, sun 26, office 22
    const d = this.d;
    if (d < 0.5) {
      for (const [id, r] of this.hits.tagRects) if (id.startsWith('g:') && inside(r, x, y)) return { kind: 'office', id: id.slice(2) };
      let best: { id: string; dist: number } | null = null;
      for (const [id, p] of this.hits.offices) {
        const dist = Math.hypot(p.x - x, p.y - y);
        if (dist <= 22 * K && (!best || dist < best.dist)) best = { id, dist };
      }
      return best ? { kind: 'office', id: best.id } : null;
    }
    if (d < 1.5) {
      for (const [id, r] of this.hits.tagRects) {
        if (!inside(r, x, y)) continue;
        if (id.startsWith('p:')) return { kind: 'planet', id: id.slice(2) };
        if (id.startsWith('s:')) return { kind: 'sun', id: id.slice(2) };
        if (id === 'gate') return { kind: 'gate' };
      }
      // brief-30 §25-4: inside 19 px (buffer) of the sun, the sun wins over any planet passing near it
      const sun0 = this.hits.sun;
      if (sun0 && this.sys?.sun && Math.hypot(sun0.x - x, sun0.y - y) <= 19 * K) return { kind: 'sun', id: this.sys.sun.id };
      let best: { hit: Hit; dist: number } | null = null;
      const take = (hit: Hit, px: number, py: number, radius: number) => {
        const dist = Math.hypot(px - x, py - y);
        if (dist <= radius && (!best || dist < best.dist)) best = { hit, dist };
      };
      for (const [id, p] of this.hits.planets) take({ kind: 'planet', id }, p.x, p.y, Math.max(p.r + 18 * K, 22));
      const s = this.hits.sun;
      if (s && this.sys?.sun) take({ kind: 'sun', id: this.sys.sun.id }, s.x, s.y, Math.max((s.r / 22) * 26, 22));
      const g = this.hits.gate;
      if (g) take({ kind: 'gate' }, g.x, g.y, 16 * K);
      return (best as { hit: Hit } | null)?.hit ?? null;
    }
    return null;
  }

  /**
   * onb-4 tour: where a body is drawn (host CSS px, the same space as hitTest) at the system level — the sun, or a planet
   * (the first in Tab order when no id) with its tag. null at other levels or before the first frame.
   */
  tourBox(which: 'sun' | 'planet', id?: string): { cx: number; cy: number; r: number; id?: string; tag?: { x: number; y: number; w: number; h: number } } | null {
    if (this.d < 0.5 || this.d >= 1.5) return null;
    if (which === 'sun') {
      const s = this.hits.sun;
      return s ? { cx: s.x, cy: s.y, r: s.r } : null;
    }
    const pid = id ?? this.sys?.order.find((x) => x !== this.sys?.sun?.id && this.hits.planets.has(x));
    const p = pid ? this.hits.planets.get(pid) : undefined;
    if (!pid || !p) return null;
    const tag = this.hits.tagRects.get(`p:${pid}`);
    return { cx: p.x, cy: p.y, r: p.r, id: pid, ...(tag ? { tag } : {}) };
  }

  /** office nearest to (x, y) CSS px at the galaxy level */
  nearestOffice(x: number, y: number): string | null {
    let best: { id: string; d: number } | null = null;
    for (const [id, p] of this.hits.offices) {
      const dd = Math.hypot(p.x - x, p.y - y);
      if (!best || dd < best.d) best = { id, d: dd };
    }
    return best?.id ?? null;
  }

  // ─── loop ─────────────────────────────────────────────

  private running(): boolean {
    return this.active && this.inView && !(typeof document !== 'undefined' && document.hidden);
  }

  private kick = () => {
    // sleeping between steady frames (app-4): the clock keeps running, only wake up now
    const sleeping = !!this.sleepTimer;
    if (sleeping) {
      clearTimeout(this.sleepTimer);
      this.sleepTimer = 0;
    }
    if (this.raf || !this.running()) return;
    if (!sleeping) this.last = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  };

  /** app-4: something on screen is still in motion (then every frame is drawn) */
  private moving(now: number): boolean {
    if (this.settling() || now < this.busyUntil || this.pendingSys !== undefined) return true;
    if (Math.abs(this.d - this.target) > 1e-3 || Math.abs(this.u - this.uT) > 1e-3) return true;
    if (Math.abs(this.pan.x - this.panT.x) > 0.05 || Math.abs(this.pan.y - this.panT.y) > 0.05) return true;
    const inset = this.target === 1 && !this.narrow ? this.panelW : 0;
    if (Math.abs(inset - this.inset) > 0.5) return true;
    if (this.gm.on && this.gm.v > 0.5) return true;
    for (const st of this.states.values()) if (st.hop && !st.hop.done) return true;
    return false;
  }

  private frame = (now: number) => {
    this.raf = 0;
    if (!this.running()) return;
    // app-4: nothing moving → draw at a steady lower rate (the loop keeps ticking, skipped frames cost nothing)
    const every = frameInterval({ moving: this.moving(now), focused: pageFocused(), reduced: this.reduced });
    if (every > 0 && now - this.last < every - 2) {
      // sleep until the next frame is due (any input or change calls kick(), which wakes us at once)
      this.sleepTimer = setTimeout(() => {
        this.sleepTimer = 0;
        if (!this.raf && this.running()) this.raf = requestAnimationFrame(this.frame);
      }, Math.max(1, every - (now - this.last) - 4));
      return;
    }
    // one clock: performance.now; dt is clamped so a paused tab resumes without planets jumping
    const dt = Math.min(0.1, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    if (!this.reduced) this.T += dt;
    this.hopT += dt;
    let tgt = this.target;
    if (this.pendingSys !== undefined) {
      if (this.d <= 0) {
        const next = this.pendingSys;
        this.pendingSys = undefined;
        this.applySystem(next);
      } else tgt = 0;
    }
    if (this.reduced) {
      if (this.d !== tgt) {
        this.d = tgt;
        this.root.classList.remove('u-fade');
        void this.root.offsetWidth;
        this.root.classList.add('u-fade');
      }
    } else this.d = stepDepth(this.d, tgt, dt);
    const k = 1 - Math.pow(0.85, dt * 60);
    this.u += (this.uT - this.u) * k;
    this.pan.x += (this.panT.x - this.pan.x) * k;
    this.pan.y += (this.panT.y - this.pan.y) * k;
    // the Project level slides left of an open side panel (the close-up places itself; Space has no panel)
    const inset = this.target === 1 && !this.narrow ? this.panelW : 0;
    this.inset = this.reduced || Math.abs(inset - this.inset) < 0.5 ? inset : this.inset + (inset - this.inset) * k;
    if (this.fpsFrames % 30 === 0) this.bounds();
    this.draw(now, dt);
    this.fpsFrames++;
    if (now - this.fpsT0 >= 1000) {
      this.fps = Math.round((this.fpsFrames * 1000) / (now - this.fpsT0));
      this.fpsFrames = 0;
      this.fpsT0 = now;
    }
    this.raf = requestAnimationFrame(this.frame);
  };

  private resize() {
    const W = this.root.clientWidth;
    const H = this.root.clientHeight;
    const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    if (W !== this.W || H !== this.H || dpr !== this.dpr) {
      this.W = W;
      this.H = H;
      this.dpr = dpr;
      for (const c of [this.back, this.front]) {
        c.width = Math.max(1, Math.round(W * dpr));
        c.height = Math.max(1, Math.round(H * dpr));
        c.style.width = `${W}px`;
        c.style.height = `${H}px`;
      }
      const pw = Math.ceil(W / K);
      const ph = Math.ceil(H / K);
      this.px.width = Math.max(1, pw);
      this.px.height = Math.max(1, ph);
      this.px.style.width = `${pw * K}px`;
      this.px.style.height = `${ph * K}px`;
      this.buf.resize(pw, ph);
    }
    this.bounds();
    const f = this.fitEl;
    if (f) {
      const a = f.getBoundingClientRect();
      const b = this.root.getBoundingClientRect();
      this.stage = { x: a.left - b.left, y: a.top - b.top, w: a.width, h: a.height };
    } else this.stage = { x: 0, y: 0, w: W, h: H };
    this.kick();
  }

  /** §40-5: what part of the root is inside the window, and where the zoom switch sits (root CSS px) */
  private bounds() {
    const rb = this.root.getBoundingClientRect();
    this.visible = { l: Math.max(0, -rb.left), t: Math.max(0, -rb.top), r: Math.min(this.W, window.innerWidth - rb.left), b: Math.min(this.H, window.innerHeight - rb.top) };
    const box = (el: Element | null | undefined) => {
      const d = el?.getBoundingClientRect();
      return d && d.width > 0 ? { x: d.left - rb.left - 6, y: d.top - rb.top - 6, w: d.width + 12, h: d.height + 12 } : null;
    };
    const host = this.root.parentElement;
    this.dialBox = box(host?.querySelector('.u-dial'));
    this.chromeBoxes = [...(host?.querySelectorAll('.u-add') ?? []), ...document.querySelectorAll('.handoff-offer')].map(box).filter((b): b is NonNullable<typeof b> => !!b);
    this.boundsAt = performance.now();
  }

  // ─── geometry (logical px = CSS / 2) ──────────────────

  /** the stage minus the part an open side panel covers (panel overlays the right edge of the root) */
  private openStage() {
    const st = this.stage;
    const cover = this.inset > 0 ? Math.max(0, Math.min(st.w * 0.6, st.x + st.w - (this.W - this.inset - 16))) : 0;
    return cover > 0 ? { ...st, w: st.w - cover } : st;
  }

  private center() {
    const st = this.openStage();
    // phone: the "needs you" sheet covers the bottom — the picture sits higher (brief-25 addendum)
    return { x: (st.x + st.w / 2) / K, y: (st.y + st.h * (this.narrow ? 0.4 : 0.5)) / K };
  }

  private galaxyScale(): number {
    const w = this.stage.w / K / 2 - (this.narrow ? 30 : 70);
    const h = this.stage.h / K / 2 - 26;
    const fit = Math.max(0.4, Math.min(1.8, w / GALAXY.rMax, h / (GALAXY.rMax * GALAXY.tilt)));
    // brief-30 §18-5: the galaxy is drawn 1.3× (centre-anchored), still inside the stage
    return Math.max(0.4, Math.min(fit * 1.3, (this.stage.w / K / 2 - 16) / GALAXY.rMax, (this.stage.h / K / 2 - 16) / (GALAXY.rMax * GALAXY.tilt)));
  }

  private tilt(): number {
    return this.narrow ? 0.42 : 0.34;
  }

  private systemScale(): number {
    const sys = this.sys;
    const maxR = sys ? Math.max(...sys.orbits.map((o) => o.r)) : 236;
    // phone: the system is laid out on a 1020 px wide virtual stage (bigger than the screen; pan / pinch to see the edges)
    const w = (this.narrow ? Math.max(this.stage.w, 1020) : this.openStage().w) / K / 2 - (this.narrow ? 16 : 44);
    const h = this.stage.h / K / 2 - (this.narrow ? 30 : 34);
    return Math.max(0.25, Math.min(1.3, w / maxR, h / (maxR * this.tilt())));
  }

  private applySystem(sys: SystemModel | null) {
    const prevOffice = this.sys?.officeId;
    this.sys = sys;
    // dev-85: the first system on a fresh page lands in place (with its tags) instead of flying in from the galaxy
    if (sys && this.fresh) {
      this.snapToTarget();
      this.fresh = false;
      // the level for this system is set in the same render, right after (UniverseView effect order)
      this.settleUntil = Math.max(this.settleUntil, clock() + SETTLE_AFTER_SYS_MS);
    }
    if (!sys) {
      this.states.clear();
      this.hopQ = [];
      this.dropTags((k) => k.startsWith('p:') || k.startsWith('s:') || k === 'gate' || k === 'focus');
      return;
    }
    // brief-30 §39-7: orbit changes fly only while the System level is on screen; elsewhere they land at once
    const fly = prevOffice === sys.officeId && this.running() && this.target === 1 && Math.abs(this.d - 1) < 0.02;
    const radius = (o: number) => sys.orbits[o]?.r ?? sys.orbits[0]?.r ?? 78;
    // new planets: spread evenly over their orbit (seat order); kept planets keep their angle (no teleport)
    const byOrbit = new Map<number, Planet[]>();
    for (const p of sys.planets) byOrbit.set(p.orbit, [...(byOrbit.get(p.orbit) ?? []), p]);
    for (const [orbit, list] of byOrbit) {
      list.sort((a, b) => a.seat - b.seat);
      const base = (orbit * 0.37 + 0.08) * 2 * Math.PI;
      list.forEach((p, i) => {
        if (this.states.has(p.id)) return;
        // qa-28 M1: a just-added agent (Master proposal) flies in from outside the outer orbit — only while the System is
        // on screen and never under reduced motion (it just appears there)
        const arrive = !!p.fresh && fly && !this.reduced;
        const outer = radius(Math.max(0, sys.orbits.length - 1)) + ARRIVE_FROM;
        this.states.set(p.id, { ang: base + (i / list.length) * 2 * Math.PI, orb: arrive ? -1 : p.orbit, R: arrive ? outer : radius(p.orbit), r: p.r, shown: p, next: p, hop: null });
      });
    }
    const ids = new Set(sys.planets.map((p) => p.id));
    for (const id of [...this.states.keys()]) if (!ids.has(id)) this.states.delete(id);
    this.hopQ = this.hopQ.filter((id) => ids.has(id));
    const fresh: Planet[] = [];
    for (const p of sys.planets) {
      const st = this.states.get(p.id)!;
      st.next = p;
      const h = st.hop;
      const flying = !!h && !h.done;
      if (p.orbit === st.orb) {
        // same orbit as where it sits / flies to: status only (§39-7) — while flying the new value waits for the landing
        if (!flying) st.shown = p;
        continue;
      }
      if (!fly) {
        st.orb = p.orbit;
        st.R = radius(p.orbit);
        st.hop = null;
        st.shown = p;
        continue;
      }
      st.orb = p.orbit;
      if (h && !h.done && !h.began) {
        // not yet off the ground: retarget, or stay if it is back to where it sits
        if (p.orbit === h.from) {
          st.hop = null;
          st.shown = p;
          this.hopQ = this.hopQ.filter((x) => x !== p.id);
        } else h.to = p.orbit;
        continue;
      }
      if (flying) {
        // §39-5: changed again mid-flight — a new flight from where it is now (no jump), no stagger
        st.hop = this.newHop(st, p.orbit, this.hopT, radius);
        continue;
      }
      fresh.push(p);
    }
    // §39-5: one update's movers leave in seat order
    fresh.sort((a, b) => a.seat - b.seat);
    for (const p of fresh) {
      const st = this.states.get(p.id)!;
      st.hop = this.newHop(st, p.orbit, -1, radius);
      this.hopQ.push(p.id);
    }
    for (const p of sys.planets) this.planetTag(this.states.get(p.id)!.shown, false);
    if (sys.sun) {
      const sun = sys.sun;
      this.tagContent(`s:${sun.id}`, this.groups.s, sun.tone, sun.name, sun.detail ?? '', { chip: sun.word, ...(sun.progress ? { progress: sun.progress } : {}), ...(sun.latest ? { latest: sun.latest } : {}) });
    }
    if (sys.gate) this.tagContent('gate', this.groups.s, sys.gate.pending > 0 ? 'wait' : 'rest', sys.gate.label, sys.gate.sub, { glyph: '✓', ...(sys.gate.pending > 0 ? { chip: 'approval' as const } : {}) });
    const keep = new Set([...sys.planets.map((p) => `p:${p.id}`), ...(sys.sun ? [`s:${sys.sun.id}`] : []), ...(sys.gate ? ['gate'] : []), 'focus']);
    this.dropTags((k) => (k.startsWith('p:') || k.startsWith('s:') || k === 'gate') && !keep.has(k));
  }

  // ─── orbit hop (brief-30 §39) ─────────────────────────

  private newHop(st: PState, to: number, t0: number, radius: (o: number) => number): Hop {
    return { to, from: this.orbitAt(st.R), col: rgb(hopColor(st.next.tone)), rm: this.reduced, began: false, done: false, t0, D: 0, r0: st.R, r1: radius(to), ang0: st.ang, w0: 0, dth: 0 };
  }

  /** fractional orbit index of a radius (between the orbit rings) */
  private orbitIdx(R: number): number {
    const o = this.sys?.orbits ?? [];
    if (o.length < 2 || R <= o[0]!.r) return 0;
    for (let i = 1; i < o.length; i++) if (R <= o[i]!.r) return i - 1 + (R - o[i - 1]!.r) / (o[i]!.r - o[i - 1]!.r);
    return o.length - 1;
  }

  private orbitAt(R: number): number {
    return Math.round(this.orbitIdx(R));
  }

  /** angular speed (rad/s) of a body with this speed at this radius: outer orbits turn slower */
  private omega(speed: number, R: number): number {
    return (2 * Math.PI * BASE_REV * speed) / (1 + this.orbitIdx(R) * 0.35);
  }

  private planetTag(p: Planet, swap: boolean) {
    this.tagContent(`p:${p.id}`, this.groups.s, p.tone, p.name, p.detail ?? '', { chip: p.chip, ...(p.latest ? { latest: p.latest } : {}) });
    const tg = this.tags.get(`p:${p.id}`);
    if (!swap || !tg || this.reduced) return;
    // §39-4: the tag text crossfades (150 ms) on arrival
    tg.el.classList.remove('u-swap');
    void tg.el.offsetWidth;
    tg.el.classList.add('u-swap');
  }

  private land(st: PState) {
    st.shown = st.next;
    this.planetTag(st.shown, true);
    this.cb.onArrive?.(st.shown.label);
  }

  /** take-offs (stagger, at most 4 in the air), flight, landing; plain orbiting for everyone else */
  private stepPlanets(sys: SystemModel, dt: number) {
    const now = this.hopT;
    let inAir = 0;
    for (const st of this.states.values()) if (st.hop && !st.hop.done && (st.hop.began || st.hop.t0 >= 0)) inAir++;
    while (this.hopQ.length && inAir < HOP.maxFlying) {
      const st = this.states.get(this.hopQ.shift()!);
      if (!st?.hop || st.hop.done || st.hop.began || st.hop.t0 >= 0) continue;
      st.hop.t0 = Math.max(now, this.hopLast + HOP.stagger);
      this.hopLast = st.hop.t0;
      inAir++;
    }
    for (const p of sys.planets) {
      const st = this.states.get(p.id);
      if (!st) continue;
      st.r = this.reduced ? p.r : st.r + (p.r - st.r) * Math.min(1, dt * 3);
      const h = st.hop;
      if (h && !h.began && h.t0 >= 0 && now >= h.t0) this.takeOff(st, h, sys, now);
      if (h && h.began && !h.done) {
        const k = (now - h.t0) / h.D;
        if (h.rm) {
          // §39-6: fade out on the old orbit, switch at the dimmest moment, fade in on the new one (same angle)
          if (k >= 0.5 && st.R !== h.r1) {
            st.R = h.r1;
            this.land(st);
          }
          if (k >= 1) h.done = true;
        } else {
          const q = hopAt(h, k);
          st.ang = q.ang;
          st.R = q.R;
          if (k >= 1) {
            h.done = true;
            this.land(st);
          }
        }
        continue;
      }
      if (h && h.done && now > h.t0 + h.D * (1 + HOP.tail) + HOP.pulse) st.hop = null;
      // dev-88 A14: while a planet, a label, the sun or the gate is under the pointer (or has focus) the orbits hold still,
      // so the thing you aim at doesn't move away
      if (!this.reduced && !this.hoverKey && !this.kbdKey) st.ang += dt * this.omega(st.shown.speed, st.R);
    }
  }

  private takeOff(st: PState, h: Hop, sys: SystemModel, now: number) {
    h.began = true;
    h.t0 = now;
    h.r0 = st.R;
    h.ang0 = st.ang;
    h.rm = this.reduced;
    h.col = rgb(hopColor(st.next.tone));
    h.r1 = sys.orbits[h.to]?.r ?? h.r1;
    const steps = Math.max(1, Math.abs(h.to - this.orbitAt(st.R)));
    h.D = h.rm ? 2 * HOP.rmFade : hopDuration(steps);
    h.w0 = h.rm || this.reduced ? 0 : this.omega(st.shown.speed, st.R);
    if (h.rm) return;
    // §39-1/§39-5: keep clear of bodies on the target orbit at arrival, including ones still flying there
    const others: number[] = [];
    for (const o of this.states.values()) {
      if (o === st || o.orb !== h.to) continue;
      const oh = o.hop;
      if (oh && oh.began && !oh.done && !oh.rm) others.push(hopAt(oh, 1).ang + this.omega(o.next.speed, oh.r1) * Math.max(0, now + h.D - (oh.t0 + oh.D)));
      else if (!oh || oh.done) others.push(o.ang + this.omega(o.shown.speed, o.R) * h.D);
    }
    h.dth = hopTurn(steps, h.ang0 + h.w0 * h.D, others, this.tilt());
  }

  /** trail (last 35 % of the path, 44 dots, brightest at the planet; drawn into the landing point after arrival) + arrival ring */
  private drawHops(sys: SystemModel, placed: Map<string, Placed>, O: { x: number; y: number }, S: number, tilt: number, alpha: number) {
    const f = this.fctx;
    const now = this.hopT;
    for (const p of sys.planets) {
      const st = this.states.get(p.id);
      const h = st?.hop;
      if (!st || !h || !h.began || h.rm || this.reduced) continue;
      const k = (now - h.t0) / h.D;
      if (k <= 0) continue;
      const [cr, cg, cb] = h.col;
      for (let j = 0; j < HOP.trailN; j++) {
        const kk = Math.min(1, k - HOP.tail * (1 - j / HOP.trailN));
        if (kk < 0) continue;
        if (k >= 1 && j < (HOP.trailN * (k - 1)) / HOP.tail) continue;
        const q = hopAt(h, kk);
        const x = O.x + Math.cos(q.ang) * q.R * S;
        const y = O.y + Math.sin(q.ang) * q.R * S * tilt;
        const fr = j / HOP.trailN;
        const sz = (1.2 + 1.4 * fr) / K;
        f.fillStyle = `rgba(${cr},${cg},${cb},${alpha01((0.12 + 0.78 * fr) * alpha)})`;
        f.fillRect(x - sz / 2, y - sz / 2, sz, sz);
      }
      const since = now - (h.t0 + h.D);
      const at = placed.get(p.id);
      if (h.done && at && since >= 0 && since < HOP.pulse) {
        const ph = since / HOP.pulse;
        const r = this.hits.planets.get(p.id)?.r ?? at.r * K;
        ringBuf(this.buf, at.x, at.y, r / K + 3 + ph * 6, h.col, 0.55 * (1 - ph) * alpha);
      }
    }
  }

  /** reduced-motion hop: planet alpha (150 ms out, 150 ms in) */
  private hopFade(st: PState): number {
    const h = st.hop;
    if (!h || !h.began || !h.rm || h.done) return 1;
    const k = (this.hopT - h.t0) / h.D;
    return k < 0.5 ? 1 - k / 0.5 : (k - 0.5) / 0.5;
  }

  // ─── tags (DOM made once, only position changes per frame) ──

  /**
   * Tag content (brief-30 §40-2): line 1 name (+ progress for the Master), line 2 the English chip word in its status
   * colour + " · " + a short detail. The latest activity is only in the DOM for hover / focus (`.u-more`, §40-3).
   * Without a chip (galaxy offices, focus) line 2 is the plain text.
   */
  private tagContent(key: string, group: HTMLDivElement, tone: Tone, name: string, sub: string, o: { chip?: ChipKey; progress?: string; latest?: string; glyph?: string } = {}) {
    const g = o.glyph ?? { work: '▶', think: '…', wait: '?', err: '!', rest: 'z', done: '✓' }[tone];
    const content = `${tone}|${name}|${sub}|${o.chip ?? ''}|${o.progress ?? ''}|${o.latest ?? ''}|${g}`;
    let tg = this.tags.get(key);
    if (!tg) {
      const el = document.createElement('div');
      el.className = 'u-tag';
      // onb-5 tour: the spotlight finds a planet's own tag (and its real corner radius) by key
      el.dataset.tag = key;
      group.appendChild(el);
      let line: SVGGElement | null = null;
      if (key !== 'focus') {
        line = document.createElementNS(svgNS, 'g');
        line.appendChild(document.createElementNS(svgNS, 'polyline'));
        const pin = document.createElementNS(svgNS, 'rect');
        pin.setAttribute('width', '4');
        pin.setAttribute('height', '4');
        line.appendChild(pin);
        this.svg.appendChild(line);
      }
      tg = { el, line, key: '', w: 0, h: 0, level: 0, levelT: 0, hitT: 0, clearT: 0, fw: 0, fh: 0, x: 0, y: 0, placed: false, shown: true, dirty: true };
      this.tags.set(key, tg);
    }
    if (tg.key === content) return;
    tg.key = content;
    tg.dirty = true;
    const keep = ['on', 'hov', 'kbd', 'dimmed', 'mini', 'u-swap', 'faded'].filter((c) => tg!.el.classList.contains(c));
    tg.el.className = `u-tag t-${tone}${tone === 'wait' ? ' wait' : tone === 'err' ? ' err' : ''}${key.startsWith('s:') ? ' sun' : ''}${keep.map((c) => ` ${c}`).join('')}`;
    const line2 = o.chip ? `<em class="c-${o.chip}">${escapeHtml(chipWord(o.chip))}</em>${sub ? `\u00a0· ${escapeHtml(sub)}` : ''}` : escapeHtml(sub);
    const more = o.latest ? `<span class="u-more">${escapeHtml(tr('u.latest', { text: o.latest }))}</span>` : '';
    tg.el.innerHTML = `<i style="background:${TONE_HEX[tone]}">${statusSvg(g === '✓' && tone !== 'done' ? 'done' : tone)}</i><span><b><span>${escapeHtml(name)}</span>${o.progress ? `<u>${escapeHtml(o.progress)}</u>` : ''}</b><small>${line2}</small>${more}</span>`;
    if (tg.line) tg.line.setAttribute('class', `t-${tone}`);
  }

  /** toggle a class; the ones that change the tag's size mark it for re-measuring */
  private cls(tg: Tag, name: string, on: boolean) {
    if (tg.el.classList.contains(name) === on) return;
    tg.el.classList.toggle(name, on);
    if (name === 'on' || name === 'mini') tg.dirty = true;
  }

  private dropTags(drop: (key: string) => boolean) {
    for (const [k, tg] of [...this.tags]) {
      if (!drop(k)) continue;
      tg.el.remove();
      tg.line?.remove();
      this.tags.delete(k);
    }
  }

  private show(tg: Tag, on: boolean) {
    if (tg.shown === on) return;
    tg.shown = on;
    tg.el.style.display = on ? '' : 'none';
    if (tg.line) tg.line.style.display = on ? '' : 'none';
    if (!on) tg.placed = false;
  }

  private measure() {
    for (const tg of this.tags.values()) {
      if (!tg.dirty || !tg.shown) continue;
      // §40-5: the on-screen size (any CSS scale included), not the layout box
      const r = tg.el.getBoundingClientRect();
      tg.w = r.width;
      tg.h = r.height;
      if (tg.level === 0 && !tg.el.classList.contains('on')) {
        tg.fw = tg.w;
        tg.fh = tg.h;
      }
      if (tg.w > 0) tg.dirty = false;
    }
  }

  private moveTag(tg: Tag, x: number, y: number, snap: boolean) {
    // app-4: the same easing per second at any frame rate (TAG_LERP was tuned per 60 fps frame)
    const k = snap || !tg.placed || this.reduced ? 1 : 1 - Math.pow(1 - TAG_LERP, Math.min(6, this.lastDt * 60));
    const nx = tg.x + (x - tg.x) * k;
    const ny = tg.y + (y - tg.y) * k;
    // compare with what was last written: many sub-0.05 px steps used to add up to a tag painted px away from x/y (qa-25 N1)
    if (!tg.placed || Math.abs(nx - (tg.wx ?? nx)) > 0.05 || Math.abs(ny - (tg.wy ?? ny)) > 0.05 || tg.wx === undefined) {
      tg.el.style.transform = `translate(${nx.toFixed(1)}px, ${ny.toFixed(1)}px)`;
      tg.wx = nx;
      tg.wy = ny;
    }
    tg.x = nx;
    tg.y = ny;
    tg.placed = true;
  }

  /**
   * Leader (brief-30 §40-1): body edge (r + 3) → diagonal → 10 px horizontal shelf → the tag side that faces the body,
   * at the name row (17 px below the tag top), ending in a 4 px square pin in the status colour. A body right next to
   * the tag gets the shelf only.
   */
  private leader(tg: Tag, px: number, py: number, pr: number) {
    if (!tg.line) return;
    const side = tg.x + tg.w / 2 >= px ? 1 : -1;
    const ax = side > 0 ? tg.x : tg.x + tg.w;
    const ay = tg.y + Math.min(17, tg.h / 2);
    const bx = ax - side * 10;
    const dx = bx - px;
    const dy = ay - py;
    const len = Math.hypot(dx, dy) || 1;
    const pts = len > pr + 4 ? [px + (dx / len) * (pr + 3), py + (dy / len) * (pr + 3), bx, ay, ax, ay] : [bx, ay, ax, ay];
    this.drawLeader(tg, pts, ax, ay);
  }

  /** Master (§40-4): a vertical line from the sun down to a pin at the top middle of its tag */
  private leaderDown(tg: Tag, sx: number, sy: number, sr: number) {
    if (!tg.line) return;
    const ax = Math.max(tg.x + 10, Math.min(tg.x + tg.w - 10, sx));
    const ay = tg.y;
    this.drawLeader(tg, ay - (sy + sr) > 2 ? [sx, sy + sr, ax, ay] : [ax, ay, ax, ay], ax, ay);
  }

  private drawLeader(tg: Tag, pts: number[], ax: number, ay: number) {
    const [poly, pin] = [tg.line!.firstChild as SVGPolylineElement, tg.line!.lastChild as SVGRectElement];
    let str = '';
    for (let i = 0; i < pts.length; i += 2) str += `${i ? ' ' : ''}${pts[i]!.toFixed(1)},${pts[i + 1]!.toFixed(1)}`;
    if (poly.getAttribute('points') !== str) poly.setAttribute('points', str);
    pin.setAttribute('x', (Math.round(ax) - 2).toString());
    pin.setAttribute('y', (Math.round(ay) - 2).toString());
    tg.line!.style.visibility = '';
  }

  // ─── drawing ──────────────────────────────────────────

  private lastDt = 1 / 60;

  private draw(now: number, dt: number) {
    this.lastDt = dt;
    this.gm.v *= Math.pow(0.6, dt / 0.05);
    const b = this.bctx;
    const f = this.fctx;
    const s = this.dpr * K;
    b.setTransform(1, 0, 0, 1, 0, 0);
    b.clearRect(0, 0, this.back.width, this.back.height);
    f.setTransform(1, 0, 0, 1, 0, 0);
    f.clearRect(0, 0, this.front.width, this.front.height);
    b.setTransform(s, 0, 0, s, 0, 0);
    f.setTransform(s, 0, 0, s, 0, 0);
    b.imageSmoothingEnabled = false;
    f.imageSmoothingEnabled = false;
    this.buf.clear();
    this.hits.planets.clear();
    this.hits.offices.clear();
    this.hits.sun = null;
    this.hits.gate = null;
    this.hits.tagRects.clear();
    this.measure();

    const zg = ease(clamp01(this.d));
    const zf = ease(clamp01(this.d - 1));
    this.drawStars();
    const C = this.center();
    const gs = this.galaxyScale();
    const sysId = this.sys?.officeId ?? null;
    // the picked office: the camera flies toward it, its star becomes the sun
    const atLevel0 = this.d < 1;
    const gu = atLevel0 ? this.u : 1;
    const gp = atLevel0 ? this.pan : { x: 0, y: 0 };
    const G = (x: number, y: number) => ({ x: C.x + x * gs * gu + gp.x, y: C.y + y * gs * gu + gp.y });
    const picked = this.galaxy.find((o) => o.id === sysId);
    const F = picked ? G(picked.x, picked.y) : C;
    const sysPan = this.d > 0.5 ? this.pan : { x: 0, y: 0 };
    const C2 = { x: C.x + sysPan.x, y: C.y + sysPan.y };
    const O = { x: F.x + (C2.x - F.x) * zg, y: F.y + (C2.y - F.y) * zg };
    const scl = 1 + zg * zg * 14;
    const cam = (p: { x: number; y: number }) => ({ x: (p.x - F.x) * scl + O.x, y: (p.y - F.y) * scl + O.y });

    const fade = tagFade(zg);
    if (zg < 1) this.drawGalaxy(alpha01(1 - zg * 1.6), G, cam, sysId, zg, fade.galaxy);
    else for (const [k, tg] of this.tags) if (k.startsWith('g:')) this.show(tg, false);
    const sysVisible = zg > 0 && !!this.sys;
    // brief-27 §3-11: the system fades with (e / 0.45)^1.4 while the picked star fades back in (crossfade, no pop)
    if (sysVisible) this.drawSystem(alpha01(Math.pow(zg / 0.45, 1.4)), O, Math.min(1, 0.06 + zg * 1.02), zf, fade.system, now, dt);
    else for (const [k, tg] of this.tags) if (k.startsWith('p:') || k.startsWith('s:') || k === 'gate') this.show(tg, false);
    this.drawFocus(sysVisible ? zf : 0);
    this.buf.put();
    this.setOpacity(this.groups.g, zg < 1 ? fade.galaxy : 0);
    this.setOpacity(this.groups.s, sysVisible ? fade.system * (1 - clamp01(zf * 1.6)) : 0);
    this.setOpacity(this.groups.f, sysVisible && zf > 0.8 ? (zf - 0.8) / 0.2 : 0);
    this.svg.style.opacity = String(sysVisible ? fade.system * (1 - clamp01(zf * 1.6)) : zg < 1 ? fade.galaxy : 0);
  }

  private setOpacity(el: HTMLElement, a: number) {
    const v = alpha01(a).toFixed(3);
    if (el.style.opacity !== v) el.style.opacity = v;
    const vis = a > 0.001 ? '' : 'hidden';
    if (el.style.visibility !== vis) el.style.visibility = vis;
  }

  private drawStars() {
    const b = this.bctx;
    const W = this.W / K;
    const H = this.H / K;
    const t = this.T;
    for (let i = 0; i < this.stars.length; i++) {
      const [x, y, br, ph] = this.stars[i]!;
      const tw = this.reduced ? 0.8 : 0.55 + 0.45 * Math.sin(t * (0.5 + ph * 1.5) + i);
      const a = (br > 0.93 ? 1 : br > 0.7 ? 0.5 : 0.22) * tw;
      b.globalAlpha = alpha01(a);
      b.fillStyle = br > 0.97 ? '#ffecc8' : br > 0.9 ? '#c8d2ff' : '#aab4dc';
      b.fillRect(Math.round(x * W), Math.round(y * H), 1, 1);
    }
    b.globalAlpha = 1;
  }

  private drawGalaxy(alpha: number, G: (x: number, y: number) => { x: number; y: number }, cam: (p: { x: number; y: number }) => { x: number; y: number }, picked: string | null, zg: number, tagAlpha: number) {
    const p = this.buf;
    const gs = this.galaxyScale();
    const t = this.T;
    const PW = p.w;
    const PH = p.h;
    if (alpha > 0) {
      const col: [RGB, RGB, RGB] = [rgb('#ffecd2'), rgb('#aa96ff'), rgb('#6eaae6')];
      // brief-30 §23: dust near the pointer is pushed out (and swirled by fast strokes), then springs back.
      // Only the dust moves — project stars, tags and the core stay put (hit targets never shake)
      if (this.dustOff.length !== this.dust.length * 2) this.dustOff = new Float32Array(this.dust.length * 2);
      const off = this.dustOff;
      const M = this.gm;
      const live = M.on && zg === 0 && !this.reduced;
      // brief-30 §28-2: the softer constants (replace §23)
      const R = 22 + Math.min(16, M.v * 0.8);
      const push = 1.0 + M.v * 0.05;
      const swirl = M.v * 0.03 * M.sx;
      const spring = Math.pow(0.9, Math.min(4, this.lastDt * 60));
      let i = -1;
      for (const [r, a, b] of this.dust) {
        i++;
        // a slow clockwise turn on screen (y down: +angle = clockwise; 0.045 rad/s ≈ 140 s a turn); still under reduced motion
        const aa = a + t * 0.045;
        const q = cam(G(Math.cos(aa) * r, Math.sin(aa) * r * GALAXY.tilt));
        let ox = off[2 * i]!;
        let oy = off[2 * i + 1]!;
        let lit = 0;
        if (live) {
          const ddx = q.x + ox - M.x;
          const ddy = q.y + oy - M.y;
          const d2 = ddx * ddx + ddy * ddy;
          if (d2 < R * R) {
            const d = Math.sqrt(d2) || 1;
            const f = 1 - d / R;
            ox += (ddx / d) * f * push - (ddy / d) * f * swirl;
            oy += (ddy / d) * f * push + (ddx / d) * f * swirl;
            lit = f;
          }
        }
        if (ox !== 0 || oy !== 0) {
          ox *= spring;
          oy *= spring;
          if (Math.abs(ox) < 0.05) ox = 0;
          if (Math.abs(oy) < 0.05) oy = 0;
          off[2 * i] = ox;
          off[2 * i + 1] = oy;
          q.x += ox;
          q.y += oy;
        }
        if (q.x < 0 || q.y < 0 || q.x >= PW || q.y >= PH) continue;
        const v = Math.min(1.2, (1 - r / 160) * (0.25 + b * 0.75) * alpha + (lit * 0.4 + Math.min(0.22, Math.hypot(ox, oy) * 0.08)) * alpha);
        const th = BAYER[Math.round(q.y) & 3]![Math.round(q.x) & 3]!;
        if (th > v * 1.4) continue;
        p.plot(q.x, q.y, r < 30 ? col[0] : b > 0.6 ? col[1] : col[2], Math.min(1, v * 1.2));
      }
      const core = cam(G(0, 0));
      this.gCore = core;
      if (core.x > -10 && core.x < PW + 10) p.blit(sphere(CORE_PAL, 8 * Math.min(1.4, gs), 0, -1), core.x, core.y, alpha);
    }
    const lines = alpha > 0 && tagAlpha > 0;
    const rects: { x: number; y: number; w: number; h: number; fixed?: boolean; key?: string; ax?: number; ay?: number }[] = [];
    for (const o of this.galaxy) {
      const q = cam(G(o.x, o.y));
      const tg = this.tags.get(`g:${o.id}`);
      // the picked star becomes the sun: it fades out over e 0 → 0.18 (and back in when zooming out) instead of vanishing
      const pickedA = o.id === picked ? alpha01(1 - zg / 0.18) : 1;
      if (o.id === picked && zg > 0) {
        if (tg) this.show(tg, false);
        if (pickedA <= 0) continue;
      }
      const sx = q.x * K;
      const sy = q.y * K;
      if (o.id !== picked || zg === 0) this.hits.offices.set(o.id, { x: sx, y: sy, r: 12, z: 0 });
      const a0 = alpha;
      alpha = a0 * pickedA;
      if (alpha > 0) {
        const kbd = this.kbdKey === `o:${o.id}`;
        if (o.tone === 'wait') {
          const ph = this.reduced ? 0.4 : (t * 1.1) % 1;
          ringBuf(p, q.x, q.y, 6 + ph * 9, AMBER, (1 - ph) * 0.7 * alpha * alpha);
        }
        if (o.tone === 'err') ringBuf(p, q.x, q.y, 7, RED, 0.8 * alpha, 0, 1, 3);
        // brightness = working agents: a faint glow that grows with the count
        for (let rr = 6; rr < 6 + o.bright * 6; rr++) ringBuf(p, q.x, q.y, rr, [160, 230, 200], 0.08 * alpha * (1 - (rr - 6) / 7));
        p.blit(sphere(OFFICE_PAL[o.tone], 5, -1, -1), q.x, q.y, alpha);
        // hover: the dotted ring turns solid white
        if (this.hoverKey === `o:${o.id}`) ringBuf(p, q.x, q.y, 8, WHITE, 0.9 * alpha);
        else ringBuf(p, q.x, q.y, 8, WHITE, 0.25 * alpha, 0, 1, 4);
        if (kbd) {
          ringBuf(p, q.x, q.y, 10, WHITE, alpha);
          ringBuf(p, q.x, q.y, 10.5, WHITE, alpha);
        }
      }
      alpha = a0;
      if (!tg) continue;
      if (o.id === picked && zg > 0) continue;
      this.show(tg, lines);
      if (!lines) continue;
      tg.el.classList.toggle('kbd', this.kbdKey === `o:${o.id}`);
      tg.el.classList.toggle('hov', this.hoverKey === `o:${o.id}`);
      rects.push({ x: sx + 22, y: sy - 46, w: tg.w, h: tg.h, key: `g:${o.id}`, ax: sx, ay: sy });
      rects.push({ x: sx - 10, y: sy - 10, w: 20, h: 20, fixed: true });
    }
    rects.push(...this.obstacles());
    this.relax(rects);
    for (const r of rects) {
      if (!r.key) continue;
      const tg = this.tags.get(r.key)!;
      this.moveTag(tg, r.x, r.y, false);
      this.leader(tg, r.ax!, r.ay!, 8);
      this.hits.tagRects.set(r.key, { x: tg.x, y: tg.y, w: tg.w, h: tg.h });
    }
  }

  /**
   * brief-30 §40-5 safe area (root CSS px): the part of the stage that is really on screen (the phone stage can be wider
   * than the window), 12 px in from every edge. The zoom switch is a fixed obstacle (added by the callers)
   */
  private safeArea(): { l: number; t: number; r: number; b: number } {
    // the dial / "Add agent" move without a root resize (the phone sheet, the hand-off card): re-measure twice a second
    if (performance.now() - this.boundsAt > 500) this.bounds();
    const st = this.openStage();
    const v = this.visible;
    const l = Math.max(st.x, v.l) + 12;
    const t = Math.max(st.y, v.t) + 12;
    const r = Math.min(st.x + st.w, v.r) - 12;
    let b = Math.min(st.y + st.h, v.b) - 12;
    // qa-24 N6: a dial across most of the width (centred above the phone tab bar) leaves no room beside it — tags stay above
    const d = this.dialBox;
    if (d && d.w > (r - l) * 0.6 && d.y < b) b = Math.min(b, d.y - 4);
    return { l, t, r: Math.max(l + 40, r), b: Math.max(t + 40, b) };
  }

  /** inside the relax loop (§40-5): a tag spilling over the side flips to the other side of its body once, then clamps */
  private keepIn(A: TagRect, sa: { l: number; t: number; r: number; b: number }) {
    if (A.ax !== undefined && !A.flipped) {
      const gap = (A.ar ?? 0) + 16;
      if (A.x + A.w > sa.r && A.x >= A.ax) {
        A.x = A.ax - gap - A.w;
        A.flipped = true;
      } else if (A.x < sa.l && A.x + A.w <= A.ax) {
        A.x = A.ax + gap;
        A.flipped = true;
      }
    }
    A.x = Math.max(sa.l, Math.min(sa.r - A.w, A.x));
    A.y = Math.max(sa.t, Math.min(sa.b - A.h, A.y));
  }

  /** the zoom switch, "Add agent" and the hand-off card as fixed rects in root px (refreshed with the safe area) */
  private obstacles(): TagRect[] {
    return [...(this.dialBox ? [this.dialBox] : []), ...this.chromeBoxes].map((b) => ({ ...b, fixed: true }));
  }

  /** push overlapping tags apart vertically (fixed rects stay), clamp inside the stage */
  private relax(rects: TagRect[]) {
    const sa = this.safeArea();
    const movable = rects.filter((r) => !r.fixed);
    for (let it = 0; it < RELAX_ITERS; it++) {
      let moved = false;
      for (const A of movable) {
        for (const B of rects) {
          if (A === B) continue;
          const ox = Math.min(A.x + A.w, B.x + B.w) - Math.max(A.x, B.x);
          const oy = Math.min(A.y + A.h, B.y + B.h) - Math.max(A.y, B.y);
          if (ox <= 0 || oy <= 0) continue;
          const up = A.y + A.h - B.y;
          const dn = B.y + B.h - A.y;
          const sgn = up < dn ? -1 : 1;
          const mv = Math.min(up, dn);
          if (B.fixed && ox < mv) A.x += (A.x + A.w / 2 < B.x + B.w / 2 ? -1 : 1) * (ox + 2);
          else if (B.fixed) A.y += sgn * (mv + 2);
          else {
            // qa-25 N1: the lower-priority tag gives way (Master, waiting, failing keep their spot)
            const [da, db] = pushApart(A.pri ?? 0, B.pri ?? 0, sgn, mv);
            A.y += da;
            B.y += db;
          }
          moved = true;
        }
        this.keepIn(A, sa);
      }
      if (!moved) break;
    }
    // qa-19 C9: a tag pinned between a fixed tag and planet bodies can end the loop still on top of that tag — a tag
    // over a body is fine, a tag over a tag is not. Move it to the first free spot beside / above / below the tag it
    // covers (inside the stage, clear of every other tag); none free → the spot with the least tag overlap
    const tags = rects.filter((r) => r.key);
    const clampX = (x: number, w: number) => Math.max(sa.l, Math.min(sa.r - w, x));
    const clampY = (y: number, h: number) => Math.max(sa.t, Math.min(sa.b - h, y));
    const cover = (A: { x: number; y: number; w: number; h: number }, x: number, y: number) => {
      let area = 0;
      for (const B of tags) {
        if (B === A) continue;
        const ox = Math.min(x + A.w, B.x + B.w) - Math.max(x, B.x);
        const oy = Math.min(y + A.h, B.y + B.h) - Math.max(y, B.y);
        if (ox > 0 && oy > 0) area += ox * oy;
      }
      return area;
    };
    // lowest priority first, so the tag that gives way is the less important one
    for (const A of [...movable].sort((a, b) => (a.pri ?? 0) - (b.pri ?? 0))) {
      if (!A.key || cover(A, A.x, A.y) === 0) continue;
      const B = tags.find((b) => b !== A && Math.min(A.x + A.w, b.x + b.w) > Math.max(A.x, b.x) && Math.min(A.y + A.h, b.y + b.h) > Math.max(A.y, b.y))!;
      const spots = [
        { x: B.x - A.w - 2, y: A.y },
        { x: B.x + B.w + 2, y: A.y },
        { x: A.x, y: B.y + B.h + 2 },
        { x: A.x, y: B.y - A.h - 2 },
      ].map((p) => ({ x: clampX(p.x, A.w), y: clampY(p.y, A.h) }));
      let best = { x: A.x, y: A.y, area: cover(A, A.x, A.y) };
      for (const p of spots) {
        const area = cover(A, p.x, p.y);
        if (area < best.area) best = { ...p, area };
        if (area === 0) break;
      }
      A.x = best.x;
      A.y = best.y;
    }
  }

  private drawSystem(alpha: number, O: { x: number; y: number }, k: number, zf: number, tagAlpha: number, now: number, dt: number) {
    const sys = this.sys!;
    const b = this.bctx;
    const f = this.fctx;
    const tilt = this.tilt();
    const u = this.d > 0.5 ? this.u : 1;
    const S = this.systemScale() * k * u;
    const t = this.T;
    const others = alpha01(alpha * (1 - zf));
    const hoverPlanet = this.hoverKey?.startsWith('p:') ? sys.planets.find((p) => `p:${p.id}` === this.hoverKey) : undefined;
    const hoverOrbit = hoverPlanet ? Math.round(this.states.get(hoverPlanet.id)?.orb ?? hoverPlanet.orbit) : -1;

    // the sun: in close-up it drifts to a distant light at the upper left
    const far = { x: (this.stage.x + Math.min(120, this.stage.w * 0.12)) / K, y: (this.stage.y + this.stage.h * 0.24) / K };
    const sunPos = { x: O.x + (far.x - O.x) * zf, y: O.y + (far.y - O.y) * zf };
    const q = Math.max(0.27, k) * (1 - zf * 0.62) * Math.min(1.15, Math.max(0.75, Math.sqrt(S / Math.max(0.01, k))));

    // planets: integrate angles (one clock); orbit changes fly a spiral hop (brief-30 §39)
    this.stepPlanets(sys, dt);
    const placed = new Map<string, Placed>();
    for (const p of sys.planets) {
      const st = this.states.get(p.id);
      if (!st) continue;
      placed.set(p.id, { x: O.x + Math.cos(st.ang) * st.R * S, y: O.y + Math.sin(st.ang) * st.R * S * tilt, r: st.r, z: Math.sin(st.ang) });
    }
    // until a hop lands the planet keeps its old status (ring colour, tag) — §39-4
    const shown = sys.planets.map((p) => this.states.get(p.id)?.shown ?? p);
    // orbits: fine dust, back half .32 / 1.4 px (brief-30 §25-2), front half .42 / 1.6 px, slow drift. No stage labels (§25-3).
    // §29: each dot tints toward the nearest planet's own body colour (not the merge orbit), within RR = 75 · S
    if (others > 0) {
      const RR = 75 * S;
      const tints = sys.planets
        .filter((p) => placed.has(p.id))
        .map((p) => ({ at: placed.get(p.id)!, c: rgb(PLANET_PALETTES[p.palette]![2]) }));
      const base: RGB = [180, 190, 235];
      sys.orbits.forEach((o, i) => {
        const rx = o.r * S;
        const ry = rx * tilt;
        const n = Math.round(rx * 1.8);
        const hot = i === hoverOrbit ? 2.2 : 1;
        for (let j = 0; j < n; j++) {
          const a = (j / n) * 2 * Math.PI + (this.reduced ? 0 : t * 0.02 * (i % 2 ? 1 : -1));
          const front = Math.sin(a) > 0;
          const tw = this.reduced ? 0.8 : 0.6 + 0.4 * Math.sin(j * 1.7 + t);
          const x = O.x + Math.cos(a) * rx;
          const y = O.y + Math.sin(a) * ry;
          let al = (o.gate ? (front ? 0.5 : 0.36) : front ? 0.42 : 0.32) * tw * others * hot;
          let fill = o.gate ? (sys.gate && sys.gate.pending > 0 ? '#f2c14e' : '#8a7a58') : '#b4beeb';
          if (!o.gate && tints.length) {
            let best = Infinity;
            let col: RGB | null = null;
            for (const p of tints) {
              const d = Math.hypot(p.at.x - x, p.at.y - y);
              if (d < best) {
                best = d;
                col = p.c;
              }
            }
            if (col && best < RR) {
              const w = Math.pow(1 - best / RR, 1.15);
              fill = `rgb(${Math.round(base[0] + (col[0] - base[0]) * w)},${Math.round(base[1] + (col[1] - base[1]) * w)},${Math.round(base[2] + (col[2] - base[2]) * w)})`;
              al *= 1 + 2.4 * w;
            }
          }
          b.globalAlpha = alpha01(Math.min(1, al));
          b.fillStyle = fill;
          const sz = front ? 0.8 : 0.7;
          b.fillRect(x - sz / 2, y - sz / 2, sz, sz);
        }
      });
      b.globalAlpha = 1;
    }

    const gateA = -0.12 * Math.PI * 2;
    const gateOrbit = sys.orbits.find((o) => o.gate);
    const gatePos = gateOrbit ? { x: O.x + Math.cos(gateA) * gateOrbit.r * S, y: O.y + Math.sin(gateA) * gateOrbit.r * S * tilt } : null;

    const kShrink = Math.max(0.3, k) * (this.narrow ? 0.85 : 1);
    if (others > 0) this.drawLinks(sys, placed, sunPos, 15 * q, gatePos, kShrink, others);

    const order = shown.filter((p) => placed.has(p.id) && !(zf > 0 && p.id === this.focusId)).sort((a, b2) => placed.get(a.id)!.z - placed.get(b2.id)!.z);
    for (const p of order) {
      const pos = placed.get(p.id)!;
      const ctx = pos.z < 0 ? b : f;
      const dimmed = !!this.filter && groupOf(p.tone) !== this.filter;
      const st = this.states.get(p.id);
      const r = this.drawPlanet(ctx, p, pos, sunPos, kShrink, (dimmed ? others * 0.22 : others) * (st ? this.hopFade(st) : 1));
      this.hits.planets.set(p.id, { x: pos.x * K, y: pos.y * K, r: r * K, z: pos.z });
    }
    if (others > 0) this.drawHops(sys, placed, O, S, tilt, others);
    this.drawSun(sunPos, q, alpha, sys);
    this.hits.sun = { x: sunPos.x * K, y: sunPos.y * K, r: 22 * q * K, z: 0 };
    if (gatePos && others > 0) {
      this.drawGate(gatePos, sys.gate!.pending > 0, others);
      this.hits.gate = { x: gatePos.x * K, y: gatePos.y * K, r: 10, z: 0 };
    }
    // focus planet's system position for the close-up flight
    const fp = this.focusId ? placed.get(this.focusId) : undefined;
    this.focusFrom = fp ? { x: fp.x, y: fp.y, r: fp.r * kShrink } : null;
    this.sunNow = sunPos;
    this.layoutSystemTags({ ...sys, planets: shown }, placed, sunPos, q, gatePos, O, tagAlpha > 0 && others > 0);
  }

  /**
   * Agent connections, link style 5 (brief-31): on the back canvas (behind the planets, the sun and the tags).
   * brief-30 §43 (softer): every line = dashed [3,5] 1 px in the sender's status colour (α .24) + an arrowhead (α .5)
   * 8 px before the receiver. No travelling pulse rings — direction is the arrowhead, "handing over" is the tag's chip word.
   * Hover / keyboard focus lights the lines touching that body (α .55, 1.4 px, arrowhead .8) and dims the rest to 35 %;
   * the status filter dims lines touching filtered-out planets to 22 %.
   * Sizes are CSS px (÷K: the canvas is in logical px).
   */
  private drawLinks(sys: SystemModel, placed: Map<string, Placed>, sun: { x: number; y: number }, sunR: number, gate: { x: number; y: number } | null, kShrink: number, alpha: number) {
    if (!sys.links.length) return;
    const b = this.bctx;
    const sunId = sys.sun?.id;
    const end = (id: string): { x: number; y: number; r: number; tone: Tone } | undefined => {
      if (id === GATE_END) return gate ? { x: gate.x, y: gate.y, r: 4, tone: 'wait' } : undefined;
      if (id === sunId) return { x: sun.x, y: sun.y, r: sunR, tone: sys.sun!.tone };
      const pos = placed.get(id);
      const p = pos && (this.states.get(id)?.shown ?? sys.planets.find((x) => x.id === id));
      return pos && p ? { x: pos.x, y: pos.y, r: pos.r * kShrink * (0.8 + 0.2 * (pos.z + 1) / 2), tone: p.tone } : undefined;
    };
    const hotId = this.kbdKey ?? (this.hoverKey?.startsWith('p:') || this.hoverKey?.startsWith('s:') ? this.hoverKey.slice(2) : this.hoverKey === 'gate' ? GATE_END : null);
    const px = 1 / K;
    sys.links.forEach((l) => {
      const A = end(l.from);
      const B = end(l.to);
      if (!A || !B) return;
      const dx = B.x - A.x;
      const dy = B.y - A.y;
      const len = Math.hypot(dx, dy);
      if (len < 1) return;
      const hot = !!hotId && (l.from === hotId || l.to === hotId);
      const filtered = !!this.filter && ((l.from !== GATE_END && groupOf(A.tone) !== this.filter) || (l.to !== GATE_END && groupOf(B.tone) !== this.filter));
      const k = alpha * (hotId && !hot ? 0.35 : 1) * (filtered ? 0.22 : 1);
      if (k <= 0.002) return;
      // the Master's lines are its "planning" blue
      const tone: Tone = l.from === sunId && l.tone === 'work' ? 'think' : l.tone;
      const [r, g, bl] = rgb(TONE_HEX[tone]);
      const col = (a: number) => `rgba(${r},${g},${bl},${alpha01(a * k)})`;
      b.strokeStyle = col(hot ? 0.55 : 0.24);
      b.lineWidth = (hot ? 1.4 : 1) * px;
      b.setLineDash([3 * px, 5 * px]);
      b.beginPath();
      b.moveTo(A.x, A.y);
      b.lineTo(B.x, B.y);
      b.stroke();
      b.setLineDash([]);
      // arrowhead: 8 px before the receiver's edge, 8 px long, ±0.5 rad
      const ang = Math.atan2(dy, dx);
      const back = B.r + 8 * px;
      if (back < len - 4 * px) {
        const tx = B.x - Math.cos(ang) * back;
        const ty = B.y - Math.sin(ang) * back;
        b.fillStyle = col(hot ? 0.8 : 0.5);
        b.beginPath();
        b.moveTo(tx, ty);
        b.lineTo(tx - Math.cos(ang - 0.5) * 8 * px, ty - Math.sin(ang - 0.5) * 8 * px);
        b.lineTo(tx - Math.cos(ang + 0.5) * 8 * px, ty - Math.sin(ang + 0.5) * 8 * px);
        b.fill();
      }
    });
  }

  private focusFrom: { x: number; y: number; r: number } | null = null;
  private sunNow: { x: number; y: number } = { x: 0, y: 0 };

  /** one planet → sprite → drawImage at a fractional position. Returns the drawn body radius (logical px) */
  private drawPlanet(ctx: CanvasRenderingContext2D, p: Planet, pos: Placed, sun: { x: number; y: number }, kShrink: number, alpha: number): number {
    const g = this.spr;
    const c = SPR / 2;
    const zf = (pos.z + 1) / 2;
    const sc = 0.8 + 0.2 * zf;
    const r = Math.max(1, Math.round(p.r * sc * kShrink));
    const t = this.T;
    g.clearRect(0, 0, SPR, SPR);
    if (p.tone === 'wait') {
      const ph = this.reduced ? 0.45 : (t * 1.1) % 1;
      ringPx(g, c, c, r + 3 + ph * 7, `rgba(242,193,78,${alpha01((1 - ph) * 0.7)})`);
    }
    if (p.tone === 'err') {
      for (let k = 0; k < 6; k++) {
        const da = t * 0.9 + k * 1.05;
        g.fillStyle = k % 2 ? '#ff8f80' : '#a2503c';
        g.fillRect(Math.round(c + Math.cos(da) * (r + 4 + (k % 3))), Math.round(c + Math.sin(da) * (r + 3)), 1, 1);
      }
    }
    const pal = PLANET_PALETTES[p.palette]!;
    const sp = sphere(pal, r, sun.x - pos.x, sun.y - pos.y, p.palette % 3 === 0 ? 7 : 0, 1 - zf, this.reduced ? undefined : this.T * 0.2 + p.seat);
    g.drawImage(sp.canvas, c - sp.r, c - sp.r);
    const col = TONE_HEX[p.tone];
    ringPx(g, c, c, r + 2, 'rgba(255,255,255,.08)');
    // brief-34 §3-9: a just-added agent keeps a green border until its first task ends (static — no motion)
    if (p.fresh) ringPx(g, c, c, r + 4, TONE_HEX.work);
    if (p.progress !== undefined && p.progress > 0) ringPx(g, c, c, r + 2, col, 0, p.progress);
    else ringPx(g, c, c, r + 2, col, 0, 1, 6);
    if (p.tone === 'work' && !this.reduced) {
      const ma = t * 1.4;
      g.fillStyle = '#d6dbea';
      g.fillRect(Math.round(c + Math.cos(ma) * (r + 6)), Math.round(c + Math.sin(ma) * (r + 6) * 0.5), 1, 1);
    }
    if (this.kbdKey === p.id) ringPx(g, c, c, r + 5, '#ffffff');
    else if (this.hoverKey === `p:${p.id}`) {
      ringPx(g, c, c, r + 6, 'rgba(255,255,255,.9)');
      ringPx(g, c, c, r + 7, 'rgba(255,255,255,.35)');
    }
    ctx.globalAlpha = alpha;
    ctx.drawImage(g.canvas, pos.x - c, pos.y - c, SPR, SPR);
    ctx.globalAlpha = 1;
    return r;
  }

  private drawSun(at: { x: number; y: number }, q: number, alpha: number, sys: SystemModel) {
    const p = this.buf;
    const { x: cx, y: cy } = at;
    const t = this.T;
    const corona = rgb('#96aaff');
    for (let r = Math.round(46 * q); r > Math.round(10 * q); r--) {
      const a = Math.pow(clamp01(1 - (r - 10 * q) / (36 * q)), 2.2) * 0.55;
      if (!(a > 0.003)) continue;
      const th = BAYER[r % 4]![(r * 3) % 4]!;
      if (th > a * 1.6) continue;
      ringBuf(p, cx, cy, r, corona, a * alpha);
    }
    const ray = rgb('#d2dcff');
    for (let i = 0; i < 16; i++) {
      const ang = (i / 16) * 2 * Math.PI + t * 0.05;
      const len = (6 + ((i * 7) % 5) + (this.reduced ? 0 : Math.sin(t * 1.5 + i) * 2)) * q;
      for (let k = 0; k < len; k++) p.plot(cx + Math.cos(ang) * (17 * q + k), cy + Math.sin(ang) * (17 * q + k), ray, (1 - k / len) * 0.6 * alpha);
    }
    p.blit(sphere(SUN_PAL, Math.round(15 * q), 0, -1), cx, cy, alpha);
    // lead ring (saturn motif): the back half is hidden behind the body. No lead → just the office star
    if (!sys.sun) return;
    const ringFront = rgb('#e9ecff');
    const ringBack = rgb('#8f9ad0');
    for (let i = 0; i < 120; i++) {
      const a = (i / 120) * 2 * Math.PI;
      if (Math.sin(a) < 0 && Math.abs(Math.cos(a)) < 0.62) continue;
      p.plot(cx + Math.cos(a) * 24 * q, cy + Math.sin(a) * 6 * q, Math.sin(a) > 0 ? ringFront : ringBack, alpha);
    }
    // goal progress arc (harness)
    if (sys.goal && sys.goal.total > 0) {
      const done = sys.goal.done / sys.goal.total;
      const blue = rgb('#5b8cff');
      ringBuf(p, cx, cy, 20 * q, blue, alpha, 0, done);
      ringBuf(p, cx, cy, 20 * q, blue, 0.18 * alpha, done, 1, 4);
    }
    if (sys.sun && this.kbdKey === sys.sun.id) {
      ringBuf(p, cx, cy, 27 * q, WHITE, alpha);
      ringBuf(p, cx, cy, 27 * q + 0.6, WHITE, alpha);
    }
  }

  /**
   * merge marker (brief-30 §37 v2, small and plain): 11 buffer px — a 5×5 dark centre, a 16-pixel ring of radius 3
   * lit from the top-left like the planets, four 1 px pylons 5 px out, and one centre pixel that softly blinks
   * (2 rad/s) only while an approval is waiting. No halo, no second ring, no runner light. Still under reduced motion.
   */
  private drawGate(at: { x: number; y: number }, lit: boolean, alpha: number) {
    const p = this.buf;
    const x0 = Math.round(at.x);
    const y0 = Math.round(at.y);
    for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) p.plot(x0 + x, y0 + y, GATE_CORE, alpha);
    for (const [x, y] of GATE_RING) {
      const light = (-x - y) / 3;
      p.plot(x0 + x, y0 + y, light > 0.8 ? GATE_HI : light < -0.8 ? GATE_LO : GATE_MID, alpha);
    }
    for (const [x, y] of [[0, -5], [5, 0], [0, 5], [-5, 0]] as const) p.plot(x0 + x, y0 + y, GATE_MID, alpha);
    const blink = lit && !this.reduced ? 0.775 + 0.225 * Math.sin(this.T * 2) : 1;
    p.plot(x0, y0, GATE_LIGHT, alpha * blink);
    if (this.kbdKey === 'gate') ringBuf(p, at.x, at.y, 8, WHITE, alpha);
  }

  private layoutSystemTags(sys: SystemModel, placed: Map<string, Placed>, sun: { x: number; y: number }, q: number, gate: { x: number; y: number } | null, O: { x: number; y: number }, on: boolean) {
    const rects: TagRect[] = [];
    /** §40-5: tags the crowding rule hides right now — kept out of the layout, only probed for room to come back */
    const parked: TagRect[] = [];
    const tilt = this.tilt();
    const sa = this.safeArea();
    const sunTag = sys.sun ? this.tags.get(`s:${sys.sun.id}`) : undefined;
    const sx = sun.x * K;
    const sy = sun.y * K;
    const sunR = 17 * q * K;
    const hotKey = (key: string) => this.hoverKey === key || (key.startsWith('p:') || key.startsWith('s:') ? this.kbdKey === key.slice(2) : this.kbdKey === key);
    const add = (tg: Tag, r: TagRect) => {
      const hot = r.pri! >= TAG_PRI.hot;
      this.cls(tg, 'mini', !hot && tg.level === 1);
      if (!hot && tg.level === 2) {
        this.show(tg, false);
        parked.push({ ...r, w: tg.fw || tg.w, h: tg.fh || tg.h });
        return;
      }
      this.show(tg, true);
      rects.push(r);
    };
    if (sunTag) {
      if (!on) this.show(sunTag, false);
      else {
        const key = `s:${sys.sun!.id}`;
        sunTag.el.classList.toggle('kbd', this.kbdKey === sys.sun!.id);
        sunTag.el.classList.toggle('hov', this.hoverKey === key);
        this.cls(sunTag, 'on', hotKey(key));
        // §40-4: centred right under the sun (kept inside the safe area)
        const x = Math.max(sa.l, Math.min(sa.r - sunTag.w, sx - sunTag.w / 2));
        add(sunTag, { x, y: sy + 58 * q * K * 0.62 + 14, w: sunTag.w, h: sunTag.h, fixed: true, key, ax: sx, ay: sy, ar: sunR, pri: hotKey(key) ? TAG_PRI.hot : TAG_PRI.master });
      }
    }
    // the sun body and the zoom switch are fixed obstacles
    rects.push({ x: sx - 26 * q * K, y: sy - 18 * q * K, w: 52 * q * K, h: 36 * q * K, fixed: true }, ...this.obstacles());
    const gateTag = this.tags.get('gate');
    if (gateTag) {
      if (!on || !gate) this.show(gateTag, false);
      else {
        gateTag.el.classList.toggle('kbd', this.kbdKey === 'gate');
        gateTag.el.classList.toggle('hov', this.hoverKey === 'gate');
        this.cls(gateTag, 'on', hotKey('gate'));
        add(gateTag, { x: gate.x * K + 16, y: gate.y * K - 60, w: gateTag.w, h: gateTag.h, key: 'gate', ax: gate.x * K, ay: gate.y * K, ar: 8, pri: hotKey('gate') ? TAG_PRI.hot : sys.gate!.pending > 0 ? TAG_PRI.gate : TAG_PRI.rest });
      }
    }
    for (const p of sys.planets) {
      const tg = this.tags.get(`p:${p.id}`);
      const pos = placed.get(p.id);
      if (!tg) continue;
      const hot = this.hoverKey === `p:${p.id}` || this.kbdKey === p.id;
      const visible = on && !!pos && (!sys.dense || p.tone === 'wait' || p.tone === 'err' || hot);
      if (!visible || !pos) {
        this.show(tg, false);
        continue;
      }
      tg.el.classList.toggle('kbd', this.kbdKey === p.id);
      tg.el.classList.toggle('hov', this.hoverKey === `p:${p.id}`);
      this.cls(tg, 'on', hot);
      const dim = !!this.filter && groupOf(p.tone) !== this.filter;
      tg.el.classList.toggle('dimmed', dim);
      if (tg.line) tg.line.style.opacity = tg.faded ? '0.15' : dim ? '0.2' : '';
      const px = pos.x * K;
      const py = pos.y * K;
      let dx = pos.x - O.x;
      let dy = (pos.y - O.y) / tilt;
      const len = Math.hypot(dx, dy) || 1;
      dx /= len;
      dy /= len;
      const dist = (p.r + 16) * K;
      // qa-25 N1 priority: hover / focus > Master > waiting > failing > merge approval > working > sleeping / done
      const pri = tonePri(p.tone, hot);
      add(tg, { x: px + dx * dist + (dx < 0 ? -tg.w : 0), y: py + dy * dist * 0.6 - tg.h / 2 + (dy < 0 ? -16 : 16), w: tg.w, h: tg.h, key: `p:${p.id}`, ax: px, ay: py, ar: (p.r + 2) * K, pri });
      // dense: too many bodies to dodge — tags only avoid each other and the sun
      if (!sys.dense) rects.push({ x: px - (p.r + 3) * K, y: py - (p.r + 3) * K, w: (p.r + 3) * 2 * K, h: (p.r + 3) * 2 * K, fixed: true });
    }
    if (!on) return;
    for (const r of parked) this.keepIn(r, sa);
    this.relax(rects);
    this.crowd(rects, parked);
    for (const r of rects) {
      if (!r.key) continue;
      this.moveTag(this.tags.get(r.key)!, r.x, r.y, !!r.fixed);
    }
    if (!this.reduced) this.avoid(rects);
    for (const r of rects) {
      if (!r.key) continue;
      const tg = this.tags.get(r.key)!;
      if (r.key.startsWith('s:')) this.leaderDown(tg, r.ax!, r.ay!, r.ar!);
      else this.leader(tg, r.ax!, r.ay!, r.ar!);
      this.hits.tagRects.set(r.key, { x: tg.x, y: tg.y, w: tg.w, h: tg.h });
      // hovered / focused tag comes to the front
      tg.el.style.zIndex = tg.el.classList.contains('on') ? '2' : '';
    }
  }

  /**
   * qa-25 N1: tags ease towards their spots, so two can still cross while the planets orbit. Check where they are now
   * (no DOM reads — kept x/y/w/h): a protected tag (Master, waiting, failing) that is crossed snaps to its spot, a lower
   * one fades at once (its planet stays) and comes back 300 ms after it is clear. Opacity / transform writes only.
   */
  private avoid(rects: TagRect[]) {
    const now = performance.now();
    const live = rects.filter((r) => r.key && this.tags.get(r.key)?.shown);
    const boxes = (): TagBox[] =>
      live.map((r) => {
        const tg = this.tags.get(r.key!)!;
        return { key: r.key!, x: tg.x, y: tg.y, w: tg.w, h: tg.h, pri: r.pri ?? 0 };
      });
    let { fade, snap } = avoidPass(boxes());
    if (snap.size) {
      // a snapped tag can land on a lower one: check again where everything is now
      for (const r of live) if (snap.has(r.key!)) this.moveTag(this.tags.get(r.key!)!, r.x, r.y, true);
      ({ fade, snap } = avoidPass(boxes()));
    }
    for (const r of live) {
      const tg = this.tags.get(r.key!)!;
      const hit = fade.has(r.key!) && (r.pri ?? 0) < PROTECTED_PRI;
      if (hit) tg.fadeT = now;
      const faded = hit || (!!tg.faded && now - (tg.fadeT ?? 0) < 300);
      if (faded === !!tg.faded) continue;
      tg.faded = faded;
      tg.el.classList.toggle('faded', faded);
      if (tg.line) tg.line.style.opacity = faded ? '0.15' : tg.el.classList.contains('dimmed') ? '0.2' : '';
    }
  }

  /**
   * §40-5 crowding, after the layout: where two tags keep overlapping (≥ 0.4 s), the lower-priority one steps down —
   * full → name only → hidden (its ring stays; hover brings it back). It steps back up once its bigger box has had room
   * where it is now (hidden: at its first guess) for 2.5 s straight. One step per second at most, so nothing flickers.
   */
  private crowd(rects: TagRect[], parked: TagRect[]) {
    const now = performance.now();
    const live = rects.filter((r) => r.key);
    const hit = (a: { x: number; y: number; w: number; h: number }, b: TagRect) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 1 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 1;
    const down = new Set<TagRect>();
    for (let i = 0; i < live.length; i++)
      for (let j = i + 1; j < live.length; j++) {
        const A = live[i]!;
        const B = live[j]!;
        if (!hit(A, B)) continue;
        const lo = (A.pri ?? 0) < (B.pri ?? 0) ? A : (B.pri ?? 0) < (A.pri ?? 0) ? B : B;
        // Master, waiting and failing tags never shrink (qa-25 N1)
        if ((lo.pri ?? 0) < PROTECTED_PRI) down.add(lo);
      }
    const step = (tg: Tag, d: 1 | -1) => {
      tg.level = (tg.level + d) as 0 | 1 | 2;
      tg.levelT = now;
      tg.hitT = 0;
      tg.clearT = 0;
    };
    for (const r of live) {
      const tg = this.tags.get(r.key!)!;
      if (down.has(r)) {
        tg.clearT = 0;
        tg.hitT ||= now;
        if (tg.level < 2 && now - tg.hitT > 400 && now - tg.levelT > 1000) step(tg, 1);
        continue;
      }
      tg.hitT = 0;
      if (tg.level !== 1) continue;
      const box = { x: r.x, y: r.y, w: Math.max(r.w, tg.fw), h: Math.max(r.h, tg.fh) };
      if (live.some((b) => b !== r && hit(box, b))) tg.clearT = 0;
      else if (!tg.clearT) tg.clearT = now;
      else if (now - tg.clearT > 2500 && now - tg.levelT > 1000) step(tg, -1);
    }
    for (const r of parked) {
      const tg = this.tags.get(r.key!)!;
      if (live.some((b) => hit(r, b))) tg.clearT = 0;
      else if (!tg.clearT) tg.clearT = now;
      else if (now - tg.clearT > 2500 && now - tg.levelT > 1000) step(tg, -1);
    }
  }

  // ─── close-up ─────────────────────────────────────────

  private drawFocus(zf: number) {
    const sys = this.sys;
    const planet = sys && this.focusId ? sys.planets.find((p) => p.id === this.focusId) : undefined;
    const ftag = this.tags.get('focus');
    if (!(zf > 0) || !planet || !this.focusFrom) {
      for (const el of [...this.fileTags, ...this.moonTags]) el.style.display = 'none';
      if (ftag) this.show(ftag, false);
      this.emitAnchor(null);
      return;
    }
    const f = this.fctx;
    const b = this.bctx;
    const t = this.T;
    const from = this.focusFrom;
    const sun = this.sunNow;
    const availW = this.narrow ? this.stage.w : this.stage.w - this.panelW;
    const R0 = Math.max(18, Math.min(52, (this.stage.h / K) * 0.2, (availW / K) * 0.2));
    const target = { x: (this.stage.x + availW * (this.focus?.question && !this.narrow ? 0.4 : 0.5)) / K, y: (this.stage.y + this.stage.h * (this.narrow ? 0.36 : 0.5)) / K };
    const cx = from.x + (target.x - from.x) * zf;
    const cy = from.y + (target.y - from.y) * zf;
    const R = Math.round(from.r + (R0 - from.r) * zf);
    const pal = PLANET_PALETTES[planet.palette]!;
    const col = TONE_HEX[planet.tone];

    // file trail: dots behind the planet (toward the sun side, sloping down), white squares = recent files
    // the trail streams back toward the lower left (where the planet came from). Files sit 40 steps apart:
    // labels end at their dot and run left; the horizontal step shrinks so the longest label stays on the stage
    const files = this.focus?.files ?? [];
    const light = rgb(pal[3]);
    const kOf = (i: number) => 40 + i * 40;
    const left = this.stage.x / K + 8;
    let sx = 1.5;
    files.forEach((fl, i) => {
      const w = (this.fileTag(i).offsetWidth || 220) / K;
      sx = Math.min(sx, (cx - R - 6 - left - w) / kOf(i));
    });
    sx = Math.max(0.25, sx);
    const SY = 0.28;
    for (let k = 1; k < 150; k++) {
      const wig = this.reduced ? 0 : Math.sin(k * 0.08 + t) * 1.5;
      this.buf.plot(cx - R - 6 - k * sx, cy + R * 0.35 + k * SY + wig, light, (1 - k / 150) * 0.6 * zf);
    }
    files.forEach((fl, i) => {
      const k = kOf(i);
      const x = cx - R - 6 - k * sx;
      const y = cy + R * 0.35 + k * SY;
      for (let yy = -1; yy <= 1; yy++) for (let xx = -1; xx <= 1; xx++) this.buf.plot(x + xx, y + yy, rgb('#eef0f6'), zf);
      const el = this.fileTag(i);
      el.style.display = zf > 0.8 ? '' : 'none';
      // no room for the full path: keep the file name (…/coupon.ts)
      const room = (x - 3 - left) * K;
      if (el.dataset.p !== fl.path) {
        el.dataset.p = fl.path;
        el.dataset.short = '';
        el.dataset.k = '';
      }
      const short = el.dataset.short === '1' || (el.offsetWidth > room && fl.path.includes('/'));
      const shown = short ? `…/${fl.path.split('/').pop()}` : fl.path;
      if (el.dataset.k !== shown + fl.ago) {
        el.dataset.k = shown + fl.ago;
        el.dataset.short = short ? '1' : '';
        el.title = fl.path;
        el.replaceChildren(document.createTextNode(shown));
        const em = document.createElement('em');
        em.textContent = `\u00a0· ${agoText(fl.ago)}`;
        el.appendChild(em);
      }
      el.style.transform = `translate(${((x - 3) * K).toFixed(1)}px, ${((y + 3) * K).toFixed(1)}px) translateX(-100%)`;
    });
    for (let i = files.length; i < this.fileTags.length; i++) this.fileTags[i]!.style.display = 'none';

    // moons = subtasks (behind the planet when on the far side)
    const moons = this.focus?.moons ?? [];
    const moonPos = moons.map((m, i) => {
      const an = (this.reduced ? 0 : t * 0.6) + i * 2.1;
      return { m, x: cx + Math.cos(an) * (R + 22), y: cy + Math.sin(an) * (R + 22) * 0.42, z: Math.sin(an) };
    });
    const drawMoon = (mp: (typeof moonPos)[number]) => {
      const sp = sphere(mp.m.done ? MOON_DONE : MOON_OPEN, 3, cx - mp.x, cy - mp.y);
      const ctx = mp.z < 0 ? b : f;
      ctx.globalAlpha = alpha01(zf);
      ctx.drawImage(sp.canvas, mp.x - sp.r, mp.y - sp.r);
      ctx.globalAlpha = 1;
    };
    moonPos.filter((m) => m.z < 0).forEach(drawMoon);

    // the planet: big sprite with the 10-segment work ring
    const g = this.sprBig;
    const c = SPR_BIG / 2;
    g.clearRect(0, 0, SPR_BIG, SPR_BIG);
    if (planet.tone === 'wait') {
      const ph = this.reduced ? 0.4 : (t * 1.1) % 1;
      ringPx(g, c, c, R + 9 + ph * 10, `rgba(242,193,78,${alpha01((1 - ph) * 0.6)})`);
    }
    if (planet.tone === 'err') {
      for (let k = 0; k < 10; k++) {
        const da = t * 0.9 + k * 0.63;
        g.fillStyle = k % 2 ? '#ff8f80' : '#a2503c';
        g.fillRect(Math.round(c + Math.cos(da) * (R + 9 + (k % 3))), Math.round(c + Math.sin(da) * (R + 7)), 1, 1);
      }
    }
    const sp = sphere(pal, R, sun.x - cx, sun.y - cy, planet.palette % 3 === 0 ? 7 : 0, 0, this.reduced ? undefined : this.T * 0.2 + planet.seat);
    g.drawImage(sp.canvas, c - sp.r, c - sp.r);
    const prog = planet.progress;
    const seg = zf > 0.5 ? FOCUS_SEGMENTS : 0;
    if (seg) {
      for (let i = 0; i < seg; i++) {
        const lit = prog !== undefined ? i / seg < prog : !this.reduced && planet.tone === 'work' && i === Math.floor(t * 2) % seg;
        ringPx(g, c, c, R + 5, lit ? col : '#262b3b', i / seg + 0.01, (i + 1) / seg - 0.01);
      }
    } else {
      ringPx(g, c, c, R + 2, col, 0, prog ?? 1, prog === undefined ? 6 : 0);
    }
    if (this.kbdKey === planet.id) ringPx(g, c, c, R + 8, '#ffffff');
    f.drawImage(g.canvas, cx - c, cy - c, SPR_BIG, SPR_BIG);
    moonPos.filter((m) => m.z >= 0).forEach(drawMoon);
    moonPos.forEach((mp, i) => {
      const el = this.moonTag(i);
      const vis = zf > 0.8 && Math.abs(mp.x - cx) > R * 1.05;
      el.style.display = vis ? '' : 'none';
      if (!vis) return;
      const txt = `${mp.m.done ? '✓' : '○'} ${mp.m.title}`;
      if (el.textContent !== txt) el.textContent = txt;
      const left = mp.x < cx;
      el.classList.toggle('left', left);
      el.style.transform = `translate(${((left ? mp.x - 6 : mp.x + 6) * K).toFixed(1)}px, ${((mp.y - 6) * K).toFixed(1)}px)${left ? ' translateX(-100%)' : ''}`;
    });
    for (let i = moons.length; i < this.moonTags.length; i++) this.moonTags[i]!.style.display = 'none';

    // close-up tag above the planet
    this.tagContent('focus', this.groups.f, planet.tone, planet.name, planet.sub);
    const tg = this.tags.get('focus')!;
    this.show(tg, true);
    tg.el.classList.add('focus');
    this.moveTag(tg, cx * K - tg.w / 2, (cy - R - 12) * K - tg.h, true);
    this.emitAnchor(zf >= 0.98 ? { x: cx * K, y: cy * K, r: (R + 6) * K } : null);
  }

  private fileTag(i: number): HTMLDivElement {
    while (this.fileTags.length <= i) {
      const el = document.createElement('div');
      el.className = 'u-ftag';
      this.groups.f.appendChild(el);
      this.fileTags.push(el);
    }
    return this.fileTags[i]!;
  }

  private moonTag(i: number): HTMLDivElement {
    while (this.moonTags.length <= i) {
      const el = document.createElement('div');
      el.className = 'u-ftag moon';
      this.groups.f.appendChild(el);
      this.moonTags.push(el);
    }
    return this.moonTags[i]!;
  }

  private emitAnchor(a: { x: number; y: number; r: number } | null) {
    const p = this.anchor;
    if (!a && !p) return;
    if (a && p && Math.abs(a.x - p.x) < 1 && Math.abs(a.y - p.y) < 1 && Math.abs(a.r - p.r) < 1) return;
    this.anchor = a;
    this.cb.onAnchor?.(a);
  }
}

/** set by the view so file ages use the app's relative-time words */
let agoText: (ms: number) => string = (ms) => `${Math.round(ms / 1000)}s`;
export function setAgoFormatter(fn: (ms: number) => string) {
  agoText = fn;
}

function inside(r: { x: number; y: number; w: number; h: number }, x: number, y: number) {
  return x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
}
