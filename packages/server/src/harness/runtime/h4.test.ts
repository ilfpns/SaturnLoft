import { execFile } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HarnessConfig, RoleDef, Task, TaskTestResult } from '@oma/shared';
import { Bus } from '../../bus.ts';
import type { LlmClient } from '../../adapters/apiKey.ts';
import { checkGitWriteArgs, GitRunner, isOmaBranch, isOmaWorktreePath } from '../../git/exec.ts';
import type { Harness, HarnessContext } from '../index.ts';
import { validateConfig } from '../oma/config.ts';
import { HerdrCallError, HerdrDispatcher, type HerdrExec } from './dispatcher.ts';
import { loadGates, parseBlocking, runTestCommand } from './gates.ts';
import { renderInstruction } from './instruction.ts';
import { detectClaudeLimit, detectLimitText, LIMIT_COOLDOWN_MS, OVERLOADED_COOLDOWN_MS } from './rateLimit.ts';
import { depsSatisfied, HarnessRuntime, type HarnessRuntimeOptions } from './runtime.ts';
import { agentWorktree, integrationWorktree, parseWorktreeList, taskBranch, Worktrees } from './worktree.ts';

const sh = promisify(execFile);
const git = async (cwd: string, ...args: string[]) => (await sh('git', args, { cwd })).stdout;
const exists = (p: string) =>
  access(p).then(
    () => true,
    () => false,
  );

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
const readOnly = (name: string) => role(name, { permissions: { write: false, git: 'none', paths: [] } });

let base: string;
let root: string;

/** 임시 저장소: <base>/repo (main, 커밋 1개, .oma/는 info/exclude) */
async function makeRepo(): Promise<void> {
  base = await realpath(await mkdtemp(join(tmpdir(), 'oma-h4-')));
  root = join(base, 'repo');
  await mkdir(root);
  await git(root, 'init', '-q', '-b', 'main');
  await git(root, 'config', 'user.email', 'h4@example.com');
  await git(root, 'config', 'user.name', 'H4 Test');
  await git(root, 'config', 'commit.gpgsign', 'false');
  await writeFile(join(root, 'shared.txt'), 'line one\n');
  await git(root, 'add', '.');
  await git(root, 'commit', '-q', '-m', 'init');
  await writeFile(join(root, '.git', 'info', 'exclude'), '.oma/\n');
  await mkdir(join(root, '.oma', 'tasks'), { recursive: true });
}

beforeEach(makeRepo);
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

describe('git write whitelist (H4 additions)', () => {
  it('allows only oma/* branches and .oma-wt worktree paths', () => {
    expect(isOmaBranch('oma/integration')).toBe(true);
    expect(isOmaBranch('oma/a-1')).toBe(true);
    expect(isOmaBranch('main')).toBe(false);
    expect(isOmaBranch('oma/../main')).toBe(false);
    expect(isOmaBranch('oma/x.lock')).toBe(false);
    expect(isOmaWorktreePath('/r/repo.oma-wt/h-worker')).toBe(true);
    expect(isOmaWorktreePath('/r/repo.oma-wt/../evil')).toBe(false);
    expect(isOmaWorktreePath('/r/elsewhere/h-worker')).toBe(false);
    expect(isOmaWorktreePath('repo.oma-wt/h-worker')).toBe(false);
    expect(isOmaWorktreePath('/r/repo.oma-wt/a/b')).toBe(false);

    const ok = [
      ['branch', 'oma/a', 'oma/integration'],
      ['branch', 'oma/integration', 'main'],
      ['worktree', 'add', '/r/repo.oma-wt/h-worker', 'oma/a'],
      ['worktree', 'remove', '/r/repo.oma-wt/h-worker'],
      ['worktree', 'prune'],
      ['worktree', 'list', '--porcelain'],
      ['merge', '--no-ff', '-m', 'oma: merge --force looking message', 'oma/a'],
      ['merge', '--abort'],
      ['switch', 'oma/a'],
      ['switch', '--detach'],
      ['add', '--', '.'],
      ['merge-tree', '--write-tree', '--name-only', '--no-messages', 'oma/integration', 'oma/a'],
    ];
    for (const a of ok) expect(checkGitWriteArgs(a), a.join(' ')).toBeUndefined();
    const bad = [
      ['branch', 'main', 'oma/a'],
      ['branch', 'feature/x', 'main'],
      ['branch', '-D', 'oma/a'],
      ['branch', '-f', 'oma/a', 'main'],
      ['branch', '-m', 'oma/a', 'oma/b'],
      ['branch', 'oma/a'],
      ['worktree', 'add', '/tmp/x', 'oma/a'],
      ['worktree', 'add', '/r/repo.oma-wt/h', 'main'],
      ['worktree', 'add', '-b', 'oma/a', '/r/repo.oma-wt/h'],
      ['worktree', 'remove', '--force', '/r/repo.oma-wt/h'],
      ['worktree', 'remove', '/r/repo'],
      ['merge', '--no-ff', '-m', 'x', 'main'],
      ['merge', 'oma/a'],
      ['merge', '--no-ff', '-m', 'x', 'oma/a', '--no-verify'],
      ['add', '-A'],
      ['merge-tree', '--write-tree', '--name-only', '--no-messages', 'main', 'oma/a'],
      ['merge-tree', 'oma/integration', 'oma/a'],
    ];
    for (const a of bad) expect(checkGitWriteArgs(a), a.join(' ')).toBeTypeOf('string');
  });
});

describe('worktree helpers', () => {
  it('branch naming and porcelain parsing', () => {
    expect(taskBranch('a')).toBe('oma/a');
    expect(taskBranch('add login/form')).toBe('oma/add-login-form');
    expect(taskBranch('..x..')).toBe('oma/x');
    expect(taskBranch('t.lock')).toBe('oma/t-lock');
    expect(parseWorktreeList('worktree /r\nHEAD 1\nbranch refs/heads/main\n\nworktree /r.oma-wt/a\nHEAD 2\ndetached\n')).toEqual([
      { path: '/r', branch: 'main', detached: false },
      { path: '/r.oma-wt/a', detached: true },
    ]);
  });

  it('create → reuse on a new task branch → dirty refuses (needs-human)', async () => {
    const wt = new Worktrees(root, new GitRunner());
    expect(await wt.usable()).toBe(true);
    const p1 = await wt.prepare('h-worker', 'a');
    expect(p1).toEqual({ ok: true, path: join(base, 'repo.oma-wt', 'h-worker'), branch: 'oma/a', created: true });
    expect(await git(root, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main\n'); // main worktree 그대로
    expect((await git(integrationWorktree(root), 'rev-parse', '--abbrev-ref', 'HEAD')).trim()).toBe('oma/integration');
    // 같은 Task 다시 = 그대로
    expect(await wt.prepare('h-worker', 'a')).toMatchObject({ ok: true, created: false, branch: 'oma/a' });
    // 깨끗하면 다음 Task 브랜치로
    const p2 = await wt.prepare('h-worker', 'b');
    expect(p2).toMatchObject({ ok: true, created: false, branch: 'oma/b', path: agentWorktree(root, 'h-worker') });
    expect((await git(agentWorktree(root, 'h-worker'), 'rev-parse', '--abbrev-ref', 'HEAD')).trim()).toBe('oma/b');
    // 커밋 안 된 변경이 있으면 버리지 않고 멈춘다
    await writeFile(join(agentWorktree(root, 'h-worker'), 'wip.txt'), 'wip\n');
    const p3 = await wt.prepare('h-worker', 'c');
    expect(p3).toMatchObject({ ok: false, dirty: true });
    expect(await exists(join(agentWorktree(root, 'h-worker'), 'wip.txt'))).toBe(true);
    expect(await wt.branchExists('oma/c')).toBe(false);
    // 다른 담당에게 재시도: 브랜치를 쥔 worktree가 깨끗하면 떼어 낸다
    await rm(join(agentWorktree(root, 'h-worker'), 'wip.txt'));
    const p4 = await wt.prepare('h-worker-2', 'b');
    expect(p4).toMatchObject({ ok: true, branch: 'oma/b', created: true });
    expect((await git(agentWorktree(root, 'h-worker'), 'rev-parse', '--abbrev-ref', 'HEAD')).trim()).toBe('HEAD');
  });
});

describe('gate helpers', () => {
  it('review verdict parsing (D31)', () => {
    expect(parseBlocking('# Review\nLooks fine.\nBlocking: none\nreviewer done')).toBe(0);
    expect(parseBlocking('- **Blocking:** none')).toBe(0);
    expect(parseBlocking('Blocking: 2\n1. x\n2. y')).toBe(2);
    expect(parseBlocking('**Blocking**: 0')).toBe(0);
    expect(parseBlocking('No blocking issues found.')).toBeNull();
    expect(parseBlocking('')).toBeNull();
    expect(parseBlocking('Blocking: 1\n…\nBlocking: none')).toBe(0); // 마지막 판정
  });

  it('test command: pass, fail with tail, timeout, empty', async () => {
    const pass = await runTestCommand('echo ok-out', root, 10_000);
    expect(pass).toMatchObject({ ok: true, code: 0 });
    expect(pass.tail).toContain('ok-out');
    const fail = await runTestCommand('echo boom >&2; exit 3', root, 10_000);
    expect(fail).toMatchObject({ ok: false, code: 3 });
    expect(fail.tail).toContain('boom');
    const slow = await runTestCommand('sleep 5', root, 200);
    expect(slow).toMatchObject({ ok: false, code: null, timedOut: true });
    expect(await runTestCommand('  ', root, 1000)).toMatchObject({ ok: true, command: '' });
  });

  it('config testTimeoutMin and overloaded cooldown (2 min)', () => {
    const c = { prefix: 'h', testCommand: 'x', dailyBudgetUsd: null, lang: { user: 'ko', worker: 'en' }, version: 1 };
    expect(validateConfig({ ...c, testTimeoutMin: 3 })).toMatchObject({ testTimeoutMin: 3 });
    expect(validateConfig({ ...c, testTimeoutMin: 0 })).toEqual({ code: 'cfg.testTimeout' });
    const now = 1_000_000;
    expect(detectLimitText('API Error: 529 overloaded_error', now)?.until).toBe(now + OVERLOADED_COOLDOWN_MS);
    expect(detectLimitText('429 Too Many Requests', now)?.until).toBe(now + LIMIT_COOLDOWN_MS);
    const line = { isApiErrorMessage: true, error: 'overloaded', message: { content: [{ type: 'text', text: 'API Error: 529 overloaded' }] } };
    expect(detectClaudeLimit(line, now)?.until).toBe(now + OVERLOADED_COOLDOWN_MS);
  });

  it('worktree instruction: absolute role/result paths, branch and git rules; review range', () => {
    const t: Task = { id: 'a', title: 'A', deps: [], status: 'queued', branch: 'oma/a' };
    const text = renderInstruction({ task: t, role: role('worker'), agentName: 'h-worker', workdir: '/r.oma-wt/h-worker', resultPath: '.oma/tasks/h-worker--1-result.md', root: '/r' });
    expect(text).toContain('`/r/.oma/roles/worker.md`');
    expect(text).toContain('`/r.oma-wt/h-worker`');
    expect(text).toContain('Write the result to `/r/.oma/tasks/h-worker--1-result.md`');
    expect(text).toContain('Do not switch branches, merge, rebase, or push');
    const r = renderInstruction({ task: { ...t, id: 'review-a' }, role: readOnly('reviewer'), agentName: 'h-reviewer', workdir: '/r', resultPath: '.oma/tasks/x-result.md', root: '/r', reviewRange: 'oma/integration...oma/a' });
    expect(r).toContain('git diff oma/integration...oma/a');
    expect(r).toContain('`Blocking: none`');
    expect(depsSatisfied({ id: 'review-a', title: '', deps: ['a'], status: 'queued', reviewOf: 'a' }, new Map([['a', { id: 'a', title: '', deps: [], status: 'running', phase: 'review' } as Task]]))).toBe(true);
    expect(depsSatisfied({ id: 'c', title: '', deps: ['a'], status: 'queued' }, new Map([['a', { id: 'a', title: '', deps: [], status: 'running', phase: 'review' } as Task]]))).toBe(false);
  });
});

// ─── 런타임 시나리오 (가짜 herdr + 진짜 git 임시 저장소) ─────────

function fakeHerdr(names: string[]) {
  const status = new Map<string, 'idle' | 'working'>(names.map((n) => [n, 'idle']));
  const exec: HerdrExec = async (args) => {
    const [, cmd, name] = args;
    const info = (n: string) => ({ name: n, pane_id: `p-${n}`, agent: 'claude', agent_status: status.get(n), agent_session: { value: `s-${n}` } });
    if (cmd === 'list') return JSON.stringify({ result: { agents: [...status.keys()].map(info) } });
    if (!name || !status.has(name)) throw new HerdrCallError('{"error":{"code":"agent_not_found"}}', 'agent_not_found');
    if (cmd === 'prompt') {
      if (args[3] !== '/clear') status.set(name, 'working');
      return '{}';
    }
    if (cmd === 'read') return 'screen';
    if (cmd === 'wait' || cmd === 'get') return '{}';
    throw new Error(`unexpected ${args.join(' ')}`);
  };
  return { exec, status };
}

describe('HarnessRuntime H4 (worktrees, gates)', () => {
  let config: HarnessConfig;
  let roles: RoleDef[];
  const ctx = (): HarnessContext => ({ bus: new Bus(), agents: () => [], llm: {} as LlmClient });
  const planner = (tasks: Task[]): Harness => ({ id: 'fake', plan: async () => tasks });
  /** 테스트 게이트: worktree에 .txt 파일이 있으면 통과 */
  const runTest = async (_cmd: string, cwd: string): Promise<TaskTestResult> => {
    const ok = (await git(cwd, 'ls-files')).split('\n').some((f) => f.endsWith('.txt') && f !== 'shared.txt');
    return { ok, command: 'has-txt', code: ok ? 0 : 1, tail: ok ? 'ok' : 'no txt file', ms: 1 };
  };
  const make = (h: ReturnType<typeof fakeHerdr>, tasks: Task[], over: Partial<HarnessRuntimeOptions> = {}) =>
    new HarnessRuntime({
      officeId: 'o',
      root,
      prefix: 'h4',
      roles: async () => roles,
      config: async () => config,
      dispatcher: new HerdrDispatcher({ prefix: 'h4', exec: h.exec }),
      planner: planner(tasks),
      ctx: ctx(),
      git: new GitRunner(),
      runTest,
      tickMs: 0,
      watch: false,
      ...over,
    });
  const t = (id: string, over: Partial<Task> = {}): Task => ({ id, title: id.toUpperCase(), deps: [], status: 'queued', role: 'worker', ...over });
  const get = (rt: HarnessRuntime, id: string) => rt.tasks().find((x) => x.id === id)!;
  /** 담당이 일을 끝냄: (선택) 파일을 쓰고 결과 파일 */
  const finishWork = async (rt: HarnessRuntime, h: ReturnType<typeof fakeHerdr>, id: string, files: Record<string, string>, outcome: 'done' | 'failed' = 'done', body = '') => {
    const task = get(rt, id);
    for (const [f, text] of Object.entries(files)) await writeFile(join(task.worktree ?? root, f), text);
    h.status.set(task.assigneeName!, 'idle');
    await writeFile(join(root, task.resultPath!), `# Summary\n${body}\n${task.role} ${outcome}\n`);
    await rt.checkResult(task.resultPath!);
    await rt.settle();
    await rt.tick();
    await rt.settle();
  };

  beforeEach(() => {
    config = { prefix: 'h4', testCommand: 'has-txt', dailyBudgetUsd: null, lang: { user: 'ko', worker: 'en' }, hooksConsent: false, createdAt: '', version: 1 };
    roles = [role('worker')];
  });

  it('two write tasks run in parallel in separate worktrees → test → merge → merge-main gate → approve → main has both', async () => {
    const h = fakeHerdr(['h4-worker', 'h4-worker-2']);
    const rt = make(h, [t('a'), t('b')]);
    await rt.start();
    expect(rt.runtimeState()).toMatchObject({ worktrees: true, gatesPending: 0 });
    await rt.plan('two files');
    await rt.tick();
    const a = get(rt, 'a');
    const b = get(rt, 'b');
    expect(a).toMatchObject({ status: 'running', phase: 'work', branch: 'oma/a', worktree: agentWorktree(root, a.assigneeName!) });
    expect(b).toMatchObject({ status: 'running', phase: 'work', branch: 'oma/b', worktree: agentWorktree(root, b.assigneeName!) });
    expect(new Set([a.assigneeName, b.assigneeName])).toEqual(new Set(['h4-worker', 'h4-worker-2']));
    expect(await readFile(join(root, a.instructionPath!), 'utf8')).toContain(`\`${a.worktree}\``);

    await finishWork(rt, h, 'a', { 'a.txt': 'A\n' });
    expect(get(rt, 'a')).toMatchObject({ status: 'done', test: { ok: true } });
    expect(get(rt, 'a').phase).toBeUndefined();
    expect(get(rt, 'a').mergedAs).toMatch(/^[0-9a-f]{40}$/);
    // 서버가 남은 변경을 커밋 (author = 저장소 git 설정)
    expect(await git(root, 'log', '-1', '--format=%s|%an', 'oma/a')).toBe('oma: A|H4 Test\n');
    let gates = rt.gates();
    expect(gates).toHaveLength(1);
    expect(gates[0]).toMatchObject({ kind: 'merge-main', status: 'pending', taskIds: ['a'], detail: { from: 'oma/integration', to: 'main' } });

    await finishWork(rt, h, 'b', { 'b.txt': 'B\n' });
    gates = rt.gates();
    expect(gates).toHaveLength(1); // 대기 중 게이트를 갱신
    expect(gates[0]!.taskIds).toEqual(['a', 'b']);
    expect(gates[0]!.detail!.files.map((f) => f.path).sort()).toEqual(['a.txt', 'b.txt']);
    expect(gates[0]!.detail!.tests).toHaveLength(2);
    expect(rt.runtimeState().gatesPending).toBe(1);
    expect(await git(root, 'ls-tree', '--name-only', 'main')).toBe('shared.txt\n'); // 아직 main은 그대로

    const ok = await rt.approveGate(gates[0]!.id, {});
    expect(ok).toMatchObject({ status: 'approved' });
    expect((await git(root, 'ls-tree', '--name-only', 'main')).split('\n').filter(Boolean).sort()).toEqual(['a.txt', 'b.txt', 'shared.txt']);
    expect(await loadGates(root)).toMatchObject([{ status: 'approved' }]);
    expect(rt.runtimeState().gatesPending).toBe(0);
    await rt.stop();
  });

  it('merge conflict → merge-conflict before review; re-run merges integration first and the worker only fixes markers', async () => {
    roles = [role('worker'), readOnly('reviewer')];
    const h = fakeHerdr(['h4-worker', 'h4-worker-2', 'h4-reviewer']);
    const rt = make(h, [t('a'), t('b')]);
    await rt.start();
    await rt.plan('same line');
    await rt.tick();
    await finishWork(rt, h, 'a', { 'shared.txt': 'line from A\n', 'a.txt': 'A' });
    await finishWork(rt, h, 'review-a', {}, 'done', 'Blocking: none');
    expect(get(rt, 'a')).toMatchObject({ status: 'done' });
    await finishWork(rt, h, 'b', { 'shared.txt': 'line from B\n', 'b.txt': 'B' });
    let b = get(rt, 'b');
    // 리뷰를 부르기 전에 merge-tree로 충돌을 찾는다 (재시도를 쓰지 않음)
    expect(b).toMatchObject({ status: 'failed', attention: 'merge-conflict', conflictFiles: ['shared.txt'], attempts: 1 });
    expect(b.reviewTask).toBeUndefined();
    expect(rt.tasks().some((x) => x.id === 'review-b')).toBe(false);
    expect(await git(integrationWorktree(root), 'status', '--porcelain')).toBe('');
    expect(await readFile(join(integrationWorktree(root), 'shared.txt'), 'utf8')).toBe('line from A\n');

    // 사람이 다시 시도 → 하네스가 worktree에서 oma/integration을 머지해 둠 (충돌 표시)
    await rt.patch('b', { status: 'queued' });
    await rt.tick();
    b = get(rt, 'b');
    expect(b).toMatchObject({ status: 'running', phase: 'work', branch: 'oma/b' });
    expect(b.conflictFiles).toBeUndefined();
    const instr = await readFile(join(root, b.instructionPath!), 'utf8');
    expect(instr).toContain('Resolve the conflict markers in: shared.txt');
    expect(await readFile(join(b.worktree!, 'shared.txt'), 'utf8')).toContain('<<<<<<<');
    // 담당은 내용만 고침 → 하네스가 머지 커밋을 마무리하고 통합
    await finishWork(rt, h, 'b', { 'shared.txt': 'line from A and B\n' });
    await finishWork(rt, h, 'review-b', {}, 'done', 'Blocking: none');
    expect(get(rt, 'b')).toMatchObject({ status: 'done' });
    expect(await readFile(join(integrationWorktree(root), 'shared.txt'), 'utf8')).toBe('line from A and B\n');
    await rt.stop();
  });

  it('conflict that appears while reviewing (other task merged meanwhile) → merge-conflict, not a retry', async () => {
    roles = [role('worker'), readOnly('reviewer')];
    const h = fakeHerdr(['h4-worker', 'h4-worker-2', 'h4-reviewer', 'h4-reviewer-2']);
    const rt = make(h, [t('a'), t('b')]);
    await rt.start();
    await rt.plan('race');
    await rt.tick();
    await finishWork(rt, h, 'a', { 'shared.txt': 'from A\n', 'a.txt': 'A' });
    await finishWork(rt, h, 'b', { 'shared.txt': 'from B\n', 'b.txt': 'B' });
    // 둘 다 테스트 통과 시점엔 충돌 없음 → 둘 다 리뷰 중
    expect(get(rt, 'a')).toMatchObject({ phase: 'review' });
    expect(get(rt, 'b')).toMatchObject({ phase: 'review' });
    await finishWork(rt, h, 'review-a', {}, 'done', 'Blocking: none');
    expect(get(rt, 'a')).toMatchObject({ status: 'done' });
    await finishWork(rt, h, 'review-b', {}, 'done', 'Blocking: 1\n1. conflicts with integration');
    expect(get(rt, 'b')).toMatchObject({ status: 'failed', attention: 'merge-conflict', conflictFiles: ['shared.txt'], attempts: 1 });
    await rt.stop();
  });

  it('review gate: Blocking none → merge; Blocking 2 → back to the worker; missing → gate-failed', async () => {
    roles = [role('worker'), readOnly('reviewer')];
    const h = fakeHerdr(['h4-worker', 'h4-reviewer']);
    const rt = make(h, [t('a')]);
    await rt.start();
    await rt.plan('g');
    await rt.tick();
    await finishWork(rt, h, 'a', { 'a.txt': 'A' });
    expect(get(rt, 'a')).toMatchObject({ status: 'running', phase: 'review', reviewTask: 'review-a' });
    const r1 = get(rt, 'review-a');
    expect(r1).toMatchObject({ status: 'running', role: 'reviewer', reviewOf: 'a', deps: ['a'], assigneeName: 'h4-reviewer' });
    expect(await readFile(join(root, r1.instructionPath!), 'utf8')).toContain('git diff oma/integration...oma/a');
    expect(await readFile(join(root, r1.instructionPath!), 'utf8')).toContain('is not a blocking issue for you');

    // Blocking 2 → 작업자에게 다시 (같은 worktree·브랜치, 리뷰 내용이 지난 실패로)
    await finishWork(rt, h, 'review-a', {}, 'done', 'Blocking: 2\n1. no tests\n2. typo');
    let a = get(rt, 'a');
    expect(a).toMatchObject({ status: 'running', phase: 'work', assigneeName: 'h4-worker', attempts: 2, branch: 'oma/a' });
    expect(await readFile(join(root, a.instructionPath!), 'utf8')).toContain('리뷰 Blocking 2');

    await finishWork(rt, h, 'a', { 'a.txt': 'A fixed' });
    expect(get(rt, 'a')).toMatchObject({ phase: 'review', reviewTask: 'review-a-2' });
    await finishWork(rt, h, 'review-a-2', {}, 'done', '**Blocking:** none');
    a = get(rt, 'a');
    expect(a).toMatchObject({ status: 'done', review: { blocking: 0, taskId: 'review-a-2' } });
    expect(rt.gates()[0]!.detail!.reviews).toEqual([{ taskId: 'review-a-2', blocking: 0 }]);

    // 판정 줄 없음 → 사람
    const rt2 = make(h, [t('c')]);
    await rt.stop();
    await rt2.start();
    await rt2.plan('g2');
    await rt2.tick();
    await finishWork(rt2, h, 'c', { 'c.txt': 'C' });
    await finishWork(rt2, h, 'review-c', {}, 'done', 'Looks okay to me.');
    expect(get(rt2, 'c')).toMatchObject({ status: 'failed', attention: 'gate-failed' });
    expect(get(rt2, 'c').reason).toContain('Blocking: none');
    await rt2.stop();
  });

  it('test gate failure → retry with the test tail; no changes → done without merge', async () => {
    const h = fakeHerdr(['h4-worker']);
    const rt = make(h, [t('a'), t('n', { deps: ['a'] })]);
    await rt.start();
    await rt.plan('g');
    await rt.tick();
    await finishWork(rt, h, 'a', { 'notes.md': 'no txt' });
    let a = get(rt, 'a');
    expect(a).toMatchObject({ status: 'running', phase: 'work', attempts: 2, failedOn: ['h4-worker'] });
    expect(a.test).toBeUndefined();
    expect(await readFile(join(root, a.instructionPath!), 'utf8')).toContain('no txt file');
    await finishWork(rt, h, 'a', { 'a.txt': 'A' });
    a = get(rt, 'a');
    expect(a).toMatchObject({ status: 'done' });
    // 다음 Task는 통합 브랜치(이미 a 포함)에서 시작, 변경 없이 끝나면 머지 없이 done
    const n = get(rt, 'n');
    expect(n).toMatchObject({ status: 'running', branch: 'oma/n' });
    expect(await exists(join(n.worktree!, 'a.txt'))).toBe(true);
    await finishWork(rt, h, 'n', {});
    expect(get(rt, 'n')).toMatchObject({ status: 'done' });
    expect(get(rt, 'n').reason).toContain('변경 없음');
    expect(get(rt, 'n').mergedAs).toBeUndefined();
    await rt.stop();
  });

  it('dirty agent worktree at dispatch → needs-human, nothing discarded', async () => {
    const h = fakeHerdr(['h4-worker']);
    const rt = make(h, [t('a'), t('b', { deps: ['a'] })]);
    await rt.start();
    await rt.plan('g');
    await rt.tick();
    const wtPath = get(rt, 'a').worktree!;
    // 담당이 결과를 쓴 뒤에도 worktree에 손을 댐 → 커밋 전에 막을 수는 없으니, 다음 배정 직전에 확인
    await rt.pause(); // 게이트는 일시정지와 상관없이 끝까지, 새 배정만 멈춤
    await finishWork(rt, h, 'a', { 'a.txt': 'A' });
    expect(get(rt, 'a')).toMatchObject({ status: 'done' });
    expect(get(rt, 'b')).toMatchObject({ status: 'queued' });
    await writeFile(join(wtPath, 'stray.txt'), 'stray');
    await rt.resume();
    await rt.tick();
    expect(get(rt, 'b')).toMatchObject({ status: 'failed', attention: 'needs-human' });
    expect(get(rt, 'b').reason).toContain('커밋 안 된 변경');
    expect(await readFile(join(wtPath, 'stray.txt'), 'utf8')).toBe('stray');
    await rt.stop();
  });

  it('gate lifecycle: dirty main refuses (stays pending with reason), reject needs a reason, push/pr gates', async () => {
    const h = fakeHerdr(['h4-worker']);
    const rt = make(h, [t('a')]);
    await rt.start();
    await rt.plan('g');
    await rt.tick();
    await finishWork(rt, h, 'a', { 'a.txt': 'A' });
    const gate = rt.gates()[0]!;
    await writeFile(join(root, 'shared.txt'), 'dirty main\n');
    const refused = await rt.approveGate(gate.id, {});
    expect(refused).toMatchObject({ status: 409, error: 'main 작업 트리에 커밋 안 된 변경이 있음' });
    expect(rt.gates()[0]).toMatchObject({ status: 'pending', reason: 'main 작업 트리에 커밋 안 된 변경이 있음' });
    expect(await git(root, 'ls-tree', '--name-only', 'main')).toBe('shared.txt\n');

    expect(await rt.rejectGate(gate.id, {})).toMatchObject({ status: 400 });
    expect(await rt.rejectGate(gate.id, { reason: '아직 이름이 별로' })).toMatchObject({ status: 'rejected', reason: '아직 이름이 별로' });
    expect(await rt.approveGate(gate.id, {})).toMatchObject({ status: 409 });
    expect(await rt.approveGate('nope', {})).toMatchObject({ status: 404 });

    const push = await rt.createGate('push');
    expect(push).toMatchObject({ kind: 'push', status: 'pending' });
    expect(await rt.createGate('push')).toMatchObject({ id: (push as { id: string }).id });
    expect(await rt.createGate('merge-main')).toMatchObject({ status: 400 });
    expect(await rt.approveGate((push as { id: string }).id, { note: 'pushed via repo panel' })).toMatchObject({ status: 'approved', reason: 'pushed via repo panel' });
    await rt.stop();
  });

  it('not a git repo with commits → serial mode, no worktrees', async () => {
    const plain = await mkdtemp(join(tmpdir(), 'oma-h4-plain-'));
    try {
      await mkdir(join(plain, '.oma', 'tasks'), { recursive: true });
      const h = fakeHerdr(['h4-worker', 'h4-worker-2']);
      const rt = make(h, [t('a'), t('b')], { root: plain });
      await rt.start();
      expect(rt.runtimeState().worktrees).toBeUndefined();
      await rt.plan('g');
      await rt.tick();
      expect(rt.tasks().filter((x) => x.status === 'running')).toHaveLength(1);
      expect(get(rt, 'a').worktree).toBeUndefined();
      await rt.stop();
    } finally {
      await rm(plain, { recursive: true, force: true });
    }
  });
});
