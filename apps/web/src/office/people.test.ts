import { describe, expect, it } from 'vitest';
import { BODY_TYPES, HAIR_STYLES, lookFor, OFFICE, OUTFITS, type Look } from './palette.ts';
import { personGrid, type Arms, type Pose } from './people.ts';

const base: Look = { ...lookFor('x', 'claude-code') };
const pose = (arms: Arms): Pose => ({ arms, bob: 0, face: 'neutral' });

/** 격자를 문자열로 (같은 그림인지 비교용, 색까지) */
function dump(look: Look, p: Pose, standing = false): string {
  const g = personGrid(look, p, { standing });
  const rows: string[] = [];
  for (let y = -3; y < g.h - 3; y++) {
    const r: string[] = [];
    for (let x = -4; x < g.w - 4; x++) r.push(g.get(x, y) === -1 ? '.' : g.get(x, y) === OFFICE.outline ? 'o' : g.get(x, y).toString(16));
    rows.push(r.join(' '));
  }
  return rows.join('\n');
}

describe('personGrid', () => {
  it('is deterministic and outlined', () => {
    const a = dump(base, pose('rest'));
    expect(dump(base, pose('rest'))).toBe(a);
    expect(a).toContain('o');
    // 외곽선 바깥에는 그림이 없다 (그림 칸 옆은 그림이거나 외곽선)
    const g = personGrid(base, pose('rest'));
    for (let y = -3; y < g.h - 3; y++)
      for (let x = -4; x < g.w - 4; x++) {
        if (g.get(x, y) === -1 || g.get(x, y) === OFFICE.outline) continue;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) expect(g.get(x + dx, y + dy)).not.toBe(-1);
      }
  });

  it('every hair style, body type and outfit draws differently', () => {
    const hair = new Set(HAIR_STYLES.map((h) => dump({ ...base, hairStyle: h, prop: 'badge' }, pose('rest'))));
    expect(hair.size).toBe(HAIR_STYLES.length);
    const bodies = new Set(BODY_TYPES.map((b) => dump({ ...base, body: b }, pose('rest'))));
    expect(bodies.size).toBe(BODY_TYPES.length);
    const outfits = new Set(
      OUTFITS.map((o) => {
        const g = personGrid({ ...base, outfit: o, prop: 'badge' }, pose('rest'));
        const cells: number[] = [];
        for (let y = 11; y < 22; y++) for (let x = 2; x < 14; x++) cells.push(g.get(x, y));
        return cells.join(',');
      }),
    );
    expect(outfits.size).toBe(OUTFITS.length);
  });

  it('each pose looks different, and standing adds legs', () => {
    const arms: Arms[] = ['rest', 'typeA', 'typeB', 'typeC', 'chin', 'raise', 'wave', 'stretch', 'clutch', 'yawn', 'coffee'];
    expect(new Set(arms.map((a) => dump(base, pose(a)))).size).toBe(arms.length);
    expect(personGrid(base, pose('rest'), { standing: true }).get(6, 26)).not.toBe(-1);
  });
});
