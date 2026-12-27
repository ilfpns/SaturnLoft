import { describe, expect, it } from 'vitest';
import { computeStation, routeFor } from './station.ts';
import { makeMove, moveState, pathLength, pointAt, reverseMove, walkPath, WALK_SPEED } from './walk.ts';

const axisOnly = (p: { x: number; y: number }[]) => {
  for (let i = 1; i < p.length; i++) expect(p[i]!.x === p[i - 1]!.x || p[i]!.y === p[i - 1]!.y).toBe(true);
};

describe('walkPath', () => {
  it('seat → corridor above the row → aisle → in front of the sofa → sofa', () => {
    const path = walkPath({ seat: { x: 50, y: 224 }, corridorY: 188, topY: 240, aisleXs: [300], lounge: { x: 360, y: 200 } });
    expect(path).toEqual([
      { x: 50, y: 224 },
      { x: 50, y: 188 },
      { x: 300, y: 188 },
      { x: 300, y: 240 },
      { x: 360, y: 240 },
      { x: 360, y: 200 },
    ]);
    axisOnly(path);
  });

  it('picks the nearer aisle when there are several', () => {
    const p = walkPath({ seat: { x: 50, y: 224 }, corridorY: 188, topY: 60, aisleXs: [8, 344], lounge: { x: 20, y: 60 } });
    expect(p[2]).toEqual({ x: 8, y: 188 });
  });

  it('routes stay valid in the station: every desk reaches every lounge seat without crossing a desk', () => {
    for (const [cols, rows] of [
      [3, 2],
      [5, 4],
      [8, 7],
    ] as const) {
      const st = computeStation(cols, rows);
      for (const d of st.desks) {
        for (let s = 0; s < st.loungeSeats.length; s++) {
          const path = walkPath(routeFor(st, d.index, s));
          axisOnly(path);
          expect(path[0]).toEqual(d.seat);
          expect(path[path.length - 1]).toEqual({ x: st.loungeSeats[s]!.x, y: st.loungeSeats[s]!.y });
          // 가로 이동은 책상이 없는 통로에서만 (줄 위 통로 또는 라운지 앞)
          for (let i = 1; i < path.length; i++) {
            const a = path[i - 1]!;
            const b = path[i]!;
            if (a.y !== b.y) continue;
            const y = a.y;
            const x0 = Math.min(a.x, b.x);
            const x1 = Math.max(a.x, b.x);
            for (const o of st.desks) {
              const hitX = x1 > o.x && x0 < o.x + 84;
              const hitY = y > o.y - 30 && y < o.y + 17;
              if (hitX && hitY && o.index !== d.index) throw new Error(`crosses desk ${o.index} at y=${y}`);
            }
          }
          // 세로 통로는 작업 모듈 오른쪽 (책상 밖)
          expect(st.aisleX).toBeGreaterThan(st.desks[cols - 1]!.x + 84);
          expect(st.aisleX).toBeLessThan(st.lounge.x);
        }
      }
    }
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

  it('moveState follows time and finishes at the end', () => {
    const m = makeMove(path, 1000);
    const walkMs = (70 / WALK_SPEED) * 1000;
    expect(moveState(m, 1000).pos).toEqual({ x: 0, y: 40 });
    expect(moveState(m, 1000 + walkMs / 2).done).toBe(false);
    const end = moveState(m, 1000 + walkMs + 1);
    expect(end).toMatchObject({ done: true, pos: { x: 30, y: 0 }, dx: 1 });
  });

  it('reverseMove walks back from the current point to the start', () => {
    const m = makeMove(path, 0);
    const at = (55 / WALK_SPEED) * 1000; // (15, 0)
    const back = reverseMove(m, at);
    expect(back.path[0]).toEqual({ x: 15, y: 0 });
    expect(back.path[back.path.length - 1]).toEqual({ x: 0, y: 40 });
    expect(back.length).toBe(55);
    axisOnly(back.path);
  });
});
