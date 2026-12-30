import { visibleRect, type Part, type Rect, type Size } from './engine.ts';

/**
 * Tour targets (onb-4/onb-5): real elements carry `data-tour="name"` (or are found by a CSS selector); things drawn on
 * the canvas (the sun, planets) register a getter here by name ("@sun", "@planet").
 * Design update "hug the real shape": a target is a list of parts, one hole each, in the element's own shape.
 */
export interface TargetShape {
  parts: Part[];
  /** a point the bubble should stay away from (the sun, for planets) */
  avoid?: { x: number; y: number };
}

const getters = new Map<string, () => TargetShape | null>();

export function registerTourTarget(name: string, get: () => TargetShape | null): () => void {
  getters.set(name, get);
  return () => {
    if (getters.get(name) === get) getters.delete(name);
  };
}

/** one way to find a step's target */
export interface TargetAlt {
  /** CSS selector (e.g. `[data-tour~="handoff"]`) or a registered getter name starting with "@" */
  find: string;
  /** the parts inside the found element that get their own holes (e.g. each status chip); default: the element itself */
  parts?: string;
  /** hole padding (design: 3–4 px; a panel 0) */
  pad?: number;
  /**
   * a part inside the found element that comes first, when it is there: the arrow aims at it and a phone sheet docks
   * away from it (qa-29 N8: the panel stop's "Talk to Master" button, which its copy names)
   */
  first?: { sel: string; pad?: number };
}

const viewport = (): Size => ({ w: window.innerWidth, h: window.innerHeight });

function shown(el: Element, decorative = false): Rect | null {
  const r = el.getBoundingClientRect();
  const rect = { x: r.left, y: r.top, w: r.width, h: r.height };
  if (!visibleRect(rect, viewport())) return null;
  const cs = getComputedStyle(el);
  if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) return null;
  // inside something hidden from everyone (a closed drawer, an inactive view). Not [inert]: the tour itself makes the
  // app inert while it runs (prototype), and its targets live there
  if (!decorative && el.closest('[aria-hidden="true"]')) return null;
  return rect;
}

/**
 * an element as a part: its box and its own corner radius (px; a % radius is resolved against the short side).
 * `decorative`: it sits in an aria-hidden layer on purpose (the universe's planet tags)
 */
export function partOf(el: Element, decorative = false): Part | null {
  const rect = shown(el, decorative);
  if (!rect) return null;
  const raw = getComputedStyle(el).borderTopLeftRadius;
  const n = parseFloat(raw) || 0;
  const radius = raw.endsWith('%') ? (Math.min(rect.w, rect.h) * n) / 100 : n;
  return { rect, radius };
}

/** the first alternative that is on screen now, and which one it was */
export function resolveTarget(alts: readonly TargetAlt[]): { shape: TargetShape; alt: number } | null {
  for (let i = 0; i < alts.length; i++) {
    const a = alts[i]!;
    if (a.find.startsWith('@')) {
      const s = getters.get(a.find)?.();
      if (s && s.parts.length && s.parts.some((p) => visibleRect(p.rect, viewport()))) return { shape: s, alt: i };
      continue;
    }
    for (const el of document.querySelectorAll(a.find)) {
      if (!shown(el)) continue;
      const parts = (a.parts ? [...el.querySelectorAll(a.parts)] : [el]).flatMap((p) => partOf(p) ?? []);
      const lead = a.first ? el.querySelector(a.first.sel) : null;
      const leadPart = lead ? partOf(lead) : null;
      if (leadPart && parts.length) parts.unshift(a.first!.pad === undefined ? leadPart : { ...leadPart, pad: a.first!.pad });
      if (parts.length) return { shape: { parts }, alt: i };
    }
  }
  return null;
}
