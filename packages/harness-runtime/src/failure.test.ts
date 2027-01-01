import { describe, expect, it } from 'vitest';
import { koText, msg, type Gate, type RoleDef, type Task } from '@oma/shared';
import type { PlanIssue } from '@oma/harness-core';
import { failureInfo } from './failure.ts';
import { PLAN_ISSUE_MSG, planIssuesMsg } from './runtime.ts';

const role = (name: string, write: boolean, paths: string[] = []): RoleDef => ({ name, kind: 'claude', orchestrator: false, permissions: { write, git: 'none', paths }, context: { clearAt: 50, keepForFollowUp: true }, lang: 'en', extra: {}, body: '' });
const roles = [role('master', false), role('docs', true, ['docs/**']), role('dev', true)];
const t = (over: Partial<Task>): Task => ({ id: 't1', title: 'T', deps: [], status: 'failed', attempts: 2, role: 'docs', ...over });
const ctx = (gates: Gate[] = []) => ({ officeId: 'o', roles, gates });
const ids = (x: ReturnType<typeof failureInfo>) => x.actions.map((a) => a.id);

describe('failure standard (D113, brief-34 §3-5)', () => {
  it('one of six causes, a plain reason, what Master already tried, ordered actions with the recommendation first (why) and stop last', () => {
    // dev2-57 (qa-39 B1/C3): a test command that couldn't run is setup, said plainly — not "작업자가 일을 끝내지 못했어요"
    const setup = failureInfo(t({ attention: 'needs-human', reasonMsg: { code: 'task.testCantRun', params: { tool: 'npm' } } as never, test: { ok: false, command: 'npm test', code: 127, tail: 'sh: npm: command not found', ms: 1, cantRun: { tool: 'npm' } } }), ctx());
    expect(setup).toMatchObject({ cause: 'environment', reason: { code: 'task.testCantRun', params: { tool: 'npm' } } });
    expect(setup.actions.map((a) => [a.id, a.why?.code])).toEqual([['open-terminal', 'fail.why.testSetup'], ['retry', 'fail.why.testSetupRetry'], ['stop', undefined]]);
    const test = failureInfo(t({ reasonMsg: { code: 'task.testFailed', params: { code: 1 } } as never, test: { ok: false, command: 'npm test', code: 1, tail: 'x', ms: 1 } }), ctx());
    expect(test).toMatchObject({ cause: 'test', reason: { code: 'fail.reason.test', params: { command: 'npm test' } }, detail: { code: 'task.testFailed' }, tried: { attempts: 2 } });
    expect(ids(test)).toEqual(['retry', 'stop']);
    expect(test.actions[0]).toMatchObject({ why: { code: 'fail.why.test' }, method: 'PATCH', url: '/api/offices/o/tasks/t1', body: { status: 'queued' } });
    expect(test.actions[1]!.why).toBeUndefined();
    expect(ids(failureInfo(t({ attention: 'needs-human' }), ctx()))).toEqual(['retry', 'stop']);
    // 권한: 그 파일을 고칠 수 있는 다른 쓰기 역할에게 (paths가 좁은 docs → 넓은 dev)
    const perm = failureInfo(t({ reasonMsg: { code: 'task.ownsViolation' } as never }), ctx());
    expect(perm.cause).toBe('permission');
    expect(perm.actions[0]).toMatchObject({ id: 'hand-to', label: { code: 'fail.btnHandTo', params: { role: 'dev' } }, body: { role: 'dev', status: 'queued' }, why: { code: 'fail.why.permission' } });
    // 충돌: 최신 내용 위에서 다시 (+ 브랜치 처음부터)
    expect(ids(failureInfo(t({ attention: 'merge-conflict', branch: 'oma/t1' }), ctx()))).toEqual(['retry-latest', 'restart', 'stop']);
    // 예산: 화면 열기 (API 아님)
    expect(failureInfo(t({ attention: 'budget-stop' }), ctx()).actions[0]).toMatchObject({ id: 'open-budget', open: { kind: 'budget' } });
    // 환경: 그 담당 터미널 → 다시 → 그만두기
    const env = failureInfo(t({ attention: 'herdr-missing', assigneeName: 'ns-dev' }), ctx());
    expect(ids(env)).toEqual(['open-terminal', 'retry', 'stop']);
    expect(env.actions[0]).toMatchObject({ open: { kind: 'terminal', id: 'ns-dev' } });
    // 되돌리기 실패 (D106) → 처음부터가 추천
    expect(failureInfo(t({ revertFailed: true, attention: 'gate-failed' }), ctx()).actions[0]).toMatchObject({ id: 'restart', url: '/api/offices/o/tasks/t1/restart-branch' });
    for (const f of [test, perm, env]) expect(f.actions.length).toBeLessThanOrEqual(4);
  });

  it('qa-29 B2: a dirty work folder is setup (environment), not the worker — clean up first, retry is not the recommendation', () => {
    for (const code of ['wt.dirty', 'wt.holderDirty']) {
      const f = failureInfo(t({ attention: 'needs-human', reasonMsg: { code, params: { path: '/x', n: 1, branch: 'detached' } } as never }), ctx());
      expect(f.cause).toBe('environment');
      expect(f.actions[0]).toMatchObject({ id: 'open-terminal', why: { code: 'fail.why.dirty' } });
      expect(f.actions.map((a) => a.id)).toEqual(['open-terminal', 'retry', 'stop']);
      expect(f.actions[1]!.why).toBeUndefined();
    }
    // leftovers kept on their own branch → said on the card
    expect(failureInfo(t({ kept: { branch: 'oma/leftover-t1', files: 2, at: 1 } }), ctx()).kept).toEqual({ code: 'fail.kept', params: { n: 2, branch: 'oma/leftover-t1' } });
    expect(failureInfo(t({}), ctx()).kept).toBeUndefined();
  });

  it('qa-40 m8: a plan that failed its checks says why in plain words; m1: the drop action is "작업 빼기"', () => {
    const why = msg('task.planInvalidWhy', { what: msg('plan.issue.tier-mismatch') });
    const f = failureInfo(t({ kind: 'plan', attention: 'plan-invalid', reasonMsg: why }), ctx());
    expect(f.reason).toEqual(why);
    expect(koText(f.reason)).toBe('고친 계획도 검사를 통과하지 못했어요: 계획의 크기 등급이 목표의 완료 기준과 달라요. 내가 판단해야 해요');
    expect(koText(f.actions.at(-1)!.label)).toBe('작업 빼기');
  });

  it('qa-40 m8: every plan-check code has plain words, the first error leads, more kinds are counted', () => {
    for (const [code, key] of Object.entries(PLAN_ISSUE_MSG)) expect(koText(msg(key)), code).not.toMatch(/[a-z]+-[a-z]+|plan\.issue/);
    const issue = (code: PlanIssue['code'], severity: PlanIssue['severity'] = 'error'): PlanIssue => ({ code, severity, path: 'tier', message: 'x' });
    expect(koText(planIssuesMsg([issue('owns-broad', 'warning'), issue('tier-mismatch'), issue('dep-cycle'), issue('dep-cycle')]))).toBe('계획의 크기 등급이 목표의 완료 기준과 달라요 (그 밖에 1개)');
  });

  it('"nothing merged yet" is only said when true (integration and main)', () => {
    expect(failureInfo(t({}), ctx())).toMatchObject({ nothingMerged: true, projectUnchanged: true, guarantee: { code: 'fail.nothingMerged' } });
    // 통합 브랜치에는 합쳐졌지만 main은 그대로 (예: 다시 고쳐 달라고 한 뒤 실패)
    expect(failureInfo(t({ mergedAs: 'abc' }), ctx())).toMatchObject({ nothingMerged: false, projectUnchanged: true, guarantee: { code: 'fail.projectUnchanged' } });
    const approved: Gate = { id: 'g', office: 'o', kind: 'merge-main', taskIds: ['t1'], summary: '', status: 'approved', createdAt: 0 };
    const both = failureInfo(t({ mergedAs: 'abc' }), ctx([approved]));
    expect(both).toMatchObject({ nothingMerged: false, projectUnchanged: false });
    expect(both.guarantee).toBeUndefined();
    // 목표의 재계획 횟수도 "이미 한 것"에
    expect(failureInfo(t({ planGoalId: 'g-1' }), { ...ctx(), goal: { goalId: 'g-1', goal: 'g', planTaskId: 'p', state: 'running', rev: 2, replans: 1, createdAt: 0 } }).tried).toEqual({ attempts: 2, replans: 1 });
  });
});
