import { randomBytes } from 'node:crypto';
import type { Task } from '@oma/shared';
import type { Harness } from '@oma/harness-core';

/**
 * 기본 하네스: 관찰만 한다.
 * 목표를 그대로 작업 하나로 만들어 돌려줄 뿐, 나누지도 배분하지도 않는다.
 * 실제 분배 로직은 사용자가 Harness를 구현해 OMA_HARNESS로 끼운다.
 */
export const noopHarness: Harness = {
  id: 'noop',
  async plan(goal: string): Promise<Task[]> {
    return [{ id: `goal-${randomBytes(3).toString('hex')}`, title: goal, deps: [], status: 'pending' }];
  },
};
