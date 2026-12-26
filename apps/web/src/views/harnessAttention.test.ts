import { describe, expect, it } from 'vitest';
import type { HarnessRuntimeState, Task } from '@oma/shared';
import { harnessAttentionItems } from './dashModel.ts';
import { pinOptions } from './TaskSide.tsx';
import { useStore } from '../store.ts';

const t = (id: string, over: Partial<Task>): Task => ({ id, title: id.toUpperCase(), deps: [], status: 'queued', office: 'o1', ...over });
const rt = (officeId: string, over: Partial<HarnessRuntimeState> = {}): HarnessRuntimeState => ({ officeId, state: 'running', prefix: 'h', planner: 'noop', ...over });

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
    expect(items.at(-1)!.text).toBe('$1.23 / 예산 $1.00 · 대기 2개 (내일 또는 예산을 올리면 재개)');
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
});
