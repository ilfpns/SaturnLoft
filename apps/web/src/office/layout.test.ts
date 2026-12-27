import { describe, expect, it } from 'vitest';
import { hideOfflineDuplicates, layoutKey, OFFLINE_SHOW_MS, orderAgents, visibleInOffice, type LayoutAgent } from './layout.ts';

const A = (id: string, extra: Partial<LayoutAgent> = {}): LayoutAgent => ({ id, offline: false, ...extra });

describe('visibleInOffice', () => {
  const now = 100 * 60_000;
  it('hides offline agents older than 10 minutes; others always visible', () => {
    expect(visibleInOffice({ status: 'idle', lastTs: 0 }, now)).toBe(true);
    expect(visibleInOffice({ status: 'offline', lastTs: 0, statusSince: now - OFFLINE_SHOW_MS }, now)).toBe(true);
    expect(visibleInOffice({ status: 'offline', lastTs: now, statusSince: now - OFFLINE_SHOW_MS - 1 }, now)).toBe(false);
    // statusSince가 없으면 lastTs 기준
    expect(visibleInOffice({ status: 'offline', lastTs: now - 60_000 }, now)).toBe(true);
    expect(visibleInOffice({ status: 'offline', lastTs: 0 }, now)).toBe(false);
  });
});

describe('orderAgents', () => {
  it('keeps first-seen order and pushes offline to the back (stable)', () => {
    const agents = [A('c'), A('a', { offline: true }), A('b'), A('d', { offline: true }), A('new')];
    const order = orderAgents(agents, ['a', 'b', 'c', 'd']).map((a) => a.id);
    expect(order).toEqual(['b', 'c', 'new', 'a', 'd']);
  });

  it('puts the main agent at the first desk', () => {
    const agents = [A('a'), A('b'), A('c')];
    expect(orderAgents(agents, ['a', 'b', 'c'], 'c').map((a) => a.id)).toEqual(['c', 'a', 'b']);
    expect(orderAgents(agents, ['a', 'b', 'c'], 'nope').map((a) => a.id)).toEqual(['a', 'b', 'c']);
  });

  it('layoutKey changes only when set/order/offline/parent/cols/rows/main changes', () => {
    expect(layoutKey([A('a')], 4, 2)).not.toBe(layoutKey([A('a')], 5, 2));
    expect(layoutKey([A('a')], 4, 2)).not.toBe(layoutKey([A('a')], 4, 3));
    const k1 = layoutKey([A('a'), A('b')], 3, 2);
    expect(layoutKey([A('a'), A('b')], 3, 2)).toBe(k1);
    expect(layoutKey([A('a'), A('b')], 3, 2, 'a')).not.toBe(k1);
    expect(layoutKey([A('b'), A('a')], 3, 2)).not.toBe(k1);
    expect(layoutKey([A('a'), A('b', { offline: true })], 3, 2)).not.toBe(k1);
    expect(layoutKey([A('a'), A('b', { parent: 'a' })], 3, 2)).not.toBe(k1);
  });
});

describe('hideOfflineDuplicates (N3)', () => {
  it('hides an offline agent whose name a live agent in the office also uses', () => {
    const list = [
      { id: 'old', name: 'oma-dev', status: 'offline' },
      { id: 'new', name: 'OMA-DEV', status: 'thinking' },
      { id: 'gone', name: 'oma-git', status: 'offline' },
      { id: 'sub', name: 'oma-dev', status: 'offline', meta: { parent: 'new' } },
    ];
    expect(hideOfflineDuplicates(list).map((a) => a.id)).toEqual(['new', 'gone', 'sub']);
  });
});
