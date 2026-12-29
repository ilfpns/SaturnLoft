import { useEffect, type RefObject } from 'react';

/**
 * Step glide (brief-30 §20-4): when a layout step changes — the window step (≥ 1100 / 760–1099 / < 760) or a card's
 * container-query step — the items that moved glide from their old place to the new one (FLIP, 240 ms). Plain resizing
 * inside a step doesn't animate; neither does a gutter drag, the entrance, or reduced motion.
 */
const TRACK = '.dh-card, .dh-row > *, .dh-big > *, .dh-bar-row, .cft > div, .dh-week-col, .dh-btns .btn, .dh-item-h > *';
/** the container-query widths used in styles.css (§20-3) */
export const CARD_STEPS = [720, 560, 400, 340, 300, 280] as const;
const CARD_PAD = 36;

export function stepOf(width: number): number {
  return CARD_STEPS.filter((s) => width <= s).length;
}

export function windowStep(w: number): number {
  return w >= 1100 ? 2 : w >= 760 ? 1 : 0;
}

export function useStepFlip(root: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const el = root.current;
    if (!el || typeof ResizeObserver !== 'function') return;
    const reduced = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) return;
    let sig = '';
    let rects = new Map<Element, { x: number; y: number }>();
    let raf = 0;
    const cards = () => [...el.querySelectorAll<HTMLElement>('.dh-card')];
    const minSig = () => cards().map((c) => (c.classList.contains('dh-min') ? 1 : 0)).join('');
    // a minimized card's own width step is meaningless (it's a strip) — count it as a fixed step
    const signature = () => `${windowStep(window.innerWidth)}|${minSig()}|${cards().map((c) => (c.classList.contains('dh-min') ? 'm' : stepOf(c.clientWidth - CARD_PAD))).join(',')}`;
    const rel = (e: Element, base: DOMRect) => {
      const r = e.getBoundingClientRect();
      return { x: r.left - base.left, y: r.top - base.top, w: r.width };
    };
    const snap = () => {
      const base = el.getBoundingClientRect();
      rects = new Map([...el.querySelectorAll(TRACK)].map((e) => [e, rel(e, base)]));
    };
    // no glide during a gutter drag, a minimize / expand (§34 fix: widths animate in px instead) or the entrance
    const busy = () => document.documentElement.classList.contains('dh-resizing') || document.documentElement.classList.contains('dh-minanim') || !!el.closest('.dh-in');
    const check = () => {
      const next = signature();
      if (sig && next !== sig && !busy()) {
        const base = el.getBoundingClientRect();
        for (const e of el.querySelectorAll<HTMLElement>(TRACK)) {
          const a = rects.get(e);
          if (!a) continue;
          const b = rel(e, base);
          const dx = a.x - b.x;
          const dy = a.y - b.y;
          if (b.w === 0 || Math.abs(dx) + Math.abs(dy) < 2) continue;
          e.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 240, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' });
        }
      }
      sig = next;
      snap();
    };
    const ro = new ResizeObserver(check);
    ro.observe(el);
    for (const c of cards()) ro.observe(c);
    // content changes (new rows, data) re-measure without animating
    const mo = new MutationObserver(() => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        for (const c of cards()) ro.observe(c);
        // a class change (minimize) re-renders: compare first so the glide runs
        check();
      });
    });
    mo.observe(el, { childList: true, subtree: true });
    window.addEventListener('resize', check);
    return () => {
      ro.disconnect();
      mo.disconnect();
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', check);
    };
  }, [root]);
}
