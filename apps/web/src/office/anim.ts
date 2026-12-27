import type { AgentKind } from '@oma/shared';

/** done 화면이 반짝이는 시간. 이후엔 쉬는 화면. */
export const DONE_FLASH_MS = 2000;

export interface ScreenState {
  /** 모니터 무늬 (drawScreen) */
  screen: AgentKind | 'off';
  /** 상태별 주기로 올라가는 프레임 번호 */
  frame: number;
}

/**
 * 상태와 시각 → 책상 모니터 화면 (순수 함수). 별 요정의 포즈는 star.ts.
 * @param phase 에이전트마다 다른 위상(ms) — 모두가 같은 박자로 깜빡이지 않게
 * @param reduced prefers-reduced-motion: 화면 애니메이션을 멈춘다 (무늬는 그대로)
 */
export function screenFor(status: AgentKind, now: number, since: number, phase: number, reduced = false): ScreenState {
  const t = now + phase;
  const tick = (ms: number) => (reduced ? 0 : Math.floor(t / ms));
  switch (status) {
    case 'offline':
      return { screen: 'off', frame: 0 };
    case 'idle':
      return { screen: 'idle', frame: tick(350) };
    case 'online':
      return { screen: 'online', frame: tick(500) };
    case 'thinking':
      return { screen: 'thinking', frame: tick(220) };
    case 'tool':
      return { screen: 'tool', frame: tick(300) };
    case 'writing':
      return { screen: 'writing', frame: tick(260) };
    case 'waiting-user':
      return { screen: 'waiting-user', frame: tick(450) };
    case 'error':
      return { screen: 'error', frame: tick(300) };
    case 'done':
      return now - since >= DONE_FLASH_MS ? { screen: 'idle', frame: tick(350) } : { screen: 'done', frame: tick(500) };
  }
}

/** 모니터 빛 세기 (0~1): 일하는 자리는 밝게, 쉬는 자리는 어둡게, 빈자리는 꺼짐 */
export function glowLevel(status: AgentKind | 'off'): number {
  switch (status) {
    case 'tool':
    case 'writing':
      return 1;
    case 'waiting-user':
      return 0.9;
    case 'thinking':
    case 'done':
      return 0.8;
    case 'error':
      return 0.75;
    case 'online':
      return 0.4;
    case 'idle':
      return 0.22;
    default:
      return 0;
  }
}
