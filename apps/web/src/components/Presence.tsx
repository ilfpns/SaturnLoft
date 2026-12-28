import { createContext, useContext, useEffect, useRef, type AnimationEvent, type ReactNode } from 'react';
import { usePresence, type PresenceState } from '../presence.ts';

/**
 * 조건부 렌더 대신 쓰는 작은 래퍼 (brief-12 §3-6). value가 비면 마지막 값으로 닫기 애니메이션을 그린 뒤 내린다.
 * 움직이는 요소(패널 aside·토스트 등)는 usePresenceProps()로 data-state와 animationend를 받는다.
 *
 *   <Presence value={task}>{(t) => <TaskSide task={t} />}</Presence>
 */
interface Ctx {
  state: PresenceState;
  /** 이번에 열린 뒤 껍데기가 이미 한 번 그려졌나 — 그 뒤 새로 붙는 패널은 다시 미끄러져 들어오지 않고 내용만 바꾼다 */
  entered: boolean;
  /** 바뀌면 내용만 바꿔 보여 준다 (다른 에이전트로) */
  swapKey: string | undefined;
  onAnimationEnd: (e: AnimationEvent<Element>) => void;
}

const PresenceContext = createContext<Ctx | null>(null);

export function Presence<T>({
  value,
  children,
  animateExit = true,
  swapKey,
}: {
  value: T | null | undefined | false;
  children: (value: T) => ReactNode;
  /** false면 바로 내린다 (다른 뷰로 넘어갈 때) */
  animateExit?: boolean;
  /** 이 값이 바뀌면 껍데기는 그대로 두고 내용만 바꿔 보여 준다 */
  swapKey?: (value: T) => string;
}) {
  const show = value !== null && value !== undefined && value !== false;
  const last = useRef<T | null>(null);
  if (show) last.current = value as T;
  const p = usePresence(show, { animateExit });
  const entered = useRef(false);
  useEffect(() => {
    entered.current = p.mounted;
  }, [p.mounted]);
  if (!p.mounted || last.current === null) return null;
  const ctx: Ctx = { state: p.state, entered: entered.current, swapKey: swapKey?.(last.current), onAnimationEnd: p.onAnimationEnd };
  return <PresenceContext.Provider value={ctx}>{children(last.current)}</PresenceContext.Provider>;
}

/** Presence 안이면 그 상태, 밖이면 늘 열림 (그래도 들어오는 움직임은 있다) */
export function usePresenceCtx(): Ctx | null {
  return useContext(PresenceContext);
}

/** 움직이는 요소에 펼쳐 붙인다: data-state + onAnimationEnd */
export function usePresenceProps(): { 'data-state': PresenceState; onAnimationEnd?: (e: AnimationEvent<Element>) => void } {
  const c = useContext(PresenceContext);
  return c ? { 'data-state': c.state, onAnimationEnd: c.onAnimationEnd } : { 'data-state': 'open' };
}
