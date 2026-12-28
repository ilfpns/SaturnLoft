import { describe, expect, it } from 'vitest';
import type { OfficeTasks } from '@oma/shared';
import { ApiError } from './api.ts';
import { TaskLoader, type TaskLoadInput, type TaskLoadMode } from './taskLoad.ts';

const ok: OfficeTasks = { runtime: { officeId: 'o-a', state: 'running', prefix: 'a', planner: 'noop' }, tasks: [] } as unknown as OfficeTasks;
const flush = () => new Promise((r) => setTimeout(r, 0));

/** 화면처럼: mode가 바뀔 때마다 다시 그리면서 같은 입력으로 sync()를 다시 부른다 (예전 버그는 이 고리에서 요청 폭주) */
function harness(fetchImpl: () => Promise<OfficeTasks>) {
  let calls = 0;
  const modes: TaskLoadMode[] = [];
  let input: TaskLoadInput = { officeId: 'o-a', hasRuntime: true, locked: false, connected: true, snapshotSeq: 1 };
  const loader: TaskLoader = new TaskLoader({
    fetchTasks: () => {
      calls++;
      return fetchImpl();
    },
    setMode: (m) => {
      modes.push(m);
      if (modes.length < 10_000) loader.sync(input); // 다시 그리기
    },
    loaded: () => undefined,
  });
  return {
    loader,
    modes,
    get calls() {
      return calls;
    },
    set(next: Partial<TaskLoadInput>) {
      input = { ...input, ...next };
      loader.sync(input);
    },
  };
}

describe('TaskLoader (qa-8 P1-1)', () => {
  it('sends no requests while offline and exactly one after the reconnect snapshot', async () => {
    const down = () => Promise.reject(new TypeError('Failed to fetch'));
    let impl: () => Promise<OfficeTasks> = down;
    const h = harness(() => impl());
    h.set({});
    await flush();
    expect(h.calls).toBe(1);
    expect(h.modes.at(-1)).toBe('unreachable');

    // 서버가 꺼짐: 연결 끊김 → 여러 번 다시 그려도 요청 없음
    h.set({ connected: false });
    for (let i = 0; i < 200; i++) {
      h.set({});
      await flush();
    }
    expect(h.calls).toBe(1);
    expect(h.modes.at(-1)).toBe('unreachable');

    // 다시 연결 + 스냅샷 → 한 번만 받고 하네스 화면으로
    impl = () => Promise.resolve(ok);
    h.set({ connected: true, snapshotSeq: 2 });
    for (let i = 0; i < 20; i++) {
      h.set({});
      await flush();
    }
    expect(h.calls).toBe(2);
    expect(h.modes.at(-1)).toBe('harness');
  });

  it('a failed fetch while connected does not loop; the next snapshot retries once', async () => {
    let impl: () => Promise<OfficeTasks> = () => Promise.reject(new TypeError('Failed to fetch'));
    const h = harness(() => impl());
    h.set({});
    for (let i = 0; i < 50; i++) await flush();
    expect(h.calls).toBe(1);
    expect(h.modes.at(-1)).toBe('unreachable');
    impl = () => Promise.resolve(ok);
    h.set({ snapshotSeq: 2 });
    await flush();
    expect(h.calls).toBe(2);
    expect(h.modes.at(-1)).toBe('harness');
  });

  it('a 4xx answer means no harness (legacy); no runtime means no request at all', async () => {
    const h = harness(() => Promise.reject(new ApiError('none', 404, 'harness.none')));
    h.set({});
    await flush();
    expect(h.modes.at(-1)).toBe('legacy');
    const n = h.calls;
    h.set({ hasRuntime: false, snapshotSeq: 5 });
    await flush();
    expect(h.calls).toBe(n);
    expect(h.modes.at(-1)).toBe('legacy');
  });

  it('ignores a late answer after the input changed', async () => {
    let resolve!: (r: OfficeTasks) => void;
    const h = harness(() => new Promise<OfficeTasks>((r) => (resolve = r)));
    h.set({});
    h.set({ connected: false });
    resolve(ok);
    await flush();
    expect(h.modes.at(-1)).toBe('unreachable');
  });
});
