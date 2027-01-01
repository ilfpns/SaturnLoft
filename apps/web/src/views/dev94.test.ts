import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { msg, type Gate, type Task } from '@oma/shared';
import { blockGoal, goalCountText } from './blockModel.ts';
import { goalPanel } from './taskGoal.ts';
import { TaskGoalPanel } from './TaskGoalPanel.tsx';
import { mergeReady } from '../universe/mergeReady.ts';
import { orphanMerges } from '../universe/MasterChat.tsx';
import { getLang, setLang } from '../i18n/index.ts';
import { ko } from '../i18n/ko.ts';
import { en } from '../i18n/en.ts';

const withLang = <R,>(lang: 'en' | 'ko', fn: () => R): R => {
  const before = getLang();
  setLang(lang, false);
  try {
    return fn();
  } finally {
    setLang(before, false);
  }
};
const T = (id: string, over: Partial<Task> = {}): Task => ({ id, title: id, deps: [], status: 'queued', office: 'o1', createdAt: 1, ...over });
const gate = (taskIds: string[], id = 'merge-main-1'): Gate => ({ id, office: 'o1', kind: 'merge-main', taskIds, summary: '', status: 'pending', createdAt: 1 }) as Gate;

describe('dev-94 (qa-42 N1): a direct goal whose only task was dropped reads as stopped', () => {
  // the runtime now marks the drop of a direct goal's last task with task.goalStopped (harness-runtime loop.test dev-94)
  const direct = [T('fix', { goal: 'Fix the footer', goalBatch: { id: 'fix', goal: 'Fix the footer' }, status: 'skipped', reasonMsg: msg('task.goalStopped') })];
  it('the goal models see the stop', () => {
    expect(blockGoal(direct)).toMatchObject({ total: 0, dropped: 1, stopped: true });
    expect(goalPanel(direct)).toMatchObject({ stopped: true, dropped: 1 });
  });
});

describe('dev-94 (qa-42 N3): nothing left to count', () => {
  it('"작업을 모두 뺐어요" instead of "0개 중 0개 끝냈어요 · 1개 뺌"; a normal count keeps its dropped note', () => {
    withLang('ko', () => {
      expect(goalCountText({ total: 0, dropped: 1, stopped: true }, 'x')).toBe('내가 멈췄어요 · 작업을 모두 뺐어요');
      expect(goalCountText({ total: 0, dropped: 2 }, 'x')).toBe('작업을 모두 뺐어요');
      expect(goalCountText({ total: 2, dropped: 1 }, '2개 중 1개 끝냈어요')).toBe('2개 중 1개 끝냈어요 · 1개 뺌');
      expect(goalCountText({ total: 0 }, '0개 중 0개')).toBe('0개 중 0개');
    });
    expect(withLang('en', () => goalCountText({ total: 0, dropped: 1, stopped: true }, 'x'))).toBe('Stopped by you · All tasks dropped');
  });
  it('the goal panel says it', () => {
    const direct = [T('fix', { goalBatch: { id: 'fix', goal: 'Fix the footer' }, status: 'skipped', reasonMsg: msg('task.goalStopped') })];
    const html = withLang('ko', () => renderToStaticMarkup(createElement(TaskGoalPanel, { goal: goalPanel(direct)! })));
    expect(html).toContain('내가 멈췄어요 · 작업을 모두 뺐어요');
    expect(html).not.toContain('0개 중 0개');
  });
  it('no dash joins', () => {
    for (const v of [ko['goal.allDropped'], en['goal.allDropped']]) expect(v).not.toMatch(/—| - /);
  });
});

describe('dev-94 (qa-38 B4 again): the merge card waits for the goal\'s work', () => {
  const g = { id: 'plan-1', goal: 'Cart, build and docs' };
  const planned = (s2: Task['status'], s3: Task['status']) => [
    T('plan-1', { kind: 'plan', status: 'done', goalBatch: g, planGoalId: 'g1' }),
    T('cart', { status: 'done', goalBatch: g, planGoalId: 'g1', mergedAs: 'a'.repeat(40) }),
    T('build', { status: s2, goalBatch: g, planGoalId: 'g1' }),
    T('docs', { status: s3, goalBatch: g, planGoalId: 'g1' }),
  ];
  it('task 1 of 3 done → no card; all done or dropped → the card', () => {
    expect(mergeReady(gate(['cart']), planned('running', 'queued'))).toBe(false);
    expect(mergeReady(gate(['cart']), planned('done', 'failed'))).toBe(false);
    expect(mergeReady(gate(['cart']), planned('done', 'skipped'))).toBe(true);
    // a review of the merged task doesn't hold it back
    expect(mergeReady(gate(['cart']), [...planned('done', 'done'), T('rev', { reviewOf: 'cart', status: 'running', planGoalId: 'g1' })])).toBe(true);
  });
  it('a direct goal by its batch; a task with no goal never holds a merge back', () => {
    const b = { id: 'a', goal: 'two steps' };
    expect(mergeReady(gate(['a']), [T('a', { status: 'done', goalBatch: b }), T('b', { goalBatch: b })])).toBe(false);
    expect(mergeReady(gate(['x']), [T('x', { status: 'done' }), T('y')])).toBe(true);
  });
  it('the chat\'s fallback card follows the same rule (it showed the card at task 1 of 3)', () => {
    expect(orphanMerges([gate(['cart'])], [], planned('running', 'queued'))).toEqual([]);
    expect(orphanMerges([gate(['cart'])], [], planned('done', 'done'))).toEqual(['merge-main-1']);
  });
});
