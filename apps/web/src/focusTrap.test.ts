import { describe, expect, it } from 'vitest';
import { isTopTrap, pushTrap, shouldTrap, tabStops, trapCount, wrapTab, type TabCandidate } from './focusTrap.ts';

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

describe('nested traps (qa-14 N1: innermost trap wins)', () => {
  const tab = (extra: Partial<Pick<KeyboardEvent, 'shiftKey' | 'defaultPrevented' | 'key' | 'altKey' | 'ctrlKey' | 'metaKey'>> = {}) => ({ key: 'Tab', altKey: false, ctrlKey: false, metaKey: false, defaultPrevented: false, ...extra });

  it('a modal portaled from the sheet takes Tab; the sheet steps aside until it closes', () => {
    const sheet = { name: 'sheet' };
    const modal = { name: 'modal' };
    const popSheet = pushTrap(sheet);
    expect(shouldTrap(sheet, tab())).toBe(true);
    const popModal = pushTrap(modal);
    // the same keydown reaches both (modal's capture listener + sheet's React onKeyDown via the portal) — only the modal acts
    expect(shouldTrap(modal, tab())).toBe(true);
    expect(shouldTrap(sheet, tab())).toBe(false);
    expect(shouldTrap(sheet, tab({ shiftKey: true }))).toBe(false);
    popModal();
    expect(isTopTrap(sheet)).toBe(true);
    expect(shouldTrap(sheet, tab())).toBe(true);
    popSheet();
    expect(trapCount()).toBe(0);
  });

  it('an event an inner trap already handled (defaultPrevented) is left alone', () => {
    const pop = pushTrap({});
    const only = { name: 'x' };
    const popOnly = pushTrap(only);
    expect(shouldTrap(only, tab({ defaultPrevented: true }))).toBe(false);
    popOnly();
    pop();
  });

  it('a sheet trap added while a modal is open goes underneath (sec-14 S14-1: viewport shrank to sheet mode)', () => {
    const modal = { name: 'modal' };
    const sheet = { name: 'sheet' };
    const popModal = pushTrap(modal);
    const popSheet = pushTrap(sheet, { under: true });
    expect(shouldTrap(modal, tab())).toBe(true);
    expect(shouldTrap(sheet, tab())).toBe(false);
    popModal();
    expect(shouldTrap(sheet, tab())).toBe(true);
    popSheet();
    expect(trapCount()).toBe(0);
  });

  it('popping out of order removes the right trap', () => {
    const a = {};
    const b = {};
    const popA = pushTrap(a);
    const popB = pushTrap(b);
    popA(); // sheet closed first while the modal is still up
    expect(isTopTrap(b)).toBe(true);
    expect(isTopTrap(a)).toBe(false);
    popB();
    expect(trapCount()).toBe(0);
  });

  it('only plain Tab / Shift+Tab is trapped; with no traps registered anyone may trap', () => {
    const r = {};
    expect(shouldTrap(r, tab())).toBe(true);
    expect(shouldTrap(r, tab({ key: 'Enter' }))).toBe(false);
    expect(shouldTrap(r, tab({ ctrlKey: true }))).toBe(false);
  });
});
