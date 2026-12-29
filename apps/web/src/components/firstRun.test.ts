import { describe, expect, it } from 'vitest';
import type { HarnessRuntimeState, Task } from '@oma/shared';
import { firstRunSteps } from './FirstRun.tsx';

const rt = (state: HarnessRuntimeState['state']) => ({ state }) as HarnessRuntimeState;
const task = { id: 't', title: 't', deps: [], status: 'pending', office: 'o1' } as Task;

describe('first-run checklist (brief-27 §3-3)', () => {
  it('counts agents, the current project harness (not a locked one) and any handed-off task', () => {
    expect(firstRunSteps({ agents: {}, runtimes: {}, tasks: [] }, null)).toEqual({ agents: 0, harness: false, assigned: false });
    expect(firstRunSteps({ agents: {}, runtimes: { o2: rt('running') }, tasks: [] }, 'o1').harness).toBe(false);
    expect(firstRunSteps({ agents: {}, runtimes: { o1: rt('locked') }, tasks: [] }, 'o1').harness).toBe(false);
    expect(firstRunSteps({ agents: {}, runtimes: { o1: rt('paused') }, tasks: [task] }, 'o1')).toMatchObject({ harness: true, assigned: true });
  });
});
