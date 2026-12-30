import type { Tone } from '../components/ui.tsx';

/**
 * Project-level tag priority (qa-25 N1): hover / focus > Master > waiting > failing > merge approval > working
 * (tool / thinking) > sleeping / done. Master, waiting and failing tags are protected: they never fade or shrink.
 */
export const TAG_PRI = { hot: 10, master: 9, wait: 8, err: 7, gate: 6, work: 5, rest: 1 } as const;
export const PROTECTED_PRI = TAG_PRI.err;
/** px of slack around a kept tag in the avoid pass */
export const AVOID_MARGIN = 2;

/** a planet tag's priority from its status tone */
export function tonePri(tone: Tone, hot = false): number {
  if (hot) return TAG_PRI.hot;
  if (tone === 'wait') return TAG_PRI.wait;
  if (tone === 'err') return TAG_PRI.err;
  if (tone === 'work' || tone === 'think') return TAG_PRI.work;
  return TAG_PRI.rest;
}

export interface TagBox {
  key: string;
  x: number;
  y: number;
  w: number;
  h: number;
  pri: number;
}

export const boxesHit = (a: Omit<TagBox, 'key' | 'pri'>, b: Omit<TagBox, 'key' | 'pri'>): boolean =>
  Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 1 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 1;

/**
 * One pass over the tags where they really are on screen this frame (they ease towards their layout spot, so two can
 * cross while the planets orbit). Highest priority first: a tag that overlaps one already kept fades if it isn't
 * protected; a protected one snaps to its (already relaxed) layout spot instead. Faded tags don't block others.
 */
export function avoidPass(boxes: readonly TagBox[], margin = AVOID_MARGIN): { fade: Set<string>; snap: Set<string> } {
  const fade = new Set<string>();
  const snap = new Set<string>();
  const kept: TagBox[] = [];
  // a little slack: the kept sizes / eased positions can be a pixel off from what is painted
  const grow = (b: TagBox) => ({ x: b.x - margin, y: b.y - margin, w: b.w + margin * 2, h: b.h + margin * 2 });
  for (const b of [...boxes].sort((p, q) => q.pri - p.pri)) {
    if (!kept.some((k) => boxesHit(grow(k), b))) kept.push(b);
    else if (b.pri >= PROTECTED_PRI) {
      snap.add(b.key);
      kept.push(b);
    } else fade.add(b.key);
  }
  return { fade, snap };
}

/**
 * Two movable tags overlapping in the relax loop: the lower-priority one moves the whole way (along y), equals split it.
 * Returns the y shift for A and for B.
 */
export function pushApart(priA: number, priB: number, sgn: number, mv: number): [number, number] {
  if (priA < priB) return [sgn * (mv + 2), 0];
  if (priB < priA) return [0, -sgn * (mv + 2)];
  return [sgn * (mv / 2 + 1), -sgn * (mv / 2 + 1)];
}
