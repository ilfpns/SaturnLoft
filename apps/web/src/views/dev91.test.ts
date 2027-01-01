import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AgentState, OfficeRoles, RoleDef, Task } from '@oma/shared';
import { taskWorkerName } from '../taskWorker.ts';
import { TaskBoard } from './TaskBoard.tsx';
import { rosterRows } from './TeamRoster.tsx';
import { homeModel } from './dashboard/homeModel.ts';
import type { OfficeSummary } from '../offices.ts';

const office = { id: 'o1', name: 'shop', path: '/shop' };
const agent = (id: string, name: string, pane = name): AgentState => ({ id, name, source: 'claude-code', status: 'idle', lastTs: 1, tokens: { in: 0, out: 0 }, log: [], office, meta: { herdr: { name: pane } } });
// dev-90's fixture: d2 was handed to shop-dev-2 (pane p3) but carried the name "shop-dev" (copied from another task)
const agents = { 'herdr:w9:p2': agent('herdr:w9:p2', 'shop-dev'), 'herdr:w9:p3': agent('herdr:w9:p3', 'shop-dev-2') };
const d2: Task = { id: 'd2', title: '쿠폰 코드 형식 검사', deps: [], status: 'skipped', office: 'o1', createdAt: 1, endedAt: 5, role: 'dev', assignee: 'herdr:w9:p3', assigneeName: 'shop-dev' };

describe('dev-91: every view names a task by its real worker', () => {
  it('the live agent behind assignee wins (pane name with -N); the stored name only when the agent has gone', () => {
    expect(taskWorkerName(d2, agents)).toBe('shop-dev-2');
    expect(taskWorkerName(d2, {})).toBe('shop-dev');
    // an agent shown under another name (a Claude session in that pane) still reads as its pane
    expect(taskWorkerName(d2, { 'herdr:w9:p3': agent('herdr:w9:p3', 'Fix the coupon form', 'shop-dev-2') })).toBe('shop-dev-2');
    expect(taskWorkerName({ assignee: 'x' }, {})).toBe('x');
    expect(taskWorkerName({}, agents)).toBeUndefined();
  });

  it('board card', () => {
    const html = renderToStaticMarkup(createElement(TaskBoard, { tasks: [d2], gates: [], agents, onApprove: () => undefined, onReview: () => undefined }));
    expect(html).toContain('shop-dev-2');
    expect(html).not.toMatch(/>shop-dev</);
  });

  it('dashboard "done today" and the Tasks roster rows', () => {
    const done = { ...d2, status: 'done' as const, endedAt: Date.now() };
    const sum: OfficeSummary = { ...office, agentIds: Object.keys(agents), total: 2, working: 0, waiting: 0, errors: 0 };
    const m = homeModel({ agents, tasks: [done], runtimes: {}, offices: [sum], now: Date.now() });
    expect(m.done.recent.find((x) => x.title === d2.title)?.who).toBe('shop-dev-2');
    const role = { name: 'dev', kind: 'claude', orchestrator: false } as unknown as RoleDef;
    const roles: OfficeRoles = { prefix: 'shop', herdr: true, officeIssues: [], roles: [{ file: 'dev.md', issues: [], role, panes: [{ name: 'shop-dev', status: 'idle', agent: 'claude' }, { name: 'shop-dev-2', status: 'idle', agent: 'claude' }] }] } as OfficeRoles;
    const running = { ...d2, status: 'running' as const };
    const rows = rosterRows(roles, agents, [running], Date.now());
    expect(rows.find((r) => r.name === 'shop-dev')?.task).toBeUndefined();
    expect(rows.find((r) => r.name === 'shop-dev-2')?.task?.id).toBe('d2');
  });
});
