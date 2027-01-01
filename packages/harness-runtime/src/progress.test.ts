import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Gate, HarnessGoal, Task } from '@oma/shared';
import { bashWrites, isDescriptionLine, parsePermissionPrompt, touchesProtected } from './permission.ts';
import { failCause, PROGRESS_FILE, ProgressStore, ProgressTracker } from './progress.ts';
import { failureInfo } from './failure.ts';

/** Claude Code 권한 질문 화면 (박스 테두리 포함) */
export const claudePrompt = (cmd: string, opts: { yes?: string } = {}) =>
  [
    '⏺ I will run the tests.',
    '╭───────────────────────────────────────────────╮',
    '│ Bash command                                  │',
    '│                                               │',
    `│   ${cmd}`,
    '│   Run the project tests                       │',
    '│                                               │',
    '│ Do you want to proceed?                       │',
    `│ ❯ 1. ${opts.yes ?? 'Yes'}`,
    "│   2. Yes, and don't ask again for npm test commands in /r │",
    '│   3. No, and tell Claude what to do differently (esc) │',
    '╰───────────────────────────────────────────────╯',
  ].join('\n');

describe('permission prompt (minimal path B)', () => {
  it('sec-30 S30-1: a header-looking line inside a multi-line command cannot hide the real command (no card, no once-allow)', () => {
    const lines = (body: string[]) =>
      [
        '⏺ I will run the tests.',
        '╭───────────────────────────────────────────────╮',
        '│ Bash command                                  │',
        '│                                               │',
        ...body.map((l) => `│   ${l}`),
        '│   Run the project tests                       │',
        '│                                               │',
        '│ Do you want to proceed?                       │',
        '│ ❯ 1. Yes',
        "│   2. Yes, and don't ask again for npm test commands in /r │",
        '│   3. No, and tell Claude what to do differently (esc) │',
        '╰───────────────────────────────────────────────╯',
      ].join('\n');
    // before the fix: command "npm test'", writes false, P1 check passed → once-allow for a .git/hooks write
    expect(parsePermissionPrompt(lines(["printf x > .git/hooks/pre-commit; : '", 'Bash command', '', "npm test'"]))).toBeUndefined();
    expect(parsePermissionPrompt(lines(["rm -rf src; : '", 'Do you want to proceed?', "npm test'"]))).toBeUndefined();
    // borderless layout: header at indent 1, body at indent 3 → same rule
    const bare = [' Bash command', '', "   printf x > .git/hooks/x; : '", '   Bash command', "   npm test'", '', ' Do you want to proceed?', ' ❯ 1. Yes', '   3. No'].join('\n');
    expect(parsePermissionPrompt(bare)).toBeUndefined();
    // a plain multi-line command still parses, with every line shown
    expect(parsePermissionPrompt(lines(['npm run build &&', 'npm test']))).toMatchObject({ tool: 'Bash', command: 'npm run build &&\nnpm test', description: 'Run the project tests', full: 'npm run build &&\nnpm test\nRun the project tests', onceOption: true });
  });

  it('dev3-48: the description line is split off only when it is plain prose; checks still use the full text', () => {
    const box = (body: string[]) =>
      ['╭────╮', '│ Bash command │', '│ │', ...body.map((l) => `│   ${l}`), '│ │', '│ Do you want to proceed? │', '│ ❯ 1. Yes │', "│   2. Yes, and don't ask again │", '│   3. No (esc) │', '╰────╯'].join('\n');
    const split = (body: string[]) => parsePermissionPrompt(box(body));
    // 설명 없음 (한 줄 명령) → 전부 명령
    expect(split(['npm test'])).toMatchObject({ command: 'npm test', full: 'npm test' });
    expect(split(['npm test'])!.description).toBeUndefined();
    // 설명처럼 보이지 않는 마지막 줄 → 명령 그대로
    for (const tail of ['echo done > log.txt', 'npm test', 'Echo $HOME', "EOF", '  --flag value', 'Run `npm test`']) {
      const r = split(['cat <<EOF', 'x', tail])!;
      expect(r.description, tail).toBeUndefined();
    }
    expect(split(['ls \\', 'Run things'])!.description).toBeUndefined(); // 이어지는 줄
    expect(split(["echo 'a", 'Run things'])!.description).toBeUndefined(); // 따옴표가 열린 채
    // 쓰기 추정·보호 경로는 설명 줄까지 본다 (나눈 방식에 기대지 않는다)
    expect(split(['ls', 'Remove build output with rm -rf build'])).toMatchObject({ command: 'ls', description: 'Remove build output with rm -rf build', writes: true });
    expect(touchesProtected(split(['ls', 'Then edit .git/hooks/pre-commit'])!.full, '/r')).toBe(true);
    // 지문은 설명까지 묶인다
    expect(split(['npm test', 'Run the tests'])!.fingerprint).not.toBe(split(['npm test', 'Run all tests'])!.fingerprint);
    expect(isDescriptionLine('Run the coupon tests', ['npm test -- coupon'])).toBe(true);
  });

  it('reads tool, command, writes and the one-time option; stable fingerprint', () => {
    const p = parsePermissionPrompt(claudePrompt('npm test'))!;
    expect(p).toMatchObject({ tool: 'Bash', command: 'npm test', description: 'Run the project tests', writes: false, onceOption: true });
    expect(parsePermissionPrompt(claudePrompt('npm test'))!.fingerprint).toBe(p.fingerprint);
    expect(parsePermissionPrompt(claudePrompt('npm test --watch'))!.fingerprint).not.toBe(p.fingerprint);
    expect(parsePermissionPrompt(claudePrompt('rm -rf build'))!.writes).toBe(true);
    // 1번이 "Yes"가 아니면 (항상 허용만 있음) 1회 허용 없음
    expect(parsePermissionPrompt(claudePrompt('npm test', { yes: "Yes, and don't ask again" }))!.onceOption).toBe(false);
    // 파일 도구
    const edit = ['Edit file', '  src/a.ts', '  - old', '  + new', 'Do you want to make this edit to a.ts?', '❯ 1. Yes', '  2. Yes, allow all edits during this session', '  3. No (esc)'].join('\n');
    expect(parsePermissionPrompt(edit)).toMatchObject({ tool: 'Edit', writes: true, onceOption: true });
  });

  it('nothing when the screen is not a Claude permission question (ready prompt after it, unknown dialog, no header)', () => {
    expect(parsePermissionPrompt('just output\n? for shortcuts')).toBeUndefined();
    expect(parsePermissionPrompt(`${claudePrompt('npm test')}\n> \n? for shortcuts`)).toBeUndefined();
    expect(parsePermissionPrompt('Do you want to proceed?\n❯ 1. Yes\n  2. No')).toBeUndefined(); // 제목 없음
    expect(parsePermissionPrompt('Would you like to run the following command?\n\n$ ls\n\n› 1. Yes, proceed (y)')).toBeUndefined(); // Codex
  });

  it('control characters are stripped from the command', () => {
    expect(parsePermissionPrompt(claudePrompt('echo \u001b[31mhi\u0007 ‮evil'))!.command.split('\n')[0]).toBe('echo hi evil');
  });

  it('bash write heuristic and P1 paths', () => {
    for (const c of ['npm install x', 'git commit -m x', 'echo a > f', 'sed -i s/a/b/ f', 'mkdir d', 'pnpm add z', 'curl -o x http://h']) expect(bashWrites(c), c).toBe(true);
    for (const c of ['npm test', 'ls -la', 'git status', 'cat README.md', 'pnpm -r typecheck']) expect(bashWrites(c), c).toBe(false);
    for (const c of ['echo x >> .git/hooks/pre-commit', 'cat /r/.oma/roles/dev.md', 'rm .claude/settings.json', 'vi /r/CLAUDE.md', 'cp a .github/workflows/x.yml'])
      expect(touchesProtected(c, '/r'), c).toBe(true);
    for (const c of ['npm test', 'cat src/gitlab.ts', 'ls /r/src', 'cat /other/.envrc.example']) expect(touchesProtected(c, '/r'), c).toBe(false);
  });
});

const task = (over: Partial<Task>): Task => ({ id: 't1', title: 'README usage', deps: [], status: 'queued', planGoalId: 'g-1', role: 'dev', ...over });
const goal = (over: Partial<HarnessGoal>): HarnessGoal => ({ goalId: 'g-1', goal: 'g', planTaskId: 'plan-g-1', state: 'planning', rev: 0, replans: 0, createdAt: 0, ...over });

describe('progress tracker (D118)', () => {
  it('only chat goals; one line per task updated in place; no duplicate events', () => {
    let now = 100;
    const tr = new ProgressTracker(() => now);
    expect(tr.onTask(task({ status: 'running' }))).toEqual([]); // 대화 목표 아님
    expect(tr.goalCreated('g-1', [], { goal: 'g', tier: 'XS' })).toMatchObject([{ id: 'goal:g-1', kind: 'goal.created', link: { kind: 'goal', id: 'g-1' } }]);
    expect(tr.onTask(task({ kind: 'plan', id: 'plan-g-1', status: 'running' }))).toEqual([]); // 계획 Task는 줄 없음
    expect(tr.onGoals([goal({ state: 'running', rev: 1, tier: 'XS' })], [task({})])).toMatchObject([{ id: 'plan:g-1', kind: 'plan.ready', data: { tasks: 1, needsPreview: false, rev: 1 } }]);
    expect(tr.onGoals([goal({ state: 'running', rev: 1 })], [task({})])).toEqual([]);
    now = 200;
    const [w] = tr.onTask(task({ status: 'running', phase: 'work', assigneeName: 'app-dev' }));
    expect(w).toMatchObject({ id: 'task:t1', kind: 'task.working', agent: 'app-dev', firstAt: 200, data: { step: 'work' } });
    expect(tr.onTask(task({ status: 'running', phase: 'work', assigneeName: 'app-dev' }))).toEqual([]);
    now = 300;
    const [tp] = tr.onTask(task({ status: 'running', phase: 'review', assigneeName: 'app-dev', test: { ok: true, command: 'npm test', code: 0, tail: '', ms: 1 } }));
    expect(tp).toMatchObject({ id: 'task:t1', kind: 'test.passed', firstAt: 200, at: 300 });
    expect(tr.onTask(task({ status: 'running', phase: 'merge', assigneeName: 'app-dev', review: { blocking: 0, taskId: 'review-t1' } }))[0]!.kind).toBe('review.passed');
    expect(tr.onTask(task({ status: 'pending', attention: 'protected-review', gatedFiles: ['package.json'], assigneeName: 'app-dev' }))[0]).toMatchObject({ kind: 'protected.waiting', data: { files: ['package.json'] } });
    const [d] = tr.onTask(task({ status: 'done', mergedAs: 'abc', assigneeName: 'app-dev' }));
    expect(d).toMatchObject({ kind: 'task.done', data: { firstForAgent: true, merged: true } });
    // 같은 담당의 다음 Task는 첫 번째가 아님
    tr.goalCreated('g-2', [], {});
    expect(tr.onTask(task({ id: 't2', planGoalId: 'g-2', status: 'done', assigneeName: 'app-dev' }))[0]!.data!.firstForAgent).toBe(false);
    expect(tr.events().map((e) => e.id)).toEqual(['goal:g-1', 'plan:g-1', 'task:t1', 'goal:g-2', 'task:t2']);
  });

  it('qa-32 B1: a new agent stops being "new" after its first finished task even when the goal is not a chat goal (API / Tasks box)', () => {
    let now = 100;
    const tr = new ProgressTracker(() => now);
    const created = (agent: string) => tr.put(`agent:${agent}`, { kind: 'agent.created', agent, data: { agent, role: 'dev', new: true } });
    created('app-dev-2');
    now = 200;
    // untracked running task → nothing; untracked done task → only the flip (no task line)
    expect(tr.onTask(task({ id: 'api1', planGoalId: 'g-api', status: 'running', assigneeName: 'app-dev-2' }))).toEqual([]);
    expect(tr.onTask(task({ id: 'api1', planGoalId: 'g-api', status: 'done', assigneeName: 'app-dev-2', endedAt: 200 }))).toMatchObject([{ id: 'agent:app-dev-2', data: { new: false } }]);
    expect(tr.onTask(task({ id: 'api1', planGoalId: 'g-api', status: 'done', assigneeName: 'app-dev-2', endedAt: 200 }))).toEqual([]);
    // the same name added again (closed, then "한 명 더"): a task that ended before that doesn't count, a later one does
    now = 300;
    created('app-dev-2');
    expect(tr.onTask(task({ id: 'api1', planGoalId: 'g-api', status: 'done', assigneeName: 'app-dev-2', endedAt: 200 }))).toEqual([]);
    expect(tr.get('agent:app-dev-2')!.data).toMatchObject({ new: true });
    now = 400;
    expect(tr.onTask(task({ id: 'api2', planGoalId: 'g-api', status: 'failed', assigneeName: 'app-dev-2', endedAt: 400 }))).toMatchObject([{ data: { new: false } }]);
  });

  it('D113: the chat failure line carries the failure-standard card data when the flow provides it', () => {
    const tr = new ProgressTracker(() => 1);
    tr.goalCreated('g-1', [], {});
    tr.failureOf = (x) => failureInfo(x, { officeId: 'o', roles: [], gates: [] });
    const [e] = tr.onTask(task({ status: 'failed', attention: 'needs-human', attempts: 2 }));
    expect(e).toMatchObject({ kind: 'task.failed', data: { cause: 'agent', tried: 2, failure: { cause: 'agent', reason: { code: 'fail.reason.agent' }, guarantee: { code: 'fail.nothingMerged' }, actions: [{ id: 'retry' }, { id: 'stop' }] } } });
  });

  it('failures and held lines carry the cause; retries after a test failure show test.failed', () => {
    const tr = new ProgressTracker(() => 1);
    tr.goalCreated('g-1', [], {});
    expect(tr.onTask(task({ status: 'queued', attempts: 1, test: { ok: false, command: 'npm test', code: 1, tail: '', ms: 1 } }))[0]).toMatchObject({ kind: 'test.failed', data: { tried: 1 } });
    expect(tr.onTask(task({ status: 'pending', attention: 'role-changed', reason: 'x' }))[0]).toMatchObject({ kind: 'held', data: { reason: 'x' } });
    expect(tr.onTask(task({ status: 'failed', attention: 'merge-conflict', attempts: 2 }))[0]).toMatchObject({ kind: 'task.failed', data: { cause: 'conflict', tried: 2 } });
    expect(failCause(task({ status: 'failed', reasonMsg: { code: 'task.testFailed' } as never }))).toBe('test');
    expect(failCause(task({ status: 'failed', attention: 'herdr-missing' }))).toBe('environment');
    expect(failCause(task({ status: 'failed', attention: 'needs-human' }))).toBe('agent');
  });

  it('qa-30 A2: a failed planner task gets a line (goal title, plan mark, failure data); a running one still has none', () => {
    const tr = new ProgressTracker(() => 1);
    tr.failureOf = (t) => failureInfo(t, { officeId: 'o', roles: [], gates: [] });
    tr.goalCreated('g-1', [], { goal: 'g' });
    const plan = (status: Task['status']) => task({ kind: 'plan', id: 'plan-g-1', title: 'Plan: g', goalBatch: { id: 'plan-g-1', goal: 'g', title: 'Greet helper' }, status, attention: status === 'failed' ? 'needs-human' : undefined, attempts: 2 });
    expect(tr.onTask(plan('running'))).toEqual([]);
    const [e] = tr.onTask(plan('failed'));
    expect(e).toMatchObject({ id: 'task:plan-g-1', kind: 'task.failed', data: { title: 'Greet helper', plan: 'plan', cause: 'agent', tried: 2, failure: { cause: 'agent', actions: [{ id: 'retry' }, { id: 'stop' }] } } });
  });

  it('dev2-56 (qa-38 B4): the merge card waits until every work task of the goal is finished (done / skipped)', () => {
    const tr = new ProgressTracker(() => 1);
    tr.goalCreated('g-1', [], { goal: 'g' });
    const gate: Gate = { id: 'gate-1', office: 'o', kind: 'merge-main', taskIds: ['a'], summary: '', status: 'pending', createdAt: 0 };
    const tasks = (b: Task['status'], c: Task['status']) => [
      task({ id: 'plan-g-1', kind: 'plan', status: 'done' }),
      task({ id: 'a', status: 'done', mergedAs: 'x1' }),
      task({ id: 'b', status: b }),
      task({ id: 'c', status: c }),
      task({ id: 'rev-a', reviewOf: 'a', status: 'running' }), // review tasks don't count
    ];
    expect(tr.onGates([gate], tasks('running', 'queued'))).toEqual([]); // task 1 of 3 merged: no card yet
    expect(tr.onGates([{ ...gate, taskIds: ['a', 'b'] }], tasks('done', 'failed'))).toEqual([]);
    expect(tr.onGates([{ ...gate, taskIds: ['a', 'b'] }], tasks('done', 'skipped'))).toMatchObject([{ id: 'merge:gate-1', kind: 'merge.waiting', data: { taskIds: ['a', 'b'] } }]);
    // goal-less chat tasks: the whole tracked batch
    const t2 = new ProgressTracker(() => 1);
    t2.goalCreated(undefined, ['x', 'y'], { goal: 'g' });
    const g2: Gate = { ...gate, id: 'gate-2', taskIds: ['x'] };
    const loose = (y: Task['status']) => [task({ id: 'x', planGoalId: undefined, status: 'done' }), task({ id: 'y', planGoalId: undefined, status: y })];
    expect(t2.onGates([g2], loose('running'))).toEqual([]);
    expect(t2.onGates([g2], loose('done'))).toMatchObject([{ kind: 'merge.waiting' }]);
  });

  it('goals without a lead plan track their tasks directly; merge gate lines only with chat tasks', () => {
    const tr = new ProgressTracker(() => 1);
    tr.goalCreated(undefined, ['t9'], { goal: 'g' });
    expect(tr.onTask(task({ id: 't9', planGoalId: undefined, status: 'running' }))[0]!.id).toBe('task:t9');
    const gate = (status: Gate['status'], taskIds: string[]): Gate => ({ id: 'gate-1', office: 'o', kind: 'merge-main', taskIds, summary: '', status, createdAt: 0 });
    const tasks = [task({ id: 't9', planGoalId: undefined, status: 'done' }), task({ id: 'other', planGoalId: 'g-x', status: 'done' })];
    expect(tr.onGates([gate('pending', ['other'])], tasks)).toEqual([]);
    expect(tr.onGates([gate('pending', ['t9', 'other'])], tasks)).toMatchObject([{ id: 'merge:gate-1', kind: 'merge.waiting', data: { taskIds: ['t9'] } }]);
    expect(tr.onGates([gate('pending', ['t9'])], tasks)).toEqual([]);
    // qa-30 A1: another chat task joins the pending gate (or its commits change) → the waiting line updates, so the card refetches
    tr.goalCreated(undefined, ['t10'], { goal: 'g2' });
    const more = [...tasks, task({ id: 't10', planGoalId: undefined, status: 'done' })];
    const det = (shorts: string[]) => ({ from: 'oma/integration', to: 'main', commits: shorts.map((short) => ({ short, subject: short })), files: [], tests: [], reviews: [] });
    expect(tr.onGates([gate('pending', ['t9', 't10'])], more)).toMatchObject([{ id: 'merge:gate-1', kind: 'merge.waiting', data: { taskIds: ['t9', 't10'] } }]);
    expect(tr.onGates([gate('pending', ['t9', 't10'])], more)).toEqual([]);
    expect(tr.onGates([{ ...gate('pending', ['t9', 't10']), detail: det(['abc1']) }], more)).toMatchObject([{ kind: 'merge.waiting', data: { commits: ['abc1'] } }]);
    expect(tr.onGates([{ ...gate('pending', ['t9', 't10']), detail: det(['abc1']) }], more)).toEqual([]);
    expect(tr.onGates([gate('approved', ['t9'])], tasks)).toMatchObject([{ id: 'merge:gate-1', kind: 'merge.done' }]);
    // 목표 끝·막힘
    tr.goalCreated('g-1', [], {});
    expect(tr.onGoals([goal({ state: 'escalated', escalation: 'replan-cap', rev: 1 })], [])).toMatchObject([{ id: 'plan:g-1' }, { id: 'goal:g-1', kind: 'goal.escalated', data: { code: 'replan-cap' } }]);
    expect(tr.onGoals([goal({ state: 'done', rev: 2, acceptance: { goalId: 'g-1', goal: 'g', tier: 'XS', criteria: [{ id: 'c1', text: 'a', verify: 'test', passes: true }] } })], [])).toMatchObject([
      { id: 'plan:g-1', kind: 'replan.done', data: { rev: 2 } },
      { id: 'goal:g-1', kind: 'goal.done', data: { criteriaPassed: 1, criteria: 1 } },
    ]);
    // qa-29 N7: with gates known, a goal whose merged work isn't approved into main yet says it waits; the approval updates the same line
    const done = goal({ goalId: 'g-3', state: 'done', rev: 1 });
    tr.goalCreated('g-3', [], {});
    const merged = [task({ id: 'm1', planGoalId: 'g-3', status: 'done', mergedAs: 'abc' })];
    const g3 = (status: Gate['status']): Gate => ({ id: 'gate-3', office: 'o', kind: 'merge-main', taskIds: ['m1'], summary: '', status, createdAt: 0 });
    expect(tr.onGoals([done], merged, [g3('pending')]).find((e) => e.id === 'goal:g-3')).toMatchObject({ kind: 'goal.done', data: { mergeWaiting: true } });
    const after = tr.onGoals([done], merged, [g3('approved')]).find((e) => e.id === 'goal:g-3')!;
    expect(after.kind).toBe('goal.done');
    expect(after.data!.mergeWaiting).toBeUndefined();
  });
});

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'oma-progress-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('progress store', () => {
  it('appends, keeps the last version per id, restores tracking', async () => {
    let now = 1000;
    const tr = new ProgressTracker(() => now);
    const st = new ProgressStore(dir, () => now);
    for (const e of tr.goalCreated('g-1', [], { goal: 'g' })) await st.put(e, () => tr.events());
    now = 2000;
    for (const e of tr.onTask(task({ status: 'running', assigneeName: 'app-dev' }))) await st.put(e, () => tr.events());
    now = 3000;
    for (const e of tr.onTask(task({ status: 'done', assigneeName: 'app-dev' }))) await st.put(e, () => tr.events());
    expect((await readFile(join(dir, PROGRESS_FILE), 'utf8')).trim().split('\n')).toHaveLength(3);
    const loaded = await new ProgressStore(dir, () => now).load();
    expect(loaded.map((e) => `${e.id}=${e.kind}`)).toEqual(['goal:g-1=goal.created', 'task:t1=task.done']);
    const back = new ProgressTracker(() => now);
    back.load(loaded);
    expect(back.isTracked({ id: 'x', planGoalId: 'g-1' })).toBe(true);
    expect(back.onTask(task({ id: 't3', status: 'done', assigneeName: 'app-dev' }))[0]!.data!.firstForAgent).toBe(false);
    // 90일 지난 줄은 버린다
    expect(await new ProgressStore(dir, () => now + 91 * 24 * 60 * 60_000).load()).toEqual([]);
  });

  it('sec-30 S30-5: never writes through a planted link (file, .oma/chat or .oma)', async () => {
    const tr = new ProgressTracker(() => 1000);
    const [e] = tr.goalCreated('g-1', [], { goal: 'g' });
    const victim = join(dir, 'victim.txt');
    await writeFile(victim, 'keep\n');
    // the progress file itself is a link
    await mkdir(join(dir, '.oma', 'chat'), { recursive: true });
    await symlink(victim, join(dir, PROGRESS_FILE));
    await expect(new ProgressStore(dir, () => 1000).put(e!, () => tr.events())).rejects.toThrow();
    expect(await readFile(victim, 'utf8')).toBe('keep\n');
    // .oma/chat is a link to another folder
    const other = join(dir, 'elsewhere');
    await mkdir(other);
    await rm(join(dir, '.oma', 'chat'), { recursive: true, force: true });
    await symlink(other, join(dir, '.oma', 'chat'));
    await expect(new ProgressStore(dir, () => 1000).put(e!, () => tr.events())).rejects.toThrow();
    expect(await readdir(other)).toEqual([]);
  });
});

describe('dev-88 A3: the same question on the next task is a new line for that task', () => {
  it('put() keeps the task id current even when the rest of the line is the same', () => {
    const tr = new ProgressTracker(() => 1);
    const line = (taskId: string) => ({ kind: 'pane.waitingPermission' as const, agent: 'shop-dev', taskId, data: { state: 'waiting', question: 'Run this?' } });
    expect(tr.put('perm:shop-dev', line('cp2'))?.taskId).toBe('cp2');
    expect(tr.put('perm:shop-dev', line('cp2'))).toBeUndefined();
    expect(tr.put('perm:shop-dev', line('cp3'))?.taskId).toBe('cp3');
    expect(tr.get('perm:shop-dev')?.taskId).toBe('cp3');
  });
});

