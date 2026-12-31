import { createContext, useContext, useEffect, useRef, useState } from 'react';

/**
 * Dashboard entrance (brief-30 §22): plays each time the Dashboard is entered (mount), ~1 s. Never blocks — any
 * pointer / wheel / key / touch input finishes it at once (the CSS animations stop with the `dh-in` class).
 * Reduced motion: the cards fade (150 ms) and numbers show their final value. Data changes while on the page don't replay it.
 */
/** dev-85: content shows on the first frame (motion only), so the class stays just long enough for the count-up */
export const ENTRANCE_MS = 1000;
const COUNT_MS = 700;

const Entering = createContext(false);
export const EnteringProvider = Entering.Provider;

export function useEntrance(): { entering: boolean; reduced: boolean } {
  const reduced = typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const [entering, setEntering] = useState(true);
  useEffect(() => {
    const stop = () => setEntering(false);
    const id = setTimeout(stop, reduced ? 200 : ENTRANCE_MS);
    const evs = ['pointerdown', 'wheel', 'keydown', 'touchstart'] as const;
    evs.forEach((e) => window.addEventListener(e, stop, { passive: true, capture: true, once: true }));
    return () => {
      clearTimeout(id);
      evs.forEach((e) => window.removeEventListener(e, stop, true));
    };
  }, [reduced]);
  return { entering, reduced };
}

/** the first number in a display string, with its decimals and grouping ("$13.95", "52.2M", "1,204", "38%") */
export function splitNumber(text: string): { pre: string; value: number; decimals: number; grouped: boolean; post: string } | null {
  const m = /-?\d[\d,]*(?:\.(\d+))?/.exec(text);
  if (!m) return null;
  const raw = m[0];
  const value = Number(raw.replace(/,/g, ''));
  if (!Number.isFinite(value)) return null;
  return { pre: text.slice(0, m.index), value, decimals: m[1]?.length ?? 0, grouped: raw.includes(','), post: text.slice(m.index + raw.length) };
}

export function formatPart(v: number, decimals: number, grouped: boolean): string {
  const fixed = v.toFixed(decimals);
  if (!grouped) return fixed;
  const [i, d] = fixed.split('.');
  return `${i!.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${d ? `.${d}` : ''}`;
}

/**
 * A number that counts up from 0 during the entrance (visual only: screen readers get the final text).
 * Plays once per mount and ends on the live text (brief-30 §34-2 fix 3). If the text changes mid-count the label and
 * target follow it at once (qa-19 C2: no stale "2 tasks" that then jumps to "7 done"). The target is read from the
 * live text, never from the in-flight display.
 */
export function Count({ text }: { text: string }) {
  const entering = useContext(Entering);
  const [shown, setShown] = useState<string | null>(null);
  const started = useRef(false);
  const textRef = useRef(text);
  textRef.current = text;
  useEffect(() => {
    if (!entering || started.current) return;
    const parts = splitNumber(textRef.current);
    if (!parts || parts.value === 0) return;
    started.current = true;
    const t0 = performance.now();
    let raf = 0;
    const step = (now: number) => {
      const k = Math.min(1, (now - t0) / COUNT_MS);
      const target = splitNumber(textRef.current);
      if (k >= 1 || !target || target.value === 0) return setShown(null);
      const e = 1 - Math.pow(1 - k, 3);
      setShown(`${target.pre}${formatPart(target.value * e, target.decimals, target.grouped)}${target.post}`);
      raf = requestAnimationFrame(step);
    };
    setShown(`${parts.pre}${formatPart(0, parts.decimals, parts.grouped)}${parts.post}`);
    raf = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(raf);
      // a cancelled run may start again (StrictMode re-runs effects); a finished entrance won't (entering is false)
      started.current = false;
      setShown(null);
    };
  }, [entering]);
  if (shown === null) return <>{text}</>;
  return (
    <>
      <span aria-hidden>{shown}</span>
      <span className="sr-only">{text}</span>
    </>
  );
}
