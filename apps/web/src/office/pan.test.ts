import { describe, expect, it } from 'vitest';
import { clampPan, revealDelta, wheelDelta } from './pan.ts';
import { stationFit } from './station.ts';

describe('office pan (narrow screens)', () => {
  it('the station overflows horizontally at 1024 (scale never drops below 2), so it must pan', () => {
    const fit = stationFit(1024, 720, 4);
    expect(fit.scale).toBe(2);
    expect(fit.width * fit.scale).toBeGreaterThan(1024);
  });

  it('clamps to [0, max] on both axes', () => {
    expect(clampPan({ x: -5, y: 50 }, { x: 200, y: 0 })).toEqual({ x: 0, y: 0 });
    expect(clampPan({ x: 500, y: 10 }, { x: 200, y: 40 })).toEqual({ x: 200, y: 10 });
  });

  it('vertical wheel pans sideways when only the width overflows', () => {
    expect(wheelDelta({ deltaX: 0, deltaY: 120, shiftKey: false }, { x: 200, y: 0 })).toEqual({ x: 120, y: 0 });
  });
  it('keeps vertical wheel vertical when the station is also taller; trackpad deltaX and Shift+wheel go sideways', () => {
    expect(wheelDelta({ deltaX: 0, deltaY: 120, shiftKey: false }, { x: 200, y: 300 })).toEqual({ x: 0, y: 120 });
    expect(wheelDelta({ deltaX: 30, deltaY: 5, shiftKey: false }, { x: 200, y: 300 })).toEqual({ x: 30, y: 5 });
    expect(wheelDelta({ deltaX: 0, deltaY: 120, shiftKey: true }, { x: 200, y: 300 })).toEqual({ x: 120, y: 0 });
  });

  it('reveals a focused hotspot that sits past the right edge (Dashboard rack at x≈1148–1204 on a 1024 screen)', () => {
    expect(revealDelta(1148, 1204, 1024)).toBe(1204 - 1024 + 8);
    expect(revealDelta(-20, 30, 1024)).toBe(-28);
    expect(revealDelta(100, 200, 1024)).toBe(0);
  });
});
