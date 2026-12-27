import { describe, expect, it, vi } from 'vitest';
import { escLayerCount, handleEscape, pushEscLayer } from './escape.ts';

const key = (k: string, target: unknown = null) => ({ key: k, target: target as EventTarget | null, preventDefault: vi.fn(), stopImmediatePropagation: vi.fn() });

describe('Esc layers (only the topmost layer closes)', () => {
  it('does nothing without layers, so the global Esc → office shortcut still runs', () => {
    const e = key('Escape');
    expect(handleEscape(e)).toBe(false);
    expect(e.stopImmediatePropagation).not.toHaveBeenCalled();
  });

  it('closes the task drawer only, then a second Esc falls through', () => {
    const closeDrawer = vi.fn();
    const pop = pushEscLayer(closeDrawer, { blurInputsFirst: true });
    const e = key('Escape');
    expect(handleEscape(e)).toBe(true);
    expect(closeDrawer).toHaveBeenCalledTimes(1);
    expect(e.stopImmediatePropagation).toHaveBeenCalled(); // 전역 단축키로 번지지 않는다
    pop(); // 서랍이 내려감
    expect(handleEscape(key('Escape'))).toBe(false);
  });

  it('a dialog over the drawer closes first', () => {
    const closeDrawer = vi.fn();
    const closeModal = vi.fn();
    const popDrawer = pushEscLayer(closeDrawer);
    const popModal = pushEscLayer(closeModal);
    handleEscape(key('Escape'));
    expect(closeModal).toHaveBeenCalledTimes(1);
    expect(closeDrawer).not.toHaveBeenCalled();
    popModal();
    handleEscape(key('Escape'));
    expect(closeDrawer).toHaveBeenCalledTimes(1);
    popDrawer();
    expect(escLayerCount()).toBe(0);
  });

  it('Esc in a drawer input blurs it first instead of closing', () => {
    const close = vi.fn();
    const pop = pushEscLayer(close, { blurInputsFirst: true });
    const input = { tagName: 'INPUT', blur: vi.fn() };
    expect(handleEscape(key('Escape', input))).toBe(true);
    expect(input.blur).toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    pop();
  });

  it('ignores other keys and removes layers out of order safely', () => {
    const a = vi.fn();
    const popA = pushEscLayer(a);
    const popB = pushEscLayer(vi.fn());
    expect(handleEscape(key('Enter'))).toBe(false);
    popA();
    popB();
    expect(escLayerCount()).toBe(0);
  });
});
