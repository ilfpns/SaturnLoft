import { describe, expect, it } from 'vitest';
import { computeLayout, MARGIN_X, routeInput, WALK_TOP_Y } from './layout.ts';
import { DESK } from './sprites.ts';
import {
  BREAK_MIN_MS,
  BREAK_SPAN_MS,
  breakDelay,
  canStartTrip,
  MAX_WALKERS,
  pathLength,
  pointAt,
  STAY_MIN_MS,
  stayDelay,
  tripDuration,
  tripState,
  walkFrame,
  walkPath,
  WALK_SPEED,
} from './walk.ts';

const A = (id: string) => ({ id, offline: false });

describe('walkPath', () => {
  it('first-row seat goes straight up to the wall corridor, then to the lounge', () => {
    const path = walkPath({ seat: { x: 50, y: 96 }, corridorY: 60, topY: 60, aisleXs: [8, 344], lounge: { x: 259, y: 60 } });
    expect(path).toEqual([
      { x: 50, y: 96 },
      { x: 50, y: 60 },
      { x: 259, y: 60 },
    ]);
  });

  it('deeper rows walk along their corridor to the nearer side aisle', () => {
    const near = walkPath({ seat: { x: 50, y: 224 }, corridorY: 188, topY: 60, aisleXs: [8, 344], lounge: { x: 259, y: 60 } });
    expect(near.map((p) => p.x)).toEqual([50, 50, 8, 8, 259]);
    const right = walkPath({ seat: { x: 330, y: 224 }, corridorY: 188, topY: 60, aisleXs: [8, 344], lounge: { x: 259, y: 60 } });
    expect(right[2]).toEqual({ x: 344, y: 188 });
    // 가로·세로 선분만
    for (const p of [near, right]) for (let i = 1; i < p.length; i++) expect(p[i]!.x === p[i - 1]!.x || p[i]!.y === p[i - 1]!.y).toBe(true);
  });

  it('routeInput uses the room: corridor right above the row, side margins as aisles', () => {
    const l = computeLayout(Array.from({ length: 9 }, (_, i) => A(`a${i}`)), 4);
    const d = l.desks[5]!; // 둘째 줄
    const r = routeInput(l, d, DESK.charX, 1);
    expect(r.seat).toEqual({ x: d.x + DESK.charX + 8, y: d.y + 32 });
    expect(r.corridorY).toBe(d.y - 4);
    expect(r.topY).toBe(WALK_TOP_Y);
    expect(r.aisleXs).toEqual([MARGIN_X / 2, l.width - MARGIN_X / 2]);
    expect(r.lounge.y).toBe(WALK_TOP_Y);
    expect(r.lounge.x).toBeGreaterThan(l.objects.lounge.x);
    expect(r.lounge.x).toBeLessThan(l.objects.lounge.x + l.objects.lounge.w);
    // 첫 줄은 통로가 곧 벽 앞 통로
    expect(routeInput(l, l.desks[0]!, DESK.charX, 0).corridorY).toBe(WALK_TOP_Y);
  });
});

describe('pointAt / tripState', () => {
  const path = [
    { x: 0, y: 40 },
    { x: 0, y: 0 },
    { x: 30, y: 0 },
  ];

  it('walks along segments with a direction', () => {
    expect(pathLength(path)).toBe(70);
    expect(pointAt(path, 10)).toEqual({ pos: { x: 0, y: 30 }, dir: 'up' });
    expect(pointAt(path, 55)).toEqual({ pos: { x: 15, y: 0 }, dir: 'right' });
    expect(pointAt(path, 999).pos).toEqual({ x: 30, y: 0 });
  });

  it('4 walking frames', () => {
    expect(new Set([0, 3, 6, 9, 12].map(walkFrame))).toEqual(new Set([0, 1, 2, 3]));
  });

  it('out → stay (with coffee) → back (reversed direction) → over', () => {
    const trip = { path, length: 70, startedAt: 1000, stayMs: 5000 };
    const walkMs = (70 / WALK_SPEED) * 1000;
    expect(tripState(trip, 1000 + walkMs / 2)).toMatchObject({ phase: 'out', carrying: false });
    expect(tripState(trip, 1000 + walkMs + 100)).toMatchObject({ phase: 'stay', carrying: true, pos: { x: 30, y: 0 } });
    const back = tripState(trip, 1000 + walkMs + 5000 + 100);
    expect(back).toMatchObject({ phase: 'back', carrying: true, dir: 'left' });
    expect(tripState(trip, 1000 + walkMs * 2 + 5000 - 50).dir).toBe('down');
    expect(tripState(trip, 1000 + tripDuration(trip) + 1)).toMatchObject({ phase: 'over', pos: { x: 0, y: 40 } });
  });
});

describe('break schedule', () => {
  it('waits 30–90 s, deterministic per agent and round', () => {
    const ds = Array.from({ length: 500 }, (_, i) => breakDelay(i * 7919, i % 5));
    for (const d of ds) {
      expect(d).toBeGreaterThanOrEqual(BREAK_MIN_MS);
      expect(d).toBeLessThan(BREAK_MIN_MS + BREAK_SPAN_MS);
    }
    expect(breakDelay(42, 3)).toBe(breakDelay(42, 3));
    expect(breakDelay(42, 3)).not.toBe(breakDelay(42, 4));
    // 고르게 퍼진다
    expect(ds.filter((d) => d < BREAK_MIN_MS + BREAK_SPAN_MS / 2).length).toBeGreaterThan(180);
    expect(ds.filter((d) => d >= BREAK_MIN_MS + BREAK_SPAN_MS / 2).length).toBeGreaterThan(180);
    expect(stayDelay(1, 0)).toBeGreaterThanOrEqual(STAY_MIN_MS);
  });

  it('caps concurrent walkers and never walks with reduced motion', () => {
    expect(canStartTrip(0, false)).toBe(true);
    expect(canStartTrip(MAX_WALKERS - 1, false)).toBe(true);
    expect(canStartTrip(MAX_WALKERS, false)).toBe(false);
    expect(canStartTrip(0, true)).toBe(false);
  });
});
