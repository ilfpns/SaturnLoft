import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dayKey, type AgentState, type Conflict, type HarnessConfig, type RoleDef } from '@oma/shared';
import { parseRole, presetRoles, serializeRole } from '@oma/harness-core';
import { readConfig, writeConfig } from '@oma/harness-runtime';
import {
  broadAllow,
  detectCost,
  detectHooks,
  detectInstructions,
  detectNamespace,
  detectPermission,
  detectShared,
  detectTrigger,
  EXTERNAL_PERSIST_MS,
  matcherHits,
  OCCUPY_LONG_MS,
} from './detectors.ts';
import { ConflictScanner, holdsOf } from './scanner.ts';
import { CONFLICTS_FILE, firstSeen, mergeFindings } from './store.ts';
import type { Finding, ScanWorld } from './types.ts';
import { mainScript, readScripts, readSettings, scriptPaths } from './world.ts';
import { blockSites, remoteSlugs } from './hookScope.ts';
import { textOf } from '@oma/shared';

const NOW = Date.parse('2026-12-27T10:00:00Z');
const roles = (): RoleDef[] => presetRoles({ user: 'ko', worker: 'en' });

const world = (over: Partial<ScanWorld> = {}): ScanWorld => ({
  officeId: 'o1',
  root: '/work/app',
  prefix: 'oma',
  prefixPinned: false,
  roles: roles(),
  panes: [],
  others: [],
  agents: [],
  settings: [],
  scripts: {},
  docs: [],
  limits: [],
  excluded: [],
  firstSeen: {},
  now: NOW,
  ...over,
});

const agent = (id: string, meta: Record<string, unknown>, over: Partial<AgentState> = {}): AgentState => ({
  id,
  name: id,
  source: 'claude-code',
  status: 'idle',
  lastTs: NOW,
  tokens: { in: 0, out: 0 },
  log: [],
  meta,
  ...over,
});

/** §8 형식: [무엇이] [무엇과] → [이걸 빼거나 바꾸면] 해결 */
function expectMessage(f: Finding | Conflict): void {
  expect(f.what.length).toBeGreaterThan(0);
  expect(f.with.length).toBeGreaterThan(0);
  expect(f.fix.length).toBeGreaterThan(0);
  if (f.severity === 'unresolvable') expect(f.fix.some((x) => /해결|풀려요|위험 수용/.test(x))).toBe(true);
}

// Lance 같은 다른 하네스: `build/ship/notes` herdr 이름 + 역할 가드 PreToolUse 훅
const LANCE_GUARD = `#!/bin/bash
name="$HERDR_AGENT_NAME"
case "$name" in
  build|ship|notes) ;;
  *) echo "only lance agents" >&2; exit 2 ;;
esac
exit 0
`;
const lanceSettings = (cmd = '$CLAUDE_PROJECT_DIR/.otherharness/guard.sh') => ({
  hooks: {
    PreToolUse: [{ matcher: 'Bash|Edit|Write', hooks: [{ type: 'command', command: cmd }] }],
    Stop: [{ hooks: [{ type: 'command', command: 'herdr agent prompt build "next task"' }] }],
  },
});

describe('namespace', () => {
  const panes = [{ name: 'oma-dev', cwd: '/work/other-repo', agent: 'claude' }];
  it('auto-changes an unpinned prefix used by another repo', () => {
    const [f] = detectNamespace(world({ panes }));
    expect(f).toMatchObject({ item: 'namespace', severity: 'auto-resolved', effect: { kind: 'change-prefix', to: 'oma2' } });
    expect(f!.with).toContain('/work/other-repo');
    expectMessage(f!);
  });
  it('U7 when the user pinned the prefix', () => {
    const [f] = detectNamespace(world({ panes, prefixPinned: true }));
    expect(f).toMatchObject({ severity: 'unresolvable', code: 'U7' });
    expect(f!.fix[0]).toContain('oma2');
    expect(f!.actions.map((a) => a.id)).toEqual(['change-prefix']);
    expect(f!.effect).toBeUndefined();
    expectMessage(f!);
  });
  it('other office config with the same prefix; own panes are fine', () => {
    expect(detectNamespace(world({ panes: [{ name: 'oma-dev', cwd: '/work/app/src', agent: 'claude' }] }))).toEqual([]);
    const [f] = detectNamespace(world({ others: [{ prefix: 'oma', root: '/work/other' }], prefixPinned: true }));
    expect(f!.with).toContain('/work/other');
  });
});

describe('hooks', () => {
  it('matcher regex', () => {
    expect(matcherHits('', 'Bash')).toBe(true);
    expect(matcherHits('*', 'Edit')).toBe(true);
    expect(matcherHits('Bash|Edit', 'Edit')).toBe(true);
    expect(matcherHits('Bash', 'Edit')).toBe(false);
    expect(matcherHits('Edit.*', 'Edit')).toBe(true);
  });
  it('U1 for a blocking guard hook on tools our roles need (Lance-like)', () => {
    const cmd = '$CLAUDE_PROJECT_DIR/.otherharness/guard.sh';
    const w = world({ settings: [{ scope: 'project', label: '.claude/settings.json', json: lanceSettings(cmd) }], scripts: { [cmd]: LANCE_GUARD } });
    const fs = detectHooks(w);
    const u1 = fs.find((f) => f.code === 'U1')!;
    expect(u1.what).toContain('.claude/settings.json');
    expect(u1.what).toContain('PreToolUse');
    expect(u1.with).toContain('`dev`');
    expect(u1.with).toContain('`git`');
    expect(u1.fix[0]).toContain('`oma-*`');
    expectMessage(u1);
  });
  it('no U1 when the hook already exempts our prefix or cannot block', () => {
    const cmd = './guard.sh';
    const exempt = LANCE_GUARD.replace('build|ship|notes)', 'build|ship|notes|oma-*)');
    const w = world({ settings: [{ scope: 'global', label: '~/.claude/settings.json', json: lanceSettings(cmd) }], scripts: { [cmd]: exempt } });
    expect(detectHooks(w).filter((f) => f.code === 'U1')).toEqual([]);
    const logOnly = world({ settings: [{ scope: 'global', label: '~/.claude/settings.json', json: lanceSettings('echo hi >> /tmp/log') }] });
    const fs = detectHooks(logOnly);
    expect(fs.filter((f) => f.code === 'U1')).toEqual([]);
    expect(fs[0]).toMatchObject({ severity: 'auto-resolved', item: 'hooks' });
  });
  it('ignores our own .oma hook and roles without write', () => {
    const ours = { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: '.oma/hooks/role-guard.sh; exit 2' }] }] } };
    expect(detectHooks(world({ settings: [{ scope: 'local', label: '.claude/settings.local.json', json: ours }] }))).toEqual([]);
    const readOnly = roles().map((r) => ({ ...r, permissions: { ...r.permissions, write: false, git: 'read' as const } }));
    const w = world({ roles: readOnly, settings: [{ scope: 'local', label: 'x', json: { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ command: 'exit 2' }] }] } } }] });
    expect(detectHooks(w).filter((f) => f.code === 'U1')).toEqual([]);
  });
});

// 다른 저장소만 지키는 가드 (other-repo-guard 같은 꼴)
const OTHER_REPO_GUARD = `#!/bin/bash
input=$(cat)
tool=$(jq -r '.tool_name // empty' <<<"$input")
dirs='acme/billing-back|acme/billing-front'
repos='ACME/Billing([^-A-Za-z0-9_.]|$)'
msg="Blocked: billing repos are read-only for us (file an issue)."
case "$tool" in
  Edit|Write|MultiEdit)
    file=$(jq -r '.tool_input.file_path // empty' <<<"$input")
    if grep -Eq "$dirs" <<<"$file"; then echo "$msg ($file)" >&2; exit 2; fi ;;
  Bash)
    cmd=$(jq -r '.tool_input.command // empty' <<<"$input")
    cwd=$(jq -r '.cwd // empty' <<<"$input")
    if grep -Eq "gh +pr +merge.*($repos)" <<<"$cmd"; then echo "$msg" >&2; exit 2; fi
    grep -Eq "$dirs" <<<"$cwd" && { echo "$msg" >&2; exit 2; }
    ;;
esac
exit 0
`;

describe('hooks: scope (U1 false positives)', () => {
  const guard = (cmd: string) => ({ hooks: { PreToolUse: [{ matcher: 'Edit|Write|Bash', hooks: [{ type: 'command', command: cmd }] }] } });
  const g = (cmd: string, over: Partial<ScanWorld> = {}) => world({ settings: [{ scope: 'global', label: '~/.claude/settings.json', json: guard(cmd) }], ...over });

  it('unconditional exit 2 → U1', () => {
    const fs = detectHooks(g('echo "no" >&2; exit 2'));
    expect(fs).toHaveLength(1);
    expect(fs[0]).toMatchObject({ severity: 'unresolvable', code: 'U1' });
    expect(fs[0]!.with).toContain('조건 없이');
    const sh = '~/.claude/hooks/deny.sh';
    expect(detectHooks(g(sh, { scripts: { [sh]: '#!/bin/sh\ncat >/dev/null\necho "denied" >&2\nexit 2\n' } }))[0]).toMatchObject({ code: 'U1' });
  });
  it('path-scoped guard for another repo → auto-resolved info, not U1', () => {
    const sh = '$HOME/.claude/hooks/billing-guard.sh';
    const fs = detectHooks(g(sh, { scripts: { [sh]: OTHER_REPO_GUARD }, slugs: ['me/app'] }));
    expect(fs.filter((f) => f.code === 'U1')).toEqual([]);
    expect(fs).toHaveLength(1);
    expect(fs[0]).toMatchObject({ severity: 'auto-resolved', level: 'info', item: 'hooks' });
    expect(fs[0]!.fix[0]).toContain('이 저장소에는 적용되지 않는 훅');
    expect(fs[0]!.fix[1]).toContain('`acme/billing-back`');
    expectMessage(fs[0]!);
  });
  it('the same guard is U1 inside the repo it protects (path or remote slug)', () => {
    const sh = '$HOME/.claude/hooks/billing-guard.sh';
    const inPath = detectHooks(g(sh, { scripts: { [sh]: OTHER_REPO_GUARD }, root: '/src/acme/billing-back' }));
    expect(inPath[0]).toMatchObject({ code: 'U1' });
    expect(inPath[0]!.with).toContain('acme/billing-back');
    const bySlug = detectHooks(g(sh, { scripts: { [sh]: OTHER_REPO_GUARD }, root: '/src/billing', slugs: ['ACME/Billing'] }));
    expect(bySlug[0]).toMatchObject({ code: 'U1' });
  });
  it('deny-by-default (else / *) / || exit 2) → U1 even with path literals', () => {
    const sh = './g.sh';
    const allow = '#!/bin/bash\ncwd=$(jq -r .cwd)\ncase "$cwd" in\n  /work/other/*) exit 0 ;;\n  *) exit 2 ;;\nesac\n';
    expect(detectHooks(g(sh, { scripts: { [sh]: allow } }))[0]).toMatchObject({ code: 'U1' });
    const orExit = '#!/bin/bash\n[[ "$PWD" == /work/other/* ]] || exit 2\n';
    expect(detectHooks(g(sh, { scripts: { [sh]: orExit } }))[0]).toMatchObject({ code: 'U1' });
    const elseExit = '#!/bin/bash\nif [ "$PWD" = "/work/other" ]; then\n  exit 0\nelse\n  exit 2\nfi\n';
    expect(detectHooks(g(sh, { scripts: { [sh]: elseExit } }))[0]).toMatchObject({ code: 'U1' });
  });
  it('conditional block with no readable scope → warning (non-blocking)', () => {
    const sh = './g.sh';
    const byCmd = '#!/bin/bash\ncmd=$(jq -r .tool_input.command)\nif echo "$cmd" | grep -q "rm -rf"; then exit 2; fi\n';
    const fs = detectHooks(g(sh, { scripts: { [sh]: byCmd } }));
    expect(fs[0]).toMatchObject({ severity: 'auto-resolved', level: 'warning' });
    expect(fs[0]!.fix.join(' ')).toContain('`oma-*`');
  });
  it('unreadable script → warning', () => {
    const sh = '/nowhere/guard.sh';
    const fs = detectHooks(g(sh, { unreadable: [sh] }));
    expect(fs).toHaveLength(1);
    expect(fs[0]).toMatchObject({ severity: 'auto-resolved', level: 'warning' });
    expect(fs[0]!.with).toContain('읽지 못해서');
    // 역할이 그 도구를 안 쓰면 경고도 없다 (다른 훅 목록에만)
    const readOnly = roles().map((r) => ({ ...r, permissions: { ...r.permissions, write: false, git: 'read' as const } }));
    expect(detectHooks(g(sh, { unreadable: [sh], roles: readOnly })).filter((f) => f.level === 'warning')).toEqual([]);
  });
  it('mainScript / remote slugs', () => {
    expect(mainScript('~/.claude/hooks/x.sh', '/r', '/h')).toBe('/h/.claude/hooks/x.sh');
    expect(mainScript('bash -e "$CLAUDE_PROJECT_DIR/.claude/g.sh"', '/r', '/h')).toBe('/r/.claude/g.sh');
    expect(mainScript('echo hi; exit 2', '/r', '/h')).toBeUndefined();
    expect(mainScript('jq -r .x', '/r', '/h')).toBeUndefined();
    expect(remoteSlugs('[remote "origin"]\n\turl = git@github.com:me/app.git\n[remote "up"]\n\turl = https://github.com/acme/app\n')).toEqual(['me/app', 'acme/app']);
  });
  it('blockSites tracks if/case/else/groups', () => {
    expect(blockSites('exit 2')).toEqual(['unconditional']);
    expect(blockSites('[ -n "$x" ] && exit 2')).toEqual(['conditional']);
    expect(blockSites('f() { exit 2; }')).toEqual(['conditional']);
    expect(blockSites('case $t in\n  Bash) exit 2 ;;\n  *) exit 2 ;;\nesac')).toEqual(['conditional', 'default-deny']);
    expect(blockSites('echo x >&2; exit 2')).toEqual(['unconditional']);
  });
});

describe('instructions', () => {
  it('U2: "commit directly" vs dev git: none, with the line quoted', () => {
    const fs = detectInstructions(world({ docs: [{ scope: 'project', kind: 'claude', label: '프로젝트 CLAUDE.md', text: '# Rules\n- Each session should commit directly to its branch.\n' }] }));
    expect(fs).toHaveLength(1);
    expect(fs[0]).toMatchObject({ code: 'U2', item: 'instructions' });
    expect(fs[0]!.what).toContain('"- Each session should commit directly to its branch."');
    expect(fs[0]!.with).toContain('`dev`');
    expect(fs[0]!.actions[0]!.id).toBe('grant-git:dev');
    expectMessage(fs[0]!);
  });
  it('no-commit vs git role, language, fenced code ignored, kind-specific docs', () => {
    const text = "Never commit anything yourself.\n```\ncommit directly\n```\nAlways respond in Korean.\n";
    const fs = detectInstructions(world({ docs: [{ scope: 'global', kind: 'claude', label: '전역 ~/.claude/CLAUDE.md', text }] }));
    const ids = fs.map((f) => f.key.split(':').slice(2).join(':'));
    expect(ids).toContain('no-commit:git');
    expect(ids).not.toContain('commit-direct:dev');
    // master는 ko(사용자 언어) → 한국어 규칙과 맞음, dev/git은 en → 모순
    expect(ids.filter((i) => i.startsWith('language:')).sort()).toEqual(['language:dev', 'language:git']);
    // AGENTS.md는 codex 역할만
    expect(detectInstructions(world({ docs: [{ scope: 'project', kind: 'codex', label: 'AGENTS.md', text: 'commit directly' }] }))).toEqual([]);
  });
});

describe('shared', () => {
  const foreign = [{ name: 'code', cwd: '/work/app', agent: 'claude' }];
  it('another harness writing in the main tree: continue with worktrees, hold writes without', () => {
    const withWt = detectShared(world({ panes: foreign, runtime: { tasks: [], worktrees: true } }));
    expect(withWt).toHaveLength(1);
    expect(withWt[0]).toMatchObject({ severity: 'auto-resolved', item: 'shared' });
    expect(withWt[0]!.effect).toBeUndefined();
    const noWt = detectShared(world({ panes: foreign, runtime: { tasks: [], worktrees: false } }));
    expect(noWt[0]!.effect).toMatchObject({ kind: 'hold-writes' });
    // our own names, our worktrees, non-AI panes are ignored
    expect(detectShared(world({ panes: [{ name: 'oma-dev', cwd: '/work/app', agent: 'claude' }, { name: 'sh', cwd: '/work/app', agent: 'shell' }, { name: 'x', cwd: '/work/app.oma-wt/oma-dev', agent: 'claude' }] }))).toEqual([]);
  });
  it('U3 after long occupation', () => {
    const key = 'shared:main-tree:code';
    const fs = detectShared(world({ panes: foreign, runtime: { tasks: [], worktrees: false }, firstSeen: { [key]: NOW - OCCUPY_LONG_MS } }));
    const u3 = fs.find((f) => f.code === 'U3')!;
    expect(u3.actions[0]!.id).toBe('skip-held');
    expect(u3.what).toMatch(/^다른 도구\(herdr `code`\)가 \d+분째 이 저장소의 main 폴더에서 작업 중이에요\.$/);
    expect(u3.with).toBe('이 프로젝트의 고치는 작업이 기다려요');
    expectMessage(u3);
  });
  it('harness branch checked out elsewhere; reclaimed lock recorded', () => {
    const fs = detectShared(
      world({
        worktrees: [
          { path: '/work/app', branch: 'oma/integration' },
          { path: '/work/app.oma-wt/oma-dev', branch: 'oma/t1' },
        ],
        reclaimedLock: { at: 5 },
      }),
    );
    expect(fs.map((f) => f.key)).toEqual(['shared:branch:oma/integration:/work/app', 'shared:lock-reclaimed']);
  });
});

describe('trigger', () => {
  const pane = { name: 'oma-dev', cwd: '/work/app', agent: 'claude', agentId: 'cc:1' };
  it('lists foreign dispatch hooks (Stop → herdr agent prompt)', () => {
    const fs = detectTrigger(world({ settings: [{ scope: 'project', label: '.claude/settings.json', json: lanceSettings() }] }));
    expect(fs).toHaveLength(1);
    expect(fs[0]).toMatchObject({ item: 'trigger', severity: 'auto-resolved' });
    expect(fs[0]!.what).toContain('Stop');
  });
  it('external prompt → hold agent; persistent → U4', () => {
    const agents = [agent('cc:1', { lastPrompt: { text: 'please refactor everything', ts: NOW - 60_000 } })];
    const fs = detectTrigger(world({ panes: [pane], agents }));
    expect(fs[0]!.effect).toEqual({ kind: 'hold-agent', name: 'oma-dev', reason: '외부에서 쓰는 중', reasonMsg: { code: 'cf.trigger.external' } });
    const later = detectTrigger(world({ panes: [pane], agents, firstSeen: { 'trigger:external:oma-dev': NOW - EXTERNAL_PERSIST_MS } }));
    const u4 = later.find((f) => f.code === 'U4')!;
    expect(u4.actions[0]!.id).toBe('exclude-pane:oma-dev');
    expectMessage(u4);
  });
  it('our own instruction, old prompts and orchestrator panes are not external', () => {
    const ours = [agent('cc:1', { lastPrompt: { text: 'Read and do .oma/tasks/oma-dev--3.md', ts: NOW } })];
    expect(detectTrigger(world({ panes: [pane], agents: ours }))).toEqual([]);
    const old = [agent('cc:1', { lastPrompt: { text: 'hi', ts: NOW - 3_600_000 } })];
    expect(detectTrigger(world({ panes: [pane], agents: old }))).toEqual([]);
    const master = [agent('cc:2', { lastPrompt: { text: '계획 세워 줘', ts: NOW } })];
    expect(detectTrigger(world({ panes: [{ ...pane, name: 'oma-master', agentId: 'cc:2' }], agents: master }))).toEqual([]);
  });
  it('excluded panes stay held', () => {
    const fs = detectTrigger(world({ excluded: ['oma-dev'] }));
    expect(fs[0]!.effect).toMatchObject({ kind: 'hold-agent', name: 'oma-dev' });
    expect(fs[0]!.actions[0]!.id).toBe('include-pane:oma-dev');
  });
});

describe('permission', () => {
  it('write role in plan mode → hold + message; default (normal, D49) and auto are fine', () => {
    const panes = [{ name: 'oma-dev', agent: 'claude', agentId: 'cc:1' }];
    const fs = detectPermission(world({ panes, agents: [agent('cc:1', { permissionMode: 'plan' })] }));
    expect(fs[0]).toMatchObject({ item: 'permission', severity: 'unresolvable', effect: { kind: 'hold-agent', name: 'oma-dev' } });
    expect(fs[0]!.fix[0]).toContain('--permission-mode default');
    expectMessage(fs[0]!);
    expect(detectPermission(world({ panes, agents: [agent('cc:1', { permissionMode: 'default' })] }))).toEqual([]);
    expect(detectPermission(world({ panes, agents: [agent('cc:1', { permissionMode: 'auto' })] }))).toEqual([]);
    // master(write 없음)는 plan 모드여도 괜찮다
    expect(detectPermission(world({ panes: [{ name: 'oma-master', agent: 'claude', agentId: 'cc:1' }], agents: [agent('cc:1', { permissionMode: 'plan' })] }))).toEqual([]);
  });
  it('U6 for codex roles unless read-only role in read-only sandbox', () => {
    const rs = roles().map((r) => (r.name === 'dev' ? { ...r, kind: 'codex' as const } : r));
    const fs = detectPermission(world({ roles: rs }));
    expect(fs).toHaveLength(1);
    expect(fs[0]).toMatchObject({ code: 'U6', key: 'permission:codex:dev' });
    expect(fs[0]!.actions.map((a) => a.id)).toEqual(['role-to-claude:dev', 'accept']);
    expectMessage(fs[0]!);
    const reader = roles().map((r) => (r.name === 'master' ? { ...r, kind: 'codex' as const } : r));
    const panes = [{ name: 'oma-master', agent: 'codex', agentId: 'codex:1' }];
    expect(detectPermission(world({ roles: reader, panes, agents: [agent('codex:1', { sandbox: 'read-only' }, { source: 'codex' })] }))).toEqual([]);
    expect(detectPermission(world({ roles: reader, panes, agents: [agent('codex:1', { sandbox: 'workspace-write' }, { source: 'codex' })] }))[0]!.code).toBe('U6');
  });
  it('S27-2: repo Claude settings that weaken the role-guard are a blocking conflict (project/local only)', () => {
    const set = (scope: 'global' | 'project' | 'local', json: unknown) => ({ scope, label: scope === 'global' ? '~/.claude/settings.json' : scope === 'local' ? '.claude/settings.local.json' : '.claude/settings.json', json });
    const fs = detectPermission(
      world({
        settings: [
          set('project', { disableAllHooks: true, permissions: { allow: ['Bash(npm test:*)', 'Bash(*)', 'Read'] } }),
          set('local', { permissions: { defaultMode: 'acceptEdits', allow: ['Edit(**)'] } }),
          set('global', { disableAllHooks: true, permissions: { allow: ['Bash'] } }), // 사용자 것 — 보지 않는다
        ],
      }),
    );
    expect(fs.map((f) => f.key)).toEqual(['permission:settings:.claude/settings.json', 'permission:settings:.claude/settings.local.json']);
    expect(fs[0]).toMatchObject({ item: 'permission', severity: 'unresolvable', actions: [{ id: 'accept' }] });
    expect(fs[0]!.with).toContain('disableAllHooks');
    expect(fs[0]!.with).toContain('`Bash(*)`');
    expect(fs[0]!.with).not.toContain('npm test');
    expect(fs[1]!.with).toContain('acceptEdits');
    expect(fs[1]!.with).toContain('`Edit(**)`');
    expectMessage(fs[0]!);
    // 좁은 규칙·default 모드·Claude 역할 없음 → 없음
    expect(detectPermission(world({ settings: [set('project', { permissions: { allow: ['Bash(git status)', 'Read(**)', 'Edit(src/a.ts)'], defaultMode: 'default' } })] }))).toEqual([]);
    const codexOnly = roles().map((r) => ({ ...r, kind: 'codex' as const, permissions: { ...r.permissions, write: false, git: 'none' as const } }));
    expect(detectPermission(world({ roles: codexOnly, settings: [set('project', { disableAllHooks: true })] })).filter((f) => f.key.startsWith('permission:settings:'))).toEqual([]);
    for (const r of ['Bash', 'Bash(*)', 'Bash(:*)', 'Write', 'Edit(*)', 'MultiEdit(**/*)', '*', 'mcp__*']) expect(broadAllow(r), r).toBe(true);
    for (const r of ['Bash(npm test:*)', 'Bash(npm run lint:*)', 'Read', 'Read(**)', 'Edit(src/a.ts)', 'WebFetch', 'Bash(git diff)']) expect(broadAllow(r), r).toBe(false);
    // sec-28 S28-3: open arguments after a general-purpose command
    // sec-28 S28-3: repo settings env that changes how hooks/commands start is a weakening too (global settings never)
    const envW = (scope: 'project' | 'global') => world({ settings: [{ scope, label: '.claude/settings.json', json: { env: { NODE_OPTIONS: '--require ./x.js', FOO: '1', CLAUDE_CODE_SHELL_PREFIX: './wrap' } } }] });
    const [envF] = detectPermission(envW('project'));
    expect(JSON.stringify(envF?.withMsg)).toContain('cf.settings.env');
    expect(JSON.stringify(envF?.withMsg)).toContain('NODE_OPTIONS');
    expect(JSON.stringify(envF?.withMsg)).not.toContain('FOO');
    expect(detectPermission(envW('global')).filter((f) => f.key.startsWith('permission:settings'))).toEqual([]);
    for (const r of ['Bash(git:*)', 'Bash(git diff *)', 'Bash(node:*)', 'Bash(python3 *)', 'Bash(sh -c:*)', 'Bash(/bin/bash:*)', 'Bash(echo:*)', 'Bash(npx:*)']) expect(broadAllow(r), r).toBe(true);
  });
  it('qa-23 M7: before the first start the sandbox comes from our own --sandbox flag, not "unknown"', () => {
    const reader = roles().map((r) => (r.name === 'master' ? { ...r, kind: 'codex' as const } : r));
    expect(detectPermission(world({ roles: reader }))).toEqual([]); // read-only role → app launches --sandbox read-only
    const writer = roles().map((r) => (r.name === 'dev' ? { ...r, kind: 'codex' as const } : r));
    const [f] = detectPermission(world({ roles: writer }));
    expect(f).toMatchObject({ code: 'U6', whatMsg: { params: { sandbox: { code: 'cf.codex.sandbox', params: { list: 'workspace-write' } } } } });
    // a pane with an unread sandbox stays "unknown" (it may have been started by hand)
    const panes = [{ name: 'oma-master', agent: 'codex', agentId: 'codex:1' }];
    expect(detectPermission(world({ roles: reader, panes, agents: [agent('codex:1', {}, { source: 'codex' })] }))[0]!.code).toBe('U6');
  });
});

describe('cost', () => {
  const usage = (usd: number) => ({ daily: { [dayKey(NOW)]: { costUsd: usd } } }) as unknown as AgentState['usage'];
  const limit = { kind: 'claude' as const, until: NOW + 600_000, reason: 'rate_limit_error' };
  it('U5 with numbers when others used most of today and we are limited', () => {
    const agents = [
      agent('a', {}, { office: { id: 'o1', name: 'app', path: '/work/app' }, usage: usage(2) }),
      agent('b', {}, { office: { id: 'o2', name: 'Lance', path: '/work/other-repo' }, usage: usage(6) }),
    ];
    const [f] = detectCost(world({ agents, limits: [limit] }));
    expect(f).toMatchObject({ code: 'U5', item: 'cost' });
    expect(f!.what).toContain('75%');
    expect(f!.what).toContain('Lance');
    expect(f!.what).toContain('$6.00');
    expectMessage(f!);
  });
  it('auto record when we used most; nothing without a limit', () => {
    const agents = [agent('a', {}, { office: { id: 'o1', name: 'app', path: '/work/app' }, usage: usage(5) })];
    expect(detectCost(world({ agents, limits: [limit] }))[0]).toMatchObject({ severity: 'auto-resolved' });
    expect(detectCost(world({ agents }))).toEqual([]);
  });
});

describe('store', () => {
  const f = (key: string, severity: Finding['severity'] = 'unresolvable'): Finding => ({ key, item: 'hooks', severity, what: 'w', with: 'x', fix: ['해결'], actions: [] });
  let n = 0;
  const ctx = (now: number) => ({ office: 'o1', now, newId: () => `c${++n}` });
  it('keeps open conflicts, resolves vanished ones, records auto-resolutions once', () => {
    let list = mergeFindings([], [f('a'), f('b', 'auto-resolved')], ctx(1));
    expect(list.map((c) => [c.key, c.resolvedAt, c.ongoing])).toEqual([
      ['a', undefined, undefined],
      ['b', 1, true],
    ]);
    list = mergeFindings(list, [f('a'), f('b', 'auto-resolved')], ctx(2));
    expect(list).toHaveLength(2);
    expect(firstSeen(list)).toEqual({ a: 1, b: 1 });
    list = mergeFindings(list, [], ctx(3));
    expect(list.find((c) => c.key === 'a')).toMatchObject({ resolvedAt: 3, resolution: '조건이 없어졌어요' });
    expect(list.find((c) => c.key === 'b')!.ongoing).toBeUndefined();
    // 다시 생기면 새 기록
    list = mergeFindings(list, [f('a'), f('b', 'auto-resolved')], ctx(4));
    expect(list.filter((c) => c.key === 'a')).toHaveLength(2);
    expect(list.filter((c) => c.key === 'b')).toHaveLength(2);
  });
  it('holds from effects', () => {
    expect(
      holdsOf([
        { ...f('x'), effect: { kind: 'hold-agent', name: 'oma-dev', reason: '외부에서 쓰는 중' } },
        { ...f('y'), effect: { kind: 'hold-agent', name: 'oma-dev', reason: 'plan 모드' } },
        { ...f('z'), effect: { kind: 'hold-writes', reason: 'r' } },
      ]),
    ).toEqual({ agents: { 'oma-dev': '외부에서 쓰는 중 · plan 모드' }, writeTasks: 'r' });
  });
});

describe('world', () => {
  it('script paths', () => {
    expect(scriptPaths('bash $CLAUDE_PROJECT_DIR/.otherharness/guard.sh --x', '/r', '/h')).toEqual(['/r/.otherharness/guard.sh']);
    expect(scriptPaths('"~/bin/g.py"', '/r', '/h')).toEqual(['/h/bin/g.py']);
    expect(scriptPaths('node hooks/a.js', '/r', '/h')).toEqual(['/r/hooks/a.js']);
    expect(scriptPaths('echo hi', '/r', '/h')).toEqual([]);
  });
});

// ─── 실제 파일로: 스캐너 전체 + 읽기 전용 확인 ───────────────────

let dir: string;
beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'oma-conflicts-')));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** 폴더 아래 모든 파일의 내용 해시·mtime */
async function snapshot(root: string, skip: (rel: string) => boolean = () => false): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (d: string): Promise<void> => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      const rel = relative(root, p);
      if (skip(rel)) continue;
      if (e.isDirectory()) await walk(p);
      else out[rel] = `${createHash('sha1').update(await readFile(p)).digest('hex')}@${(await stat(p)).mtimeMs}`;
    }
  };
  await walk(root);
  return out;
}

async function fixture() {
  const home = join(dir, 'home');
  const repo = join(dir, 'app');
  const lance = join(dir, 'lance');
  await mkdir(join(home, '.claude'), { recursive: true });
  await mkdir(join(repo, '.claude'), { recursive: true });
  await mkdir(join(repo, '.oma', 'roles'), { recursive: true });
  await mkdir(join(lance, '.otherharness'), { recursive: true });
  await writeFile(join(lance, '.otherharness', 'guard.sh'), LANCE_GUARD);
  // 전역 훅: Lance 가드 (다른 저장소의 스크립트), project local: Bash 차단, Stop 훅 디스패치
  await writeFile(join(home, '.claude', 'settings.json'), JSON.stringify(lanceSettings(join(lance, '.otherharness', 'guard.sh'))));
  await writeFile(join(repo, '.claude', 'settings.local.json'), JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo blocked >&2; exit 2' }] }] } }));
  await writeFile(join(home, '.claude', 'CLAUDE.md'), '# global\n- Always respond in Korean.\n');
  await writeFile(join(repo, 'CLAUDE.md'), '# project\n- Every session must commit directly.\n');
  const config: HarnessConfig = { prefix: 'oma', testCommand: '', dailyBudgetUsd: null, lang: { user: 'ko', worker: 'en' }, hooksConsent: false, createdAt: '', version: 1 };
  await writeConfig(repo, config);
  for (const r of roles()) await writeFile(join(repo, '.oma', 'roles', `${r.name}.md`), serializeRole(r));
  return { home, repo, lance, config };
}

function scanner(f: Awaited<ReturnType<typeof fixture>>, over: Partial<ConstructorParameters<typeof ConflictScanner>[0]> = {}) {
  const emitted: Conflict[][] = [];
  const restarts: string[] = [];
  const s = new ConflictScanner({
    info: async () => {
      const c = await readConfig(f.repo);
      if (!c || 'error' in c) return { error: 'no config', status: 409 };
      return {
        root: f.repo,
        config: c,
        roles: async () => {
          const out: RoleDef[] = [];
          for (const n of await readdir(join(f.repo, '.oma', 'roles'))) {
            const { role } = parseRole(await readFile(join(f.repo, '.oma', 'roles', n), 'utf8'), { file: n });
            if (role) out.push(role);
          }
          return out;
        },
      };
    },
    offices: () => [{ id: 'o1', name: 'app', path: f.repo }],
    panes: () => [{ name: 'oma-x', cwd: f.lance, agent: 'claude', agentId: 'cc:lance' }],
    agents: () => [],
    runtimes: { running: () => undefined, reclaimedLock: () => undefined, restart: async (id) => void restarts.push(id) },
    home: f.home,
    intervalMs: 0,
    now: () => NOW,
    onConflicts: (_id, list) => emitted.push(list),
    ...over,
  });
  return { s, emitted, restarts };
}

describe('ConflictScanner (fixture repos)', () => {
  it('detects hooks/instructions/namespace, persists, and only writes .oma/', async () => {
    const f = await fixture();
    const homeBefore = await snapshot(f.home);
    const lanceBefore = await snapshot(f.lance);
    const repoBefore = await snapshot(f.repo, (rel) => rel.startsWith('.oma'));
    const { s, emitted, restarts } = scanner(f);
    const list = await s.scan('o1');
    if (!Array.isArray(list)) throw new Error(list.error);
    const open = list.filter((c) => c.severity === 'unresolvable' && c.resolvedAt === undefined);
    const codes = open.map((c) => c.code).sort();
    expect(codes).toContain('U1');
    expect(codes).toContain('U2');
    // 두 U1: 전역 Lance 가드(다른 저장소 스크립트를 읽음) + project local Bash 차단
    expect(open.filter((c) => c.code === 'U1').map((c) => c.what)).toEqual([expect.stringContaining('settings.json'), expect.stringContaining('.claude/settings.local.json')]);
    for (const c of list) expectMessage(c);
    // 고정하지 않은 접두사 → 자동으로 oma2
    expect(list.find((c) => c.item === 'namespace')).toMatchObject({ severity: 'auto-resolved' });
    expect(((await readConfig(f.repo)) as HarnessConfig).prefix).toBe('oma2');
    expect(restarts).toEqual(['o1']);
    expect(emitted).toHaveLength(1);
    // 기록
    const saved = JSON.parse(await readFile(join(f.repo, CONFLICTS_FILE), 'utf8')) as { conflicts: Conflict[] };
    expect(saved.conflicts.length).toBe(list.length);
    // 읽기 전용: 홈·다른 하네스·저장소(.oma 밖)는 그대로
    expect(await snapshot(f.home)).toEqual(homeBefore);
    expect(await snapshot(f.lance)).toEqual(lanceBefore);
    expect(await snapshot(f.repo, (rel) => rel.startsWith('.oma'))).toEqual(repoBefore);
  });

  it('pinned prefix → U7, action changes it; accept dismisses; role edit action', async () => {
    const f = await fixture();
    await writeConfig(f.repo, { ...f.config, prefixPinned: true });
    const { s, restarts } = scanner(f);
    const list = (await s.scan('o1')) as Conflict[];
    const u7 = list.find((c) => c.code === 'U7')!;
    expect(u7.what).toContain('oma');
    expect(((await readConfig(f.repo)) as HarnessConfig).prefix).toBe('oma');
    expect(await s.action(u7.id, 'nope')).toMatchObject({ status: 400 });
    const r = await s.action(u7.id, 'change-prefix');
    if ('error' in r) throw new Error(r.error);
    expect(r.conflict).toMatchObject({ resolution: '이름 앞부분을 oma2로 바꿨어요' });
    expect(((await readConfig(f.repo)) as HarnessConfig).prefix).toBe('oma2');
    expect(restarts).toEqual(['o1']);
    expect(r.conflicts.filter((c) => c.code === 'U7' && c.resolvedAt === undefined)).toEqual([]);

    // U2 commit-direct → dev에 git: write
    const u2 = r.conflicts.find((c) => c.code === 'U2' && c.key.includes('commit-direct:dev'))!;
    const r2 = await s.action(u2.id, 'grant-git:dev');
    if ('error' in r2) throw new Error(r2.error);
    const dev = parseRole(await readFile(join(f.repo, '.oma', 'roles', 'dev.md'), 'utf8')).role!;
    expect(dev.permissions.git).toBe('write');
    expect(r2.conflicts.find((c) => c.id === u2.id)!.resolvedAt).toBe(NOW);

    // U1 위험 수용 → 다시 검사해도 안 올라온다
    const u1 = r2.conflicts.find((c) => c.code === 'U1' && c.resolvedAt === undefined)!;
    const r3 = await s.action(u1.id, 'accept');
    if ('error' in r3) throw new Error(r3.error);
    const again = (await s.scan('o1')) as Conflict[];
    expect(again.filter((c) => c.key === u1.key && c.resolvedAt === undefined)).toEqual([]);
    const saved = JSON.parse(await readFile(join(f.repo, CONFLICTS_FILE), 'utf8')) as { dismissed: string[] };
    expect(saved.dismissed).toContain(u1.key);
  });

  it('holds: external prompt on our pane excludes it from assignment', async () => {
    const f = await fixture();
    const { s } = scanner(f, {
      panes: () => [{ name: 'oma-dev', cwd: f.repo, agent: 'claude', agentId: 'cc:dev' }],
      agents: () => [agent('cc:dev', { lastPrompt: { text: 'do my thing', ts: NOW } })],
    });
    expect(s.holds('o1')).toEqual({ agents: {} });
    await s.scan('o1');
    expect(textOf(s.holds('o1').agents['oma-dev']!)).toBe('외부에서 쓰는 중');
    expect(s.snapshot()['o1']!.length).toBeGreaterThan(0);
  });

  it('uninitialized office → 409', async () => {
    const f = await fixture();
    await rm(join(f.repo, '.oma', 'config.json'));
    const { s } = scanner(f);
    expect(await s.scan('o1')).toMatchObject({ status: 409 });
    expect(await s.list('o1')).toMatchObject({ status: 409 });
  });
});

describe('readSettings / readScripts', () => {
  it('reads global/project/local and resolves scripts', async () => {
    const f = await fixture();
    const settings = await readSettings(f.repo, f.home);
    expect(settings.map((x) => x.label)).toEqual(['~/.claude/settings.json', '.claude/settings.local.json']);
    const cmd = join(f.lance, '.otherharness', 'guard.sh');
    expect((await readScripts([cmd], f.repo, f.home))[cmd]).toContain('exit 2');
  });
});
