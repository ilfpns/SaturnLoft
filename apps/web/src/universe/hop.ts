import type { Tone } from '../components/ui.tsx';
import { TONE_HEX } from './model.ts';

/**
 * Orbit hop (brief-30 §39): a planet that changes orbit flies a short prograde spiral arc to the new orbit.
 * Pure math here (renderer keeps the per-planet state). Seconds and radians.
 */
export const HOP = { base: 0.6, perStep: 0.15, max: 0.9, dth: 0.45, clear: 0.35, extra: 0.45, stagger: 0.12, maxFlying: 4, tail: 0.35, trailN: 44, pulse: 0.32, rmFade: 0.15 } as const;

export interface HopPath {
  /** start time (renderer clock, s) */
  t0: number;
  /** duration (s) */
  D: number;
  /** start / end radius (logical px) */
  r0: number;
  r1: number;
  /** start angle (rad) and the orbit speed the planet keeps while it flies (rad/s) */
  ang0: number;
  w0: number;
  /** extra prograde turn (rad) */
  dth: number;
}

/** ease-in-out cubic */
export function easeIO(k: number): number {
  return k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
}

/** 1 orbit step 750 ms, 2 or more 900 ms */
export function hopDuration(steps: number): number {
  return Math.min(HOP.max, HOP.base + HOP.perStep * Math.max(1, steps));
}

/** position on the arc at progress k (0..1, clamped) */
export function hopAt(h: HopPath, k: number): { R: number; ang: number } {
  const kk = Math.max(0, Math.min(1, k));
  const e = easeIO(kk);
  return { R: h.r0 + (h.r1 - h.r0) * e, ang: h.ang0 + h.w0 * kk * h.D + h.dth * e };
}

/** angular gap in (−π, π] */
export function angGap(a: number, b: number): number {
  return Math.atan2(Math.sin(a - b), Math.cos(a - b));
}

/**
 * Extra prograde turn: 0.45 rad per step, then 0.45 rad more while a body (settled or arriving) would sit within
 * 0.35 rad of the landing spot. The gap is the on-screen chord of the tilted orbit (÷ radius), so the flattened
 * left / right sides of the ellipse need a wider angle than the top and bottom. Bounded: at most 4 extra turns (a crowded orbit must not turn the hop into a fast spin).
 */
export function hopTurn(steps: number, endBase: number, others: readonly number[], tilt = 1): number {
  let dth = HOP.dth * Math.max(1, steps);
  const near = (a: number) => others.some((o) => Math.hypot(Math.cos(a) - Math.cos(o), tilt * (Math.sin(a) - Math.sin(o))) < 2 * Math.sin(HOP.clear / 2));
  for (let i = 0; i < 4 && near(endBase + dth); i++) dth += HOP.extra;
  return dth;
}

/** trail colour = the new status colour (resting uses a lightened grey so it reads on the dark sky) */
export function hopColor(tone: Tone): string {
  return tone === 'rest' || tone === 'done' ? '#b8c0d4' : TONE_HEX[tone];
}
