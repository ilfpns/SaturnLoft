/**
 * 정거장이 화면보다 클 때의 이동 (CSS px). 픽셀 배율은 2 아래로 내리지 않으므로(정수 배율이라 선명하게)
 * 좁은 화면(1024 등)에서는 가로로도 넘친다 → 휠·끌기로 가로세로 모두 옮긴다.
 */
export interface Pan {
  x: number;
  y: number;
}

/** 이 거리(CSS px)를 넘게 움직여야 끌기로 본다 — 그보다 짧으면 클릭 */
export const DRAG_THRESHOLD = 4;

export function clampPan(p: Pan, max: Pan): Pan {
  return { x: Math.max(0, Math.min(max.x, p.x)), y: Math.max(0, Math.min(max.y, p.y)) };
}

/**
 * 휠 → 이동량. 가로 휠(트랙패드)·Shift+휠은 가로로. 세로로 넘치지 않으면 세로 휠도 가로로 쓴다
 * (가로로만 넘치는 화면에서 마우스 휠만으로도 끝까지 갈 수 있게).
 */
export function wheelDelta(e: { deltaX: number; deltaY: number; shiftKey: boolean }, max: Pan): Pan {
  if (e.shiftKey && e.deltaX === 0) return { x: e.deltaY, y: 0 };
  if (max.y <= 0) return { x: e.deltaX + e.deltaY, y: 0 };
  return { x: e.deltaX, y: e.deltaY };
}

/** 화면 구간 [lo, hi]이 [0, size] 밖이면 들어오게 하는 이동량 (8px 여유) */
export function revealDelta(lo: number, hi: number, size: number): number {
  if (lo < 0) return lo - 8;
  if (hi > size) return Math.min(hi - size + 8, Math.max(0, lo - 8));
  return 0;
}
