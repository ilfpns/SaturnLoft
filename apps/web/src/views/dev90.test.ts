import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AgentState, Gate, Task } from '@oma/shared';
import { blockGoal } from './blockModel.ts';
import { goalPanel } from './taskGoal.ts';
import { goalSummary } from './goalPanel.ts';
import { TaskGoalPanel } from './TaskGoalPanel.tsx';
import { homeModel } from './dashboard/homeModel.ts';
import { goalScope, planetProgress, systemModel } from '../universe/model.ts';
import { teamRowTask } from '../universe/MasterPanel.tsx';
import type { OfficeSummary } from '../offices.ts';
import { getLang, setLang } from '../i18n/index.ts';
import { en } from '../i18n/en.ts';
import { ko } from '../i18n/ko.ts';

const withLang = <R,>(lang: 'en' | 'ko', fn: () => R): R => {
  const before = getLang();
  setLang(lang, false);
  try {
    return fn();
  } finally {
    setLang(before, false);
  }
};
const office = { id: 'o1', name: 'ext', path: '/ext' };
const T = (id: string, over: Partial<Task> = {}): Task => ({ id, title: id, deps: [], status: 'queued', office: 'o1', createdAt: 1, ...over });
const agent = (id: string, status: AgentState['status'], name = id): AgentState => ({ id, name, source: 'claude-code', status, lastTs: 1, tokens: { in: 0, out: 0 }, log: [], office });
const g1 = { id: 'plan-1', goal: 'Set up the build', title: 'Set up the build' };
const g2 = { id: 'plan-2', goal: 'Tidy the checkout flow', title: 'Tidy the checkout flow' };
// qa-40 M1: goal 1 finished (dev2 did u2), goal 2 planned: y1 (dev) done, y2 (dev2) stopped on a question, y3 (dev) queued.
// Planned tasks carry their own objective in `goal`, never the goal title
const goal1 = [
  T('plan-1', { goalBatch: g1, kind: 'plan', status: 'done', assignee: 'lead', createdAt: 1 }),
  T('u1', { goalBatch: g1, goal: 'Write src/u1.', status: 'done', assignee: 'dev', createdAt: 2 }),
  T('u2', { goalBatch: g1, goal: 'Clean build output', title: 'Clean build output', status: 'done', assignee: 'dev2', createdAt: 3 }),
];
const goal2 = [
  T('plan-2', { goalBatch: g2, kind: 'plan', status: 'done', assignee: 'lead', createdAt: 10 }),
  T('y1', { goalBatch: g2, goal: 'Write src/y1.', status: 'done', assignee: 'dev', createdAt: 11 }),
  T('y2', { goalBatch: g2, goal: 'Write src/y2.', status: 'running', phase: 'work', assignee: 'dev2', createdAt: 12 }),
  T('y3', { goalBatch: g2, goal: 'Write src/y3.', status: 'queued', assignee: 'dev', createdAt: 13 }),
];
const before = [...goal1, ...goal2];
const after = before.map((x) => (x.id === 'y2' ? { ...x, status: 'skipped' as const } : x));
const agents = { lead: agent('lead', 'idle', 'ext-master'), dev: agent('dev', 'tool', 'ext-dev'), dev2: agent('dev2', 'waiting-user', 'ext-dev-2') };
const ring = (tasks: Task[], id: string) => systemModel({ officeId: 'o1', agents, tasks, mainId: 'lead', gatesPending: 0, harness: true }).planets.find((p) => p.id === id)?.progress;

describe('dev-90 (qa-40 M1): worker rings count only the current goal', () => {
  it('the scope is the current goalBatch work, even though each planned task has its own objective', () => {
    expect([...goalScope(before)!].sort()).toEqual(['y1', 'y2', 'y3']);
  });
  it('an older goal never leaks in; before the drop the waiting worker reads its running share, not 63%', () => {
    expect(ring(before, 'dev2')).toBe(0.25);
    expect(ring(before, 'dev')).toBe(0.5);
  });
  it('a worker whose only task in this goal was dropped has no ring; the other still shows its queued work', () => {
    expect(ring(after, 'dev2')).toBeUndefined();
    expect(ring(after, 'dev')).toBe(0.5);
  });
  it('failed (blocked) work stays left to do, never finished', () => {
    const failed = before.map((x) => (x.id === 'y2' ? { ...x, status: 'failed' as const } : x));
    expect(ring(failed, 'dev2')).toBe(0);
    expect(planetProgress([T('a', { status: 'done' }), T('b', { status: 'failed' })], new Set(['a', 'b']))).toBe(0.5);
  });
  it('a worker with no task in this goal has no ring', () => {
    expect(planetProgress(goal1.filter((x) => x.assignee === 'dev2'), goalScope(before))).toBeUndefined();
  });
  it('the dashboard "now" rows use the same scope', () => {
    const sum: OfficeSummary = { ...office, agentIds: ['lead', 'dev', 'dev2'], total: 3, working: 1, waiting: 1, errors: 0 };
    const rows = (tasks: Task[]) => homeModel({ agents, tasks, runtimes: {}, offices: [sum], now: 10 }).now.rows;
    expect(rows(before).find((r) => r.id === 'dev2')?.progress).toBe(0.25);
    expect(rows(after).find((r) => r.id === 'dev2')?.progress).toBeUndefined();
  });
});

describe('dev-90 (qa-40 m3): a dropped task is never counted as finished', () => {
  const ended = after.map((x) => (x.id === 'y3' ? { ...x, status: 'done' as const } : x));
  it('models leave it out of both numbers and count it apart', () => {
    expect(blockGoal(ended)).toEqual({ title: 'Tidy the checkout flow', done: 2, total: 2, dropped: 1 });
    expect(goalPanel(ended)).toMatchObject({ done: 2, total: 2, dropped: 1, progress: 1 });
    expect(goalSummary(ended)).toMatchObject({ done: 3, total: 3, dropped: 1, pct: 100 });
    expect(blockGoal(goal2)).toEqual({ title: 'Tidy the checkout flow', done: 1, total: 3 });
  });
  it('the Master tag and the goal tab say "2/2 끝 · 1개 뺌", not "3/3 끝"', () => {
    const sun = (lang: 'ko' | 'en') => withLang(lang, () => systemModel({ officeId: 'o1', agents, tasks: ended, mainId: 'lead', gatesPending: 0, harness: true }).sun!);
    expect(sun('ko').progress).toBe('2/2 끝 · 1개 뺌');
    expect(sun('ko').label).toContain('2개 중 2개 끝 · 1개 뺌');
    expect(sun('en').progress).toBe('2/2 done · 1 dropped');
    const html = withLang('ko', () => renderToStaticMarkup(createElement(TaskGoalPanel, { goal: goalPanel(ended)! })));
    expect(html).toMatch(/2개 중 2개 끝냈어요\s·\s0개 하는 중\s·\s1개 뺌/);
    // "split into 3" still counts every task the lead made
    expect(html).toContain('3개로 나눠 맡겼어요');
  });
  it('the new words have no dash joins', () => {
    for (const v of [ko['goal.dropped'], en['goal.dropped']]) expect(v).not.toMatch(/—| - /);
  });
});

describe('dev-90 (qa-40 m4): the 팀 row never shows a dropped or failed task as "순서 대기"', () => {
  it('skips dropped tasks; running, then waiting, then failed, then done', () => {
    expect(teamRowTask(after.filter((x) => goalScope(after)!.has(x.id)), 'dev2')).toBeUndefined();
    expect(teamRowTask([T('a', { status: 'skipped', assignee: 'w' }), T('b', { status: 'failed', assignee: 'w' })], 'w')?.id).toBe('b');
    expect(teamRowTask([T('a', { status: 'done', assignee: 'w' }), T('b', { status: 'queued', assignee: 'w' })], 'w')?.id).toBe('b');
    expect(teamRowTask([T('a', { status: 'queued', assignee: 'w' }), T('b', { status: 'running', assignee: 'w' })], 'w')?.id).toBe('b');
  });
});

describe('dev-90 (qa-40 c3): a finished count reads 100%', () => {
  it('1/1 done while the merge waits → 100% with "next: merge"; work left → still ≤ 95%', () => {
    const one = [T('plan-3', { goalBatch: g2, kind: 'plan', status: 'done' }), T('z', { goalBatch: g2, status: 'done', mergedAs: 'a'.repeat(40) })];
    expect(goalPanel(one, { gatesPending: 1 })).toMatchObject({ done: 1, total: 1, progress: 1, next: 'merge-approval' });
    const part = [...one, T('z2', { goalBatch: g2, status: 'running', phase: 'merge' })];
    const p = goalPanel(part, { gates: [{ id: 'm', office: 'o1', kind: 'merge-main', taskIds: ['z'], summary: '', status: 'pending', createdAt: 1 } as Gate] })!;
    expect(p.progress).toBeLessThanOrEqual(0.95);
    expect(p.next).toBeUndefined();
  });
});
