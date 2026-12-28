import { describe, expect, it } from 'vitest';
import { tabStops, wrapTab, type TabCandidate } from './focusTrap.ts';

describe('wrapTab (modal focus trap, qa-8 P2-2)', () => {
  it('wraps at the edges and leaves the middle to the browser', () => {
    expect(wrapTab(3, 2, false)).toBe(0); // last → first
    expect(wrapTab(3, 0, true)).toBe(2); // first ← last
    expect(wrapTab(3, 1, false)).toBeNull();
    expect(wrapTab(3, 1, true)).toBeNull();
    expect(wrapTab(3, 0, false)).toBeNull();
  });

  it('focus outside the dialog (or on the box) comes back in', () => {
    expect(wrapTab(3, -1, false)).toBe(0);
    expect(wrapTab(3, -1, true)).toBe(2);
    expect(wrapTab(1, 0, false)).toBe(0);
  });

  it('nothing focusable yet (still loading) → stay on the box', () => {
    expect(wrapTab(0, -1, false)).toBe(-1);
    expect(wrapTab(0, -1, true)).toBe(-1);
  });
});

/** 가짜 요소: 이름·tabIndex, 숨김 여부 */
const el = (name: string, tabIndex = 0, opts: { hidden?: boolean; inert?: boolean; invisible?: boolean } = {}): TabCandidate & { name: string } => ({
  name,
  tabIndex,
  closest: (sel: string) => ((opts.hidden && sel.includes('[hidden]')) || (opts.inert && sel.includes('[inert]')) ? {} : null),
  getClientRects: () => ({ length: opts.hidden ? 0 : 1 }),
  checkVisibility: () => !opts.invisible,
});
/** trapTab과 같은 계산: 지금 칸에서 Tab/Shift+Tab → 옮길 칸 이름 (null = 브라우저에 맡김, 상자 안 다음 칸) */
const step = (all: ReturnType<typeof el>[], active: string | null, shift = false) => {
  const stops = tabStops(all);
  const to = wrapTab(stops.length, stops.findIndex((x) => x.name === active), shift);
  return to === null ? null : to < 0 ? 'box' : stops[to]!.name;
};

describe('tabStops (qa-13 B1: roving tabs with tabindex -1 are not tab stops)', () => {
  // 에이전트 시트: 닫기 · [개요 | 활동 | 설정] (고른 탭만 0)
  const sheet = () => [el('close'), el('overview'), el('activity', -1), el('settings', -1)];

  it('drops tabindex -1, hidden, inert and visibility-hidden elements', () => {
    const all = [el('a'), el('b', -1), el('c', 0, { hidden: true }), el('d', 0, { inert: true }), el('e', 0, { invisible: true }), el('f')];
    expect(tabStops(all).map((x) => x.name)).toEqual(['a', 'f']);
  });

  it('roving group last: Tab from the selected tab wraps to the first stop', () => {
    expect(step(sheet(), 'overview')).toBe('close');
  });

  it('Shift+Tab from the first stop goes to the selected tab, not the -1 "settings" tab', () => {
    expect(step(sheet(), 'close', true)).toBe('overview');
  });

  it('roving group first: Shift+Tab from the selected tab wraps to the last stop', () => {
    const all = [el('tab-a', -1), el('tab-b'), el('tab-c', -1), el('copy'), el('pin')];
    expect(step(all, 'tab-b', true)).toBe('pin');
    expect(step(all, 'pin')).toBe('tab-b');
    expect(step(all, 'tab-b')).toBeNull(); // middle → the browser moves to "copy"
  });

  it('focus on the sheet itself (tabindex -1) enters at the first / last stop', () => {
    expect(step(sheet(), null)).toBe('close');
    expect(step(sheet(), null, true)).toBe('overview');
  });

  it('no measurable layout (all zero-size) falls back to tabIndex-only filtering', () => {
    const all = [el('a', 0, { hidden: false }), el('b', -1)].map((x) => ({ ...x, getClientRects: () => ({ length: 0 }) }));
    expect(tabStops(all).map((x) => x.name)).toEqual(['a']);
  });
});
