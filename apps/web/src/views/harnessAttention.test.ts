import { describe, expect, it } from 'vitest';
import type { Gate, HarnessRuntimeState, Task } from '@oma/shared';
import { harnessAttentionItems } from './dashModel.ts';
import { pinOptions } from './TaskSide.tsx';
import { reduceMessage, useStore, type Data } from '../store.ts';
import { gateAskKinds, gateWhere, sortGates } from './GatesPanel.tsx';

const t = (id: string, over: Partial<Task>): Task => ({ id, title: id.toUpperCase(), deps: [], status: 'queued', office: 'o1', ...over });
const rt = (officeId: string, over: Partial<HarnessRuntimeState> = {}): HarnessRuntimeState => ({ officeId, state: 'running', prefix: 'h', planner: 'noop', ...over });

describe('harness attention: qa-2 office cards', () => {
  it('B5: rate-limit cooldown card per kind when the office has queued tasks; role errors and a lock get a card', () => {
    const tasks = [t('a', { attention: 'rate-limited' }), t('b', { office: 'o2', status: 'done' })];
    const limits = [{ kind: 'claude' as const, until: 1_000_000, reason: 'h-worker: usage limit' }];
    const items = harnessAttentionItems(
      tasks,
      {
        o1: rt('o1', { limits, roleErrors: ["역할 이름 'dev'이 2개 파일에 있습니다"] }),
        o2: rt('o2', { limits }), // 대기 Task 없음 → 카드 없음
        o3: rt('o3', { state: 'locked', lockedBy: { harness: 'oh-my-agents', pid: 42, host: 'mac', startedAt: '' } }),
      },
      (id) => id,
    );
    expect(items.map((i) => [i.kind, i.officeId])).toEqual([
      ['role-error', 'o1'],
      ['locked', 'o3'],
      ['rate-limited', 'o1'],
    ]);
    expect(items[2]).toMatchObject({ title: 'Claude 사용량 한도에 걸렸어요', until: 1_000_000 });
    expect(items[2]!.text).toContain('작업 1개가 기다려요');
    expect(items[1]!.text).toContain('pid 42');
  });
});

describe('harness attention (dashboard 주의 필요)', () => {
  it('lists needs-human, approval-waiting, stalled per task and budget-stop per office', () => {
    const tasks = [
      t('a', { status: 'running', attention: 'stalled', reason: 'h-worker: 12분 동안 이벤트 없음', startedAt: 5 }),
      t('b', { status: 'failed', attention: 'needs-human', reason: 'worker failed — 재시도 3번 실패', endedAt: 9 }),
      t('c', { status: 'running', attention: 'approval-waiting', reason: '4분째 승인 대기', startedAt: 7 }),
      t('d', { attention: 'agent-busy' }), // 대기 알림은 올리지 않는다
      t('e', { attention: 'budget-stop' }), // 예산은 오피스 하나로
      t('f', { status: 'failed', attention: 'needs-human', office: 'o2', endedAt: 20 }),
      { id: 'x', title: 'legacy', deps: [], status: 'failed' } as Task,
    ];
    const runtimes = { o1: rt('o1', { budget: { todayUsd: 1.234, limitUsd: 1, state: 'stop' } }), o2: rt('o2', { budget: { todayUsd: 0, limitUsd: null, state: 'none' } }) };
    const items = harnessAttentionItems(tasks, runtimes, (id) => (id === 'o1' ? 'Demo' : id));
    expect(items.map((i) => [i.kind, i.taskId ?? '-', i.officeName])).toEqual([
      ['needs-human', 'b', 'Demo'],
      ['needs-human', 'f', 'o2'],
      ['approval-waiting', 'c', 'Demo'],
      ['stalled', 'a', 'Demo'],
      ['budget-stop', '-', 'Demo'],
    ]);
    expect(items.at(-1)!.text).toBe('$1.23 / 예산 $1.00\u00a0· 작업 2개가 기다려요 (내일이 되거나 예산을 올리면 이어서 해요)');
    expect(harnessAttentionItems(tasks, runtimes, (id) => id, new Set(['o2'])).map((i) => i.taskId)).toEqual(['f']);
  });

  it('pin options: <prefix>-<role> plus visible numbered agents of that role', () => {
    expect(pinOptions('h3', 'worker', ['h3-worker-2', 'h3-worker', 'h3-workers', 'h3-git', 'x-worker', 'h3-worker-10'])).toEqual(['h3-worker', 'h3-worker-2', 'h3-worker-10']);
    expect(pinOptions(undefined, 'worker', [])).toEqual([]);
  });

  it('openTask goes to the office graph with a focus', () => {
    useStore.getState().openTask('o1', 'b');
    expect(useStore.getState()).toMatchObject({ view: 'graph', officeId: 'o1', taskFocus: { officeId: 'o1', taskId: 'b' } });
    useStore.getState().clearTaskFocus();
    expect(useStore.getState().taskFocus).toBeNull();
  });

  it('H4: merge-conflict / gate-failed per task and pending gates per office', () => {
    const tasks = [
      t('m', { status: 'failed', attention: 'merge-conflict', reason: 'oma/integration에 머지하다 충돌', endedAt: 3 }),
      t('g', { status: 'failed', attention: 'gate-failed', reason: '리뷰 판정 없음', endedAt: 4 }),
    ];
    const items = harnessAttentionItems(tasks, { o1: rt('o1', { worktrees: true, gatesPending: 2 }), o2: rt('o2', { worktrees: true, gatesPending: 0 }) }, (id) => id);
    expect(items.map((i) => [i.kind, i.taskId ?? '-', i.title])).toEqual([
      ['merge-conflict', 'm', 'M'],
      ['gate-failed', 'g', 'G'],
      ['gate-pending', '-', '승인을 기다리는 게이트 2개'],
    ]);
    useStore.getState().openTask('o1', undefined, true);
    expect(useStore.getState().taskFocus).toEqual({ officeId: 'o1', gates: true });
    useStore.getState().clearTaskFocus();
  });

  it('gates: WS message replaces the office list; pending first then newest', () => {
    const g = (id: string, status: Gate['status'], createdAt: number): Gate => ({ id, office: 'o1', kind: 'merge-main', taskIds: [], summary: '', status, createdAt });
    const empty: Data = { agents: {}, tasks: [], events: [], firstSeen: [], repos: {}, runtimes: {}, gates: {}, conflicts: {}, projects: [], inbox: {} };
    const d = reduceMessage(empty, { type: 'gates', officeId: 'o1', gates: [g('a', 'approved', 1), g('b', 'pending', 2)] });
    expect(d.gates!.o1!.map((x) => x.id)).toEqual(['a', 'b']);
    expect(sortGates([g('a', 'approved', 5), g('b', 'pending', 1), g('c', 'rejected', 9), g('d', 'pending', 3)]).map((x) => x.id)).toEqual(['d', 'b', 'c', 'a']);
  });

  it('gates: "next steps" leaves out kinds already waiting; GitHub remote is named', () => {
    const g = (kind: Gate['kind']): Gate => ({ id: kind, office: 'o1', kind, taskIds: [], summary: '', status: 'pending', createdAt: 0 });
    expect(gateAskKinds([])).toEqual(['push', 'pr']);
    expect(gateAskKinds([g('push')])).toEqual(['pr']);
    expect(gateAskKinds([g('push'), g('pr'), g('merge-main')])).toEqual([]);
    const gh = { upstream: 'up/main', remote: { provider: 'github', available: false, reason: '' } } as unknown as Parameters<typeof gateWhere>[0];
    expect(gateWhere(gh)).toBe('GitHub(up)');
  });
});
