import type { AgentState, RoleDef, RoleKind, Task, TaskAttention } from '@oma/shared';
import type { HerdrPane } from '../../adapters/herdr.ts';
import { msg, type Msg } from '@oma/shared';

/** 컨텍스트 여유 기준: 이 비율 이상이면 후보에서 뒤로 (다른 후보가 없으면 정리 후 배정) */
export const CONTEXT_FULL = 0.8;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * herdr 이름이 이 역할의 담당인가: `<prefix>-<role>` 또는 `<prefix>-<role>-<n>`.
 * 다른 역할의 이름과 정확히 같으면 그 역할 것이다 (역할 `foo`와 `foo-2`가 함께 있을 때).
 */
export function isRoleAgent(name: string, prefix: string, role: string, roleNames: readonly string[] = []): boolean {
  const base = `${prefix}-${role}`;
  if (name === base) return true;
  if (!new RegExp(`^${escape(base)}-\\d+$`).test(name)) return false;
  return !roleNames.some((r) => r !== role && `${prefix}-${r}` === name);
}

/** 담당 후보 (herdr pane + 버스의 사용량) */
export interface Candidate {
  name: string;
  agentId: string;
  status: HerdrPane['status'];
  kind: string;
  /** 0..1, 모르면 undefined */
  context?: number;
}

/** agentId의 컨텍스트 비율 (contextTokens / contextWindow) */
export function contextRatio(agent: AgentState | undefined): number | undefined {
  const u = agent?.usage;
  if (!u?.contextTokens || !u.contextWindow) return undefined;
  return u.contextTokens / u.contextWindow;
}

export function candidates(panes: readonly HerdrPane[], agents: readonly AgentState[], prefix: string, role: RoleDef, roleNames: readonly string[]): Candidate[] {
  const byId = new Map(agents.map((a) => [a.id, a]));
  const out: Candidate[] = [];
  for (const p of panes) {
    if (!p.name || !isRoleAgent(p.name, prefix, role.name, roleNames)) continue;
    const c: Candidate = { name: p.name, agentId: p.agentId, status: p.status, kind: p.agent === 'claude' || p.agent === 'codex' ? p.agent : role.kind };
    const ctx = contextRatio(byId.get(p.agentId));
    if (ctx !== undefined) c.context = ctx;
    out.push(c);
  }
  return out;
}

export interface AssignInput {
  task: Task;
  role: RoleDef;
  candidates: readonly Candidate[];
  /** 이미 하네스 Task를 맡은 herdr 이름 (에이전트당 하나) */
  busy: ReadonlySet<string>;
  /** 레이트리밋 쿨다운 중인 종류 */
  limitedKinds: ReadonlySet<string>;
  /** herdr 이름 접두사 (담당 없음 문구에 실제 이름을 쓰려고) */
  prefix?: string;
}

export type AssignResult = { ok: true; agent: Candidate; clearFirst: boolean } | { ok: false; attention: TaskAttention; reason: Msg };

const pct = (r: number) => `${Math.round(r * 100)}%`;

/**
 * D13 순서: 역할 일치(candidates) → 사람 고정(pin) → 상태(idle/done만, working은 대기, blocked·기타 제외)
 * → 레이트리밋 종류 제외 → 컨텍스트 여유(80%↑는 다른 후보가 없을 때만, 정리 후) → prefer → 컨텍스트 적은 순 → 이름.
 * 재시도: failedOn이 하나면 그 담당에게 다시, avoid가 있으면 그 담당들을 뺀다 (남는 담당이 없으면 needs-human).
 */
export function assign({ task, role, candidates: all, busy, limitedKinds, prefix }: AssignInput): AssignResult {
  let list = [...all];
  if (task.pin) {
    list = list.filter((c) => c.name === task.pin);
    if (!list.length) return { ok: false, attention: 'no-agent-for-role', reason: msg('task.pinMissing', { pin: task.pin ?? '' }) };
  }
  if (!list.length) return { ok: false, attention: 'no-agent-for-role', reason: msg('task.roleMissing', { role: role.name, name: prefix ? `${prefix}-${role.name}` : role.name }) };

  if (!task.pin) {
    const avoid = task.avoid ?? [];
    const failed = task.failedOn ?? [];
    if (avoid.length) {
      // 다른 담당에게 (재시도 실패 또는 사람이 고름)
      const fresh = list.filter((c) => !avoid.includes(c.name));
      if (!fresh.length) return { ok: false, attention: 'needs-human', reason: msg('task.noOtherAgent', { avoid: avoid.join(', ') }) };
      list = fresh;
    } else if (failed.length === 1) {
      // 같은 담당에게 1회 재시도 (그 담당이 사라졌으면 아무나)
      const same = list.filter((c) => c.name === failed[0]);
      if (same.length) list = same;
    }
  }

  const free = list.filter((c) => (c.status === 'idle' || c.status === 'done') && !busy.has(c.name));
  if (!free.length) {
    const working = list.find((c) => c.status === 'working' || busy.has(c.name));
    if (working) return { ok: false, attention: 'agent-busy', reason: msg(busy.has(working.name) ? 'task.agentBusyTask' : 'task.agentBusyWorking', { name: working.name }) };
    const blocked = list.find((c) => c.status === 'blocked');
    if (blocked) return { ok: false, attention: 'agent-blocked', reason: msg('task.agentBlocked', { name: blocked.name }) };
    return { ok: false, attention: 'no-agent-for-role', reason: msg('task.agentsUnresponsive', { list: list.map((c) => `${c.name}(${c.status})`).join(', ') }) };
  }
  const open = free.filter((c) => !limitedKinds.has(c.kind));
  if (!open.length) return { ok: false, attention: 'rate-limited', reason: msg('task.rateLimited', { kinds: [...new Set(free.map((c) => c.kind))].join(', ') }) };

  const roomy = open.filter((c) => (c.context ?? 0) < CONTEXT_FULL);
  const pool = roomy.length ? roomy : open;
  const prefer = role.prefer;
  const sorted = [...pool].sort(
    (a, b) =>
      (prefer ? Number(b.kind === prefer) - Number(a.kind === prefer) : 0) || (a.context ?? 0) - (b.context ?? 0) || a.name.length - b.name.length || a.name.localeCompare(b.name),
  );
  const agent = sorted[0]!;
  return { ok: true, agent, clearFirst: !roomy.length && (agent.context ?? 0) >= CONTEXT_FULL };
}

/** 컨텍스트 비율을 사람용으로 */
export const contextText = (c: Candidate) => (c.context === undefined ? '?' : pct(c.context));

/**
 * 병렬 규칙 (H3, worktree 전): 담당마다 하나. 이미 실행 중인 Task가 있으면
 * 새 Task와 실행 중인 Task들의 역할이 모두 다르고 어느 쪽도 write가 아닐 때만 함께 돈다.
 */
export function canRunAlongside(role: RoleDef, runningRoles: readonly (RoleDef | undefined)[]): boolean {
  if (!runningRoles.length) return true;
  if (role.permissions.write) return false;
  return runningRoles.every((r) => !!r && r.name !== role.name && !r.permissions.write);
}

/**
 * 완료 후 컨텍스트 정리 (D14): 비율 ≥ clearAt이고, 이 담당의 다음 Task가 같은 기능 후속(keepForFollowUp)이 아니면 정리.
 * codex는 아직 정리 명령이 정해지지 않았다 (D29) → 'unsupported'.
 */
export function clearDecision(input: { role: RoleDef; kind: RoleKind | string; context: number | undefined; done: Task; next: Task | undefined }): 'clear' | 'keep' | 'unsupported' {
  const { role, kind, context, done, next } = input;
  if (context === undefined || context * 100 < role.context.clearAt) return 'keep';
  if (role.context.keepForFollowUp && done.feature && next?.feature === done.feature) return 'keep';
  return kind === 'claude' ? 'clear' : 'unsupported';
}
