/**
 * Guided tour engine (onb-4) — pure functions, no React / DOM.
 * Placement follows .herdr/design/tour-notes.md: 6 px cut-out padding, 12 px gap, 12 px viewport margin,
 * desktop side order right → bottom → left → top (planets: the side away from the sun first), never covering the target;
 * narrow screens (and desktop when nothing fits) dock the bubble as a sheet. Arrow ≥ 16 px from the bubble corners.
 */

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface Size {
  w: number;
  h: number;
}
export type Side = 'right' | 'bottom' | 'left' | 'top';

export interface Placement {
  /** `sheet-bottom` / `sheet-top`: docked full width (phone, or nothing fits); `center`: no target */
  kind: Side | 'sheet-bottom' | 'sheet-top' | 'center';
  x: number;
  y: number;
  w: number;
  /** arrow: which bubble edge it sits on and its offset along that edge (px from the bubble's left / top). none for center */
  arrow?: { edge: 'left' | 'right' | 'top' | 'bottom'; at: number };
}

export const CUT_PAD = 6;
export const GAP = 12;
export const MARGIN = 12;
export const ARROW_INSET = 16;
/** narrow = docked sheet (tour-notes §5; the approved prototype docks at ≤ 720 px) */
export const NARROW_MAX = 720;

export const clamp = (v: number, lo: number, hi: number): number => (hi < lo ? lo : Math.min(hi, Math.max(lo, v)));

/** the spotlight hole: target + padding */
export function cutout(t: Rect, pad = CUT_PAD): Rect {
  return { x: t.x - pad, y: t.y - pad, w: t.w + pad * 2, h: t.h + pad * 2 };
}

export interface Hole extends Rect {
  r: number;
}

/**
 * One element of a stop (design update "the spotlight hugs the real shape"): its box and its own corner radius
 * (CSS border-radius in px), or a circle (planets, the sun).
 */
export interface Part {
  rect: Rect;
  radius?: number;
  circle?: boolean;
  /** this part's own hole padding (else the step's) */
  pad?: number;
}

/** the hole for one part: radius = its own radius + pad; round elements (radius ≥ half the short side) stay circles / pills */
export function holeOfPart(p: Part, stepPad = 4): Hole {
  const pad = p.pad ?? stepPad;
  const t = p.rect;
  if (p.circle) {
    const d = Math.max(t.w, t.h) + pad * 2;
    return { x: t.x + t.w / 2 - d / 2, y: t.y + t.h / 2 - d / 2, w: d, h: d, r: d / 2 };
  }
  const w = t.w + pad * 2;
  const h = t.h + pad * 2;
  const br = p.radius ?? 0;
  const round = br >= Math.min(t.w, t.h) / 2 - 0.5;
  return { x: t.x - pad, y: t.y - pad, w, h, r: round ? Math.min(w, h) / 2 : br + pad };
}

/** the box around all holes (bubble placement) */
export function unionHoles(holes: readonly Hole[]): Rect | null {
  return union(holes);
}

/**
 * One frame of the morph between two sets of holes: index to index; holes without a partner grow from (or shrink into)
 * the center of the other set's first hole. Zero-size holes are dropped.
 */
export function morphHoles(from: readonly Hole[], to: readonly Hole[], k: number): Hole[] {
  const point = (h: Hole | undefined): Hole => (h ? { x: h.x + h.w / 2, y: h.y + h.h / 2, w: 0, h: 0, r: 0 } : { x: 0, y: 0, w: 0, h: 0, r: 0 });
  const n = Math.max(from.length, to.length);
  const out: Hole[] = [];
  for (let i = 0; i < n; i++) {
    const a = from[i] ?? point(to[0] ?? from[0]);
    const b = to[i] ?? point(from[0] ?? to[0]);
    const h = tweenHole(a, b, k);
    if (h.w > 0.5 && h.h > 0.5) out.push(h);
  }
  return out;
}

/** ease-out quart, the prototype's 320 ms morph curve */
export const easeOut = (k: number): number => 1 - Math.pow(1 - clamp(k, 0, 1), 4);

/** one frame of the hole morph */
export function tweenHole(from: Hole, to: Hole, k: number): Hole {
  const e = easeOut(k);
  const mix = (a: number, b: number) => a + (b - a) * e;
  return { x: mix(from.x, to.x), y: mix(from.y, to.y), w: mix(from.w, to.w), h: mix(from.h, to.h), r: mix(from.r, to.r) };
}

/** union of several rects (a step can point at two buttons at once) */
export function union(rects: readonly Rect[]): Rect | null {
  if (!rects.length) return null;
  const x = Math.min(...rects.map((r) => r.x));
  const y = Math.min(...rects.map((r) => r.y));
  const r = Math.max(...rects.map((q) => q.x + q.w));
  const b = Math.max(...rects.map((q) => q.y + q.h));
  return { x, y, w: r - x, h: b - y };
}

/** a rect worth pointing at: some size, and at least partly on screen */
export function visibleRect(r: Rect | null | undefined, vp: Size): r is Rect {
  return !!r && r.w > 1 && r.h > 1 && r.x + r.w > 0 && r.y + r.h > 0 && r.x < vp.w && r.y < vp.h;
}

const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** side order: the default, or for a planet the side facing away from the sun first */
export function sideOrder(target: Rect, avoid?: { x: number; y: number }): Side[] {
  const base: Side[] = ['right', 'bottom', 'left', 'top'];
  if (!avoid) return base;
  const cx = target.x + target.w / 2 - avoid.x;
  const cy = target.y + target.h / 2 - avoid.y;
  const away: Side = Math.abs(cx) >= Math.abs(cy) ? (cx >= 0 ? 'right' : 'left') : cy >= 0 ? 'bottom' : 'top';
  return [away, ...base.filter((s) => s !== away)];
}

/**
 * Where the bubble goes. `target` null → centered, no arrow.
 * Narrow viewports dock a sheet (bottom, or top when the target sits in the lower part so the sheet never covers it).
 */
export function placeBubble(
  target: Rect | null,
  bubble: Size,
  vp: Size,
  opts: { narrow?: boolean; avoid?: { x: number; y: number }; sheet?: 'top' | 'bottom'; aim?: Rect } = {},
): Placement {
  if (!target) {
    const w = Math.min(bubble.w, vp.w - MARGIN * 2);
    return { kind: 'center', x: Math.round((vp.w - w) / 2), y: Math.round(clamp((vp.h - bubble.h) / 2, MARGIN, vp.h - bubble.h - MARGIN)), w };
  }
  const cut = cutout(target);
  // the arrow points at the first element (a planet, not its tag); the bubble keeps clear of all of them
  const aim = opts.aim ?? cut;
  const cx = aim.x + aim.w / 2;
  const cy = aim.y + aim.h / 2;
  const sheet = (): Placement => {
    const w = vp.w - MARGIN * 2;
    // prototype: the sheet docks to the top when the target's center is in the lower half
    const top = opts.sheet ? opts.sheet === 'top' : cy > vp.h / 2;
    const arrowAt = clamp(cx - MARGIN, ARROW_INSET, w - ARROW_INSET);
    const y = top ? MARGIN : vp.h - bubble.h - MARGIN;
    // the arrow only when the sheet leaves the target uncovered (prototype)
    const covers = overlaps({ x: MARGIN, y, w, h: bubble.h }, cut);
    const arrow = covers ? undefined : { edge: (top ? 'bottom' : 'top') as 'bottom' | 'top', at: Math.round(arrowAt) };
    return { kind: top ? 'sheet-top' : 'sheet-bottom', x: MARGIN, y, w, ...(arrow ? { arrow } : {}) };
  };
  if (opts.narrow || opts.sheet) return sheet();

  const w = bubble.w;
  const h = bubble.h;
  for (const side of sideOrder(target, opts.avoid)) {
    let x: number;
    let y: number;
    if (side === 'right' || side === 'left') {
      x = side === 'right' ? cut.x + cut.w + GAP : cut.x - GAP - w;
      y = clamp(cy - h / 2, MARGIN, vp.h - h - MARGIN);
    } else {
      y = side === 'bottom' ? cut.y + cut.h + GAP : cut.y - GAP - h;
      x = clamp(cx - w / 2, MARGIN, vp.w - w - MARGIN);
    }
    const box = { x, y, w, h };
    const inside = x >= MARGIN && y >= MARGIN && x + w <= vp.w - MARGIN && y + h <= vp.h - MARGIN;
    if (!inside || overlaps(box, cut)) continue;
    const arrow =
      side === 'right' || side === 'left'
        ? { edge: (side === 'right' ? 'left' : 'right') as 'left' | 'right', at: clamp(cy - y, ARROW_INSET, h - ARROW_INSET) }
        : { edge: (side === 'bottom' ? 'top' : 'bottom') as 'top' | 'bottom', at: clamp(cx - x, ARROW_INSET, w - ARROW_INSET) };
    return { kind: side, x: Math.round(x), y: Math.round(y), w, arrow: { edge: arrow.edge, at: Math.round(arrow.at) } };
  }
  // nothing fits without covering the target: a sheet, even on desktop (tour-notes §8)
  return sheet();
}

// ─── steps ─────────────────────────────────────────────────

/** a step whose target is missing: shown centered (no cut-out, "you'll see … here later"), or skipped */
export interface StepLike {
  id: string;
  /** skip instead of the centered "later" bubble when the target is missing */
  skipIfMissing?: boolean;
}

/**
 * The next step to show from `from` in direction `dir`, skipping missing targets that ask to be skipped.
 * null = past either end. `has(i)` says whether step i's target is on screen (or will be after its preparation).
 */
export function nextShown(steps: readonly StepLike[], from: number, dir: 1 | -1, has: (i: number) => boolean): number | null {
  for (let i = from + dir; i >= 0 && i < steps.length; i += dir) {
    if (!steps[i]!.skipIfMissing || has(i)) return i;
  }
  return null;
}

// ─── persistence (this browser only) ───────────────────────

export const TOUR_KEY = 'oma.tour';
/** tour-notes §6: one key per tip */
export const TIP_PREFIX = 'u.tips.';

export interface TourState {
  step: number;
  /** finished or skipped: it never starts by itself again */
  closed?: 'done' | 'skipped';
}

interface Read {
  getItem(key: string): string | null;
}
interface Write {
  setItem(key: string, value: string): void;
}

export function readTour(store: Read | undefined, steps: number): TourState | null {
  try {
    const raw = store?.getItem(TOUR_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<TourState>;
    if (!v || typeof v !== 'object') return null;
    const step = typeof v.step === 'number' && Number.isFinite(v.step) ? clamp(Math.trunc(v.step), 0, steps - 1) : 0;
    return { step, ...(v.closed === 'done' || v.closed === 'skipped' ? { closed: v.closed } : {}) };
  } catch {
    return null;
  }
}

export function writeTour(store: Write | undefined, s: TourState): void {
  try {
    store?.setItem(TOUR_KEY, JSON.stringify(s));
  } catch {
    // storage blocked: this session only
  }
}

/** keys an earlier SaturnLoft visit leaves behind (onb-1): someone who used the app before isn't a first-timer */
export const PRIOR_USE_KEYS = ['oma.lastOffice', 'oma.firstRunDone', 'oma.firstRunHidden', 'oma.gettingStartedHidden', 'oma.mainAgent', 'oma.officeView', 'oma.welcome'] as const;

/**
 * Start the tour by itself on this launch? Only on a real first launch on the laptop (onb-1 rules): nothing saved,
 * no sign of earlier use of this app, no deep link the user asked for. Agents on the computer don't matter.
 */
export function shouldAutoTour(store: Read | undefined, hash: string, remote: boolean): boolean {
  if (remote) return false;
  if (!/^#?\/?(office|lobby)?\/?$/.test(hash)) return false;
  try {
    if (store?.getItem(TOUR_KEY)) return false;
    return !PRIOR_USE_KEYS.some((k) => store?.getItem(k) != null);
  } catch {
    return false;
  }
}

/** resume an unfinished tour after a reload (started, not closed) */
export function resumeStep(store: Read | undefined, steps: number): number | null {
  const s = readTour(store, steps);
  return s && !s.closed ? s.step : null;
}

export function tipSeen(store: Read | undefined, id: string): boolean {
  try {
    return store?.getItem(TIP_PREFIX + id) === '1';
  } catch {
    return true; // can't remember it: don't nag
  }
}

export function markTip(store: Write | undefined, id: string): void {
  try {
    store?.setItem(TIP_PREFIX + id, '1');
  } catch {
    // this session only
  }
}

/** the bubble's box for a placement */
export function bubbleBox(p: Placement, bubble: Size): Rect {
  return { x: p.x, y: p.y, w: p.kind.startsWith('sheet') ? p.w : bubble.w, h: bubble.h };
}

/**
 * A tip never covers its target or an open card's primary button (tour-notes §6): try the normal place, then both docked
 * sheets; null = nowhere right now (the tip waits).
 */
export function placeTip(target: Rect, bubble: Size, vp: Size, keepClear: readonly Rect[], narrow: boolean): Placement | null {
  const tries: Placement[] = [placeBubble(target, bubble, vp, { narrow }), placeBubble(target, bubble, vp, { sheet: 'bottom' }), placeBubble(target, bubble, vp, { sheet: 'top' })];
  const cut = cutout(target);
  for (const p of tries) {
    const box = bubbleBox(p, bubble);
    if (overlaps(box, cut) || keepClear.some((r) => overlaps(box, r))) continue;
    return p;
  }
  return null;
}

/** the one tip to show now: the first candidate on screen that wasn't seen (and none while the tour runs) */
export function pickTip(candidates: readonly string[], seen: (id: string) => boolean, tourActive: boolean): string | null {
  if (tourActive) return null;
  return candidates.find((id) => !seen(id)) ?? null;
}
