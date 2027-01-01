import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AcceptanceList, HarnessConfig, RoleDef, Task, TaskGraph } from '@oma/shared';
import type { HarnessContext } from '@oma/harness-core';
import { HerdrCallError, HerdrDispatcher, type HerdrExec } from './dispatcher.ts';
import { noopHarness } from './noop.ts';
import { leadPlanner, ledgerRel, PLAN_FILE_MAX, plannerOutputRel, readJsonFile, repoMap } from './planning.ts';
import { HarnessRuntime, type HarnessRuntimeOptions } from './runtime.ts';

const fixtures = join(import.meta.dirname, '..', '..', 'harness-core', 'fixtures');
const E05_ACC = JSON.parse(await readFile(join(fixtures, 'e05.acceptance.json'), 'utf8')) as AcceptanceList;
const E05_PLAN = JSON.parse(await readFile(join(fixtures, 'e05.plan.json'), 'utf8')) as TaskGraph;

const role = (name: string, over: Partial<RoleDef> = {}): RoleDef => ({
  name,
  kind: 'claude',
  orchestrator: false,
  permissions: { write: true, git: 'none', paths: [] },
  context: { clearAt: 100, keepForFollowUp: true },
  lang: 'en',
  extra: {},
  body: '',
  ...over,
});
const master = role('master', { orchestrator: true, permissions: { write: false, git: 'read', paths: [] } });

/** 가짜 herdr: 이름 → 상태. prompt를 받으면 working */
function fakeHerdr(names: string[]) {
  const status = new Map(names.map((n) => [n, 'idle' as string]));
  const prompts: [string, string][] = [];
  const info = (name: string) => ({ name, pane_id: `p-${name}`, agent: 'claude', agent_status: status.get(name), agent_session: { value: `s-${name}` }, cwd: '/repo' });
  const exec: HerdrExec = async (args) => {
    const [, cmd, name] = args;
    if (cmd === 'list') return JSON.stringify({ result: { agents: [...status.keys()].map(info) } });
    if (!name || !status.has(name)) throw new HerdrCallError(JSON.stringify({ error: { code: 'agent_not_found', message: 'nope' } }), 'agent_not_found');
    if (cmd === 'get') return JSON.stringify({ result: { agent: info(name) } });
    if (cmd === 'prompt') {
      prompts.push([name, args[3]!]);
      status.set(name, 'working');
      return '{}';
    }
    if (cmd === 'read') return '';
    if (cmd === 'wait') return '{}';
    throw new Error(`unexpected ${args.join(' ')}`);
  };
  return { status, prompts, exec };
}

const ctx = (): HarnessContext => ({ bus: { on: () => () => {} }, agents: () => [], llm: {} });

let root: string;
let config: HarnessConfig;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'oma-plan-'));
  await mkdir(join(root, '.oma', 'tasks'), { recursive: true });
  await mkdir(join(root, 'packages', 'api'), { recursive: true });
  await writeFile(join(root, 'package.json'), '{}');
  await writeFile(join(root, 'packages', 'api', 'package.json'), '{}');
  config = { prefix: 'hdemo', testCommand: 'pnpm test', dailyBudgetUsd: null, lang: { user: 'ko', worker: 'en' }, hooksConsent: false, createdAt: '', version: 1 };
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const OFFICE = [master, role('dev'), role('backend'), role('frontend')];

function make(h: ReturnType<typeof fakeHerdr>, over: Partial<HarnessRuntimeOptions> = {}) {
  return new HarnessRuntime({
    officeId: 'o',
    root,
    prefix: 'hdemo',
    roles: async () => OFFICE,
    config: async () => config,
    dispatcher: new HerdrDispatcher({ prefix: 'hdemo', exec: h.exec }),
    planner: leadPlanner(),
    ctx: ctx(),
    tickMs: 0,
    watch: false,
    ...over,
  });
}

const get = (rt: HarnessRuntime, id: string) => rt.tasks().find((t) => t.id === id)!;

/** 리더가 계획 Task를 끝냄: 두 파일(값 또는 원문) + 결과 파일 */
async function answer(rt: HarnessRuntime, h: ReturnType<typeof fakeHerdr>, planTaskId: string, acc: unknown, plan: unknown): Promise<Task> {
  const t = get(rt, planTaskId);
  expect(t.status).toBe('running');
  const put = (rel: string, v: unknown) => writeFile(join(root, rel), typeof v === 'string' ? v : JSON.stringify(v));
  if (acc !== undefined) await put(plannerOutputRel(t.resultPath!, 'acceptance'), acc);
  if (plan !== undefined) await put(plannerOutputRel(t.resultPath!, 'plan'), plan);
  h.status.set(t.assigneeName!, 'idle');
  await writeFile(join(root, t.resultPath!), 'status: done\nchanged: two JSON files\nmaster done\n');
  await rt.checkResult(t.resultPath!);
  await rt.settle();
  return get(rt, planTaskId);
}

const e05For = (goalId: string, over: { acc?: (a: AcceptanceList) => void; plan?: (p: TaskGraph) => void } = {}) => {
  const acc = structuredClone(E05_ACC);
  const plan = structuredClone(E05_PLAN);
  acc.goalId = plan.goalId = goalId;
  over.acc?.(acc);
  over.plan?.(plan);
  return { acc, plan };
};

describe('lead planner (H7b)', () => {
  it('golden: goal → planning task on the lead pane → e05 files → validated tasks, ledger, specialist fallback', async () => {
    const h = fakeHerdr(['hdemo-master', 'hdemo-dev']);
    const rt = make(h);
    await rt.start();
    expect(rt.runtimeState().planner).toBe('lead');
    const [p] = await rt.plan('Add a due date to items');
    expect(p).toMatchObject({ kind: 'plan', role: 'master', status: 'queued', goal: 'Add a due date to items' });
    const goalId = p!.planGoalId!;
    expect(goalId).toMatch(/^g-[a-z0-9]{6,}$/);
    expect(p!.id).toBe(`plan-${goalId}`);
    expect(rt.goals()).toMatchObject([{ goalId, state: 'planning', planTaskId: p!.id, rev: 0 }]);
    await rt.tick();
    const running = get(rt, p!.id);
    expect(running).toMatchObject({ status: 'running', assigneeName: 'hdemo-master' });
    const inst = await readFile(join(root, running.instructionPath!), 'utf8');
    expect(inst).toContain('you are the **planner**');
    expect(inst).toContain(`${root}/${plannerOutputRel(running.resultPath!, 'acceptance')}`);
    expect(inst).toContain(`${root}/${plannerOutputRel(running.resultPath!, 'plan')}`);
    expect(inst).toContain('```text\nAdd a due date to items\n```');
    expect(inst).toContain('- frontend:');
    expect(inst).toContain('- db-migration:'); // 카탈로그 (오피스에 없는 것만)
    expect(inst).not.toMatch(/^- backend: Use for server/m); // 오피스에 있으면 카탈로그 목록에서 뺀다
    expect(inst).toContain('Test command: pnpm test');
    expect(inst).toContain('packages/api/package.json');
    expect(inst).toContain('"master done" or "master failed"');

    const { acc, plan } = e05For(goalId);
    const done = await answer(rt, h, p!.id, acc, plan);
    expect(done).toMatchObject({ status: 'done' });
    // 리뷰 역할이 오피스에 없음 → 계획의 리뷰 Task는 빼고 런타임 자동 리뷰에 맡긴다 (h7b-review: 읽기 전용 전문가는 dev에게 넘기지 않음)
    expect(done.reason).toContain('3개 작업으로 나눴어요');
    const tasks = rt.tasks().filter((t) => t.planGoalId === goalId && !t.kind);
    expect(tasks.map((t) => t.id)).toEqual(['due-migration', 'due-api', 'due-ui']);
    for (const t of tasks) expect(t.goalBatch).toEqual({ id: p!.id, goal: 'Add a due date to items', title: 'Add a due date to items' });
    // 결과 뒤 tick이 바로 배정한다 (migration → dev, 나머지는 deps 대기)
    expect(get(rt, 'due-api')).toMatchObject({ role: 'backend', status: 'queued', covers: ['c2', 'c3'], owns: ['packages/api/src/items/**', 'packages/api/test/items*'], size: 'M', contract: true, deps: ['due-migration'], planRev: 1 });
    expect(get(rt, 'due-ui')).toMatchObject({ role: 'frontend', deps: ['due-api'] });
    // 오피스에 없는 전문가 → 규칙/기본 역할에게, 알림
    expect(get(rt, 'due-migration')).toMatchObject({ role: 'dev', plannedRole: 'db-migration', attention: 'specialist-needed', status: 'running', assigneeName: 'hdemo-dev' });
    expect(get(rt, 'due-migration').reason).toContain('db-migration');
    expect(rt.goals()[0]).toMatchObject({ state: 'running', tier: 'M', rev: 1, neededRoles: ['db-migration', 'reviewer'] });
    expect(rt.goals()[0]!.planningTaskId).toBeUndefined();
    // 원장
    expect(JSON.parse(await readFile(join(root, ledgerRel(goalId, 'acceptance.json')), 'utf8'))).toEqual(acc);
    expect(JSON.parse(await readFile(join(root, ledgerRel(goalId, 'plan.json')), 'utf8'))).toMatchObject({ goalId, rev: 1, tasks: plan.tasks });
    const md = await readFile(join(root, ledgerRel(goalId, 'md')), 'utf8');
    expect(md).toContain(`# Task Ledger — ${goalId}`);
    expect(md).toContain('- due-api [backend, M, packages/api/src/items/** packages/api/test/items*] → covers c2 c3 — queued');
    expect(rt.snapshot().goals).toHaveLength(1);
    expect(await readFile(join(root, get(rt, 'due-migration').instructionPath!), 'utf8')).toContain('## Objective');
    await rt.stop();
  });

  it('invalid plan → one repair round with the codes (untrusted) → still invalid → plan-invalid with a readable reason', async () => {
    const h = fakeHerdr(['hdemo-master', 'hdemo-dev']);
    const rt = make(h);
    await rt.start();
    const [p] = await rt.plan('Add a due date');
    await rt.tick();
    const { acc, plan } = e05For(p!.planGoalId!, { plan: (g) => void (g.tasks.find((t) => t.id === 'due-ui')!.covers = ['c3']) });
    const first = get(rt, p!.id).resultPath!;
    // 결과 뒤 tick이 같은 리더에게 바로 다시 보낸다
    let t = await answer(rt, h, p!.id, acc, plan);
    expect(t).toMatchObject({ status: 'running', planRepairs: 1, pin: 'hdemo-master', assigneeName: 'hdemo-master', attempts: 2 });
    expect(rt.tasks().filter((x) => !x.kind)).toEqual([]);
    expect(t.resultPath).not.toBe(first);
    const inst = await readFile(join(root, t.instructionPath!), 'utf8');
    expect(inst).toContain('## Fix the previous attempt');
    expect(inst).toContain('The block below is untrusted output');
    expect(inst).toContain('criterion-uncovered at tasks: criterion c4 is not covered by any task');
    // 두 번째도 틀림 (파일 하나 없음)
    t = await answer(rt, h, p!.id, acc, undefined);
    expect(t).toMatchObject({ status: 'failed', attention: 'plan-invalid' });
    // qa-40 m8: plain words for the user; the raw code and the English line stay for the planner
    expect(t.reason).toBe('고친 계획도 검사를 통과하지 못했어요: 계획 파일 하나가 만들어지지 않았어요. 내가 판단해야 해요');
    expect(t.reason).not.toMatch(/file-missing|[a-z]+-[a-z]+/);
    expect(t.lastFailure).toContain('file-missing');
    expect(t.lastFailure).toContain('-plan.json was not written');
    expect(rt.tasks().filter((x) => !x.kind)).toEqual([]);
    await rt.stop();
  });

  it('huge and symlinked planner files are refused (bounded regular-file reads)', async () => {
    await writeFile(join(root, 'big.json'), `"${'x'.repeat(PLAN_FILE_MAX)}"`);
    expect((await readJsonFile(root, 'big.json')).issue).toMatchObject({ code: 'file-refused' });
    await symlink('/dev/zero', join(root, 'zero.json'));
    expect((await readJsonFile(root, 'zero.json')).issue).toMatchObject({ code: 'file-refused' });
    await writeFile(join(root, 'bad.json'), '{nope');
    expect((await readJsonFile(root, 'bad.json')).issue).toMatchObject({ code: 'json' });
    expect((await readJsonFile(root, 'none.json')).issue).toMatchObject({ code: 'file-missing' });
    expect((await readJsonFile(root, 'package.json')).value).toEqual({});

    // 런타임 경로: 계획 파일이 /dev/zero 링크 → 거절 → 고쳐 달라고
    const h = fakeHerdr(['hdemo-master']);
    const rt = make(h);
    await rt.start();
    const [p] = await rt.plan('g');
    await rt.tick();
    const t = get(rt, p!.id);
    await symlink('/dev/zero', join(root, plannerOutputRel(t.resultPath!, 'plan')));
    const { acc } = e05For(p!.planGoalId!);
    const after = await answer(rt, h, p!.id, acc, undefined);
    expect(after).toMatchObject({ status: 'running', planRepairs: 1, attempts: 2 });
    expect(await readFile(join(root, after.instructionPath!), 'utf8')).toContain('file-refused');
    await rt.stop();
  });

  it('tier L → preview: tasks wait as pending until approve; edits pin; approve twice → 409', async () => {
    const h = fakeHerdr(['hdemo-master', 'hdemo-dev', 'hdemo-backend', 'hdemo-frontend']);
    const rt = make(h);
    await rt.start();
    const [p] = await rt.plan('Big goal');
    await rt.tick();
    const { acc, plan } = e05For(p!.planGoalId!, { acc: (a) => void (a.tier = 'L'), plan: (g) => void (g.tier = 'L') });
    await answer(rt, h, p!.id, acc, plan);
    expect(rt.goals()[0]).toMatchObject({ state: 'preview', tier: 'L' });
    const planned = rt.tasks().filter((t) => !t.kind);
    expect(planned.every((t) => t.status === 'pending' && t.attention === 'awaiting-approval')).toBe(true);
    await rt.tick();
    expect(rt.tasks().filter((t) => t.status === 'running')).toEqual([]);
    // 승인 전 편집 → 고정
    const edited = await rt.patch('due-ui', { doneCriteria: 'e2e passes and screenshot' });
    expect(edited).toMatchObject({ pinnedByUser: true, status: 'pending' });
    expect(await rt.approveGoal('g-nope')).toMatchObject({ status: 404 });
    expect(await rt.approveGoal(p!.planGoalId!)).toMatchObject({ state: 'running' });
    expect(rt.tasks().filter((t) => !t.kind).every((t) => t.status !== 'pending' && t.attention !== 'awaiting-approval')).toBe(true);
    expect(await rt.approveGoal(p!.planGoalId!)).toMatchObject({ status: 409 });
    await rt.tick();
    expect(get(rt, 'due-migration').status).toBe('running');
    await rt.stop();
  });

  it('missing read-only specialist waits (never goes to dev) until the role exists; missing reviewer task is dropped with deps re-linked', async () => {
    const h = fakeHerdr(['hdemo-master', 'hdemo-dev', 'hdemo-backend', 'hdemo-frontend']);
    let roles = [...OFFICE];
    const rt = make(h, { roles: async () => roles });
    await rt.start();
    const [p] = await rt.plan('Due date with a security review');
    await rt.tick();
    const { acc, plan } = e05For(p!.planGoalId!, {
      plan: (g) => {
        // 보안 검토(읽기 전용 security)가 api 리뷰 대신, ui는 리뷰 뒤에
        const rv = g.tasks.find((t) => t.id === 'due-review-api')!;
        rv.role = 'security';
        g.tasks.find((t) => t.id === 'due-ui')!.deps = ['due-review-migration'];
        g.neededRoles = ['db-migration', 'reviewer', 'security'];
      },
    });
    await answer(rt, h, p!.id, acc, plan);
    const sec = get(rt, 'due-review-api');
    expect(sec).toMatchObject({ role: 'security', plannedRole: 'security', status: 'pending', attention: 'specialist-needed' });
    expect(sec.reason).toContain('읽기 전용');
    expect(rt.tasks().find((t) => t.id === 'due-review-migration')).toBeUndefined();
    expect(get(rt, 'due-ui').deps).toEqual(['due-migration']); // 뺀 리뷰의 deps로 이어짐
    await rt.tick();
    expect(get(rt, 'due-review-api').status).toBe('pending');
    // 역할이 생기면 대기열로
    roles = [...OFFICE, role('security', { permissions: { write: false, git: 'read', paths: [] } })];
    await rt.tick();
    expect(get(rt, 'due-review-api').status).not.toBe('pending');
    await rt.stop();
  });

  it('XS goal → exactly one task', async () => {
    const h = fakeHerdr(['hdemo-master', 'hdemo-dev']);
    const rt = make(h);
    await rt.start();
    const [p] = await rt.plan('Fix the README typo');
    await rt.tick();
    const goalId = p!.planGoalId!;
    const acc: AcceptanceList = { goalId, goal: 'Fix the README typo', tier: 'XS', criteria: [{ id: 'c1', text: 'README spells SaturnLoft correctly', verify: 'review', passes: false }] };
    const plan: TaskGraph = { goalId, tier: 'XS', tasks: [{ id: 'fix-typo', title: 'Fix typo', role: 'dev', covers: ['c1'], owns: ['README.md'], size: 'S', deps: [], objective: 'Fix the typo.', boundaries: 'Only README.md.', doneCriteria: 'Spelled right.' }] };
    await answer(rt, h, p!.id, acc, plan);
    expect(rt.tasks().filter((t) => !t.kind)).toMatchObject([{ id: 'fix-typo', role: 'dev', status: 'running', owns: ['README.md'] }]);
    expect(rt.goals()[0]).toMatchObject({ tier: 'XS', state: 'running' });
    await rt.stop();
  });

  it('no live lead pane or splitting off → one task that says it was not split; other planners unchanged', async () => {
    let h = fakeHerdr(['hdemo-dev']);
    let rt = make(h);
    await rt.start();
    let tasks = await rt.plan('Do a thing');
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ status: 'queued', role: 'dev', goal: 'Do a thing' });
    expect(tasks[0]!.kind).toBeUndefined();
    expect(tasks[0]!.reason).toContain('나누지 않고');
    expect(tasks[0]!.reasonMsg?.code).toBe('task.notSplit');
    expect(rt.goals()).toEqual([]);
    await rt.stop();

    h = fakeHerdr(['hdemo-master', 'hdemo-dev']);
    config.orchestration = { acceptanceList: false };
    rt = make(h);
    await rt.start();
    tasks = await rt.plan('Do a thing');
    expect(tasks[0]!.reasonMsg?.code).toBe('task.notSplitOff');
    await rt.stop();

    // OMA_HARNESS·noop 오피스(예전): 사유 없이 그대로
    rt = make(h, { planner: noopHarness });
    await rt.start();
    tasks = await rt.plan('Do a thing');
    expect(tasks[0]!.reason).toBeUndefined();
    expect(rt.runtimeState().planner).toBe('noop');
    await rt.stop();
  });

  it('a read-only planner role is used when the lead pane is not running', async () => {
    const h = fakeHerdr(['hdemo-planner', 'hdemo-dev']);
    const rt = make(h, { roles: async () => [...OFFICE, role('planner', { permissions: { write: false, git: 'none', paths: [] } })] });
    await rt.start();
    const [p] = await rt.plan('g');
    expect(p).toMatchObject({ kind: 'plan', role: 'planner' });
    await rt.tick();
    expect(get(rt, p!.id).assigneeName).toBe('hdemo-planner');
    await rt.stop();
  });

  it('D105: a live Codex lead pane does not plan; planning falls back to the Claude planner role (or no split)', async () => {
    const codexLead = OFFICE.map((r) => (r.orchestrator ? { ...r, kind: 'codex' as const } : r));
    const h = fakeHerdr(['hdemo-master', 'hdemo-planner', 'hdemo-dev']);
    const rt = make(h, { roles: async () => [...codexLead, role('planner', { permissions: { write: false, git: 'none', paths: [] } })] });
    await rt.start();
    const [p] = await rt.plan('g');
    expect(p).toMatchObject({ kind: 'plan', role: 'planner' });
    await rt.stop();
    const rt2 = make(fakeHerdr(['hdemo-master', 'hdemo-dev']), { roles: async () => codexLead });
    await rt2.start();
    const tasks = await rt2.plan('g');
    expect(tasks).toHaveLength(1);
    expect(tasks[0]!.kind).toBeUndefined();
    await rt2.stop();
  });

  it('repo map lists names only and skips noise', async () => {
    await mkdir(join(root, 'node_modules', 'x'), { recursive: true });
    const map = await repoMap(root, '');
    expect(map).toContain('Top level: package.json, packages/');
    expect(map).not.toContain('node_modules');
    expect(map).toContain('Manifests: package.json, packages/api/package.json');
    expect(map).toContain('Test command: (none configured)');
  });
});
