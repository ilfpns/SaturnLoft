import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import type { AcceptanceList, TaskGraph } from '@oma/shared';
import { catalogRoles } from './catalog.ts';
import { planOffice, planTaskFields, validateAcceptanceList, validateProgressLedger, validateTaskGraph, type PlanIssueCode } from './plan.ts';
import { ACCEPTANCE_LIST_SCHEMA, PROGRESS_LEDGER_SCHEMA, TASK_GRAPH_SCHEMA, TASK_LEDGER_TEMPLATE } from './planSchemas.ts';
import { presetRoles } from './presets.ts';

const pkg = join(import.meta.dirname, '..');
const json = <T>(rel: string): T => JSON.parse(readFileSync(join(pkg, rel), 'utf8')) as T;

const ACC = json<AcceptanceList>('fixtures/e05.acceptance.json');
const PLAN = json<TaskGraph>('fixtures/e05.plan.json');
const clone = <T>(v: T): T => structuredClone(v);
/** e05 오피스: master/dev/git + backend/frontend (db-migration·reviewer는 카탈로그에서). 카탈로그 그대로 (frontend paths에 e2e/** 포함) */
const office = () => {
  const cat = catalogRoles();
  return planOffice([...presetRoles({ user: 'ko', worker: 'en' }), ...cat.filter((r) => r.name === 'backend' || r.name === 'frontend')], cat);
};
const codes = (r: { issues: { code: PlanIssueCode; severity: string }[] }, severity = 'error') => r.issues.filter((i) => i.severity === severity).map((i) => i.code);
const task = (g: TaskGraph, id: string) => g.tasks.find((t) => t.id === id)!;

describe('plan schemas', () => {
  it('TS copies equal the shipped JSON files', () => {
    expect(ACCEPTANCE_LIST_SCHEMA).toEqual(json('schemas/acceptance-list.schema.json'));
    expect(TASK_GRAPH_SCHEMA).toEqual(json('schemas/task-graph.schema.json'));
    expect(PROGRESS_LEDGER_SCHEMA).toEqual(json('schemas/progress-ledger.schema.json'));
    expect(TASK_LEDGER_TEMPLATE).toBe(readFileSync(join(pkg, 'schemas/task-ledger.template.md'), 'utf8'));
  });

  it('the schema interpreter agrees with ajv (2020-12) on e05 and on broken shapes', () => {
    const ajv = new Ajv2020({ strict: false });
    const accV = ajv.compile(ACCEPTANCE_LIST_SCHEMA as object);
    const planV = ajv.compile(TASK_GRAPH_SCHEMA as object);
    const progV = ajv.compile(PROGRESS_LEDGER_SCHEMA as object);
    const bad: [unknown, boolean][] = [];
    const p1 = clone(PLAN) as unknown as Record<string, unknown>;
    p1.extra = 1;
    const p2 = clone(PLAN);
    (p2.tasks[0] as unknown as Record<string, unknown>).id = 'Bad Id';
    const p3 = clone(PLAN);
    p3.tasks[0]!.effort = { minutes: 200 };
    const p4 = clone(PLAN);
    p4.tasks[0]!.covers = [];
    for (const v of [p1, p2, p3, p4]) bad.push([v, false]);
    bad.push([PLAN, true]);
    for (const [v, ok] of bad) {
      expect(planV(v)).toBe(ok);
      expect(validateTaskGraph(v, ACC).issues.some((i) => i.code === 'schema')).toBe(!ok);
    }
    const a1 = clone(ACC) as unknown as Record<string, unknown>;
    a1.goalId = 'x';
    for (const [v, ok] of [[ACC, true], [a1, false], [{ ...ACC, criteria: [] }, false]] as [unknown, boolean][]) {
      expect(accV(v)).toBe(ok);
      expect(validateAcceptanceList(v).ok).toBe(ok);
    }
    const prog = { goalId: ACC.goalId, planRev: 1, criteriaPassed: 0, criteriaTotal: 5, rounds: 0, stallRounds: 0, replans: 0, state: 'running' };
    expect(progV(prog)).toBe(true);
    expect(validateProgressLedger(prog).ok).toBe(true);
    expect(progV({ ...prog, state: 'nope' })).toBe(false);
    expect(validateProgressLedger({ ...prog, state: 'nope' }).ok).toBe(false);
  });
});

describe('validateAcceptanceList', () => {
  it('e05 is valid', () => {
    const r = validateAcceptanceList(ACC);
    expect(r.issues).toEqual([]);
    expect(r.value).toEqual(ACC);
  });

  it('criterion-id-duplicate', () => {
    const a = clone(ACC);
    a.criteria[1]!.id = 'c1';
    expect(codes(validateAcceptanceList(a))).toEqual(['criterion-id-duplicate']);
  });

  it('pinned-changed: a pinned criterion keeps text/verify and stays', () => {
    const prev = clone(ACC);
    prev.criteria[3]!.pinnedByUser = true;
    const same = clone(prev);
    same.criteria[0]!.text = 'reworded unpinned criterion';
    expect(validateAcceptanceList(same, prev).ok).toBe(true);
    const edited = clone(prev);
    edited.criteria[3]!.text = 'planner rewrote it';
    expect(codes(validateAcceptanceList(edited, prev))).toEqual(['pinned-changed']);
    const dropped = clone(prev);
    dropped.criteria.splice(3, 1);
    expect(codes(validateAcceptanceList(dropped, prev))).toEqual(['pinned-changed']);
  });
});

describe('validateTaskGraph', () => {
  it('golden: e05 validates with and without office info', () => {
    const r = validateTaskGraph(PLAN, ACC, office());
    expect(r.issues).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.value?.neededRoles).toEqual(['db-migration', 'reviewer']);
    expect(validateTaskGraph(PLAN, ACC).ok).toBe(true);
  });

  const cases: [PlanIssueCode, (g: TaskGraph, a: AcceptanceList) => void][] = [
    ['goal-mismatch', (g) => void (g.goalId = 'g-other1')],
    ['tier-mismatch', (g) => void (g.tier = 'L')],
    ['task-id-duplicate', (g) => void (task(g, 'due-ui').id = 'due-api')],
    ['dep-missing', (g) => void task(g, 'due-ui').deps.push('nope')],
    ['dep-cycle', (g) => void task(g, 'due-migration').deps.push('due-ui')],
    ['size-l', (g) => void ((task(g, 'due-api') as { size: string }).size = 'L')],
    ['covers-unknown', (g) => void task(g, 'due-ui').covers.push('c9')],
    ['criterion-uncovered', (g) => void (task(g, 'due-ui').covers = ['c3'])],
    ['tier-task-cap', (g, a) => void (g.tier = a.tier = 'S')],
    [
      'tier-specialist-cap',
      (g) => {
        // perf가 리뷰·프론트와 동시에 → 전문가 역할 3개 (M 상한 2)
        g.tasks.push({ id: 'due-perf', title: 'Measure list render', role: 'perf', covers: ['c4'], size: 'S', deps: ['due-api'], objective: 'Measure.', boundaries: 'Read-only.', doneCriteria: 'Table.' });
      },
    ],
    ['role-unknown', (g) => void (task(g, 'due-ui').role = 'wizard')],
    ['owns-missing', (g) => void delete task(g, 'due-ui').owns],
    ['owns-readonly', (g) => void (task(g, 'due-review-api').owns = ['packages/api/**'])],
    [
      'owns-overlap',
      (g) => {
        // ui가 api를 기다리지 않고 api 테스트 파일도 쓴다
        const ui = task(g, 'due-ui');
        ui.deps = ['due-migration'];
        ui.owns = [...ui.owns!, 'packages/api/test/items.ui.test.ts'];
      },
    ],
    [
      'interface-order',
      (g) => {
        // ui가 api 코드를 읽는데 api(인터페이스 변경)를 기다리지 않음
        const ui = task(g, 'due-ui');
        ui.deps = ['due-migration'];
        ui.reads = ['packages/api/src/items/types.ts'];
      },
    ],
  ];

  for (const [code, mutate] of cases)
    it(`rejects: ${code}`, () => {
      const g = clone(PLAN);
      const a = clone(ACC);
      mutate(g, a);
      const r = validateTaskGraph(g, a, office());
      expect(r.ok).toBe(false);
      expect(r.value).toBeUndefined();
      expect(codes(r)).toContain(code);
      expect(r.issues.every((i) => i.message && i.path)).toBe(true);
    });

  it('sec-25: owns ⊆ role paths, protected paths never owned, whole-repo owns warned', () => {
    // 카탈로그 그대로 (plan-14 §2.4: frontend에 e2e/**) → e05는 오류 없음
    const cat = catalogRoles();
    expect(codes(validateTaskGraph(PLAN, ACC, office()))).toEqual([]);
    const fe = office();
    fe.roles.frontend = { ...fe.roles.frontend!, paths: ['apps/web/**'] };
    const r = validateTaskGraph(PLAN, ACC, fe);
    expect(codes(r)).toEqual(['owns-outside-role']);
    expect(r.issues.find((i) => i.severity === 'error')!.path).toBe('tasks[3].owns[1]');
    for (const bad of ['.github/workflows/ci.yml', 'CLAUDE.md', 'apps/web/AGENTS.md', '.oma/roles/**', '.Claude/settings.json', '.claude/settings.json', '.git/hooks/pre-commit', 'apps/web/.claude/x.json', '.mcp.json']) {
      const g = clone(PLAN);
      task(g, 'due-api').owns = ['packages/api/src/items/**', bad];
      expect(codes(validateTaskGraph(g, ACC)), bad).toEqual(['owns-protected']);
    }
    const g = clone(PLAN);
    task(g, 'due-api').owns = ['**'];
    const w = validateTaskGraph(g, ACC);
    expect(codes(w, 'warning')).toContain('owns-broad');
    expect(cat.some((x) => x.name === 'release')).toBe(true);
  });

  it('D101 P2: exact package.json in owns → gated warning (not an error, not outside-role); a glob gets a warning too', () => {
    const g = clone(PLAN);
    task(g, 'due-api').owns = ['packages/api/src/items/**', 'packages/api/package.json'];
    const r = validateTaskGraph(g, ACC, office());
    expect(r.ok).toBe(true);
    expect(codes(r)).toEqual([]);
    expect(r.issues.filter((i) => i.code === 'owns-protected-gated').map((i) => i.path)).toEqual(['tasks[2].owns[1]']);
    // release 역할(paths = CHANGELOG.md만)이 package.json을 정확히 owns → 역할 paths 밖이어도 허용 (버전 올림)
    const cat = catalogRoles();
    const off = planOffice([...presetRoles({ user: 'ko', worker: 'en' }), ...cat.filter((x) => ['backend', 'frontend', 'release'].includes(x.name))], cat);
    const rel = clone(PLAN);
    task(rel, 'due-ui').role = 'release';
    task(rel, 'due-ui').owns = ['CHANGELOG.md', 'package.json'];
    const rr = validateTaskGraph(rel, ACC, off);
    expect(codes(rr)).toEqual([]);
    expect(codes(rr, 'warning')).toContain('owns-protected-gated');
    // glob → 경고 (쓰기는 열리지 않는다)
    const gl = clone(PLAN);
    task(gl, 'due-api').owns = ['packages/api/src/items/**', 'packages/api/**/package.json'];
    const gr = validateTaskGraph(gl, ACC, office());
    expect(codes(gr)).toEqual([]);
    expect(gr.issues.find((i) => i.code === 'owns-protected-gated')?.message).toMatch(/opens nothing; name the exact file$/);
  });

  it('size L gets its own code instead of a generic schema error', () => {
    const g = clone(PLAN);
    (task(g, 'due-api') as { size: string }).size = 'L';
    expect(codes(validateTaskGraph(g, ACC))).toEqual(['size-l']);
  });

  it('XS allows exactly one task and no specialists', () => {
    const a: AcceptanceList = { goalId: 'g-typo01', goal: 'Fix a typo', tier: 'XS', criteria: [{ id: 'c1', text: 'README says "SaturnLoft"', verify: 'review', passes: false }] };
    const one: TaskGraph = { goalId: a.goalId, tier: 'XS', tasks: [{ id: 'fix-typo', title: 'Fix typo', role: 'dev', covers: ['c1'], owns: ['README.md'], size: 'S', deps: [], objective: 'Fix.', boundaries: 'Only README.', doneCriteria: 'Spelled right.' }] };
    expect(validateTaskGraph(one, a, office()).ok).toBe(true);
    const two = clone(one);
    two.tasks.push({ ...one.tasks[0]!, id: 'fix-typo-2', deps: ['fix-typo'] });
    expect(codes(validateTaskGraph(two, a, office()))).toEqual(['tier-task-cap']);
    const spec = clone(one);
    spec.tasks[0]!.role = 'docs';
    expect(codes(validateTaskGraph(spec, a, office()))).toEqual(['tier-specialist-cap']);
  });

  it('owns that only look alike do not overlap; a dep path makes overlap fine', () => {
    const g = clone(PLAN);
    const ui = task(g, 'due-ui');
    ui.deps = ['due-migration'];
    ui.owns = ['apps/web/src/items/**', 'packages/api/src/itemsView.ts'];
    // packages/api/src/items/** vs packages/api/src/itemsView.ts → 다른 경로 (병렬이라 전문가 상한만 걸린다).
    // 역할 paths 검사는 빼고 (오피스 정보 없이) 겹침만 본다
    expect(codes(validateTaskGraph(g, ACC))).toEqual(['tier-specialist-cap']);
    const h = clone(PLAN);
    task(h, 'due-ui').owns!.push('packages/api/src/items/view.ts'); // ui는 api 뒤 → 겹쳐도 직렬
    expect(codes(validateTaskGraph(h, ACC))).toEqual([]);
  });

  it('role-not-declared is a warning and fills neededRoles', () => {
    const g = clone(PLAN);
    delete g.neededRoles;
    const r = validateTaskGraph(g, ACC, office());
    expect(r.ok).toBe(true);
    expect(codes(r, 'warning')).toEqual(['role-not-declared', 'role-not-declared']); // 역할마다 한 번
    expect(r.value?.neededRoles).toEqual(['db-migration', 'reviewer']);
  });

  it('effort-over-size warns for S tasks budgeted over 30 minutes', () => {
    const g = clone(PLAN);
    task(g, 'due-migration').effort = { minutes: 60 };
    const r = validateTaskGraph(g, ACC, office());
    expect(r.ok).toBe(true);
    expect(codes(r, 'warning')).toEqual(['effort-over-size']);
  });

  it('planTaskFields maps a plan task to runtime task fields (contract default M or e2e)', () => {
    const f = planTaskFields(task(PLAN, 'due-ui'), PLAN, ACC);
    expect(f).toMatchObject({ id: 'due-ui', role: 'frontend', goal: 'Render dueDate next to each item and mark overdue ones.', scope: 'Do not change api code.', covers: ['c4'], owns: ['apps/web/src/items/**', 'e2e/due-date.spec.ts'], size: 'M', contract: true, feature: 'due-date', planGoalId: 'g-e05due', planRev: 1 });
    expect(planTaskFields(task(PLAN, 'due-migration'), PLAN, ACC).contract).toBeUndefined();
    const s = { ...task(PLAN, 'due-review-api') };
    delete s.contract;
    expect(planTaskFields({ ...s, covers: ['c4'] }, PLAN, ACC).contract).toBe(true);
  });
});
