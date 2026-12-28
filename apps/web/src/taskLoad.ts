import type { OfficeTasks } from '@oma/shared';
import { ApiError } from './api.ts';

/**
 * 작업 화면이 오피스 하네스 Task 목록을 언제 받을지 (qa-8 P1-1).
 * - 끊긴 동안에는 요청하지 않는다 (마지막으로 받은 목록을 읽기 전용으로).
 * - 같은 입력으로는 다시 요청하지 않는다 — 결과(mode)가 바뀌어도 다시 받지 않으니 실패→재요청 고리가 없다.
 * - 다시 연결되면 서버 스냅샷(snapshotSeq)이 오고, 그때 한 번만 다시 받는다.
 */
export type TaskLoadMode = 'loading' | 'harness' | 'legacy' | 'locked' | 'unreachable';

export interface TaskLoadInput {
  officeId: string | null;
  /** store에 이 오피스 하네스 런타임이 있나 (WS로 알려짐) */
  hasRuntime: boolean;
  locked: boolean;
  connected: boolean;
  /** 받은 서버 스냅샷 수 (WS에 붙을 때마다 하나) */
  snapshotSeq: number;
}

export interface TaskLoadHooks {
  fetchTasks: (officeId: string) => Promise<OfficeTasks>;
  setMode: (m: TaskLoadMode) => void;
  loaded: (officeId: string, r: OfficeTasks) => void;
}

/** 입력 → 이번에 할 일. fetch만 요청을 보낸다 */
export function taskLoadStep(i: TaskLoadInput): 'legacy' | 'locked' | 'offline' | 'fetch' {
  if (!i.officeId || !i.hasRuntime) return 'legacy';
  if (i.locked) return 'locked';
  if (!i.connected) return 'offline';
  return 'fetch';
}

/** 같은 키면 아무것도 하지 않는다 (연결 중일 때만 스냅샷 번호가 키에 들어간다) */
export function taskLoadKey(i: TaskLoadInput): string {
  const step = taskLoadStep(i);
  return `${i.officeId ?? ''}|${step}|${step === 'fetch' ? i.snapshotSeq : ''}`;
}

export class TaskLoader {
  private key: string | undefined;
  /** 늦게 온 응답이 새 입력의 결과를 덮지 않게 */
  private gen = 0;

  constructor(private readonly hooks: TaskLoadHooks) {}

  sync(i: TaskLoadInput): void {
    const key = taskLoadKey(i);
    if (key === this.key) return;
    this.key = key;
    const gen = ++this.gen;
    const step = taskLoadStep(i);
    if (step === 'legacy') return this.hooks.setMode('legacy');
    if (step === 'locked') return this.hooks.setMode('locked');
    if (step === 'offline') return this.hooks.setMode('unreachable');
    const officeId = i.officeId!;
    this.hooks.setMode('loading');
    this.hooks
      .fetchTasks(officeId)
      .then((r) => {
        if (gen !== this.gen) return;
        this.hooks.loaded(officeId, r);
        this.hooks.setMode('harness');
      })
      // 서버가 답했는데 하네스가 없으면 외부 하네스 모드, 닿지 않으면(끊김) "하네스 없음"으로 바꾸지 않는다 — 다시 받는 건 다음 스냅샷 때
      .catch((e: unknown) => gen === this.gen && this.hooks.setMode(e instanceof ApiError && e.status < 500 ? 'legacy' : 'unreachable'));
  }

  /** 화면을 떠남: 진행 중인 응답은 버리고, 다시 열면 처음부터 */
  stop(): void {
    this.gen++;
    this.key = undefined;
  }
}
