import { describe, expect, it } from 'vitest';
import type { Gate, HarnessGoal, ProgressEvent, Task } from '@oma/shared';
import { buildInbox, masterHead } from './inbox.ts';

const NOW = 10_000;
const task = (id: string, over: Partial<Task> = {}): Task => ({ id, title: id.toUpperCase(), deps: [], status: 'queued', createdAt: 100, ...over });
const gate = (id: string, over: Partial<Gate> = {}): Gate => ({ id, office: 'o', kind: 'merge-main', taskIds: ['a'], summary: '', status: 'pending', createdAt: 500, ...over });
const goal = (over: Partial<HarnessGoal>): HarnessGoal => ({ goalId: 'g-1', goal: 'Onboarding page', planTaskId: 'p', state: 'running', rev: 1, replans: 0, createdAt: 0, ...over });
const base = { officeId: 'o', tasks: [] as Task[], goals: [] as HarnessGoal[], gates: [] as Gate[], feed: [] as ProgressEvent[], now: NOW };

describe('inbox (D109)', () => {
  it('collects every kind with stable ids and the API each needs; high risk first, then oldest', () => {
    const items = buildInbox({
      ...base,
      tasks: [
        task('p2', { status: 'pending', attention: 'protected-review', gatedFiles: ['package.json'], endedAt: 900, planGoalId: 'g-1' }),
        task('rc', { status: 'queued', attention: 'role-changed', role: 'dev', createdAt: 50 }),
        task('pv1', { status: 'pending', attention: 'awaiting-approval', planGoalId: 'g-2' }),
        task('pv2', { status: 'pending', attention: 'awaiting-approval', planGoalId: 'g-2' }),
        task('ct', { status: 'pending', attention: 'contract-review' }),
        task('f1', { status: 'failed', attention: 'gate-failed', reasonMsg: { code: 'task.testFailed', params: {} } as never, endedAt: 300 }),
        task('f2', { status: 'failed', attention: 'gate-failed', reasonMsg: { code: 'task.testFailed', params: {} } as never, endedAt: 200 }),
        task('rv', { status: 'failed', attention: 'merge-conflict', revertFailed: true, endedAt: 400 }),
        task('ok', { status: 'running' }),
        task('review-x', { status: 'failed', reviewOf: 'x' }),
      ],
      gates: [gate('gm'), gate('gp', { kind: 'push', createdAt: 600 }), gate('old', { status: 'approved' })],
      goals: [goal({ state: 'escalated', escalation: 'replan-cap', updatedAt: 700 })],
      runtime: { officeId: 'o', state: 'running', prefix: 'ns', planner: 'lead', orchestrationPending: { reviewer: false } as never },
      feed: [
        { id: 'perm:ns-dev', kind: 'pane.waitingPermission', at: 800, firstAt: 800, agent: 'ns-dev', taskId: 'a', data: { tool: 'Bash', writes: true, oneTimeAllowed: true, fingerprint: 'fp', state: 'waiting' } },
        { id: 'perm:ns-x', kind: 'pane.waitingPermission', at: 1, firstAt: 1, agent: 'ns-x', data: { state: 'allowed' } },
        { id: 'question:a:1:0', kind: 'question.asked', at: 850, firstAt: 850, taskId: 'a', data: { qid: 'a:1:0', taskId: 'a', taskTitle: 'A', text: 'Add lodash?', to: 'user', topic: 'protected', state: 'open' } },
        { id: 'question:a:1:1', kind: 'question.asked', at: 1, firstAt: 1, data: { qid: 'a:1:1', to: 'master', state: 'asked' } },
      ],
    });
    expect(items.map((i) => `${i.id}:${i.risk}`)).toEqual([
      'team-settings:high',
      'gate:gp:high',
      'escalated:g-1:high',
      'perm:ns-dev:high',
      'question:a:1:0:high',
      'protected:p2:high',
      'failed:test:medium',
      'failed:conflict:medium',
      'gate:gm:medium',
      'contract:ct:low',
      'preview:g-2:low',
    ]);
    const by = Object.fromEntries(items.map((i) => [i.id, i]));
    expect(by['gate:gm']).toMatchObject({ kind: 'merge-main', primary: { method: 'POST', url: '/api/offices/o/gates/gm/approve' }, feedId: 'merge:gm' });
    expect(by['protected:p2']).toMatchObject({ primary: { id: 'reject', body: { approve: false } }, secondary: { id: 'approve', body: { approve: true } }, goalId: 'g-1' });
    expect(by['team-settings']).toMatchObject({ roles: ['dev'], settingsPending: true, primary: { url: '/api/offices/o/role-changes/dev/restore' } });
    expect(by['preview:g-2']).toMatchObject({ taskIds: ['pv1', 'pv2'], primary: { url: '/api/offices/o/goals/g-2/approve' } });
    expect(by['failed:test']).toMatchObject({ count: 2, taskIds: ['f1', 'f2'] });
    expect(by['failed:test']!.primary).toBeUndefined();
    expect(by['failed:conflict']).toMatchObject({ primary: { id: 'restart', url: '/api/offices/o/tasks/rv/restart-branch' }, secondary: { id: 'stop', method: 'PATCH', body: { status: 'skipped' } } });
    // 실패 표준 (D113): 하나일 때 카드 데이터 전부 — 원인·사람 말·추천 이유·보장 문구·버튼 순서
    expect(by['failed:conflict']!.failure).toMatchObject({ cause: 'conflict', reason: { code: 'fail.reason.conflict' }, guarantee: { code: 'fail.nothingMerged' }, actions: [{ id: 'restart', why: { code: 'fail.why.revertFailed' } }, { id: 'stop' }] });
    expect(by['failed:conflict']!.why).toEqual({ code: 'fail.reason.conflict', params: {} });
    expect(by['failed:test']!.failure).toBeUndefined(); // 묶음은 카드 데이터 없이 (각 작업에서)
    expect(by['perm:ns-dev']).toMatchObject({ primary: { body: { action: 'allow', fingerprint: 'fp' } }, secondary: { body: { action: 'deny' } }, feedId: 'perm:ns-dev' });
    expect(by['question:a:1:0']).toMatchObject({ primary: { url: '/api/offices/o/master/questions/a%3A1%3A0/answer' }, why: { code: 'raw', params: { s: 'Add lodash?' } } });
    for (const i of items) expect(i.ifIgnored.code, i.id).toMatch(/^inbox\.ignore/);
  });

  it('a single failed task gets [다시 해 보기] (PATCH queued) and [이 작업 빼고 계속]; refused permission prompts have no allow button', () => {
    const [f] = buildInbox({ ...base, tasks: [task('f', { status: 'failed', attention: 'needs-human' })] });
    expect(f).toMatchObject({ id: 'failed:agent', primary: { id: 'retry', method: 'PATCH', url: '/api/offices/o/tasks/f', body: { status: 'queued' } }, secondary: { id: 'stop' }, failure: { cause: 'agent', actions: [{ id: 'retry', why: { code: 'fail.why.agent' } }, { id: 'stop' }] } });
    // 예산: 추천이 화면 열기 → primary 없음 (failure.actions로 그린다), secondary = 그만두기
    const [b] = buildInbox({ ...base, tasks: [task('b', { status: 'failed', attention: 'budget-stop' })] });
    expect(b!.failure!.actions.map((a) => a.id)).toEqual(['open-budget', 'stop']);
    expect(b!.primary).toBeUndefined();
    expect(b!.secondary).toMatchObject({ id: 'stop' });
    const [p] = buildInbox({ ...base, feed: [{ id: 'perm:ns-m', kind: 'pane.waitingPermission', at: 1, firstAt: 1, agent: 'ns-m', data: { tool: 'Bash', writes: false, oneTimeAllowed: false, refusal: { code: 'perm.readOnlyBash' }, fingerprint: 'x', state: 'waiting' } }] });
    expect(p!.primary).toBeUndefined();
    expect(p).toMatchObject({ risk: 'medium', why: { code: 'perm.readOnlyBash' }, secondary: { id: 'deny' } });
    expect(buildInbox(base)).toEqual([]);
  });

  it('dev2-57 (qa-39 B1): a test command that could not run is a setup row with the plain cause (one task, or several with the same cause)', () => {
    const cant = { status: 'failed' as const, attention: 'needs-human' as const, reasonMsg: { code: 'task.testCantRun' as const, params: { tool: 'npm' } } };
    const [one] = buildInbox({ ...base, tasks: [task('a', cant)] });
    expect(one).toMatchObject({ id: 'failed:environment', why: { code: 'task.testCantRun', params: { tool: 'npm' } }, failure: { cause: 'environment' } });
    const [two] = buildInbox({ ...base, tasks: [task('a', cant), task('b', cant)] });
    expect(two).toMatchObject({ id: 'failed:environment', count: 2, why: { code: 'task.testCantRun', params: { tool: 'npm' } } });
    const [mixed] = buildInbox({ ...base, tasks: [task('a', cant), task('b', { ...cant, reasonMsg: { code: 'task.testCantRun' as const, params: { tool: 'pnpm' } } })] });
    expect(mixed!.why).toEqual({ code: 'fail.reason.environment' });
  });

  it('qa-28 N1: an escalated chat goal is named by its first line, never the acceptance criteria', () => {
    const chat = 'Add a greet() helper\n\nAcceptance criteria the user confirmed in chat:\n- npm test passes';
    const [old] = buildInbox({ ...base, goals: [goal({ state: 'escalated', escalation: 'replan-cap', goal: chat })] });
    expect(old!.what).toEqual({ code: 'inbox.escalated', params: { goal: 'Add a greet() helper' } });
    const [titled] = buildInbox({ ...base, goals: [goal({ state: 'escalated', escalation: 'replan-cap', goal: chat, title: 'Greet helper' })] });
    expect(titled!.what.params).toEqual({ goal: 'Greet helper' });
  });
});

describe('Master head (D115 → chip + next action)', () => {
  const h = (over: Partial<Parameters<typeof masterHead>[0]>) => masterHead({ hasHarness: true, tasks: [], goals: [], items: [], leadLive: true, ...over });
  it('phases in order and the chip derived server-side', () => {
    expect(h({ hasHarness: false })).toEqual({ chip: 'idle', phase: 'no-harness', next: 'setup' });
    expect(h({ takeover: 'moved' })).toMatchObject({ phase: 'moved', next: 'take-over-here' });
    expect(h({ runtime: { officeId: 'o', state: 'locked', prefix: 'ns', planner: '' } })).toMatchObject({ phase: 'moved' });
    expect(h({ takeover: 'handing-over' })).toEqual({ chip: 'waiting', phase: 'handing-over' });
    const merge = buildInbox({ ...base, gates: [gate('g')] });
    expect(h({ items: merge })).toEqual({ chip: 'waiting', phase: 'waiting', next: 'open-inbox' });
    const failed = buildInbox({ ...base, tasks: [task('f', { status: 'failed', attention: 'needs-human' })] });
    expect(h({ items: failed })).toMatchObject({ chip: 'blocked', phase: 'waiting' });
    expect(h({ leadLive: false })).toEqual({ chip: 'idle', phase: 'lead-off', next: 'start-lead' });
    expect(h({ tasks: [task('pl', { kind: 'plan', status: 'running' })] })).toEqual({ chip: 'planning', phase: 'working' });
    expect(h({ goals: [goal({ state: 'replanning' })] })).toMatchObject({ chip: 'planning' });
    expect(h({ tasks: [task('w', { status: 'running' })] })).toEqual({ chip: 'working', phase: 'working' });
    expect(h({ runtime: { officeId: 'o', state: 'running', prefix: 'ns', planner: '', budget: { todayUsd: 5, limitUsd: 5, state: 'stop' } } })).toMatchObject({ chip: 'blocked' });
    expect(h({})).toEqual({ chip: 'idle', phase: 'idle' });
  });
});
