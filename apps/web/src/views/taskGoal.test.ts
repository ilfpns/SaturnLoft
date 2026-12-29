import { describe, expect, it } from 'vitest';
import type { Task } from '@oma/shared';
import { goalPanel, taskProgress } from './taskGoal.ts';

const T = (id: string, status: Task['status'], extra: Partial<Task> = {}): Task => ({ id, title: id, deps: [], status, office: 'o', goal: 'Coupons', createdAt: 1, ...extra });

describe('tasks goal panel', () => {
  it('average task progress, done / running counts and 80 ticks', () => {
    const g = goalPanel([T('a', 'done'), T('b', 'running', { phase: 'work' }), T('c', 'running', { phase: 'review' }), T('d', 'queued'), T('r', 'running', { reviewOf: 'c' })])!;
    expect(g).toMatchObject({ title: 'Coupons', total: 4, done: 1, running: 2 });
    expect(g.progress).toBeCloseTo((1 + 0.25 + 0.75) / 4);
    expect(g.cells).toBe(40);
  });
  it('no tasks → no panel; skipped counts as finished', () => {
    expect(goalPanel([])).toBeUndefined();
    expect(taskProgress({ status: 'skipped' })).toBe(1);
  });
});
