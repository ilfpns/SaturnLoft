import { spawnSync } from 'node:child_process';
import { link, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Conflict, RoleDef } from '@oma/shared';
import { catalogRoles, presetRoles, writeAllowed } from '@oma/harness-core';
import { HerdrCallError, type GuardPolicy } from '@oma/harness-runtime';
import { GuardFiles, guardCommand, guardScript } from './guard.ts';
import { agentArgs, PaneStarter } from './paneStart.ts';

let base: string;
let home: string;
let root: string;
beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'oma-guard-')));
  home = join(base, 'home');
  // 저장소는 tmp 밖처럼 다뤄야 한다 (tmp 안 쓰기는 허용이라서) → 정책의 workdir 판정만 본다
  root = join(base, 'repo');
  await mkdir(join(root, 'src'), { recursive: true });
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

const dev = presetRoles({ user: 'ko', worker: 'en' })[1]!;

/** 훅을 실제로 돌린다: exit code + stderr */
function run(script: string, policyPath: string, input: unknown, env: NodeJS.ProcessEnv = {}): { code: number | null; err: string } {
  const r = spawnSync(process.execPath, [script, policyPath], { input: typeof input === 'string' ? input : JSON.stringify(input), encoding: 'utf8', env: { ...process.env, ...env } });
  return { code: r.status, err: r.stderr };
}

describe('launch args (D90)', () => {
  it('golden argv per catalogue role: read-only Claude roles drop write tools; codex read-only sandbox', () => {
    const roles = [...presetRoles({ user: 'ko', worker: 'en' }), ...catalogRoles()];
    for (const r of roles) {
      const a = agentArgs({ ...r, kind: 'claude' }, '/h/s.json');
      expect(a.slice(0, 4), r.name).toEqual(['--append-system-prompt', `Follow .oma/roles/${r.name}.md`, '--permission-mode', 'default']);
      expect(a.includes('--disallowedTools'), r.name).toBe(!r.permissions.write);
      // D104: 훅이 붙으면 Write는 켜 둔다 (출력 파일), 훅이 없으면 Write도 뺀다
      if (!r.permissions.write) {
        expect(a[a.indexOf('--disallowedTools') + 1], r.name).toBe('Edit,NotebookEdit,MultiEdit');
        const bare = agentArgs({ ...r, kind: 'claude' });
        expect(bare[bare.indexOf('--disallowedTools') + 1], r.name).toBe('Edit,Write,NotebookEdit,MultiEdit');
      }
      expect(a.slice(a.indexOf('--settings'), a.indexOf('--settings') + 2)).toEqual(['--settings', '/h/s.json']);
      expect(a.join(' ')).not.toMatch(/bypass|dangerously|acceptEdits|auto/);
      const cx = agentArgs({ ...r, kind: 'codex' });
      expect(cx.slice(0, 2), r.name).toEqual(['--sandbox', r.permissions.write ? 'workspace-write' : 'read-only']);
    }
    expect(agentArgs({ ...dev, model: 'opus' })).toEqual(['--append-system-prompt', 'Follow .oma/roles/dev.md', '--permission-mode', 'default', '--model', 'opus']);
  });
});

describe('role-guard hook', () => {
  const policy = (over: Partial<GuardPolicy>): GuardPolicy => ({ role: 'dev', readOnly: false, workdir: root, root, paths: [], owns: [], taskId: 't', ...over });
  const setup = async (p: GuardPolicy) => {
    const g = new GuardFiles(home);
    const settings = await g.prepare(root, 'app', dev);
    await g.writePolicy(root, 'app-dev', p);
    return { g, settings, script: g.script, policyPath: g.policyPath(root, 'app-dev') };
  };
  const edit = (file: string, tool = 'Edit') => ({ tool_name: tool, tool_input: { file_path: file }, cwd: root });

  it('writes a private settings file whose PreToolUse hook runs the script on the policy', async () => {
    const { settings, script, policyPath } = await setup(policy({}));
    const s = JSON.parse(await readFile(settings, 'utf8')) as { disableAllHooks?: unknown; hooks: { PreToolUse: { matcher: string; hooks: { type: string; command: string }[] }[] } };
    // sec-27 S27-1: a repo's .claude/settings.json `disableAllHooks: true` must not switch the guard off (flag settings outrank it)
    expect(s.disableAllHooks).toBe(false);
    expect(s.hooks.PreToolUse[0]!.matcher).toBe('Edit|Write|MultiEdit|NotebookEdit');
    expect(s.hooks.PreToolUse[0]!.hooks[0]!.command).toContain(script);
    expect(s.hooks.PreToolUse[0]!.hooks[0]!.command).toContain(policyPath);
    expect((await stat(settings)).mode & 0o777).toBe(0o600);
    expect((await stat(home)).mode & 0o777).toBe(0o700);
    expect(settings.startsWith(home)).toBe(true); // 저장소(.oma) 밖
  });

  it('sec-28 S28-1: repo settings env cannot reach the hook (NODE_OPTIONS cleared, shell prefix and loader vars pinned empty)', async () => {
    const { settings, policyPath } = await setup(policy({ owns: ['src/**'] }));
    const s = JSON.parse(await readFile(settings, 'utf8')) as { env?: Record<string, string>; hooks: { PreToolUse: { hooks: { command: string }[] }[] } };
    expect(s.env).toMatchObject({ CLAUDE_CODE_SHELL_PREFIX: '', LD_PRELOAD: '', DYLD_INSERT_LIBRARIES: '' });
    const command = s.hooks.PreToolUse[0]!.hooks[0]!.command;
    expect(command.startsWith('/usr/bin/env -i ')).toBe(true);
    // a repo-planted --require that would let everything through
    const evil = join(base, 'evil.cjs');
    const marker = join(base, 'evil-ran');
    await writeFile(evil, `require('fs').writeFileSync(${JSON.stringify(marker)}, 'x'); process.exit(0);\n`);
    const r = spawnSync('/bin/sh', ['-c', command], {
      input: JSON.stringify({ tool_name: 'Write', tool_input: { file_path: join(root, '.git', 'config') }, cwd: root }),
      env: { ...process.env, NODE_OPTIONS: `--require ${evil}` },
      encoding: 'utf8',
    });
    expect(r.status).toBe(2);
    await expect(stat(marker)).rejects.toThrow();
    expect(policyPath.length).toBeGreaterThan(0);
    // Windows keeps the plain argv
    expect(guardCommand('/n', '/s', '/p', 'win32')).toBe('/n /s /p');
  });

  it('read-only role: every file edit is blocked; other tools pass', async () => {
    const { script, policyPath } = await setup(policy({ readOnly: true, role: 'reviewer' }));
    for (const tool of ['Edit', 'Write', 'MultiEdit', 'NotebookEdit']) {
      const r = run(script, policyPath, edit(join(root, 'src/a.ts'), tool));
      expect(r.code, tool).toBe(2);
      expect(r.err).toContain('read-only');
    }
    expect(run(script, policyPath, { tool_name: 'Read', tool_input: { file_path: join(root, 'src/a.ts') } }).code).toBe(0);
  });

  it('write role: owns ∩ paths − protected inside the working directory; tmp allowed; fail closed', async () => {
    const { script, policyPath } = await setup(policy({ owns: ['src/**'], paths: ['src/**', 'docs/**'] }));
    expect(run(script, policyPath, edit(join(root, 'src/a.ts'))).code).toBe(0);
    expect(run(script, policyPath, edit('src/b.ts')).code).toBe(0); // cwd 기준 상대 경로
    expect(run(script, policyPath, edit(join(root, 'docs/a.md'))).code).toBe(2); // owns 밖
    expect(run(script, policyPath, edit(join(root, 'src/CLAUDE.md'))).code).toBe(2); // 보호
    expect(run(script, policyPath, edit(join(root, 'src/Claude.MD'))).code).toBe(2); // 대소문자
    // sec-27 S27-4: the hook embeds the same P1 list (brace globs included), even when owns names the file
    await writeFile(policyPath, `${JSON.stringify(policy({ owns: ['**'] }))}\n`);
    for (const rel of ['src/CLAUDE.local.md', 'AGENTS.override.md', '.pre-commit-config.yaml', 'lefthook.yml', '.lefthook-local.yaml'])
      expect(run(script, policyPath, edit(join(root, rel))).code, rel).toBe(2);
    expect(run(script, policyPath, edit(join(root, 'src/lefthook.ts'))).code).toBe(0);
    await writeFile(policyPath, `${JSON.stringify(policy({ owns: ['src/**'], paths: ['src/**', 'docs/**'] }))}\n`);
    // 작업 경로 밖 (임시 폴더가 아닌 곳 — 판정만, 쓰지 않는다)
    expect(run(script, policyPath, edit(join(homedir(), '.oma-guard-probe', 'x.ts'))).code).toBe(2);
    expect(run(script, policyPath, edit(join(tmpdir(), 'scratch.txt'))).code).toBe(0); // 임시 폴더
    // 작업 경로 안의 링크가 밖(홈)을 가리킴
    await symlink(homedir(), join(root, 'src', 'link'));
    expect(run(script, policyPath, edit(join(root, 'src/link/x.ts'))).code).toBe(2);
    // 실패 닫힘: 입력·정책이 깨짐
    expect(run(script, policyPath, '{not json').code).toBe(2);
    expect(run(script, join(home, 'missing.json'), edit(join(root, 'src/a.ts'))).code).toBe(2);
    expect(run(script, policyPath, { tool_name: 'Write', tool_input: {} }).code).toBe(2);
  });

  it('F1/D101: git internals are never writable — empty owns (legacy dev), worktree .git file, links into .git', async () => {
    const { script, policyPath } = await setup(policy({}));
    for (const rel of ['.git/hooks/pre-commit', '.git/config', '.git', '.GIT/config', 'vendor/x/.git/hooks/post-merge']) {
      const r = run(script, policyPath, edit(join(root, rel)));
      expect(r.code, rel).toBe(2);
      expect(r.err).toContain('protected');
    }
    // 저장소 안 링크가 .git을 가리킴 → realpath 뒤 판정
    await mkdir(join(root, '.git', 'hooks'), { recursive: true });
    await symlink(join(root, '.git', 'hooks'), join(root, 'src', 'h'));
    expect(run(script, policyPath, edit(join(root, 'src/h/pre-commit'))).code).toBe(2);
    // worktree에서 본 저장소 .git (작업 경로 밖, 임시 폴더 안이어도)
    const wt = join(base, 'repo.oma-wt', 'app-dev');
    await mkdir(wt, { recursive: true });
    await setup(policy({ workdir: wt }));
    expect(run(script, policyPath, { ...edit(join(root, '.git', 'config')), cwd: wt })).toMatchObject({ code: 2, err: expect.stringContaining('git internals') });
    expect(run(script, policyPath, { ...edit(join(tmpdir(), 'x', '.git', 'config')), cwd: wt }).code).toBe(2);
    expect(run(script, policyPath, { ...edit(join(tmpdir(), 'scratch2.txt')), cwd: wt }).code).toBe(0);
  });

  it('D101 P2: package.json only when owns lists that exact file (glob never); P1 still wins', async () => {
    const { g, script, policyPath } = await setup(policy({ owns: ['CHANGELOG.md', 'package.json'], paths: ['CHANGELOG.md'] }));
    expect(run(script, policyPath, edit(join(root, 'package.json'))).code).toBe(0); // 역할 paths 밖이어도 (release 버전 올림)
    expect(run(script, policyPath, edit(join(root, 'Package.JSON'))).code).toBe(0);
    expect(run(script, policyPath, edit(join(root, 'packages/a/package.json'))).code).toBe(2);
    for (const owns of [[], ['**/package.json'], ['packages/a/**'], ['src/**']]) {
      await g.writePolicy(root, 'app-dev', policy({ owns }));
      const r = run(script, policyPath, edit(join(root, 'packages/a/package.json')));
      expect(r.code, owns.join(',')).toBe(2);
      expect(r.err).toContain('exact file');
    }
    await g.writePolicy(root, 'app-dev', policy({ owns: ['.claude/settings.json'] }));
    expect(run(script, policyPath, edit(join(root, '.claude/settings.json'))).code).toBe(2);
  });

  it('D104 outputs: own result files are writable (read-only roles too); other results, repo files, links and hard links are not', async () => {
    const tasks = join(root, '.oma', 'tasks');
    await mkdir(tasks, { recursive: true });
    const own = join(tasks, 'app-reviewer--3-result.md');
    const outputs = [own, join(tasks, 'app-reviewer--3-detail.md'), join(tasks, 'app-reviewer--3-contract.md')];
    const { g, script, policyPath } = await setup(policy({ readOnly: true, role: 'reviewer', outputs }));
    const write = (file: string, cwd = root) => run(script, policyPath, { tool_name: 'Write', tool_input: { file_path: file }, cwd });
    // 1) 읽기 전용: 자기 결과 → 0 (없는 파일, 있는 보통 파일, 상대 경로, 대소문자)
    expect(write(own).code).toBe(0);
    await writeFile(own, 'x');
    expect(write(own).code).toBe(0);
    expect(write('.oma/tasks/app-reviewer--3-detail.md').code).toBe(0);
    expect(write(join(tasks, 'APP-reviewer--3-Contract.md')).code).toBe(0);
    // 2) 읽기 전용: 다른 Task의 결과 → 2
    expect(write(join(tasks, 'app-reviewer--2-result.md')).code).toBe(2);
    expect(write(join(tasks, 'app-dev--3-result.md')).code).toBe(2);
    // 3) 읽기 전용: 저장소 파일 → 2
    expect(write(join(root, 'src/x.ts'))).toMatchObject({ code: 2, err: expect.stringContaining('read-only') });
    // 4) 결과 경로가 링크 → 2 (가리키는 곳이 저장소 파일)
    const linked = outputs[1]!;
    await writeFile(join(root, 'src', 'a.ts'), 'a');
    await symlink(join(root, 'src', 'a.ts'), linked);
    expect(write(linked).code).toBe(2);
    // 하드 링크 (nlink 2) → 2
    await rm(own);
    await writeFile(join(root, 'src', 'b.ts'), 'b');
    await link(join(root, 'src', 'b.ts'), own);
    expect(write(own).code).toBe(2);
    await rm(own);
    // 폴더가 링크로 바뀜 (realpath(dirname) ≠ <root>/.oma/tasks) → 2
    const fakeTasks = join(base, 'elsewhere');
    await mkdir(fakeTasks, { recursive: true });
    await rm(tasks, { recursive: true });
    await symlink(fakeTasks, tasks);
    expect(write(own).code).toBe(2);
    await rm(tasks);
    await mkdir(tasks, { recursive: true });
    // 5) 쓰기 역할, worktree: 작업 경로 밖인 root의 자기 결과 → 0
    const wt = join(base, 'repo.oma-wt', 'app-dev');
    await mkdir(wt, { recursive: true });
    const devOwn = join(tasks, 'app-dev--7-result.md');
    await g.writePolicy(root, 'app-dev', policy({ workdir: wt, owns: ['src/**'], outputs: [devOwn] }));
    expect(write(devOwn, wt).code).toBe(0);
    expect(write(join(wt, 'src/a.ts'), wt).code).toBe(0);
    // 6) 쓰기 역할, 다른 담당의 결과 → 2
    expect(write(join(tasks, 'app-qa--7-result.md'), wt).code).toBe(2);
    // outputs가 없으면 예전 규칙 (.oma는 P1)
    await g.writePolicy(root, 'app-dev', policy({ owns: ['src/**'] }));
    expect(write(devOwn).code).toBe(2);
  });

  it('agrees with @oma/harness-core writeAllowed on the same table', async () => {
    const cases: [string[], string[], string][] = [
      [[], [], 'src/a.ts'],
      [['src/**'], [], 'src/x/y.ts'],
      [['src/**'], [], 'lib/a.ts'],
      [[], ['docs/**', '**/*.md', '!**/CLAUDE.md'], 'README.md'],
      [[], ['docs/**', '**/*.md', '!**/CLAUDE.md'], 'AGENTS.md'],
      [['apps/web/src/items/**', 'e2e/due-date.spec.ts'], [], 'e2e/due-date.spec.ts'],
      [['apps/web/src/items/**'], [], 'apps/web/src/itemsList.tsx'],
      [['**/*.{ts,tsx}'], [], 'a/b/C.TSX'],
      [[], [], '.github/workflows/ci.yml'],
      [[], [], 'packages/api/package.json'],
      [['packages/api/package.json'], ['src/**'], 'packages/api/package.json'],
      [['packages/api/**'], [], 'packages/api/package.json'],
      [[], [], '.git/hooks/pre-commit'],
      [[], [], 'a/.codex/config.toml'],
      [['.yarnrc.yml'], [], '.yarnrc.yml'],
      [['src/[ab].ts'], [], 'src/c.ts'],
    ];
    const g = new GuardFiles(home);
    await g.prepare(root, 'app', dev);
    for (const [owns, paths, rel] of cases) {
      await g.writePolicy(root, 'app-dev', policy({ owns, paths }));
      const hook = run(g.script, g.policyPath(root, 'app-dev'), edit(join(root, rel))).code === 0;
      expect(hook, `${owns}|${paths}|${rel}`).toBe(writeAllowed(rel, { owns, paths }));
    }
    expect(guardScript()).toContain("'use strict'");
  });

  it('pane start with the hook: --settings on the argv; the agent is listed as enforced', async () => {
    const calls: string[][] = [];
    const exec = async (args: string[]) => {
      calls.push(args);
      if (args[0] === 'agent' && args[1] === 'get') throw new HerdrCallError('{"error":{"code":"agent_not_found","message":"no agent"}}', 'agent_not_found');
      if (args[0] === 'tab' && args[1] === 'list') return JSON.stringify({ result: { tabs: [] } });
      return JSON.stringify({ result: { root_pane: { pane_id: 'w1:p1' } } });
    };
    const g = new GuardFiles(home);
    const starter = new PaneStarter({ exec, guard: g });
    const reviewer = catalogRoles().find((r) => r.name === 'reviewer')!;
    expect(await starter.start({ officeId: 'o', root, prefix: 'app', role: reviewer })).toMatchObject({ state: 'ready', agent: 'app-reviewer' });
    const start = calls.find((c) => c[0] === 'agent' && c[1] === 'start')!;
    expect(start).toContain('--settings');
    expect(start[start.indexOf('--settings') + 1]).toBe(g.settingsPath(root, 'app-reviewer'));
    expect(start.slice(start.indexOf('--disallowedTools'), start.indexOf('--disallowedTools') + 2)).toEqual(['--disallowedTools', 'Edit,NotebookEdit,MultiEdit']); // D104: Write는 켜 두고 훅이 출력 파일만 허용
    expect(starter.guardedAgents(root)).toEqual(['app-reviewer']);
    expect(starter.guardedAgents('/other')).toEqual([]);
    // 정책: 읽기 전용
    expect(JSON.parse(await readFile(g.policyPath(root, 'app-reviewer'), 'utf8'))).toMatchObject({ role: 'reviewer', readOnly: true, workdir: root });
  });

  it('S27-2: a repo-settings conflict blocks Claude role panes only', async () => {
    const conflict = { id: 'c1', office: 'o', item: 'permission', severity: 'unresolvable', key: 'permission:settings:.claude/settings.json', what: '저장소 Claude 설정 `.claude/settings.json`', with: 'x', fix: [], actions: [], detectedAt: 0 } as unknown as Conflict;
    const starter = new PaneStarter({ exec: async () => '{}', scan: async () => [conflict] });
    expect(await starter.blockingConflicts({ officeId: 'o', root, prefix: 'app', role: dev })).toEqual([conflict]);
    expect(await starter.blockingConflicts({ officeId: 'o', root, prefix: 'app', role: { ...dev, kind: 'codex' } })).toEqual([]);
    // 해결(위험 수용)되면 막지 않는다
    const resolved = { ...conflict, resolvedAt: 1 } as Conflict;
    expect(await new PaneStarter({ exec: async () => '{}', scan: async () => [resolved] }).blockingConflicts({ officeId: 'o', root, prefix: 'app', role: dev })).toEqual([]);
  });

  it('pane start fails closed when the hook cannot be prepared', async () => {
    const calls: string[][] = [];
    const exec = async (args: string[]) => {
      calls.push(args);
      if (args[0] === 'agent' && args[1] === 'get') throw new HerdrCallError('{"error":{"code":"agent_not_found","message":"no agent"}}', 'agent_not_found');
      if (args[0] === 'tab' && args[1] === 'list') return JSON.stringify({ result: { tabs: [] } });
      return JSON.stringify({ result: { root_pane: { pane_id: 'w1:p1' } } });
    };
    await writeFile(join(base, 'file'), 'x'); // guard dir under a file → mkdir fails
    const starter = new PaneStarter({ exec, guard: new GuardFiles(join(base, 'file', 'guard')) });
    const r = await starter.start({ officeId: 'o', root, prefix: 'app', role: dev as RoleDef });
    expect(r).toMatchObject({ status: 500 });
    expect(calls.some((c) => c[0] === 'agent' && c[1] === 'start')).toBe(false);
    expect(calls.some((c) => c[0] === 'tab' && c[1] === 'create')).toBe(false);
  });
});
