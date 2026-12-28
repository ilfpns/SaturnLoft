/**
 * 대화 상자 포커스 가두기 (qa-8 P2-2): Tab이 aria-modal 대화 상자 밖(뒤의 상단 바·보드)으로 나가지 않게.
 * 순수 계산(wrapTab)과 DOM 도우미를 나눠 둔다 — 계산은 테스트에서 본다.
 */

/** Tab으로 갈 수 있는 것들 */
export const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'summary',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

/**
 * Tab(또는 Shift+Tab)을 눌렀을 때 직접 옮길 칸. null = 브라우저 기본 이동에 맡긴다 (가운데 칸).
 * index -1 = 포커스가 상자 밖이거나 상자 자체 → 앞으로면 처음, 뒤로면 마지막.
 */
export function wrapTab(count: number, index: number, shift: boolean): number | null {
  if (count === 0) return -1; // 갈 곳이 없으면 상자에 머문다
  if (index < 0) return shift ? count - 1 : 0;
  if (!shift && index === count - 1) return 0;
  if (shift && index === 0) return count - 1;
  return null;
}

/** 상자 안의 Tab 대상 (보이는 것만. 크기를 잴 수 없는 환경이면 전부) */
export function focusables(root: HTMLElement): HTMLElement[] {
  const all = [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => !el.closest('[hidden], [inert]'));
  const shown = all.filter((el) => el.getClientRects().length > 0);
  return shown.length ? shown : all;
}

/** keydown(Tab) 처리: 상자 안에서 돌게 한다. 옮겼으면 true */
export function trapTab(root: HTMLElement, e: KeyboardEvent): boolean {
  if (e.key !== 'Tab' || e.altKey || e.ctrlKey || e.metaKey) return false;
  const els = focusables(root);
  const active = document.activeElement;
  const index = active instanceof HTMLElement && root.contains(active) ? els.indexOf(active) : -1;
  const to = wrapTab(els.length, index, e.shiftKey);
  if (to === null) return false;
  e.preventDefault();
  (to < 0 ? root : els[to])?.focus();
  return true;
}
