import { describe, expect, it } from 'vitest';
import type { RepoState } from '@oma/shared';
import { Bus } from '../bus.ts';
import { WorkAccumulator } from './sessionWork.ts';
import { WorkLinker } from './workLinker.ts';

const T0 = Date.parse('2026-12-27T10:00:00Z');
const repo: RepoState = {
  officeId: 'o-r',
  name: 'r',
  path: '/r',
  ok: true,
  detached: false,
  changes: [{ path: 'a.ts', group: 'unstaged', status: 'M' }],
  stashCount: 0,
  branches: [],
  worktrees: [],
  commits: [],
  remote: { provider: 'local' },
  updatedAt: T0,
};

describe('WorkLinker', () => {
  it('fills agent.work once both the activity and the office repo are known, and only re-emits on change', () => {
    const bus = new Bus({ office: () => ({ id: 'o-r', name: 'r', path: '/r' }) });
    const repos = new Map<string, RepoState>();
    const linker = new WorkLinker({ agents: () => bus.snapshot().agents, repo: (id) => repos.get(id), setWork: (id, w) => bus.setWork(id, w) });
    bus.on('agent', (a) => linker.onAgent(a));
    let emits = 0;
    bus.on('agent', () => emits++);

    const acc = new WorkAccumulator();
    acc.add({ type: 'assistant', timestamp: new Date(T0).toISOString(), message: { content: [{ type: 'tool_use', id: 't', name: 'Edit', input: { file_path: '/r/a.ts' } }] } });
    linker.setActivity('cc:s', acc.snapshot(), '/r'); // 에이전트도 저장소도 아직 없음
    bus.emit({ agentId: 'cc:s', source: 'claude-code', kind: 'tool', ts: T0 });
    expect(bus.snapshot().agents[0]!.work).toBeUndefined();

    repos.set('o-r', repo);
    linker.onRepo(repo);
    expect(bus.snapshot().agents[0]!.work).toEqual({ touchedFiles: [{ path: 'a.ts', count: 1, lastTs: T0, uncommitted: true }], commits: [], prs: [] });

    const before = emits;
    linker.onRepo({ ...repo, updatedAt: T0 + 5000 }); // 결과가 같으면 다시 보내지 않는다
    expect(emits).toBe(before);
    const clean = { ...repo, changes: [] };
    repos.set('o-r', clean);
    linker.onRepo(clean); // 커밋됨 → uncommitted 해제
    expect(bus.snapshot().agents[0]!.work!.touchedFiles[0]!.uncommitted).toBeUndefined();
    expect(emits).toBe(before + 1);
  });
});
