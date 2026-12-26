/** 오른쪽 패널 폭 (순수 함수 + 저장) */

export const PANEL_MIN = 320;
export const PANEL_MAX_RATIO = 0.75;
export const PANEL_STEP = 16;

export type PanelKind = 'side' | 'control' | 'repo';

export function defaultPanelWidth(kind: PanelKind, viewport: number): number {
  return clampPanelWidth(kind === 'control' ? Math.min(760, viewport * 0.55) : kind === 'repo' ? Math.min(640, viewport * 0.5) : 340, viewport);
}

/** 최소 320px, 최대 화면의 75% (화면이 아주 좁으면 화면 폭까지) */
export function clampPanelWidth(w: number, viewport: number): number {
  const max = Math.max(Math.min(PANEL_MIN, viewport), Math.floor(viewport * PANEL_MAX_RATIO));
  const min = Math.min(PANEL_MIN, max);
  if (!Number.isFinite(w)) return min;
  return Math.round(Math.max(min, Math.min(max, w)));
}

const key = (kind: PanelKind) => `oma.panelWidth.${kind}`;

export function loadPanelWidth(kind: PanelKind, viewport: number): number {
  try {
    const v = Number(localStorage.getItem(key(kind)));
    if (v > 0) return clampPanelWidth(v, viewport);
  } catch {
    // 저장소를 못 쓰면 기본값
  }
  return defaultPanelWidth(kind, viewport);
}

export function savePanelWidth(kind: PanelKind, w: number): void {
  try {
    localStorage.setItem(key(kind), String(Math.round(w)));
  } catch {
    // 무시
  }
}
