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

/**
 * 열린 덫(대화 상자·시트) 쌓기 (qa-14 N1): 덫이 겹치면 가장 안쪽(나중에 연) 하나만 Tab을 맡는다.
 * 포털로 띄운 대화 상자의 keydown은 React 트리를 따라 아래 시트에도 올라오므로, 둘 다 움직이면 서로 포커스를 빼앗는다.
 */
const traps: object[] = [];

/**
 * 덫 하나를 올린다. 돌려준 함수로 내린다.
 * under = 이미 열린 덫들 밑에 깐다 (sec-14 S14-1): 대화 상자가 열린 채 화면이 좁아져 시트가 생겨도 대화 상자가 계속 Tab을 맡는다.
 */
export function pushTrap(root: object, { under = false }: { under?: boolean } = {}): () => void {
  if (under) traps.unshift(root);
  else traps.push(root);
  return () => {
    const i = traps.lastIndexOf(root);
    if (i >= 0) traps.splice(i, 1);
  };
}

/** 이 덫이 지금 Tab을 맡는가 (올린 덫이 없으면 누구나 — 예전처럼) */
export function isTopTrap(root: object): boolean {
  return traps.length === 0 || traps.at(-1) === root;
}

/** 지금 올라 있는 덫 수 (테스트용) */
export function trapCount(): number {
  return traps.length;
}

/** 이 keydown을 root 덫이 처리할지: Tab(+Shift)만, 이미 안쪽 덫이 처리했으면(defaultPrevented) 아니고, 맨 위 덫일 때만 */
export function shouldTrap(root: object, e: Pick<KeyboardEvent, 'key' | 'altKey' | 'ctrlKey' | 'metaKey' | 'defaultPrevented'>): boolean {
  if (e.key !== 'Tab' || e.altKey || e.ctrlKey || e.metaKey) return false;
  return !e.defaultPrevented && isTopTrap(root);
}

/** keydown(Tab) 처리: 상자 안에서 돌게 한다. 옮겼으면 true */
export function trapTab(root: HTMLElement, e: KeyboardEvent): boolean {
  if (!shouldTrap(root, e)) return false;
  const els = focusables(root);
  const active = document.activeElement;
  const index = active instanceof HTMLElement && root.contains(active) ? els.indexOf(active) : -1;
  const to = wrapTab(els.length, index, e.shiftKey);
  if (to === null) return false;
  e.preventDefault();
  (to < 0 ? root : els[to])?.focus();
  return true;
}
