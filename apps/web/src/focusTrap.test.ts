import { describe, expect, it } from 'vitest';
import { wrapTab } from './focusTrap.ts';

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
