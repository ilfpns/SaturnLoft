import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { msg, type AgentState, type Task } from '@oma/shared';
import { blockGoal } from './blockModel.ts';
import { goalPanel } from './taskGoal.ts';
import { goalSummary } from './goalPanel.ts';
import { TaskGoalPanel } from './TaskGoalPanel.tsx';
import { homeModel } from './dashboard/homeModel.ts';
import { systemModel } from '../universe/model.ts';
import type { OfficeSummary } from '../offices.ts';
import { getLang, setLang, t } from '../i18n/index.ts';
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
const office = { id: 'o1', name: 'shop', path: '/shop' };
const T = (id: string, over: Partial<Task> = {}): Task => ({ id, title: id, deps: [], status: 'queued', office: 'o1', createdAt: 1, ...over });
const batch = { id: 'plan-g', goal: 'Add greet and farewell helpers' };
const agent = (id: string, status: AgentState['status'], name = id): AgentState => ({ id, name, source: 'claude-code', status, lastTs: 1, tokens: { in: 0, out: 0 }, log: [], office });
// a goal the user stopped: greet done, farewell dropped as the last open task
const stopped = [
  T('plan-g', { goalBatch: batch, kind: 'plan', status: 'done', assignee: 'lead' }),
  T('greet', { goalBatch: batch, status: 'done', assignee: 'w', endedAt: 5, createdAt: 2 }),
  T('farewell', { goalBatch: batch, status: 'skipped', assignee: 'w', endedAt: 9, createdAt: 3, reasonMsg: msg('task.goalStopped') }),
];
const plainSkip = stopped.map((x) => (x.id === 'farewell' ? { ...x, reasonMsg: msg('task.skippedByUser') } : x));

describe('dev2-55: a stopped goal reads "내가 멈췄어요" wherever goal progress shows', () => {
  it('goal models: stopped, counting only the work really done (the dropped task is not progress)', () => {
    // dev-90 (qa-40 m3): the dropped task leaves both numbers and is counted apart
    expect(blockGoal(stopped)).toEqual({ title: 'Add greet and farewell helpers', done: 1, total: 1, dropped: 1, stopped: true });
    expect(goalPanel(stopped)).toMatchObject({ done: 1, total: 1, dropped: 1, progress: 1, stopped: true });
    // the classic Tasks page summary counts the plan task too (as before); it still knows the goal stopped
    expect(goalSummary(stopped)).toMatchObject({ done: 2, total: 2, dropped: 1, pct: 100, stopped: true });
    // a plain skip that didn't stop anything: not stopped, and the dropped task isn't "done" either
    expect(blockGoal(plainSkip)).toEqual({ title: 'Add greet and farewell helpers', done: 1, total: 1, dropped: 1 });
    expect(goalPanel(plainSkip)!.stopped).toBeUndefined();
  });

  it('project view: the Master tag says "Master · 내가 멈췄어요", not "2/2 끝"', () => {
    const agents = { lead: agent('lead', 'idle', 'shop-master'), w: agent('w', 'idle', 'shop-dev') };
    const ko1 = withLang('ko', () => systemModel({ officeId: 'o1', agents, tasks: stopped, mainId: 'lead', gatesPending: 0, harness: true }));
    expect(ko1.sun).toMatchObject({ name: 'Master', progress: '내가 멈췄어요' });
    expect(ko1.sun!.label).toContain('내가 멈췄어요');
    expect(ko1.sun!.label).not.toContain('끝');
    const en1 = withLang('en', () => systemModel({ officeId: 'o1', agents, tasks: stopped, mainId: 'lead', gatesPending: 0, harness: true }));
    expect(en1.sun!.progress).toBe('Stopped by you');
    // not stopped → the count, the dropped task said apart (dev-90)
    expect(withLang('ko', () => systemModel({ officeId: 'o1', agents, tasks: plainSkip, mainId: 'lead', gatesPending: 0, harness: true })).sun!.progress).toBe('1/1 끝\u00a0· 1개 뺌');
  });

  it('Dashboard projects row and the goal panels', () => {
    const sum: OfficeSummary = { ...office, agentIds: ['lead', 'w'], total: 2, working: 0, waiting: 0, errors: 0 };
    const m = homeModel({ agents: {}, tasks: stopped, runtimes: {}, offices: [sum], now: 10 });
    expect(m.projects[0]).toMatchObject({ id: 'o1', stopped: true, progress: 1 });
    expect(homeModel({ agents: {}, tasks: plainSkip, runtimes: {}, offices: [sum], now: 10 }).projects[0]!.stopped).toBeUndefined();
    const html = withLang('ko', () => renderToStaticMarkup(createElement(TaskGoalPanel, { goal: goalPanel(stopped)! })));
    expect(html).toMatch(/내가 멈췄어요\s·\s1개 중 1개 끝냈어요\s·\s1개 뺌/);
    expect(withLang('en', () => t('goal.stoppedCount', { done: 1, n: 2 }))).toMatch(/^Stopped by you\s·\s1 of 2 done$/);
  });

  it('no "—" or " - " in the new strings', () => {
    for (const k of ['goal.stopped', 'goal.stoppedCount'] as const) for (const v of [en[k], ko[k]]) expect(v).not.toMatch(/—| - /);
  });
});
