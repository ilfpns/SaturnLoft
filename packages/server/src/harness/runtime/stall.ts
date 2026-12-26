import { DEFAULT_STALL, type AgentState, type HarnessStall } from '@oma/shared';
import type { HerdrStatus } from '../../adapters/herdr.ts';

const MIN = 60_000;

/** 실행 중 Task 담당의 멈춤 판단에 쓰는 것 */
export interface StallInput {
  status: HerdrStatus | undefined;
  /** 담당의 마지막 활동 (트랜스크립트 이벤트·지시 시각·상태 바뀐 시각 중 가장 늦은 것) */
  lastActivity: number;
  /** blocked로 처음 본 시각 */
  blockedSince: number | undefined;
  now: number;
  cfg?: HarnessStall | undefined;
}

/**
 * - working인데 workingSilentMin 동안 이벤트 없음 → stalled (경고만)
 * - blocked가 blockedMin 넘게 → approval-waiting
 */
export function stallState({ status, lastActivity, blockedSince, now, cfg }: StallInput): 'stalled' | 'approval-waiting' | undefined {
  const c = cfg ?? DEFAULT_STALL;
  if (status === 'blocked') return blockedSince !== undefined && now - blockedSince >= c.blockedMin * MIN ? 'approval-waiting' : undefined;
  if (status === 'working') return now - lastActivity >= c.workingSilentMin * MIN ? 'stalled' : undefined;
  return undefined;
}

/** 에이전트의 마지막 실제 이벤트 시각 (herdr "살아 있음" 약한 신호는 로그에 없어서 빠진다) */
export function lastEventTs(agent: AgentState | undefined): number | undefined {
  return agent?.log.length ? agent.log[agent.log.length - 1]!.ts : undefined;
}
