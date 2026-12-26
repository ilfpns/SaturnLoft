import { EventEmitter } from 'node:events';
import type { AgentEvent, AgentKind, AgentState, Task } from '@oma/shared';

export const LOG_LIMIT = 50;

/** 이 상태들은 일하는 중으로 보고, 오래 조용하면 idle로 내린다. */
const BUSY_KINDS: ReadonlySet<AgentKind> = new Set(['thinking', 'tool', 'writing']);

export interface BusOptions {
  /** 현재 시각(ms). 테스트에서 주입한다. */
  now?: () => number;
  /** 스위퍼 주기 (기본 15초) */
  sweepIntervalMs?: number;
  /** busy 상태로 이 시간 이상 이벤트가 없으면 idle (기본 90초) */
  idleAfterMs?: number;
  /** 어떤 상태든 이 시간 이상 이벤트가 없으면 offline (기본 30분) */
  offlineAfterMs?: number;
  /** offline이 된 지 이 시간이 지나면 목록에서 지운다 (기본 2시간) */
  pruneAfterMs?: number;
}

/** ts 오름차순을 유지하며 끼워 넣는다. 같은 ts는 들어온 순서대로. */
function insertByTs(log: AgentEvent[], e: AgentEvent): void {
  let i = log.length;
  while (i > 0 && log[i - 1]!.ts > e.ts) i--;
  log.splice(i, 0, e);
}

interface BusEvents {
  agent: [agent: AgentState];
  event: [event: AgentEvent];
  tasks: [tasks: Task[]];
  removed: [id: string];
}

/**
 * 어댑터가 낸 AgentEvent를 받아 에이전트 상태를 집계하는 이벤트 버스.
 * EventEmitter를 상속하지 않고 감싼다 (`emit`이 AgentEvent 입력용이라서).
 */
export class Bus {
  private readonly agents = new Map<string, AgentState>();
  private readonly tasks = new Map<string, Task>();
  private readonly emitter = new EventEmitter<BusEvents>();
  private readonly now: () => number;
  private readonly sweepIntervalMs: number;
  private readonly idleAfterMs: number;
  private readonly offlineAfterMs: number;
  private readonly pruneAfterMs: number;
  /** agentId → offline이 된 시각 */
  private readonly offlineSince = new Map<string, number>();
  private timer: NodeJS.Timeout | undefined;

  constructor(opts: BusOptions = {}) {
    this.now = opts.now ?? Date.now;
    this.sweepIntervalMs = opts.sweepIntervalMs ?? 15_000;
    this.idleAfterMs = opts.idleAfterMs ?? 90_000;
    this.offlineAfterMs = opts.offlineAfterMs ?? 30 * 60_000;
    this.pruneAfterMs = opts.pruneAfterMs ?? 2 * 60 * 60_000;
  }

  on<K extends keyof BusEvents>(name: K, listener: (...args: BusEvents[K]) => void): () => void {
    this.emitter.on(name, listener as never);
    return () => this.emitter.off(name, listener as never);
  }

  /** 이벤트 하나를 반영하고 'agent'·'event'를 발생시킨다. */
  emit(e: AgentEvent): AgentState {
    let agent = this.agents.get(e.agentId);
    if (!agent) {
      agent = {
        id: e.agentId,
        name: e.name ?? e.agentId,
        source: e.source,
        status: e.kind,
        lastTs: e.ts,
        tokens: { in: 0, out: 0 },
        log: [],
      };
      this.agents.set(e.agentId, agent);
    }
    if (e.name) agent.name = e.name;
    // 이미 본 것보다 오래된 이벤트(예: 훅 이후 트랜스크립트 재생)는 현재 상태를 덮지 않는다.
    if (e.ts >= agent.lastTs) {
      agent.source = e.source;
      agent.status = e.kind;
      agent.detail = e.detail;
      agent.lastTs = e.ts;
      if (e.kind !== 'offline') this.offlineSince.delete(agent.id);
      else if (!this.offlineSince.has(agent.id)) this.offlineSince.set(agent.id, e.ts);
    }
    if (e.tokens) {
      agent.tokens.in += e.tokens.in;
      agent.tokens.out += e.tokens.out;
    }
    if (e.meta) agent.meta = { ...agent.meta, ...e.meta };
    insertByTs(agent.log, e);
    if (agent.log.length > LOG_LIMIT) agent.log.splice(0, agent.log.length - LOG_LIMIT);

    this.emitter.emit('event', e);
    this.emitter.emit('agent', agent);
    return agent;
  }

  /**
   * 조용한 에이전트를 idle/offline으로 내린다. 바뀐 에이전트마다 'agent' 발생.
   * offline으로 pruneAfterMs가 지난 에이전트는 지우고 'removed' 발생.
   * (done·waiting-user·error는 idle로 내리지 않는다 — 웹이 done을 idle처럼 그린다.)
   */
  sweep(): void {
    const now = this.now();
    for (const agent of [...this.agents.values()]) {
      if (agent.status === 'offline') {
        const since = this.offlineSince.get(agent.id) ?? agent.lastTs;
        if (now - since >= this.pruneAfterMs) {
          this.agents.delete(agent.id);
          this.offlineSince.delete(agent.id);
          this.emitter.emit('removed', agent.id);
        }
        continue;
      }
      const quiet = now - agent.lastTs;
      let next: AgentKind | undefined;
      if (quiet >= this.offlineAfterMs) next = 'offline';
      else if (BUSY_KINDS.has(agent.status) && quiet >= this.idleAfterMs) next = 'idle';
      if (!next) continue;
      agent.status = next;
      agent.detail = undefined;
      if (next === 'offline') this.offlineSince.set(agent.id, now);
      this.emitter.emit('agent', agent);
    }
  }

  startSweeper(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.sweep(), this.sweepIntervalMs);
    this.timer.unref();
  }

  stopSweeper(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  snapshot(): { agents: AgentState[]; tasks: Task[] } {
    return { agents: [...this.agents.values()], tasks: [...this.tasks.values()] };
  }

  setTasks(tasks: Task[]): void {
    this.tasks.clear();
    for (const t of tasks) this.tasks.set(t.id, t);
    this.emitter.emit('tasks', [...this.tasks.values()]);
  }

  upsertTask(task: Task): void {
    this.tasks.set(task.id, task);
    this.emitter.emit('tasks', [...this.tasks.values()]);
  }
}
