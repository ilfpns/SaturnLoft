/** 오른쪽 패널 폭 (순수 함수 + 저장) */

export const PANEL_MIN = 320;
export const PANEL_MAX_RATIO = 0.75;
export const PANEL_STEP = 16;

/** 에이전트·관제 패널(쉬운 화면)의 최대 폭 — 저장소 패널은 화면 75%까지 */
export const EZ_PANEL_MAX = 560;

export type PanelKind = 'side' | 'control' | 'repo';

/** 에이전트·관제 패널: 1280 이상 400, 그 아래 340 (≤900 전체 폭은 CSS). Git 보드(저장소): 440 (brief-10 §3-14) */
export function defaultPanelWidth(kind: PanelKind, viewport: number): number {
  return clampPanelWidth(kind === 'repo' ? 440 : viewport >= 1280 ? 400 : 340, viewport, kind);
}

/** 최소 320px, 최대 화면의 75% (화면이 아주 좁으면 화면 폭까지). 에이전트·관제 패널은 560까지 */
export function clampPanelWidth(w: number, viewport: number, kind: PanelKind = 'repo'): number {
  const ratioMax = Math.max(Math.min(PANEL_MIN, viewport), Math.floor(viewport * PANEL_MAX_RATIO));
  const max = kind === 'repo' ? ratioMax : Math.min(ratioMax, Math.max(Math.min(PANEL_MIN, viewport), EZ_PANEL_MAX));
  const min = Math.min(PANEL_MIN, max);
  if (!Number.isFinite(w)) return min;
  return Math.round(Math.max(min, Math.min(max, w)));
}

const key = (kind: PanelKind) => `oma.panelWidth.${kind}`;

export function loadPanelWidth(kind: PanelKind, viewport: number): number {
  return panelWidthFor(storedPanelWidth(kind), kind, viewport);
}

/** the width the user chose (saved), or null (then the default for the window) */
export function storedPanelWidth(kind: PanelKind): number | null {
  try {
    const v = Number(localStorage.getItem(key(kind)));
    if (v > 0) return v;
  } catch {
    // 저장소를 못 쓰면 기본값
  }
  return null;
}

/**
 * dev3-58 (qa-38 A5): the width to show for this window — always from the width the user wants (or the default), never from
 * the width a narrower window forced, so it comes back when the window grows again
 */
export function panelWidthFor(wanted: number | null, kind: PanelKind, viewport: number): number {
  return wanted !== null ? clampPanelWidth(wanted, viewport, kind) : defaultPanelWidth(kind, viewport);
}

export function savePanelWidth(kind: PanelKind, w: number): void {
  try {
    localStorage.setItem(key(kind), String(Math.round(w)));
  } catch {
    // 무시
  }
}
