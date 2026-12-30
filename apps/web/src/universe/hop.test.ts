import { describe, expect, it } from 'vitest';
import { angGap, easeIO, HOP, hopAt, hopColor, hopDuration, hopTurn, type HopPath } from './hop.ts';

describe('orbit hop (brief-30 §39)', () => {
  it('1 step takes 750 ms, 2 or more 900 ms', () => {
    expect(hopDuration(1)).toBeCloseTo(0.75);
    expect(hopDuration(2)).toBeCloseTo(0.9);
    expect(hopDuration(3)).toBeCloseTo(0.9);
  });
  it('ease-in-out cubic ends at 0, ½, 1', () => {
    expect(easeIO(0)).toBe(0);
    expect(easeIO(0.5)).toBeCloseTo(0.5);
    expect(easeIO(1)).toBe(1);
  });
  it('spirals prograde: keeps turning at its orbit speed plus the extra turn, radius eased', () => {
    const h: HopPath = { t0: 0, D: 0.75, r0: 186, r1: 78, ang0: 1, w0: 0.2, dth: 0.45 };
    expect(hopAt(h, 0)).toEqual({ R: 186, ang: 1 });
    const end = hopAt(h, 1);
    expect(end.R).toBe(78);
    expect(end.ang).toBeCloseTo(1 + 0.2 * 0.75 + 0.45);
    // continuous: small k steps never move far
    let prev = hopAt(h, 0);
    for (let i = 1; i <= 60; i++) {
      const q = hopAt(h, i / 60);
      const d = Math.hypot(Math.cos(q.ang) * q.R - Math.cos(prev.ang) * prev.R, Math.sin(q.ang) * q.R - Math.sin(prev.ang) * prev.R);
      expect(d).toBeLessThan(8);
      prev = q;
    }
  });
  it('clears a body sitting at the landing spot', () => {
    expect(hopTurn(1, 0, [])).toBeCloseTo(HOP.dth);
    expect(hopTurn(2, 0, [])).toBeCloseTo(HOP.dth * 2);
    // a body right where it would land → .45 rad further
    expect(hopTurn(1, 0, [HOP.dth + 0.1])).toBeCloseTo(HOP.dth + HOP.extra);
    // far away → unchanged
    expect(hopTurn(1, 0, [3])).toBeCloseTo(HOP.dth);
    expect(Math.abs(angGap(0.1, 2 * Math.PI))).toBeCloseTo(0.1);
    // still too close after one extra turn → keeps going
    expect(hopTurn(1, 0, [HOP.dth + 0.1, HOP.dth + HOP.extra + 0.1])).toBeCloseTo(HOP.dth + 2 * HOP.extra);
    // tilted orbit: on the flattened side a 0.5 rad gap is still on top of each other on screen
    expect(hopTurn(1, Math.PI - HOP.dth, [Math.PI + 0.5], 0.34)).toBeGreaterThan(HOP.dth);
    expect(hopTurn(1, Math.PI - HOP.dth, [Math.PI + 0.5], 1)).toBeCloseTo(HOP.dth);
  });
  it('trail colour is the new status colour (rest lightened)', () => {
    expect(hopColor('work')).toBe('#6fcf6a');
    expect(hopColor('rest')).toBe('#b8c0d4');
  });
});
