import type { AgentEvent, AgentState, Task } from '@oma/shared';

/** 하네스가 쓰는 버스 기능 (server의 Bus가 이 모양을 만족한다). 코어는 서버를 import하지 않는다 */
export interface HarnessBus {
  on(name: 'event', listener: (e: AgentEvent) => void): () => void;
}

/** 서버는 bus·llm을 구체 타입(Bus, LlmClient)으로 좁힌 HarnessContext를 넘긴다 (server/src/harness/types.ts) */
export interface HarnessContext {
  bus: HarnessBus;
  agents(): AgentState[];
  llm: unknown;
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
