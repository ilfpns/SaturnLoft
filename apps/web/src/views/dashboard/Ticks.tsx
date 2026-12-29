import type { CSSProperties } from 'react';

/**
 * Progress bar v2 (brief-27 §3-8): thin vertical ticks — empty #1d2230, filled #eef0f6 (or a status colour),
 * and the first empty tick #3a4156 marks "you are here". Decorative: the number / word next to it carries the meaning.
 */
export function Ticks({ n, ratio, height, color, radius = 1.5, className = '' }: { n: number; ratio: number | undefined; height: number; color?: string; radius?: number; className?: string }) {
  const on = Math.max(0, Math.min(n, Math.round((ratio ?? 0) * n)));
  return (
    <span className={`ticks ${className}`} style={{ height }} aria-hidden>
      {Array.from({ length: n }, (_, i) => (
        <i key={i} className={i < on ? 'on' : i === on && ratio !== undefined ? 'here' : ''} style={{ borderRadius: radius, ...(i < on && color ? { background: color } : {}), ...(i < on ? ({ '--i': i } as CSSProperties) : {}) }} />
      ))}
    </span>
  );
}
