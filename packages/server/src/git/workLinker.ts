import type { AgentState, AgentWork, RepoState } from '@oma/shared';
import { matchSessionWork, sameWork, type SessionActivity } from './sessionWork.ts';

export interface WorkLinkerOptions {
  /** 지금 에이전트 목록 */
  agents: () => AgentState[];
  repo: (officeId: string) => RepoState | undefined;
  setWork: (agentId: string, work: AgentWork | undefined) => void;
}

/**
 * 트랜스크립트 어댑터가 모은 세션 활동과 저장소 상태를 이어 에이전트의 work를 채운다.
 * 활동이 바뀌거나, 그 오피스 저장소가 바뀌거나, 에이전트가 새로 생겼을 때 다시 계산한다.
 */
export class WorkLinker {
  private readonly activity = new Map<string, { act: SessionActivity; cwd?: string }>();
  private readonly last = new Map<string, AgentWork>();

  constructor(private readonly opts: WorkLinkerOptions) {}

  /** 어댑터 콜백: 세션 활동 갱신 */
  setActivity(agentId: string, act: SessionActivity, cwd?: string): void {
    this.activity.set(agentId, cwd ? { act, cwd } : { act });
    const a = this.opts.agents().find((x) => x.id === agentId);
    if (a) this.update(a);
  }

  /** 저장소가 바뀌면 그 오피스 에이전트들 */
  onRepo(repo: RepoState): void {
    for (const a of this.opts.agents()) if (a.office?.id === repo.officeId && this.activity.has(a.id)) this.update(a);
  }

  /** 에이전트가 생기거나 오피스가 정해졌을 때 (아직 work가 없을 때만 — 무한 반복 방지) */
  onAgent(a: AgentState): void {
    if (!a.work && this.activity.has(a.id)) this.update(a);
  }

  forget(agentId: string): void {
    this.activity.delete(agentId);
    this.last.delete(agentId);
  }

  private update(a: AgentState): void {
    const entry = this.activity.get(a.id);
    const repo = a.office ? this.opts.repo(a.office.id) : undefined;
    if (!entry || !repo || !repo.ok) return;
    const work = matchSessionWork(entry.act, repo, entry.cwd);
    if (sameWork(this.last.get(a.id), work) && sameWork(a.work, work)) return;
    this.last.set(a.id, work);
    this.opts.setWork(a.id, work);
  }
}
