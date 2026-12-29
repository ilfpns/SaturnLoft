import { describe, expect, it } from 'vitest';
import type { Task } from '@oma/shared';
import { goalSummary, GOAL_CELLS } from './goalPanel.ts';

const task = (id: string, status: Task['status'], extra: Partial<Task> = {}): Task => ({ id, title: id, deps: [], status, office: 'o', createdAt: 1000, ...extra });

describe('goal panel summary (brief-27 §3-6)', () => {
  it('averages task progress (done = 100%) and fills round(pct × 40) cells', () => {
    const s = goalSummary([task('a', 'done', { goal: 'add coupons' }), task('b', 'running', { phase: 'review' }), task('c', 'pending'), task('d', 'queued')]);
    expect(s).toMatchObject({ title: 'add coupons', total: 4, done: 1, running: 1, pct: 44 });
    expect(s!.filled).toBe(Math.round(0.44 * GOAL_CELLS));
  });

  it('only counts the latest goal batch and skips review tasks', () => {
    const s = goalSummary([task('old', 'done', { createdAt: 0 }), task('n1', 'pending', { createdAt: 500_000 }), task('r', 'running', { createdAt: 500_000, reviewOf: 'n1' })]);
    expect(s).toMatchObject({ title: 'n1', total: 1, pct: 0, filled: 0 });
  });

  it('groups by the server goal batch, not by time: two goals sent within 60 s stay apart (qa-18 C3)', () => {
    const a = { id: 'a1', goal: 'add coupons' };
    const b = { id: 'b1', goal: 'fix login' };
    const s = goalSummary([
      task('a1', 'running', { createdAt: 1000, goalBatch: a }),
      task('a2', 'queued', { createdAt: 1000, goalBatch: a }),
      task('b1', 'queued', { createdAt: 30_000, goalBatch: b }),
    ]);
    expect(s).toMatchObject({ title: 'fix login', total: 1, others: ['add coupons'] });
    // a finished goal is not listed
    const done = goalSummary([task('a1', 'done', { createdAt: 1000, goalBatch: a }), task('b1', 'queued', { createdAt: 30_000, goalBatch: b })]);
    expect(done!.others).toEqual([]);
  });

  it('no tasks → null', () => {
    expect(goalSummary([])).toBeNull();
  });
});
