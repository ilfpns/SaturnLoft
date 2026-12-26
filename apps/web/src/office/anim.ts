import type { AgentKind } from '@oma/shared';
import type { Bubble, Pose } from './sprites.ts';

/** done 체크가 반짝이는 시간. 이후엔 idle처럼 보인다. */
export const DONE_FLASH_MS = 2000;

export interface Visual {
  /** 캐릭터를 그릴지 (offline이면 빈 의자) */
  present: boolean;
  pose: Pose;
  /** 일어선 정도 (위로 몇 px) */
  rise: number;
  /** 좌우 흔들림 */
  shakeX: number;
  bubble: Bubble;
  /** 말풍선 위아래 통통 */
  bubbleBob: number;
  screen: AgentKind | 'off';
  screenFrame: number;
}

const REST: Pose = { arms: 'rest', bob: 0, yawn: false };

/**
 * 상태와 시각 → 이번 프레임에 보일 모습 (순수 함수).
 * @param now 현재 시각 ms
 * @param since 이 상태가 시작된 시각 ms
 * @param phase 에이전트마다 다른 위상(ms) — 모두가 같은 박자로 움직이지 않게
 */
export function visualFor(status: AgentKind, now: number, since: number, phase: number): Visual {
  const t = now + phase;
  const tick = (ms: number) => Math.floor(t / ms);
  const base: Visual = { present: true, pose: REST, rise: 0, shakeX: 0, bubble: 'none', bubbleBob: 0, screen: status, screenFrame: tick(500) };

  const idleLike = (screen: AgentKind): Visual => {
    const cycle = t % 9000;
    const yawning = cycle < 1300;
    return {
      ...base,
      pose: { arms: yawning ? 'stretch' : 'rest', bob: (tick(900) % 2) as 0 | 1, yawn: yawning },
      screen,
      screenFrame: tick(350),
    };
  };

  switch (status) {
    case 'offline':
      return { ...base, present: false, screen: 'off', screenFrame: 0 };
    case 'idle':
      return idleLike('idle');
    case 'online':
      return { ...base, pose: { ...REST, bob: (tick(900) % 2) as 0 | 1 }, screen: 'online' };
    case 'thinking':
      return { ...base, bubble: `dots${tick(350) % 4}` as Bubble, screenFrame: tick(220) };
    case 'tool':
      return { ...base, pose: { ...REST, arms: tick(150) % 2 ? 'typeA' : 'typeB' }, screenFrame: tick(300) };
    case 'writing':
      return { ...base, pose: { ...REST, arms: tick(180) % 2 ? 'typeA' : 'typeB' }, screenFrame: tick(260) };
    case 'waiting-user':
      return {
        ...base,
        pose: { ...REST, arms: tick(400) % 2 ? 'wave' : 'raise' },
        rise: 4,
        bubble: 'question',
        bubbleBob: tick(400) % 2,
        screenFrame: tick(450),
      };
    case 'error':
      return { ...base, shakeX: [0, 1, 0, -1][tick(90) % 4]!, bubble: 'bang', screenFrame: tick(300) };
    case 'done': {
      if (now - since >= DONE_FLASH_MS) return idleLike('idle');
      return { ...base, bubble: tick(250) % 2 ? 'check' : 'checkDim', screen: 'done' };
    }
  }
}
