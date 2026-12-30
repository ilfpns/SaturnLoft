import type { HarnessRuntimeState, HarnessTakeoverStatus } from '@oma/shared';

/**
 * Harness takeover banner (dev-73, plan-11 D77 §9): which state the Tasks lock banner shows. Pure, so it's tested.
 * - moved: this server handed the office over (holder side)
 * - waiting / handing / rejected / no-answer / failed / busy: this server's request
 * - old: the holder is an older SaturnLoft that can't answer (U19) · stale: the holder stopped sending signals
 * - held: a live holder (offer [Take over here])
 */
export type BannerState = 'moved' | 'waiting' | 'handing' | 'rejected' | 'no-answer' | 'failed' | 'busy' | 'old' | 'stale' | 'held' | 'none';

export function bannerState(runtime: Pick<HarnessRuntimeState, 'state' | 'takeover' | 'lockedBy'> | undefined, status: HarnessTakeoverStatus | undefined): BannerState {
  const out = runtime?.takeover?.outgoing ?? status?.takeover?.outgoing;
  if (out) {
    if (out.phase === 'waiting') return out.handAt ? 'handing' : 'waiting';
    if (out.phase === 'handing-over') return 'handing';
    if (out.phase === 'rejected' || out.phase === 'no-answer' || out.phase === 'failed' || out.phase === 'busy') return out.phase;
  }
  if (runtime?.state !== 'locked') return 'none';
  const held = status?.heldBy;
  // holder side after the hand-over: "moved" (with [Take over here] to take it back) while the new holder is alive
  if (runtime.takeover?.moved && !held?.stale) return 'moved';
  if (held?.stale) return 'stale';
  if (held?.oldVersion) return 'old';
  if (held || runtime.lockedBy) return 'held';
  return runtime.takeover?.moved ? 'moved' : 'none';
}

/** seconds left until `at` (0…max: the browser clock ticks once a second, so never show more than the 10 s notice) */
export const secondsLeft = (at: number, now: number, max = 10) => Math.min(max, Math.max(0, Math.ceil((at - now) / 1000)));

/** "last signal" age → { key, n } for tk.secAgo / tk.minAgo */
export function ago(ms: number): { key: 'tk.secAgo' | 'tk.minAgo'; n: number } {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 120 ? { key: 'tk.secAgo', n: s } : { key: 'tk.minAgo', n: Math.round(s / 60) };
}
