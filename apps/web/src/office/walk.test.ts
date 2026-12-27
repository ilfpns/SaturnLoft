import { describe, expect, it } from 'vitest';
import { computeStation, DESK_W, routeBetween, type Station } from './station.ts';
import { easeInOut, makeMove, moveState, pathLength, pointAt, reverseMove, WALK_SPEED, type Pt } from './walk.ts';

const axisOnly = (p: Pt[]) => {
  for (let i = 1; i < p.length; i++) expect(p[i]!.x === p[i - 1]!.x || p[i]!.y === p[i - 1]!.y).toBe(true);
};

/** 작업 쪽 가로 이동은 벤치·모니터가 없는 통로에서만 */
function clearOfDesks(st: Station, path: Pt[], own?: number): void {
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!;
    const b = path[i]!;
    if (a.y !== b.y || Math.min(a.x, b.x) >= st.rest.x) continue;
    const x0 = Math.min(a.x, b.x);
    const x1 = Math.max(a.x, b.x);
    for (const o of st.desks) {
      if (o.index === own) continue;
      const hitX = x1 > o.x && x0 < o.x + DESK_W;
      const hitY = a.y > o.y - 36 && a.y < o.y + 20;
      if (hitX && hitY) throw new Error(`crosses desk ${o.index} at y=${a.y}`);
    }
  }
}

describe('routeBetween', () => {
  it('desk → viewport: seat → corridor above the row → aisle → into the rest zone', () => {
    const st = computeStation(3, 2);
    const d = st.desks[4]!;
    const to = { x: st.viewports[0]!.cx, y: st.viewports[0]!.cy - 16 };
    const path = routeBetween(st, { kind: 'desk', desk: 4 }, d.seat, { kind: 'rest', slot: 0 }, to);
    expect(path).toEqual([d.seat, { x: d.seat.x, y: d.corridorY }, { x: st.aisleX, y: d.corridorY }, { x: st.aisleX, y: to.y }, to]);
  });

  it('every desk reaches the door and every rest slot without crossing another desk', () => {
    for (const [cols, rows, vps] of [
      [3, 2, 1],
      [5, 4, 2],
      [8, 7, 3],
    ] as const) {
      const st = computeStation(cols, rows, vps);
      for (const d of st.desks) {
        const out = routeBetween(st, { kind: 'desk', desk: d.index }, d.seat, { kind: 'door' }, st.doorPoint);
        axisOnly(out);
        clearOfDesks(st, out, d.index);
        expect(out[0]).toEqual(d.seat);
        expect(out[out.length - 1]).toEqual(st.doorPoint);
        // 문 쪽 세로 길은 입구 모듈 (작업 모듈 밖)
        for (const p of out.slice(1, -1)) if (p.x < d.seat.x && p.x !== st.doorX) throw new Error('left of the seat off the door lane');
        const back = routeBetween(st, { kind: 'door' }, st.doorPoint, { kind: 'desk', desk: d.index }, d.seat);
        expect(back[back.length - 1]).toEqual(d.seat);
        clearOfDesks(st, back, d.index);
        for (let s = 0; s < st.restCap; s++) {
          const to = { x: st.viewports[Math.floor(s / 3)]!.cx, y: st.floorY + 70 };
          const p = routeBetween(st, { kind: 'desk', desk: d.index }, d.seat, { kind: 'rest', slot: s }, to);
          clearOfDesks(st, p, d.index);
          expect(p[p.length - 1]).toEqual(to);
        }
      }
      expect(st.aisleX).toBeGreaterThan(st.desks[cols - 1]!.x + DESK_W);
      expect(st.doorX).toBeLessThan(st.desks[0]!.x);
    }
  });

  it('door → rest goes along the cross aisle under the wall, then down the aisle', () => {
    const st = computeStation(4, 3);
    const to = { x: st.viewports[0]!.cx + 20, y: st.viewports[0]!.cy - 20 };
    const p = routeBetween(st, { kind: 'door' }, st.doorPoint, { kind: 'rest', slot: 1 }, to);
    expect(p).toEqual([st.doorPoint, { x: st.doorX, y: st.crossY }, { x: st.aisleX, y: st.crossY }, { x: st.aisleX, y: to.y }, to]);
  });

  it('inside the rest zone stars float straight to the next spot', () => {
    const st = computeStation(3, 2);
    const a = { x: st.viewports[0]!.cx - 30, y: st.viewports[0]!.cy - 20 };
    const b = { x: st.viewports[0]!.cx + 30, y: st.viewports[0]!.cy - 10 };
    expect(routeBetween(st, { kind: 'rest', slot: 0 }, a, { kind: 'rest', slot: 1 }, b)).toEqual([a, b]);
  });

  it('a star stopped mid-walk climbs to the corridor above before going sideways', () => {
    const st = computeStation(3, 3);
    const d = st.desks[7]!;
    const mid = { x: d.seat.x, y: d.corridorY + 10 };
    const p = routeBetween(st, { kind: 'desk', desk: 7 }, mid, { kind: 'desk', desk: 0 }, st.desks[0]!.seat, true);
    expect(p[1]).toEqual({ x: d.seat.x, y: d.corridorY });
    clearOfDesks(st, p, 7);
  });
});

describe('moves', () => {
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

  it('moveState takes length/speed, eased in and out, and finishes at the end', () => {
    const m = makeMove(path, 1000);
    const walkMs = (70 / WALK_SPEED) * 1000;
    expect(moveState(m, 1000).pos).toEqual({ x: 0, y: 40 });
    const mid = moveState(m, 1000 + walkMs / 2);
    expect(mid.done).toBe(false);
    expect(mid.dist).toBeCloseTo(35);
    // ease-in-out: slow start (less than linear at 1/4 of the time)
    expect(moveState(m, 1000 + walkMs / 4).dist).toBeLessThan(70 / 4);
    const end = moveState(m, 1000 + walkMs + 1);
    expect(end).toMatchObject({ done: true, pos: { x: 30, y: 0 }, dx: 1 });
    expect(easeInOut(0)).toBe(0);
    expect(easeInOut(1)).toBe(1);
  });

  it('reverseMove walks back from the current point to the start', () => {
    const m = makeMove(path, 0);
    const at = (70 / WALK_SPEED) * 1000 * 0.75;
    const now = moveState(m, at);
    const back = reverseMove(m, at);
    expect(back.path[0]).toEqual(now.pos);
    expect(back.path[back.path.length - 1]).toEqual({ x: 0, y: 40 });
    expect(back.length).toBe(pathLength([now.pos, { x: 0, y: 0 }, { x: 0, y: 40 }]));
    axisOnly(back.path);
  });
});
