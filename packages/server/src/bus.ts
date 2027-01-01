import { EventEmitter } from 'node:events';
import { redactDeep, redactMeta, redactSecrets } from './redact.ts';
import { addUsage, DEFAULT_PRICING, priceUsage, usageTokens, type AgentEvent, type AgentOffice, type AgentKind, type AgentResources, type AgentState, type AgentWork, type PricingTable, type Task } from '@oma/shared';

/** 에이전트당 보관하는 로그 개수 기본값 (WS로는 최근 SNAPSHOT_LOG_LIMIT개만 보낸다) */
export const LOG_LIMIT = 500;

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
  /** usage에 비용·컨텍스트 창을 붙일 단가표 (기본 DEFAULT_PRICING) */
  pricing?: PricingTable;
  /** 에이전트당 보관할 로그 개수 (기본 LOG_LIMIT = 500) */
  logLimit?: number;
  /** 에이전트의 오피스를 정한다 (name/meta가 바뀔 때마다). 없으면 office를 붙이지 않음 */
  office?: (agent: AgentState, lookup: (id: string) => AgentState | undefined) => AgentOffice;
  /**
   * dev2-56 (qa-38 A2): agents a live source still lists right now (herdr panes, idle or not). The sweeper never takes these
   * offline or prunes them, however quiet they are — herdr only sends an event when a pane's state changes
   */
  alive?: () => ReadonlySet<string>;
}

/** ts 오름차순을 유지하며 끼워 넣는다. 같은 ts는 들어온 순서대로. */
function insertByTs(log: AgentEvent[], e: AgentEvent): void {
  let i = log.length;
  while (i > 0 && log[i - 1]!.ts > e.ts) i--;
  log.splice(i, 0, e);
}

function withoutUsage(e: AgentEvent): AgentEvent {
  const { usage: _usage, usageDelta: _delta, ...rest } = e;
  return rest;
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
  private readonly logLimit: number;
  private pricing: PricingTable;
  private readonly officeOf: BusOptions['office'];
  private readonly alive: BusOptions['alive'];
  /** 아직 없는 에이전트에 대한 name/meta 갱신 (생기면 적용) */
  private readonly pendingMeta = new Map<string, { name?: string; meta?: Record<string, unknown> }>();
  private timer: NodeJS.Timeout | undefined;

  constructor(opts: BusOptions = {}) {
    this.now = opts.now ?? Date.now;
    this.sweepIntervalMs = opts.sweepIntervalMs ?? 15_000;
    this.idleAfterMs = opts.idleAfterMs ?? 90_000;
    this.offlineAfterMs = opts.offlineAfterMs ?? 30 * 60_000;
    this.pruneAfterMs = opts.pruneAfterMs ?? 2 * 60 * 60_000;
    this.logLimit = Math.max(1, opts.logLimit ?? LOG_LIMIT);
    this.pricing = opts.pricing ?? DEFAULT_PRICING;
    this.officeOf = opts.office;
    this.alive = opts.alive;
  }

  /** 단가표 교체 (설정 파일의 pricing 덮어쓰기). 이미 있는 usage의 비용도 다시 계산한다. */
  setPricing(table: PricingTable): void {
    this.pricing = table;
    for (const a of this.agents.values()) {
      if (!a.usage) continue;
      a.usage = priceUsage(a.usage, table);
      this.emitter.emit('agent', a);
    }
  }

  /** 프로세스 자원 사용 갱신 (ResourceMonitor). 없는 에이전트는 무시. */
  setResources(id: string, r: AgentResources | undefined): void {
    const a = this.agents.get(id);
    if (!a) return;
    if (r) a.resources = r;
    else delete a.resources;
    this.emitter.emit('agent', a);
  }

  /** 세션 개발물 갱신 (WorkLinker). 없는 에이전트는 무시. */
  setWork(id: string, work: AgentWork | undefined): void {
    const a = this.agents.get(id);
    if (!a) return;
    if (work) a.work = work;
    else delete a.work;
    this.emitter.emit('agent', a);
  }

  on<K extends keyof BusEvents>(name: K, listener: (...args: BusEvents[K]) => void): () => void {
    this.emitter.on(name, listener as never);
    return () => this.emitter.off(name, listener as never);
  }

  /**
   * 이벤트 하나를 반영하고 'agent'·'event'를 발생시킨다.
   * e.mode가 'meta'면 name/meta만 갱신하고('event' 없음), 아직 없는 에이전트면 보류했다가 생길 때 적용한다 → undefined.
   */
  emit(e: AgentEvent): AgentState | undefined {
    // 화면에 나가는 글: 뚜렷한 비밀 값은 들어올 때 가린다 (원문은 보관하지 않음, sec-2 F9 · sec-7 S7-5: name·meta도)
    e = redactEvent(e);
    if (e.mode === 'meta') return this.annotate(e);

    let agent = this.agents.get(e.agentId);
    if (!agent) {
      agent = {
        id: e.agentId,
        name: e.name ?? e.agentId,
        source: e.source,
        status: e.kind,
        lastTs: e.ts,
        statusSince: e.ts,
        tokens: { in: 0, out: 0 },
        log: [],
      };
      this.agents.set(e.agentId, agent);
      const pending = this.pendingMeta.get(e.agentId);
      if (pending) {
        this.pendingMeta.delete(e.agentId);
        this.applyNameMeta(agent, pending);
      }
    }
    this.applyNameMeta(agent, e);
    // 이미 본 것보다 오래된 이벤트(예: 훅 이후 트랜스크립트 재생)는 현재 상태를 덮지 않는다.
    // 약한 이벤트는 더 구체적인 '일하는 중' 상태를 덮지 않는다.
    const weakBlocked = e.mode === 'weak' && BUSY_KINDS.has(agent.status) && agent.log.length > 0;
    if (e.ts >= agent.lastTs && !weakBlocked) {
      if (agent.status !== e.kind || agent.statusSince === undefined) agent.statusSince = e.ts;
      agent.source = e.source;
      agent.status = e.kind;
      agent.detail = e.detail;
      agent.lastTs = e.ts;
    } else if (weakBlocked) {
      agent.lastTs = Math.max(agent.lastTs, e.ts); // 살아 있다는 신호로만
    }
    if (e.usage) {
      // 어댑터가 계산한 세션 누적 스냅샷: 통째로 교체하고 tokens도 여기서 다시 낸다
      agent.usage = priceUsage(e.usage, this.pricing);
      agent.tokens = usageTokens(agent.usage);
    } else if (e.usageDelta) {
      // 웹훅이 보낸 이번 요청의 사용량: 누적하고(그날 포함) 단가로 비용을 붙인다 (e.tokens는 무시)
      agent.usage = priceUsage(addUsage(agent.usage, e.usageDelta, e.ts), this.pricing);
      agent.tokens = usageTokens(agent.usage);
    } else if (e.tokens) {
      agent.tokens.in += e.tokens.in;
      agent.tokens.out += e.tokens.out;
    }
    // 약한 이벤트(herdr "살아 있음" 신호)는 상태·lastTs에만 쓰고 로그·타임라인에는 남기지 않는다
    if (e.mode !== 'weak') {
      // 로그·타임라인에는 usage 스냅샷을 싣지 않는다 (에이전트 상태에 이미 있음)
      const logged: AgentEvent = e.usage || e.usageDelta ? withoutUsage(e) : e;
      insertByTs(agent.log, logged);
      if (agent.log.length > this.logLimit) agent.log.splice(0, agent.log.length - this.logLimit);
      this.emitter.emit('event', logged);
    }
    this.emitter.emit('agent', agent);
    return agent;
  }

  /** 에이전트를 바로 지운다 ('removed' 발생). 연결 삭제 등. */
  remove(id: string): boolean {
    this.pendingMeta.delete(id);
    if (!this.agents.delete(id)) return false;
    this.emitter.emit('removed', id);
    return true;
  }

  private annotate(e: AgentEvent): AgentState | undefined {
    const agent = this.agents.get(e.agentId);
    if (!agent) {
      const prev = this.pendingMeta.get(e.agentId);
      this.pendingMeta.set(e.agentId, {
        ...(e.name ?? prev?.name ? { name: e.name ?? prev?.name } : {}),
        meta: { ...prev?.meta, ...e.meta },
      });
      return undefined;
    }
    this.applyNameMeta(agent, e);
    this.emitter.emit('agent', agent);
    return agent;
  }

  /** meta 병합 후 이름 결정: meta.displayName > e.name > 기존 이름. 오피스도 다시 정한다. */
  private applyNameMeta(agent: AgentState, e: { name?: string; meta?: Record<string, unknown> }): void {
    if (e.meta) agent.meta = { ...agent.meta, ...e.meta };
    const pinned = agent.meta?.displayName;
    if (typeof pinned === 'string' && pinned) agent.name = pinned;
    else if (e.name) agent.name = e.name;
    this.assignOffice(agent);
  }

  /** 오피스를 정하고, 바뀌었으면 그 에이전트를 부모로 둔 서브에이전트들도 따라 옮긴다. */
  private assignOffice(agent: AgentState, depth = 0): void {
    if (!this.officeOf) return;
    const next = this.officeOf(agent, (id) => this.agents.get(id));
    if (agent.office?.id === next.id && agent.office.name === next.name) return;
    agent.office = next;
    if (depth > 3) return;
    for (const child of this.agents.values()) {
      if (child.meta?.parent === agent.id && child.office?.id !== next.id) {
        this.assignOffice(child, depth + 1);
        this.emitter.emit('agent', child);
      }
    }
  }

  /**
   * 조용한 에이전트를 idle/offline으로 내린다. 바뀐 에이전트마다 'agent' 발생.
   * offline으로 pruneAfterMs가 지난 에이전트는 지우고 'removed' 발생.
   * (done·waiting-user·error는 idle로 내리지 않는다 — 웹이 done을 idle처럼 그린다.)
   */
  sweep(): void {
    const now = this.now();
    const alive = this.alive?.();
    for (const agent of [...this.agents.values()]) {
      if (alive?.has(agent.id) && agent.status !== 'offline') {
        // still listed (herdr pane): quiet is not gone. A busy state still settles to idle
        if (BUSY_KINDS.has(agent.status) && now - agent.lastTs >= this.idleAfterMs) {
          agent.status = 'idle';
          agent.detail = undefined;
          agent.statusSince = now;
          this.emitter.emit('agent', agent);
        }
        continue;
      }
      if (agent.status === 'offline') {
        const since = agent.statusSince ?? agent.lastTs;
        if (now - since >= this.pruneAfterMs) this.remove(agent.id);
        continue;
      }
      const quiet = now - agent.lastTs;
      let next: AgentKind | undefined;
      if (quiet >= this.offlineAfterMs) next = 'offline';
      else if (BUSY_KINDS.has(agent.status) && quiet >= this.idleAfterMs) next = 'idle';
      if (!next) continue;
      agent.status = next;
      agent.detail = undefined;
      agent.statusSince = now;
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

  /** 에이전트 하나의 보관 로그 (since 이상만, 오래된 것 → 최신). 없는 에이전트면 undefined */
  log(id: string, since?: number): AgentEvent[] | undefined {
    const a = this.agents.get(id);
    if (!a) return undefined;
    return since === undefined ? a.log.slice() : a.log.filter((e) => e.ts >= since);
  }

  snapshot(): { agents: AgentState[]; tasks: Task[] } {
    return { agents: [...this.agents.values()], tasks: [...this.tasks.values()] };
  }

  setTasks(tasks: Task[]): void {
    this.tasks.clear();
    for (const t of tasks) this.tasks.set(t.id, redactDeep(t));
    this.emitter.emit('tasks', [...this.tasks.values()]);
  }

  upsertTask(task: Task): void {
    this.tasks.set(task.id, redactDeep(task));
    this.emitter.emit('tasks', [...this.tasks.values()]);
  }
}

/** detail·name·meta 문자열의 비밀 값을 가린 이벤트 (바뀐 것이 없으면 같은 객체) */
function redactEvent(e: AgentEvent): AgentEvent {
  let out = e;
  if (e.detail) {
    const detail = redactSecrets(e.detail);
    if (detail !== e.detail) out = { ...out, detail };
  }
  if (e.name) {
    const name = redactSecrets(e.name);
    if (name !== e.name) out = { ...out, name };
  }
  if (e.meta) {
    const meta = redactMeta(e.meta);
    if (meta !== e.meta) out = { ...out, meta };
  }
  return out;
}
