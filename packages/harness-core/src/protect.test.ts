import { describe, expect, it } from 'vitest';
import { catalogRoles } from './catalog.ts';
import { presetRoles } from './presets.ts';
import { canAutoAdd, foldedMatch, isBroadGlob, isExactPath, isGatedGlob, isGatedPath, isProtectedGlob, isProtectedPath, MODEL_RE, ownsExactly, protectionOf, roleCapabilities, writeAllowed } from './protect.ts';
import { parseRole } from './roleFile.ts';

describe('protected paths (sec-25 S25-5)', () => {
  it('agent instructions, CI, package scripts, harness state — NFC + case-fold', () => {
    for (const p of ['CLAUDE.md', 'apps/web/CLAUDE.md', 'AGENTS.md', '.oma/roles/git.md', '.claude/settings.json', '.github/workflows/ci.yml', '.npmrc', '.husky/pre-commit', '.envrc', '.gitattributes', '.vscode/tasks.json'])
      expect(isProtectedPath(p), p).toBe(true);
    // D101 P1 추가: git 내부 (worktree의 `.git` 파일 포함), 하위 폴더 .claude/.codex, 도구 설정
    for (const p of ['.git/hooks/pre-commit', '.git/config', '.git', 'vendor/lib/.git/hooks/x', 'apps/web/.claude/settings.json', 'pkg/.codex/config.toml', '.mcp.json', '.pnpmfile.cjs', '.yarnrc', '.yarnrc.yml'])
      expect(protectionOf(p), p).toBe('p1');
    // sec-27 S27-4: other agent instruction files and commit-hook framework configs
    for (const p of ['CLAUDE.local.md', 'apps/web/CLAUDE.local.md', 'AGENTS.override.md', 'pkg/AGENTS.override.md', '.pre-commit-config.yaml', 'lefthook.yml', '.lefthook.yml', 'lefthook-local.yaml', '.lefthook-local.toml'])
      expect(protectionOf(p), p).toBe('p1');
    for (const p of ['docs/lefthook.yml.md', 'src/lefthook.ts', 'pre-commit-config.yaml']) expect(protectionOf(p), p).toBeUndefined();
    // APFS: 대소문자·정규화가 달라도 같은 파일
    for (const p of ['claude.md', 'Docs/Claude.MD', '.Claude/settings.json', '.GitHub/workflows/x.yml', '.GIT/config']) expect(isProtectedPath(p), p).toBe(true);
    for (const p of ['README.md', 'docs/guide.md', 'src/package-lock.ts', 'packages/api/src/x.ts', '.gitignore', 'src/git/x.ts', 'package.json']) expect(isProtectedPath(p), p).toBe(false);
    // P2: package.json (어느 폴더든, 대소문자)
    for (const p of ['package.json', 'packages/api/package.json', 'Package.JSON']) expect(protectionOf(p), p).toBe('p2');
    // S27-7: 잠금 파일·워크스페이스도 P2 (게이트만 — 훅은 정확한 owns가 있을 때만)
    for (const p of ['pnpm-lock.yaml', 'apps/web/package-lock.json', 'yarn.lock', 'bun.lock', 'bun.lockb', 'pnpm-workspace.yaml', 'PNPM-LOCK.YAML']) expect(protectionOf(p), p).toBe('p2');
    for (const p of ['pnpm-lock.yml', 'docs/yarn.lock.md', 'src/bun.ts']) expect(protectionOf(p), p).toBeUndefined();
    expect(writeAllowed('pnpm-lock.yaml', { owns: ['src/**'] })).toBe(false);
    expect(isGatedPath('.claude/package.json')).toBe(false); // P1이 먼저
    expect(protectionOf('.claude/package.json')).toBe('p1');
    expect(protectionOf('src/a.ts')).toBeUndefined();
    expect(isGatedGlob('**/package.json')).toBe(true);
    expect(isProtectedGlob('package.json')).toBe(false);
    expect(isProtectedGlob('.github/**')).toBe(true);
    expect(isProtectedGlob('**/*.md')).toBe(false); // docs: 보호 목록은 빼고 쓴다 (writeAllowed)
    expect(isBroadGlob('**')).toBe(true);
    expect(isBroadGlob('src/**')).toBe(false);
  });

  it('write rule = owns ∩ paths − protected, case-folded', () => {
    const docs = { paths: ['docs/**', '**/*.md', '!**/CLAUDE.md'] };
    expect(writeAllowed('docs/a.md', docs)).toBe(true);
    expect(writeAllowed('README.md', docs)).toBe(true);
    expect(writeAllowed('CLAUDE.md', docs)).toBe(false);
    expect(writeAllowed('AGENTS.md', docs)).toBe(false);
    expect(writeAllowed('src/a.ts', docs)).toBe(false);
    expect(writeAllowed('src/A.ts', { owns: ['src/a.ts'] })).toBe(true);
    expect(writeAllowed('src/b.ts', { owns: ['src/a.ts'], paths: ['src/**'] })).toBe(false);
    expect(writeAllowed('anything.ts', {})).toBe(true);
    // P2: owns에 정확한 파일 이름이 있을 때만, 역할 paths와 무관 (release = CHANGELOG.md만이어도 버전 올림)
    const release = { paths: ['CHANGELOG.md'] };
    expect(writeAllowed('package.json', { ...release, owns: ['CHANGELOG.md', 'package.json'] })).toBe(true);
    expect(writeAllowed('Package.json', { owns: ['./package.json'] })).toBe(true);
    expect(writeAllowed('packages/api/package.json', { owns: ['packages/api/package.json'] })).toBe(true);
    expect(writeAllowed('packages/api/package.json', { owns: ['package.json'] })).toBe(false);
    expect(writeAllowed('package.json', { owns: ['**/package.json'] })).toBe(false); // glob은 안 됨
    expect(writeAllowed('packages/api/package.json', { owns: ['packages/api/**'] })).toBe(false);
    expect(writeAllowed('package.json', {})).toBe(false); // owns 없는 예전 Task
    expect(writeAllowed('.git/hooks/pre-commit', {})).toBe(false);
    expect(writeAllowed('.git/config', { owns: ['.git/config'] })).toBe(false);
    expect(isExactPath('package.json')).toBe(true);
    expect(isExactPath('pkg/*.json')).toBe(false);
    expect(isExactPath('!package.json')).toBe(false);
    expect(ownsExactly(['a/b/', 'x'], 'A/B')).toBe(true);
    expect(foldedMatch(['Src/**'], 'src/x.ts')).toBe(true);
    const nfd = 'café.md';
    expect(foldedMatch(['café.md'], nfd)).toBe(true);
  });
});

describe('permission lattice (D91)', () => {
  it('always-allow auto-add only for pure read-only, no exec, known provider, no external tools', () => {
    const cat = Object.fromEntries(catalogRoles().map((r) => [r.name, r]));
    const kinds = ['claude'];
    expect(['planner', 'reviewer', 'security'].filter((n) => canAutoAdd(cat[n]!, kinds))).toEqual(['planner', 'reviewer', 'security']);
    expect(['qa', 'perf', 'pm', 'biz', 'docs', 'frontend', 'backend', 'db-migration', 'release', 'design'].filter((n) => canAutoAdd(cat[n]!, kinds))).toEqual([]);
    expect([...roleCapabilities(cat.qa!, kinds)]).toEqual(['exec']);
    expect(canAutoAdd({ ...cat.reviewer!, kind: 'codex' }, kinds)).toBe(false); // 새 제공자
    const [, dev, git] = presetRoles({ user: 'ko', worker: 'en' });
    expect([...roleCapabilities(dev!)].sort()).toEqual(['exec', 'repo-write']);
    expect(roleCapabilities(git!).has('git-write')).toBe(true);
  });
});

describe('role model name (S25-16)', () => {
  it('rejects flag-like or odd model names', () => {
    for (const ok of ['opus', 'sonnet', 'claude-opus-4-1', 'gpt-5.1-codex', 'anthropic/claude:latest', 'm[1m]']) expect(MODEL_RE.test(ok), ok).toBe(true);
    for (const bad of ['-p', '--dangerously-skip-permissions', '', 'a b', 'x;rm', 'a'.repeat(81)]) expect(MODEL_RE.test(bad), bad).toBe(false);
    const { issues } = parseRole('---\nname: x\nkind: claude\nmodel: "--dangerously-skip-permissions"\n---\n');
    expect(issues.map((i) => i.field)).toEqual(['model']);
  });
});
