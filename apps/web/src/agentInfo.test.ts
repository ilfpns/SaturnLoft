import { describe, expect, it } from 'vitest';
import type { AgentState, OfficeRoles, RoleDef, Task } from '@oma/shared';
import { herdrName, permissionLine, resolveRole, roleSuffix, roleWord } from './agentRole.ts';
import { agentFacts, currentTask, lastResultLine, shortenHome, shortLine, shortPath, toolCallsLastHour } from './agentFacts.ts';
import { rosterRows } from './views/TeamRoster.tsx';

const NOW = 10 * 3_600_000;
const role = (name: string, extra: Partial<RoleDef> = {}): RoleDef => ({
  name,
  kind: 'claude',
  orchestrator: false,
  permissions: { write: true, git: 'none', paths: [] },
  context: { clearAt: 80, keepForFollowUp: false },
  lang: 'en',
  extra: {},
  body: '',
  ...extra,
});
const agent = (over: Partial<AgentState> = {}): AgentState => ({ id: 'a1', name: 'a1', source: 'claude-code', status: 'idle', lastTs: NOW, tokens: { in: 0, out: 0 }, log: [], office: { id: 'o1', name: 'app', path: '/x' }, ...over });
const herdr = (name: string) => ({ meta: { herdr: { name, pane_id: 'p1' } } });
const L = { status: (s: string) => s, phase: (p: string) => p, tokens: (n: number) => String(n), usd: (n: number) => `$${n.toFixed(2)}`, duration: (ms: number) => `${Math.round(ms / 60000)}m`, files: (p: string[]) => p.join(','), tools: (n: number) => `${n} calls`, result: (s: string) => `res:${s}` };

describe('dev3-47: role resolution — harness role > --agent def > herdr name > none', () => {
  const roles = [role('master', { orchestrator: true, description: 'splits work' }), role('backend', { permissions: { write: true, git: 'write', paths: ['api/**'] } })];
  it('harness role from the pane name (and numbered copies), lead flag', () => {
    expect(resolveRole(agent(herdr('app-backend')), { prefix: 'app', roles })).toMatchObject({ source: 'harness', name: 'backend', lead: false });
    expect(resolveRole(agent(herdr('app-backend-2')), { prefix: 'app', roles })).toMatchObject({ source: 'harness', name: 'backend' });
    expect(resolveRole(agent(herdr('app-master')), { prefix: 'app', roles })).toMatchObject({ source: 'harness', lead: true });
  });
  it('harness role from a Task the harness gave it, when the name does not say', () => {
    const tasks: Task[] = [{ id: 't1', title: 'x', deps: [], status: 'running', assignee: 'a1', role: 'backend', startedAt: 5 }];
    expect(resolveRole(agent({ name: 'cc session' }), { prefix: 'app', roles, tasks })).toMatchObject({ source: 'harness', name: 'backend' });
  });
  it('then meta.agentDef, then the herdr name suffix (inferred), else none', () => {
    expect(resolveRole(agent({ meta: { agentDef: 'developer', herdr: { name: 'oma-dev' } } }), { prefix: 'app', roles })).toEqual({ source: 'agentDef', name: 'developer', inferred: true });
    expect(resolveRole(agent(herdr('oma-dev')), {})).toEqual({ source: 'name', name: 'dev', inferred: true });
    expect(resolveRole(agent(herdr('oma-dev-3')), {})).toEqual({ source: 'name', name: 'dev', inferred: true });
    expect(resolveRole(agent({ name: 'my session' }), {})).toEqual({ source: 'none' });
    expect(herdrName(agent(herdr('oma-git')))).toBe('oma-git');
  });
  it('role word only when it adds something; permissions in one line', () => {
    expect(roleSuffix('oma-dev', { source: 'name', name: 'dev', inferred: true })).toBeUndefined();
    expect(roleSuffix('oma-dev', { source: 'agentDef', name: 'developer', inferred: true })).toBe('developer');
    expect(roleWord('oma-dev', 'backend')).toBe('backend');
    expect(roleWord('oma-backend-2', 'backend')).toBeUndefined();
    const tt = (k: string, p?: Record<string, string>) => `${k}${p ? JSON.stringify(p) : ''}`;
    expect(permissionLine(roles[1]!, tt)).toBe('ar.writePaths{"paths":"api/**"} · ar.git{"git":"write"}');
    expect(permissionLine(role('reviewer', { permissions: { write: false, git: 'none', paths: [] } }), tt)).toBe('ar.readOnly');
  });
});

describe('dev3-47: facts — rows with no data are hidden; paths shortened', () => {
  it('a bare agent has no rows (no empty placeholders)', () => {
    expect(agentFacts(agent(), { tasks: [], now: NOW, api: false }, L)).toEqual([]);
  });
  it('task, last result, reason, model, folder (home-relative), branch, files, tools — each only when known', () => {
    const tasks: Task[] = [
      { id: 't1', title: 'Coupons', deps: [], status: 'running', phase: 'test', assignee: 'a1', branch: 'oma/app-dev-1', worktree: '/Users/me/app.oma-wt/app-dev', startedAt: 1 },
      { id: 't0', title: 'Old', deps: [], status: 'done', assignee: 'a1', endedAt: 5, summary: '# Result\nstatus: done — tests pass\nchanged: a.ts' },
    ];
    const a = agent({
      status: 'error',
      detail: 'failed: cannot write /Users/me/app/x.ts',
      usage: { model: 'claude-opus', firstTs: NOW - 3_600_000 } as never,
      meta: { cwd: '/Users/me/app', permissionMode: 'default' },
      work: { touchedFiles: [{ path: 'src/a.ts', lastTs: NOW }] } as never,
      log: [{ agentId: 'a1', source: 'claude-code', kind: 'tool', ts: NOW - 60_000 }, { agentId: 'a1', source: 'claude-code', kind: 'tool', ts: NOW - 7_200_000 }],
    });
    const f = agentFacts(a, { tasks, now: NOW, api: false }, L);
    expect(f.map((x) => x.key)).toEqual(['task', 'result', 'reason', 'model', 'uptime', 'mode', 'folder', 'branch', 'files', 'tools']);
    expect(f.find((x) => x.key === 'task')).toMatchObject({ value: 'Coupons · test', taskId: 't1' });
    expect(f.find((x) => x.key === 'result')).toMatchObject({ value: 'res:done', title: 'done — tests pass', taskId: 't0' });
    // dev-85: the running task's worktree and branch (the pane's cwd is the main repo)
    expect(f.find((x) => x.key === 'folder')).toMatchObject({ value: '~/app.oma-wt/app-dev', title: '/Users/me/app.oma-wt/app-dev' });
    expect(f.find((x) => x.key === 'branch')!.value).toBe('oma/app-dev-1');
    // no running task: the pane's own folder and branch
    const idle = agentFacts({ ...a, meta: { ...a.meta, gitBranch: 'main' } }, { tasks: [tasks[1]!], now: NOW, api: false }, L);
    expect(idle.find((x) => x.key === 'folder')).toMatchObject({ value: '~/app', title: '/Users/me/app' });
    expect(idle.find((x) => x.key === 'branch')!.value).toBe('main');
    // the task names the herdr pane (assigneeName), the agent is its Claude session with another id
    const viaPane = agentFacts(agent({ id: 'claude:s1', meta: { cwd: '/Users/me/app', gitBranch: 'main', herdr: { name: 'app-dev' } } }), { tasks: [{ ...tasks[0]!, assignee: 'herdr:w1:p2', assigneeName: 'app-dev' }], now: NOW, api: false }, L);
    expect(viaPane.find((x) => x.key === 'folder')!.value).toBe('~/app.oma-wt/app-dev');
    expect(viaPane.find((x) => x.key === 'branch')!.value).toBe('oma/app-dev-1');
    expect(f.find((x) => x.key === 'reason')!.value).toBe('failed: cannot write ~/app/x.ts');
    expect(f.find((x) => x.key === 'tools')!.value).toBe('1 calls');
    expect(f.some((x) => x.key === 'cost')).toBe(false);
  });
  it('home paths and long Bash lines', () => {
    expect(shortenHome('cd /Users/alice/Dev/x && ls /home/bob/y')).toBe('cd ~/Dev/x && ls ~/y');
    expect(shortPath('/private/tmp/scratch/fx/cm')).toBe('…/fx/cm');
    expect(shortPath('/Users/me/app')).toBe('~/app');
    const s = shortLine(`Bash pnpm --filter web test -- ${'/Users/me/very/long/path/'.repeat(5)}`, 40);
    expect(s.short.length).toBe(40);
    expect(s.short.endsWith('…')).toBe(true);
    expect(s.short).toContain('~/very');
    expect(s.full).toContain('/Users/me/very');
    expect(toolCallsLastHour([], NOW)).toBe(0);
    expect(currentTask(agent(), [])).toBeUndefined();
    expect(lastResultLine(agent(), [])).toBeUndefined();
  });
});

describe('dev3-47: Tasks roster rows', () => {
  it('one row per live pane: role, lead first, runner, chip, Task + phase, held reason', () => {
    const roles: OfficeRoles = {
      prefix: 'app',
      herdr: true,
      officeIssues: [],
      roles: [
        { file: 'dev.md', issues: [], role: role('dev'), panes: [{ name: 'app-dev', status: 'working', agent: 'claude' }] },
        { file: 'master.md', issues: [], role: role('master', { orchestrator: true }), panes: [{ name: 'app-master', status: 'idle', agent: 'claude' }] },
        { file: 'git.md', issues: [], role: role('git'), panes: [] },
      ],
    };
    const dev = agent({ id: 'd', name: 'app-dev', status: 'tool', ...herdr('app-dev'), usage: undefined });
    const tasks: Task[] = [{ id: 't1', title: 'Coupons', deps: [], status: 'running', phase: 'review', assigneeName: 'app-dev', startedAt: NOW - 120_000, branch: 'oma/app-dev-1' }];
    const rows = rosterRows(roles, { d: dev }, tasks, NOW);
    // dev-85: the roster chip is the UI-language word (KO here), also for a pane with no agent yet
    expect(rows.map((r) => `${r.role}:${r.lead}:${r.chip}`)).toEqual(['master:true:쉬는 중', 'dev:false:일하는 중']);
    expect(rows[1]).toMatchObject({ agentId: 'd', runner: 'claude', task: { id: 't1', phase: 'review', since: NOW - 120_000, branch: 'oma/app-dev-1' } });
    const held = rosterRows(roles, { d: dev }, [{ ...tasks[0]!, attention: 'protected-review', reason: 'package.json changed' }], NOW);
    expect(held[1]!.task).toMatchObject({ phase: 'hold', held: 'package.json changed' });
  });
});
