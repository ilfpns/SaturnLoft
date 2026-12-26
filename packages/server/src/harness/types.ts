import type { AgentEvent, AgentState, Task } from '@oma/shared';
import type { Bus } from '../bus.ts';
import type { LlmClient } from '../adapters/apiKey.ts';

export interface HarnessContext {
  bus: Bus;
  agents(): AgentState[];
  llm: LlmClient;
}

/**
 * 일을 에이전트로 나눠 배분하는 하네스(오케스트레이터)의 자리.
 * - plan: 목표 → 작업 목록 (POST /api/goals)
 * - assign: 담당이 없는 작업에 에이전트를 고른다 (선택)
 * - onEvent: 버스의 모든 이벤트를 받는다 (선택)
 */
export interface Harness {
  id: string;
  plan(goal: string, ctx: HarnessContext): Promise<Task[]>;
  assign?(task: Task, agents: AgentState[]): string | undefined;
  onEvent?(e: AgentEvent, ctx: HarnessContext): void;
}
