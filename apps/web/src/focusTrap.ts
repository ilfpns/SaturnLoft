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

/** Tab 대상 판단에 쓰는 요소 모양 (테스트에서는 가짜 객체로) */
export interface TabCandidate {
  tabIndex: number;
  closest(selector: string): unknown;
  getClientRects(): { length: number };
  checkVisibility?: (opts?: { visibilityProperty?: boolean }) => boolean;
}

/**
 * Tab 순서에 실제로 드는 것만 (qa-13 B1): tabIndex −1(돌아가는 탭 묶음의 고르지 않은 탭·스크립트 전용 초점)은 뺀다 —
 * 남겨 두면 마지막 칸이 그 탭으로 잡혀 진짜 마지막 칸에서 Tab이 상자 밖으로 나간다.
 * 숨김·inert 안 · 크기 없음(display: none, 닫힌 details 안)·visibility: hidden도 뺀다. 크기를 잴 수 없는 환경이면 크기 조건만 건너뛴다.
 */
export function tabStops<T extends TabCandidate>(candidates: readonly T[]): T[] {
  const all = candidates.filter((el) => el.tabIndex >= 0 && !el.closest('[hidden], [inert]'));
  const shown = all.filter((el) => el.getClientRects().length > 0 && el.checkVisibility?.({ visibilityProperty: true }) !== false);
  return shown.length ? shown : all;
}

/** 상자 안의 Tab 대상 (문서 순서) */
export function focusables(root: HTMLElement): HTMLElement[] {
  return tabStops([...root.querySelectorAll<HTMLElement>(FOCUSABLE)]);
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
