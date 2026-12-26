import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import type { AgentEvent, AgentSource } from '@oma/shared';
import type { Adapter } from './types.ts';
import { isRecord } from './summary.ts';

type Emit = (e: AgentEvent) => void;

export type HerdrStatus = 'idle' | 'working' | 'blocked' | 'done' | 'unknown';

/** herdr pane 하나 (필요한 필드만) */
export interface HerdrPane {
  paneId: string;
  /** 우리 쪽 agentId (트랜스크립트·훅과 합쳐지도록) */
  agentId: string;
  source: AgentSource;
  /** herdr가 붙인 에이전트 종류 (claude, codex, …) */
  agent: string;
  /** herdr가 아는 세션 id (agent_session.value) */
  sessionId?: string;
  /** herdr agent 이름 (예: oma-dev). 없을 수 있음 */
  name?: string;
  /** 이름이 없을 때 보여 줄 터미널 제목 */
  title?: string;
  status: HerdrStatus;
  workspaceId?: string;
  tabId?: string;
  cwd?: string;
}

const STATUSES: ReadonlySet<string> = new Set(['idle', 'working', 'blocked', 'done', 'unknown']);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

/** `herdr agent list` JSON → pane 목록. 형식이 이상하면 null. */
export function parseHerdrList(json: unknown): HerdrPane[] | null {
  if (!isRecord(json) || !isRecord(json.result) || !Array.isArray(json.result.agents)) return null;
  const panes: HerdrPane[] = [];
  for (const a of json.result.agents) {
    if (!isRecord(a)) continue;
    const paneId = str(a.pane_id);
    if (!paneId) continue;
    const agent = str(a.agent) ?? 'unknown';
    const session = isRecord(a.agent_session) ? str(a.agent_session.value) : undefined;
    let agentId = `herdr:${paneId}`;
    let source: AgentSource = 'webhook';
    if (agent === 'claude' && session) {
      agentId = `cc:${session}`;
      source = 'claude-code';
    } else if (agent === 'codex' && session) {
      agentId = `codex:${session}`;
      source = 'codex';
    } else if (agent === 'claude') source = 'claude-code';
    else if (agent === 'codex') source = 'codex';
    const status = str(a.agent_status);
    const pane: HerdrPane = {
      paneId,
      agentId,
      source,
      agent,
      status: status && STATUSES.has(status) ? (status as HerdrStatus) : 'unknown',
    };
    if (session) pane.sessionId = session;
    const name = str(a.name);
    const title = str(a.terminal_title_stripped);
    const ws = str(a.workspace_id);
    const tab = str(a.tab_id);
    const cwd = str(a.cwd);
    if (name) pane.name = name;
    if (title) pane.title = title;
    if (ws) pane.workspaceId = ws;
    if (tab) pane.tabId = tab;
    if (cwd) pane.cwd = cwd;
    panes.push(pane);
  }
  return panes;
}

function paneMeta(p: HerdrPane): Record<string, unknown> {
  // pane의 cwd는 herdr 안에만 둔다: 트랜스크립트의 세션 시작 폴더(meta.cwd)가 있으면 그쪽이 오피스를 정한다
  const meta: Record<string, unknown> = {
    herdr: { name: p.name, pane_id: p.paneId, workspace_id: p.workspaceId, tab_id: p.tabId, agent: p.agent, cwd: p.cwd },
  };
  // herdr 이름은 트랜스크립트의 aiTitle보다 우선
  if (p.name) meta.displayName = p.name;
  return meta;
}

function base(p: HerdrPane, ts: number): Pick<AgentEvent, 'agentId' | 'source' | 'ts' | 'meta'> & { name?: string } {
  const e: Pick<AgentEvent, 'agentId' | 'source' | 'ts' | 'meta'> & { name?: string } = {
    agentId: p.agentId,
    source: p.source,
    ts,
    meta: paneMeta(p),
  };
  const name = p.name ?? p.title;
  if (name) e.name = name;
  return e;
}

export const BLOCKED_DETAIL = 'herdr: 승인/질문 대기';

/**
 * 이전 폴링과 이번 폴링을 비교해 바뀐 pane만 이벤트로 (순수 함수).
 * - blocked → waiting-user
 * - working → thinking (약한 이벤트: 트랜스크립트·훅이 보낸 tool/writing을 덮지 않음)
 * - idle/done/unknown → idle (약한 이벤트: pane에 에이전트가 살아 있으면 항상 캐릭터를 만든다. 직전이 blocked였으면 일반 idle로 풀어 줌)
 * - 상태는 그대로고 이름·위치만 바뀜 → name/meta만
 * - 목록에서 사라진 pane → offline
 */
export function diffHerdrAgents(prev: ReadonlyMap<string, HerdrPane>, next: readonly HerdrPane[], ts: number): AgentEvent[] {
  const out: AgentEvent[] = [];
  const seen = new Set<string>();
  for (const p of next) {
    seen.add(p.paneId);
    const old = prev.get(p.paneId);
    if (old && old.agentId !== p.agentId) {
      // 같은 pane에서 다른 세션이 시작됨: 예전 세션은 떠난 것으로
      out.push({ ...base(old, ts), kind: 'offline' });
    }
    const same = old && old.agentId === p.agentId;
    const statusChanged = !same || old.status !== p.status;
    const labelChanged = !same || old.name !== p.name || old.workspaceId !== p.workspaceId || old.tabId !== p.tabId;
    if (!statusChanged && !labelChanged) continue;

    if (statusChanged && p.status === 'blocked') {
      out.push({ ...base(p, ts), kind: 'waiting-user', detail: BLOCKED_DETAIL });
    } else if (statusChanged && p.status === 'working') {
      out.push({ ...base(p, ts), kind: 'thinking', mode: 'weak' });
    } else if (statusChanged && same && old.status === 'blocked') {
      out.push({ ...base(p, ts), kind: 'idle' });
    } else if (statusChanged) {
      out.push({ ...base(p, ts), kind: 'idle', mode: 'weak' });
    } else {
      // kind는 형식상 필요하지만 'meta' 모드에선 쓰이지 않는다
      out.push({ ...base(p, ts), kind: 'idle', mode: 'meta' });
    }
  }
  for (const [paneId, old] of prev) {
    if (!seen.has(paneId)) out.push({ ...base(old, ts), kind: 'offline' });
  }
  return out;
}

/** HERDR_BIN_PATH가 있으면 그것, 아니면 PATH에서 herdr를 찾는다. */
export function findHerdrBin(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const fromEnv = env.HERDR_BIN_PATH;
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  for (const dir of (env.PATH ?? '').split(delimiter)) {
    if (!dir) continue;
    const p = join(dir, 'herdr');
    if (existsSync(p)) return p;
  }
  return undefined;
}

export type HerdrRunner = () => Promise<unknown>;

function execRunner(bin: string, timeoutMs: number): HerdrRunner {
  return () =>
    new Promise((resolve, reject) => {
      execFile(bin, ['agent', 'list'], { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
        if (err) return reject(err);
        try {
          resolve(JSON.parse(stdout));
        } catch (e) {
          reject(e);
        }
      });
    });
}

export interface HerdrOptions {
  /** 테스트용: `herdr agent list` 대신 쓸 함수 */
  run?: HerdrRunner;
  /**
   * 새 pane(또는 pane의 새 세션)을 봤을 때: 트랜스크립트 어댑터가 그 세션 파일을 30분 규칙과 무관하게 읽도록.
   * agent = herdr 에이전트 종류 (claude, codex …)
   */
  onSession?: (agent: string, sessionId: string) => void;
  /** pane에서 세션이 끝났을 때 (pane이 사라짐·다른 세션으로 바뀜): 트랜스크립트 재생으로 되살리지 않게 */
  onSessionEnd?: (agent: string, sessionId: string) => void;
  intervalMs?: number;
  timeoutMs?: number;
  now?: () => number;
}

/** herdr의 pane별 에이전트 상태를 3초마다 읽어 바뀐 것만 이벤트로 낸다. */
export class HerdrAdapter implements Adapter {
  readonly id = 'herdr';
  private readonly run: HerdrRunner | undefined;
  private readonly onSession: ((agent: string, sessionId: string) => void) | undefined;
  private readonly onSessionEnd: ((agent: string, sessionId: string) => void) | undefined;
  /** herdr 바이너리 경로 (pane process-info 조회용, ResourceMonitor가 쓴다) */
  readonly bin: string | undefined;
  private readonly intervalMs: number;
  private readonly now: () => number;
  private panes = new Map<string, HerdrPane>();
  private timer: NodeJS.Timeout | undefined;
  private polling = false;

  constructor(opts: HerdrOptions = {}) {
    const bin = opts.run ? undefined : findHerdrBin();
    this.bin = bin;
    this.run = opts.run ?? (bin ? execRunner(bin, opts.timeoutMs ?? 2000) : undefined);
    this.onSession = opts.onSession;
    this.onSessionEnd = opts.onSessionEnd;
    this.intervalMs = opts.intervalMs ?? 3000;
    this.now = opts.now ?? Date.now;
  }

  async detect(): Promise<boolean> {
    if (!this.run) return false;
    try {
      return parseHerdrList(await this.run()) !== null;
    } catch {
      return false;
    }
  }

  async start(emit: Emit): Promise<void> {
    if (this.timer || !this.run) return;
    await this.poll(emit);
    this.timer = setInterval(() => void this.poll(emit), this.intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.panes.clear();
  }

  sourceInfo(): Record<string, unknown> {
    return { panes: this.panes.size };
  }

  /** 지금 알고 있는 pane들 (ResourceMonitor가 pane ↔ agentId 매칭에 쓴다) */
  currentPanes(): HerdrPane[] {
    return [...this.panes.values()];
  }

  /** 한 번 읽고 바뀐 것만 낸다. 실패는 조용히 무시(다음 폴링에서 다시). */
  async poll(emit: Emit): Promise<void> {
    if (this.polling || !this.run) return;
    this.polling = true;
    try {
      const next = parseHerdrList(await this.run());
      if (!next) return;
      for (const e of diffHerdrAgents(this.panes, next, this.now())) emit(e);
      const live = new Set(next.map((p) => p.agentId));
      for (const old of this.panes.values()) {
        // 이번 목록에 그 세션이 없다 = pane이 사라졌거나 같은 pane에서 다른 세션이 시작됨
        if (old.sessionId && !live.has(old.agentId)) this.onSessionEnd?.(old.agent, old.sessionId);
      }
      for (const p of next) {
        const old = this.panes.get(p.paneId);
        if (p.sessionId && (!old || old.sessionId !== p.sessionId)) this.onSession?.(p.agent, p.sessionId);
      }
      this.panes = new Map(next.map((p) => [p.paneId, p]));
    } catch {
      // herdr가 잠깐 응답하지 않아도 이전 상태를 유지한다
    } finally {
      this.polling = false;
    }
  }
}
