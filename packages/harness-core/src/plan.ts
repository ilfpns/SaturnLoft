import { TIER_CAPS, type AcceptanceList, type PlanTask, type ProgressLedger, type RoleDef, type RoleTier, type Task, type TaskGraph } from '@oma/shared';
import { overlappingGlobs, globMatch, sampleOf } from './glob.ts';
import { foldPath, isBroadGlob, isExactPath, isGatedGlob, isProtectedGlob } from './protect.ts';
import { ACCEPTANCE_LIST_SCHEMA, PROGRESS_LEDGER_SCHEMA, TASK_GRAPH_SCHEMA } from './planSchemas.ts';

/**
 * planner 산출물 검증 (plan-12 §3, kit README "Code changes" 2).
 * 1) JSON Schema (아래 작은 해석기 — 코어는 ajv를 쓰지 않는다. 쓰는 키워드만 지원)
 * 2) 의미 검사: 고정 오류 코드. 오류가 하나라도 있으면 ok=false (대기열에 넣지 않고 planner에 돌려보낸다)
 */

export type PlanIssueCode =
  | 'file-missing'
  | 'file-refused'
  | 'json'
  | 'schema'
  | 'goal-mismatch'
  | 'tier-mismatch'
  | 'criterion-id-duplicate'
  | 'pinned-changed'
  | 'task-id-duplicate'
  | 'dep-missing'
  | 'dep-cycle'
  | 'size-l'
  | 'covers-unknown'
  | 'criterion-uncovered'
  | 'tier-task-cap'
  | 'tier-specialist-cap'
  | 'role-unknown'
  | 'role-not-declared'
  | 'owns-missing'
  | 'owns-readonly'
  | 'owns-overlap'
  | 'owns-protected'
  | 'owns-protected-gated'
  | 'owns-outside-role'
  | 'owns-broad'
  | 'interface-order'
  | 'effort-over-size';

export interface PlanIssue {
  code: PlanIssueCode;
  severity: 'error' | 'warning';
  /** JSON 경로 (`tasks[2].owns`) */
  path: string;
  /** 영어 한 줄 (planner에 그대로 돌려줄 수 있다) */
  message: string;
}

export interface PlanCheck<T> {
  ok: boolean;
  /** ok일 때만 (task graph는 neededRoles를 채운 사본) */
  value?: T;
  issues: PlanIssue[];
}

// ─── JSON Schema 부분 해석기 ─────────────────────────────────────────

type Schema = { readonly [k: string]: unknown };

const typeOk = (t: string, v: unknown): boolean => {
  switch (t) {
    case 'object':
      return typeof v === 'object' && v !== null && !Array.isArray(v);
    case 'array':
      return Array.isArray(v);
    case 'string':
      return typeof v === 'string';
    case 'integer':
      return typeof v === 'number' && Number.isInteger(v);
    case 'number':
      return typeof v === 'number' && Number.isFinite(v);
    case 'boolean':
      return typeof v === 'boolean';
    default:
      return true;
  }
};

/** type·enum·pattern·maxLength·minimum·maximum·minItems·maxItems·items·required·properties·additionalProperties */
export function schemaIssues(schema: Schema, value: unknown, path = ''): PlanIssue[] {
  const out: PlanIssue[] = [];
  const add = (p: string, message: string): void => {
    out.push({ code: 'schema', severity: 'error', path: p || '(root)', message });
  };
  const walk = (s: Schema, v: unknown, p: string): void => {
    if (typeof s.type === 'string' && !typeOk(s.type, v)) return add(p, `must be ${s.type}`);
    if (Array.isArray(s.enum) && !s.enum.includes(v)) return add(p, `must be one of ${s.enum.join(', ')}`);
    if (typeof v === 'string') {
      if (typeof s.pattern === 'string' && !new RegExp(s.pattern, 'u').test(v)) add(p, `must match ${s.pattern}`);
      if (typeof s.maxLength === 'number' && [...v].length > s.maxLength) add(p, `must be at most ${s.maxLength} characters`);
    }
    if (typeof v === 'number') {
      if (typeof s.minimum === 'number' && v < s.minimum) add(p, `must be >= ${s.minimum}`);
      if (typeof s.maximum === 'number' && v > s.maximum) add(p, `must be <= ${s.maximum}`);
    }
    if (Array.isArray(v)) {
      if (typeof s.minItems === 'number' && v.length < s.minItems) add(p, `must have at least ${s.minItems} items`);
      if (typeof s.maxItems === 'number' && v.length > s.maxItems) add(p, `must have at most ${s.maxItems} items`);
      if (s.items && typeof s.items === 'object') v.forEach((x, i) => walk(s.items as Schema, x, `${p}[${i}]`));
    }
    if (typeOk('object', v) && (s.properties || s.required || s.additionalProperties !== undefined)) {
      const obj = v as Record<string, unknown>;
      const props = (s.properties ?? {}) as Record<string, Schema>;
      for (const r of (s.required ?? []) as string[]) if (!(r in obj)) add(p ? `${p}.${r}` : r, 'is required');
      for (const [k, x] of Object.entries(obj)) {
        const kp = p ? `${p}.${k}` : k;
        if (props[k]) walk(props[k], x, kp);
        else if (s.additionalProperties === false) add(kp, 'is not allowed');
        else if (s.additionalProperties && typeof s.additionalProperties === 'object') walk(s.additionalProperties as Schema, x, kp);
      }
    }
  };
  walk(schema, value, path);
  return out;
}

const result = <T>(issues: PlanIssue[], value: T): PlanCheck<T> => {
  const ok = !issues.some((i) => i.severity === 'error');
  return ok ? { ok, value, issues } : { ok, issues };
};

// ─── 기준 목록 ─────────────────────────────────────────────────────────

/**
 * 기준 목록 검사. previous(직전 판)가 있으면 사용자가 고정한 기준(pinnedByUser)은
 * 그대로 남아 있어야 한다 (문구·확인 방식·힌트) — 재계획이 사용자 수정을 덮지 않게 (plan-12 §3.5)
 */
export function validateAcceptanceList(value: unknown, previous?: AcceptanceList): PlanCheck<AcceptanceList> {
  const issues = schemaIssues(ACCEPTANCE_LIST_SCHEMA, value);
  if (issues.length) return result(issues, value as AcceptanceList);
  const list = value as AcceptanceList;
  const err = (code: PlanIssueCode, path: string, message: string) => issues.push({ code, severity: 'error', path, message });
  const seen = new Set<string>();
  list.criteria.forEach((c, i) => {
    if (seen.has(c.id)) err('criterion-id-duplicate', `criteria[${i}].id`, `criterion id ${c.id} is used more than once`);
    seen.add(c.id);
  });
  for (const old of previous?.criteria ?? []) {
    if (!old.pinnedByUser) continue;
    const now = list.criteria.find((c) => c.id === old.id);
    if (!now) err('pinned-changed', 'criteria', `criterion ${old.id} is pinned by the user and must stay`);
    else if (now.text !== old.text || now.verify !== old.verify || (now.verifyHint ?? '') !== (old.verifyHint ?? '') || !now.pinnedByUser)
      err('pinned-changed', `criteria[${list.criteria.indexOf(now)}]`, `criterion ${old.id} is pinned by the user; keep its text, verify and verifyHint unchanged`);
  }
  return result(issues, list);
}

/** 진행 원장 (서버가 쓰는 파일을 다시 읽을 때) */
export function validateProgressLedger(value: unknown): PlanCheck<ProgressLedger> {
  return result(schemaIssues(PROGRESS_LEDGER_SCHEMA, value), value as ProgressLedger);
}

// ─── Task 그래프 ──────────────────────────────────────────────────────

/** 역할 하나의 계획용 정보 */
export interface PlanRoleInfo {
  /** 파일을 쓰는 역할 (permissions.write) */
  write: boolean;
  tier?: RoleTier;
  /** 지금 오피스에 있음 (false = 카탈로그에만 → neededRoles) */
  inOffice: boolean;
  /** 역할 파일 permissions.paths (있으면 owns ⊆ paths) */
  paths?: string[];
}

/** 오피스 + 카탈로그 역할. 없으면 역할 검사를 건너뛰고 쓰기 여부는 owns로 짐작한다 */
export interface PlanOffice {
  roles: Record<string, PlanRoleInfo>;
}

/** core 등급으로 보는 이름 (역할 파일에 tier가 없을 때) */
export const CORE_ROLE_NAMES: readonly string[] = ['master', 'dev', 'git'];

/** 오피스 역할 + 카탈로그 역할 → PlanOffice (같은 이름은 오피스 사본이 우선) */
export function planOffice(officeRoles: readonly RoleDef[], catalogRoles: readonly RoleDef[] = []): PlanOffice {
  const roles: Record<string, PlanRoleInfo> = {};
  const put = (r: RoleDef, inOffice: boolean) => {
    const info: PlanRoleInfo = { write: r.permissions.write, inOffice };
    if (r.tier) info.tier = r.tier;
    if (r.permissions.paths.length) info.paths = [...r.permissions.paths];
    roles[r.name] = info;
  };
  for (const r of catalogRoles) put(r, false);
  for (const r of officeRoles) put(r, true);
  return { roles };
}

const isSpecialist = (role: string, office?: PlanOffice) => {
  const tier = office?.roles[role]?.tier;
  return tier ? tier === 'specialist' : !CORE_ROLE_NAMES.includes(role);
};

/** id → 그 Task보다 먼저 끝나야 하는 모든 Task (순환이 없을 때만) */
function ancestorsOf(tasks: readonly PlanTask[]): Map<string, Set<string>> {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const memo = new Map<string, Set<string>>();
  const go = (id: string): Set<string> => {
    const hit = memo.get(id);
    if (hit) return hit;
    const set = new Set<string>();
    memo.set(id, set);
    for (const d of byId.get(id)?.deps ?? []) {
      if (!byId.has(d)) continue;
      set.add(d);
      for (const a of go(d)) set.add(a);
    }
    return set;
  };
  for (const t of tasks) go(t.id);
  return memo;
}

/** 순환 하나 (id 목록) 또는 null */
function findCycle(tasks: readonly PlanTask[]): string[] | null {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const state = new Map<string, 1 | 2>();
  const stack: string[] = [];
  const visit = (id: string): string[] | null => {
    state.set(id, 1);
    stack.push(id);
    for (const d of byId.get(id)?.deps ?? []) {
      if (!byId.has(d)) continue;
      if (state.get(d) === 1) return [...stack.slice(stack.indexOf(d)), d];
      if (!state.has(d)) {
        const c = visit(d);
        if (c) return c;
      }
    }
    stack.pop();
    state.set(id, 2);
    return null;
  };
  for (const t of tasks) if (!state.has(t.id)) {
    const c = visit(t.id);
    if (c) return c;
  }
  return null;
}

/**
 * 동시에 돌 수 있는 서로 다른 전문가 역할이 limit개를 넘나 — 서로 선후가 없는 Task들(반사슬)에서
 * 역할이 겹치지 않게 limit+1개를 고를 수 있으면 그 Task id들을 돌려준다
 */
function specialistAntichain(tasks: readonly PlanTask[], anc: Map<string, Set<string>>, limit: number, office?: PlanOffice): string[] | null {
  const cand = tasks.filter((t) => isSpecialist(t.role, office));
  const comparable = (a: PlanTask, b: PlanTask) => anc.get(a.id)!.has(b.id) || anc.get(b.id)!.has(a.id);
  const pick: PlanTask[] = [];
  const go = (from: number): boolean => {
    if (pick.length > limit) return true;
    for (let i = from; i < cand.length; i++) {
      const t = cand[i]!;
      if (pick.some((p) => p.role === t.role || comparable(p, t))) continue;
      pick.push(t);
      if (go(i + 1)) return true;
      pick.pop();
    }
    return false;
  };
  return go(0) ? pick.map((t) => t.id) : null;
}

/**
 * Task 그래프 검사 = 스키마 + 의미 검사 (오류 코드 고정):
 * - goal-mismatch / tier-mismatch: 기준 목록과 goalId·등급이 같아야 함
 * - task-id-duplicate, dep-missing, dep-cycle (자기 자신 포함)
 * - size-l: L은 쪼갠다
 * - covers-unknown / criterion-uncovered: 모든 기준을 1개 이상 Task가 덮고, 없는 기준은 덮지 않음
 * - tier-task-cap / tier-specialist-cap: 등급별 Task 수, 동시에 돌 수 있는 전문가 역할 수 (TIER_CAPS)
 * - role-unknown: 오피스·카탈로그에 없는 역할 / role-not-declared(경고): 카탈로그에만 있는데 neededRoles에 없음 → 채워 준다
 * - owns-missing / owns-readonly: 쓰기 역할은 owns 필수, 읽기 전용 역할은 owns 없음
 * - owns-overlap: 선후가 없는 쓰기 Task 둘의 owns가 겹칠 수 있음 (glob 교집합, 모르면 겹친다고 본다)
 * - interface-order: changesInterface Task의 owns와 reads/owns가 겹치는 Task는 그 Task 뒤에 와야 함
 * - effort-over-size(경고): S인데 effort.minutes > 30
 */
export function validateTaskGraph(value: unknown, acceptance: AcceptanceList, office?: PlanOffice): PlanCheck<TaskGraph> {
  const raw = schemaIssues(TASK_GRAPH_SCHEMA, value);
  // size: L은 전용 코드로 (스키마 enum 오류 대신)
  const issues: PlanIssue[] = [];
  const sizeL = new Set<string>();
  const tasksRaw = typeOk('object', value) && Array.isArray((value as { tasks?: unknown }).tasks) ? ((value as { tasks: unknown[] }).tasks) : [];
  tasksRaw.forEach((t, i) => {
    if (typeOk('object', t) && (t as { size?: unknown }).size === 'L') {
      sizeL.add(`tasks[${i}].size`);
      issues.push({ code: 'size-l', severity: 'error', path: `tasks[${i}].size`, message: `task ${String((t as { id?: unknown }).id)} is size L; split it into S/M tasks` });
    }
  });
  issues.push(...raw.filter((i) => !sizeL.has(i.path)));
  if (issues.length) return result(issues, value as TaskGraph);

  const graph = value as TaskGraph;
  const err = (code: PlanIssueCode, path: string, message: string) => issues.push({ code, severity: 'error', path, message });
  const warn = (code: PlanIssueCode, path: string, message: string) => issues.push({ code, severity: 'warning', path, message });
  const tasks = graph.tasks;

  if (graph.goalId !== acceptance.goalId) err('goal-mismatch', 'goalId', `goalId ${graph.goalId} differs from the acceptance list (${acceptance.goalId})`);
  if (graph.tier !== acceptance.tier) err('tier-mismatch', 'tier', `tier ${graph.tier} differs from the acceptance list (${acceptance.tier})`);

  // ids, deps
  const ids = new Set<string>();
  tasks.forEach((t, i) => {
    if (ids.has(t.id)) err('task-id-duplicate', `tasks[${i}].id`, `task id ${t.id} is used more than once`);
    ids.add(t.id);
  });
  tasks.forEach((t, i) =>
    t.deps.forEach((d, k) => {
      if (!ids.has(d)) err('dep-missing', `tasks[${i}].deps[${k}]`, `task ${t.id} depends on unknown task ${d}`);
    }),
  );
  const cycle = findCycle(tasks);
  if (cycle) err('dep-cycle', 'tasks', `dependency cycle: ${cycle.join(' -> ')}`);

  // coverage
  const criteria = new Set(acceptance.criteria.map((c) => c.id));
  const covered = new Set<string>();
  tasks.forEach((t, i) =>
    t.covers.forEach((c, k) => {
      if (!criteria.has(c)) err('covers-unknown', `tasks[${i}].covers[${k}]`, `task ${t.id} covers unknown criterion ${c}`);
      covered.add(c);
    }),
  );
  for (const c of acceptance.criteria) if (!covered.has(c.id)) err('criterion-uncovered', 'tasks', `criterion ${c.id} is not covered by any task`);

  // tier caps
  const cap = TIER_CAPS[graph.tier];
  if (tasks.length > cap.tasks) err('tier-task-cap', 'tasks', `tier ${graph.tier} allows at most ${cap.tasks} task(s), got ${tasks.length}`);

  // roles
  const needed = new Set(graph.neededRoles ?? []);
  const isWrite = (t: PlanTask) => (office ? (office.roles[t.role]?.write ?? false) : (t.owns?.length ?? 0) > 0);
  tasks.forEach((t, i) => {
    if (!office) return;
    const info = office.roles[t.role];
    if (!info) err('role-unknown', `tasks[${i}].role`, `role ${t.role} is neither in the office nor in the catalogue`);
    else if (!info.inOffice && !needed.has(t.role)) {
      warn('role-not-declared', `tasks[${i}].role`, `role ${t.role} is not in the office yet; added to neededRoles`);
      needed.add(t.role);
    }
  });
  tasks.forEach((t, i) => {
    if (office && !office.roles[t.role]) return;
    const owns = t.owns ?? [];
    if (isWrite(t) && !owns.length) err('owns-missing', `tasks[${i}].owns`, `task ${t.id} (write role ${t.role}) needs owns`);
    if (office && !isWrite(t) && owns.length) err('owns-readonly', `tasks[${i}].owns`, `task ${t.id} has owns but role ${t.role} is read-only`);
    // 보호 경로·역할 paths·저장소 전체 (sec-25 S25-5/S25-6)
    owns.forEach((g, k) => {
      if (isProtectedGlob(g)) err('owns-protected', `tasks[${i}].owns[${k}]`, `task ${t.id} owns protected path ${g} (agent instructions, git internals, CI, tool and harness settings are never owned)`);
      else if (isGatedGlob(g)) {
        // P2 (D101): 정확한 파일 이름이면 허용 + 사용자 확인 (역할 paths 밖이어도 — release의 버전 올림). glob은 쓰기를 열지 않는다
        if (isExactPath(g)) {
          warn('owns-protected-gated', `tasks[${i}].owns[${k}]`, `task ${t.id} changes ${g}; the change waits for the user's review and is never merged automatically`);
          return;
        }
        warn('owns-protected-gated', `tasks[${i}].owns[${k}]`, `task ${t.id} owns ${g} as a glob, which opens nothing; name the exact file`);
      } else if (isBroadGlob(g)) warn('owns-broad', `tasks[${i}].owns[${k}]`, `task ${t.id} owns the whole repository (${g}); it runs alone`);
      const paths = office?.roles[t.role]?.paths;
      if (paths?.length && !g.trim().startsWith('!') && !paths.some((p) => !p.startsWith('!') && globMatch(foldPath(p), foldPath(sampleOf(g)))))
        err('owns-outside-role', `tasks[${i}].owns[${k}]`, `task ${t.id} owns ${g}, outside role ${t.role} paths (${paths.join(', ')})`);
    });
    if (t.size === 'S' && (t.effort?.minutes ?? 0) > 30) warn('effort-over-size', `tasks[${i}].effort.minutes`, `task ${t.id} is size S but budgets ${t.effort!.minutes} min (S is <= 30)`);
  });

  // 순서가 필요한 검사 (순환·없는 의존이 없을 때만)
  if (!cycle && !issues.some((i) => i.code === 'dep-missing' || i.code === 'task-id-duplicate')) {
    const anc = ancestorsOf(tasks);
    const ordered = (a: PlanTask, b: PlanTask) => anc.get(a.id)!.has(b.id) || anc.get(b.id)!.has(a.id);

    const chain = specialistAntichain(tasks, anc, cap.specialists, office);
    if (chain) err('tier-specialist-cap', 'tasks', `tier ${graph.tier} allows ${cap.specialists} specialist role(s) at once; these can run together: ${chain.join(', ')}`);

    const writers = tasks.filter((t) => isWrite(t) && t.owns?.length);
    for (let a = 0; a < writers.length; a++)
      for (let b = a + 1; b < writers.length; b++) {
        const x = writers[a]!;
        const y = writers[b]!;
        if (ordered(x, y)) continue;
        const pairs = overlappingGlobs(x.owns!, y.owns!);
        if (pairs.length)
          err('owns-overlap', `tasks[${tasks.indexOf(y)}].owns`, `tasks ${x.id} and ${y.id} can run in parallel but their owns may overlap (${pairs.map(([p, q]) => `${p} ~ ${q}`).join('; ')}); add a dep or split the areas`);
      }

    for (const t of tasks) {
      if (!t.changesInterface || !t.owns?.length) continue;
      for (const u of tasks) {
        if (u === t || anc.get(u.id)!.has(t.id)) continue;
        const uses = [...(u.reads ?? []), ...(u.owns ?? [])];
        if (overlappingGlobs(t.owns, uses).length)
          err('interface-order', `tasks[${tasks.indexOf(u)}].deps`, `task ${u.id} uses files whose interface task ${t.id} changes; it must depend on ${t.id}`);
      }
    }
  }

  const out: TaskGraph = needed.size ? { ...graph, neededRoles: [...needed] } : graph;
  return result(issues, out);
}

/**
 * 검증한 계획 Task → 런타임 Task 필드 (상태·배정은 런타임이 채운다).
 * objective → goal, boundaries → scope. contract가 없으면 기본값 (M 또는 e2e 기준)
 */
export function planTaskFields(t: PlanTask, graph: Pick<TaskGraph, 'goalId' | 'rev'>, acceptance?: AcceptanceList): Omit<Task, 'status'> {
  // 계약 기본값: 크기 M이거나 덮는 기준 중 e2e가 있으면 (task-graph.schema.json contract)
  const e2e = t.covers.some((c) => acceptance?.criteria.find((x) => x.id === c)?.verify === 'e2e');
  const contract = t.contract ?? (t.size === 'M' || e2e);
  const out: Omit<Task, 'status'> = {
    id: t.id,
    title: t.title,
    deps: [...t.deps],
    role: t.role,
    goal: t.objective,
    scope: t.boundaries,
    doneCriteria: t.doneCriteria,
    covers: [...t.covers],
    owns: [...(t.owns ?? [])],
    size: t.size,
    planGoalId: graph.goalId,
    planRev: graph.rev ?? 1,
  };
  if (t.reads?.length) out.reads = [...t.reads];
  if (t.effort) out.effort = { ...t.effort };
  if (t.changesInterface) out.changesInterface = true;
  if (contract) out.contract = true;
  if (t.feature) out.feature = t.feature;
  if (t.toolsHint) out.toolsHint = t.toolsHint;
  if (t.outputFormat) out.outputFormat = t.outputFormat;
  return out;
}

/** 오류 코드 목록 (중복 없이, 경고 제외) — 사람·planner에게 보이는 한 줄 */
export const issueCodes = (issues: readonly PlanIssue[]): string[] => [...new Set(issues.filter((i) => i.severity === 'error').map((i) => i.code))];

/** planner에게 돌려줄 오류 목록 (한 줄에 하나, 최대 max개) */
export function issuesText(issues: readonly PlanIssue[], max = 30): string {
  const errs = issues.filter((i) => i.severity === 'error');
  const lines = errs.slice(0, max).map((i) => `${i.code} at ${i.path}: ${i.message}`);
  if (errs.length > max) lines.push(`(… ${errs.length - max} more)`);
  return lines.join('\n');
}
