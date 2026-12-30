import { describe, expect, it } from 'vitest';
import { avoidPass, boxesHit, PROTECTED_PRI, pushApart, TAG_PRI, tonePri, type TagBox } from './tagAvoid.ts';

const box = (key: string, x: number, y: number, pri: number, w = 100, h = 40): TagBox => ({ key, x, y, w, h, pri });

describe('qa-25 N1: tag priority', () => {
  it('Master > waiting > failing > tool/thinking > idle/done; hover above all', () => {
    expect(TAG_PRI.master).toBeGreaterThan(tonePri('wait'));
    expect(tonePri('wait')).toBeGreaterThan(tonePri('err'));
    expect(tonePri('err')).toBeGreaterThan(tonePri('work'));
    expect(tonePri('work')).toBe(tonePri('think'));
    expect(tonePri('think')).toBeGreaterThan(tonePri('rest'));
    expect(tonePri('rest')).toBe(tonePri('done'));
    expect(tonePri('rest', true)).toBe(TAG_PRI.hot);
    expect(TAG_PRI.hot).toBeGreaterThan(TAG_PRI.master);
  });
  it('Master, waiting and failing are protected; working, idle and a merge approval are not', () => {
    for (const p of [TAG_PRI.master, tonePri('wait'), tonePri('err')]) expect(p).toBeGreaterThanOrEqual(PROTECTED_PRI);
    for (const p of [tonePri('work'), tonePri('rest'), TAG_PRI.gate]) expect(p).toBeLessThan(PROTECTED_PRI);
  });
});

describe('qa-25 N1: avoid pass (where the tags are this frame)', () => {
  it('no overlap → nothing changes; touching edges are not an overlap', () => {
    expect(avoidPass([box('a', 0, 0, 1), box('b', 0, 44, 1), box('c', 104, 0, 1)])).toEqual({ fade: new Set(), snap: new Set() });
    // within the 2 px slack counts as crossing
    expect([...avoidPass([box('a', 0, 0, 5), box('b', 0, 40, 1)]).fade]).toEqual(['b']);
    expect(boxesHit(box('a', 0, 0, 1), box('b', 99.5, 0, 1))).toBe(false);
  });
  it('a lower tag over the Master fades; the Master is untouched', () => {
    const r = avoidPass([box('p:idle', 20, 10, tonePri('rest')), box('s:master', 0, 0, TAG_PRI.master)]);
    expect([...r.fade]).toEqual(['p:idle']);
    expect(r.snap.size).toBe(0);
  });
  it('a protected tag that is crossed snaps to its spot instead of fading', () => {
    const r = avoidPass([box('s:master', 0, 0, TAG_PRI.master), box('p:err', 50, 20, tonePri('err')), box('p:wait', 60, 25, tonePri('wait'))]);
    expect(r.fade.size).toBe(0);
    expect([...r.snap].sort()).toEqual(['p:err', 'p:wait']);
  });
  it('a faded tag does not push a third one out; only the lower of each crossing fades', () => {
    const r = avoidPass([box('p:work', 0, 0, tonePri('work')), box('p:idle', 50, 0, tonePri('rest')), box('p:idle2', 125, 0, tonePri('rest'))]);
    // idle crosses work → fades; idle2 crosses only the faded idle → stays
    expect([...r.fade]).toEqual(['p:idle']);
  });
});

describe('qa-25 N1: relax push', () => {
  it('the lower-priority tag moves the whole way; equals split', () => {
    expect(pushApart(1, 8, -1, 10)).toEqual([-12, 0]);
    expect(pushApart(8, 1, -1, 10)).toEqual([0, 12]);
    expect(pushApart(5, 5, 1, 10)).toEqual([6, -6]);
  });
});
