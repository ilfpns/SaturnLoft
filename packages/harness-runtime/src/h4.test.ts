import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RoleDef, Task } from '@oma/shared';
import { validateConfig } from '@oma/harness-core';
import { missingTool, parseBlocking, runTestCommand } from './gates.ts';
import { renderInstruction } from './instruction.ts';
import { detectClaudeLimit, detectLimitText, LIMIT_COOLDOWN_MS, OVERLOADED_COOLDOWN_MS } from './rateLimit.ts';
import { depsSatisfied } from './runtime.ts';
import { parseWorktreeList, taskBranch } from './worktree.ts';

// 진짜 git(서버의 GitRunner)이 필요한 H4 테스트는 server/src/harness/runtime/h4.test.ts에 남는다

const sh = promisify(execFile);
const git = async (cwd: string, ...args: string[]) => (await sh('git', args, { cwd })).stdout;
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

  it('dev2-57 (qa-39 B1): a test command that cannot run (exit 127, not found) says which program is missing; a failing test does not', async () => {
    const gone = await runTestCommand('oma-no-such-tool-xyz test', root, 10_000);
    expect(gone).toMatchObject({ ok: false, code: 127, cantRun: { tool: 'oma-no-such-tool-xyz' } });
    expect((await runTestCommand('echo boom >&2; exit 3', root, 10_000)).cantRun).toBeUndefined();
    expect((await runTestCommand('exit 127', root, 10_000)).cantRun).toEqual({}); // a shell builtin isn't "the missing program"
    // what shells and env print
    expect(missingTool('sh: npm: command not found\n', 'npm test')).toBe('npm');
    expect(missingTool('/bin/sh: 1: pnpm: not found', 'pnpm -r test')).toBe('pnpm');
    expect(missingTool('zsh: command not found: npm', 'npm test')).toBe('npm');
    expect(missingTool('env: node: No such file or directory', 'npx vitest')).toBe('node');
    expect(missingTool('', 'yarn test')).toBe('yarn');
    expect(missingTool('', 'env CI=1 npm test')).toBeUndefined();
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
    expect(text).toContain('Write the result to /r/.oma/tasks/h-worker--1-result.md in two layers');
    expect(text).toContain('Do not switch branches, merge, rebase, or push');
    const r = renderInstruction({ task: { ...t, id: 'review-a' }, role: readOnly('reviewer'), agentName: 'h-reviewer', workdir: '/r', resultPath: '.oma/tasks/x-result.md', root: '/r', reviewRange: 'oma/integration...oma/a' });
    expect(r).toContain('git diff oma/integration...oma/a');
    expect(r).toContain('`Blocking: none`');
    expect(depsSatisfied({ id: 'review-a', title: '', deps: ['a'], status: 'queued', reviewOf: 'a' }, new Map([['a', { id: 'a', title: '', deps: [], status: 'running', phase: 'review' } as Task]]))).toBe(true);
    expect(depsSatisfied({ id: 'c', title: '', deps: ['a'], status: 'queued' }, new Map([['a', { id: 'a', title: '', deps: [], status: 'running', phase: 'review' } as Task]]))).toBe(false);
  });
});
