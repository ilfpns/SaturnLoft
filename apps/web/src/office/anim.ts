import type { AgentKind } from '@oma/shared';
import type { Bubble } from './sprites.ts';
import type { Face, Pose } from './people.ts';

/** done 체크가 반짝이는 시간. 이후엔 idle처럼 보인다. */
export const DONE_FLASH_MS = 2000;
/** 상태가 바뀐 직후 짧은 전환 프레임 (눈 감고 자세를 고치는 중) */
export const TRANSITION_MS = 220;
/** 눈 깜빡임 주기와 감은 시간 */
export const BLINK_EVERY_MS = 4200;
export const BLINK_MS = 130;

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

const REST: Pose = { arms: 'rest', bob: 0, face: 'neutral' };

/** 상태별로 일어선 정도 (전환 프레임은 이 값의 절반) */
function riseFor(status: AgentKind): number {
  return status === 'waiting-user' ? 4 : status === 'done' ? 1 : 0;
}

/**
 * 상태와 시각 → 이번 프레임에 보일 모습 (순수 함수).
 * @param now 현재 시각 ms
 * @param since 이 상태가 시작된 시각 ms
 * @param phase 에이전트마다 다른 위상(ms) — 모두가 같은 박자로 움직이지 않게
 * @param reduced prefers-reduced-motion: 흔들기·손짓·깜빡임 없이 상태별 정적 포즈
 */
export function visualFor(status: AgentKind, now: number, since: number, phase: number, reduced = false): Visual {
  const t = now + phase;
  const tick = (ms: number) => (reduced ? 0 : Math.floor(t / ms));
  const blink = !reduced && t % BLINK_EVERY_MS < BLINK_MS;
  const face = (f: Face): Face => (f === 'neutral' && blink ? 'blink' : f);
  const bob = (ms: number) => (reduced ? 0 : ((Math.floor(t / ms) % 2) as 0 | 1));
  const base: Visual = { present: true, pose: { ...REST, face: face('neutral') }, rise: 0, shakeX: 0, bubble: 'none', bubbleBob: 0, screen: status, screenFrame: tick(500) };

  if (status === 'offline') return { ...base, present: false, screen: 'off', screenFrame: 0 };

  // 상태 전환 직후: 눈을 감고 자세를 고치는 한 박자 (일어서는 상태면 반쯤 일어남)
  if (!reduced && now - since >= 0 && now - since < TRANSITION_MS) {
    return { ...base, pose: { arms: 'rest', bob: 0, face: 'blink' }, rise: Math.ceil(riseFor(status) / 2) };
  }

  const idleLike = (screen: AgentKind): Visual => {
    const yawning = !reduced && t % 12000 < 1500;
    return {
      ...base,
      pose: yawning ? { arms: 'yawn', bob: 0, face: 'yawn' } : { arms: 'rest', bob: bob(900), face: face('neutral') },
      screen,
      screenFrame: tick(350),
    };
  };

  switch (status) {
    case 'idle':
      return idleLike('idle');
    case 'online':
      return { ...base, pose: { arms: 'rest', bob: bob(900), face: face('neutral') }, screen: 'online' };
    case 'thinking': {
      // 턱 괴고 가끔 위를 올려다본다
      const lookUp = !reduced && t % 3000 < 1200;
      return {
        ...base,
        pose: { arms: 'chin', bob: 0, face: lookUp ? 'up' : face('neutral') },
        bubble: reduced ? 'dots3' : (`dots${tick(350) % 4}` as Bubble),
        screenFrame: tick(220),
      };
    }
    case 'tool':
    case 'writing': {
      const seq = ['typeA', 'typeC', 'typeB', 'typeC'] as const;
      const arms = reduced ? 'typeC' : seq[tick(status === 'tool' ? 120 : 160) % 4]!;
      return { ...base, pose: { arms, bob: 0, face: face('neutral') }, screenFrame: tick(status === 'tool' ? 300 : 260) };
    }
    case 'waiting-user':
      return {
        ...base,
        pose: { arms: reduced ? 'raise' : tick(300) % 2 ? 'wave' : 'raise', bob: 0, face: face('neutral') },
        rise: 4,
        bubble: 'question',
        bubbleBob: reduced ? 0 : tick(400) % 2,
        screenFrame: tick(450),
      };
    case 'error': {
      // 머리 감싸기. 2초마다 0.6초 동안 부르르
      const burst = !reduced && t % 2000 < 600;
      return {
        ...base,
        pose: { arms: 'clutch', bob: 0, face: 'worried' },
        shakeX: burst ? [0, 1, 0, -1][tick(90) % 4]! : 0,
        bubble: 'bang',
        screenFrame: tick(300),
      };
    }
    case 'done': {
      if (now - since >= DONE_FLASH_MS) return idleLike('idle');
      // 기지개
      return { ...base, pose: { arms: 'stretch', bob: 0, face: 'happy' }, rise: 1, bubble: reduced || tick(250) % 2 ? 'check' : 'checkDim', screen: 'done' };
    }
  }
}

/** 커피 마시러 갈 수 있는 상태인가 (쉬는 중, 또는 완료 반짝임이 끝난 뒤) */
export function canTakeBreak(status: AgentKind, now: number, since: number): boolean {
  return status === 'idle' || (status === 'done' && now - since >= DONE_FLASH_MS);
}
