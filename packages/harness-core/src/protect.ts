import type { RoleDef } from '@oma/shared';
import { globMatch, globsMatch, sampleOf } from './glob.ts';

/**
 * 보호 경로 P1 — 항상 금지 (sec-25 S25-5, plan-14 §2.3 D101): 에이전트 지시·하네스·CI·도구 설정, 테스트 명령 밖에서 코드를 돌리는 것, git 내부.
 * role-guard가 쓰기를 막고, owns에 넣으면 오류, 게이트에서 바뀌면 실패 (자동 머지 없음).
 * 비교는 NFC + 소문자 (APFS는 대소문자를 가리지 않는다)
 */
export const PROTECTED_PATHS: readonly string[] = [
  // git 내부 (훅·config → 테스트 게이트와 git 작업에서 코드 실행; worktree의 `.git` 파일 포함)
  '.git/**',
  '**/.git/**',
  '.oma/**',
  '**/.claude/**',
  '**/.codex/**',
  '.cursor/**',
  '**/CLAUDE.md',
  '**/AGENTS.md',
  // sec-27 S27-4: the other instruction files Claude Code / Codex load (local memory, Codex override)
  '**/CLAUDE.local.md',
  '**/AGENTS.override.md',
  '.github/**',
  '.gitattributes',
  '.gitmodules',
  '.husky/**',
  // sec-27 S27-4: commit-hook frameworks read their config from the working tree → code runs on the harness's own commits (same class as .husky)
  '.pre-commit-config.yaml',
  '{.,}lefthook{,-local}.{yml,yaml,json,jsonc,toml}',
  '.envrc',
  '.vscode/**',
  '.idea/**',
  '.npmrc',
  '**/.npmrc',
  '.mcp.json',
  '.pnpmfile.cjs',
  '.yarnrc*',
];

/**
 * 보호 경로 P2 — 사용자 확인 (D101): Task owns에 그 파일 이름이 **정확히** 있을 때만 쓰기 허용 (glob 불가).
 * 게이트에서는 실패가 아니라 사용자 확인 대기 (`protected-review`), 자동 머지 없음
 */
export const GATED_PATHS: readonly string[] = [
  '**/package.json',
  // 잠금 파일·워크스페이스 (S27-7): resolution·integrity를 바꾸면 다음 설치가 다른 tarball을 받는다. 보통 Bash로 바뀌니 게이트가 중요
  '**/pnpm-lock.yaml',
  '**/package-lock.json',
  '**/yarn.lock',
  '**/bun.lock',
  '**/bun.lockb',
  '**/pnpm-workspace.yaml',
];

/** 경로 비교용: NFC, 소문자, `./`·`\` 정리 */
export const foldPath = (p: string) => p.normalize('NFC').replace(/\\/g, '/').toLowerCase();

/** 저장소 기준 경로 정리 (앞 `./`, 끝 `/`, 겹친 `/`) + 접기 */
const foldRel = (p: string) => foldPath(p).trim().replace(/^(\.\/)+/, '').replace(/\/+$/, '').replace(/\/{2,}/g, '/');

/** 경로가 P1(금지)에 드나 */
export const isProtectedPath = (path: string) => PROTECTED_PATHS.some((g) => globMatch(foldPath(g), foldPath(path)));

/** 경로가 P2(사용자 확인)에 드나 — P1이 먼저 */
export const isGatedPath = (path: string) => !isProtectedPath(path) && GATED_PATHS.some((g) => globMatch(foldPath(g), foldPath(path)));

/** 보호 등급: P1 금지, P2 확인, 없음 */
export const protectionOf = (path: string): 'p1' | 'p2' | undefined => (isProtectedPath(path) ? 'p1' : isGatedPath(path) ? 'p2' : undefined);

/** glob이 P1 안을 가리키나 (대표 경로로 판정: `.github/**`, `CLAUDE.md`) */
export const isProtectedGlob = (glob: string) => !glob.trim().startsWith('!') && isProtectedPath(sampleOf(glob));

/** glob이 P2 안을 가리키나 (`package.json`, `packages/api/package.json`, `**\/package.json`) */
export const isGatedGlob = (glob: string) => !glob.trim().startsWith('!') && isGatedPath(sampleOf(glob));

/** owns 항목이 와일드카드 없는 정확한 파일 이름인가 (P2 허용 조건) */
export const isExactPath = (glob: string) => !glob.trim().startsWith('!') && !/[*?[{]/.test(glob) && foldRel(glob) !== '';

/** P2 파일이 owns에 정확한 이름으로 있나 */
export const ownsExactly = (owns: readonly string[] | undefined, path: string) => !!owns?.some((g) => isExactPath(g) && foldRel(g) === foldRel(path));

/** 목록(긍정 + `!`)에 맞나 — NFC·소문자 */
export const foldedMatch = (patterns: readonly string[], path: string) => globsMatch(patterns.map(foldPath), foldPath(path));

/** 저장소 전체를 가리키는 owns (`**`, `*`, `.`, `**\/*`) — 미리보기에 표시, 쓰기 병렬 1 (S25-6) */
export const isBroadGlob = (glob: string) => ['', '.', '*', '**', '**/*', './**', '/**'].includes(glob.trim().replace(/\/+$/, ''));

/**
 * 쓰기 허용 = owns(있으면) ∩ paths(있으면) − P1. 비면 쓰기 없음.
 * P2(`package.json`)는 owns에 그 파일이 정확히 있을 때만 (역할 paths와 무관 — release의 버전 올림, plan-14 §2.4)
 */
export function writeAllowed(path: string, opts: { owns?: readonly string[] | undefined; paths?: readonly string[] | undefined }): boolean {
  if (isProtectedPath(path)) return false;
  if (isGatedPath(path)) return ownsExactly(opts.owns, path);
  if (opts.owns?.length && !foldedMatch(opts.owns, path)) return false;
  if (opts.paths?.length && !foldedMatch(opts.paths, path)) return false;
  return true;
}

// ─── 권한 등급 (D91, S25-1): 한 줄이 아닌 묶음 ─────────────────────────

export type Capability = 'exec' | 'repo-write' | 'git-write' | 'external-tools' | 'new-provider' | 'dollar-runner' | 'bypass';

/** 실행(Bash·서버)이 필요한 역할 (카탈로그) */
const EXEC_ROLES = new Set(['qa', 'perf']);
/** 외부 도구(MCP: 메일·캘린더·Notion)를 쓰는 역할 — 자동 추가·항상 허용 대상 아님 (S25-9) */
const EXTERNAL_ROLES = new Set(['pm', 'biz']);

/** 역할의 권한 묶음. officeKinds = 오피스가 이미 쓰는 제공자(claude·codex) */
export function roleCapabilities(role: Pick<RoleDef, 'name' | 'kind' | 'permissions' | 'runner'>, officeKinds: readonly string[] = []): Set<Capability> {
  const c = new Set<Capability>();
  if (role.permissions.write) c.add('repo-write').add('exec');
  if (role.permissions.git === 'write') c.add('git-write').add('exec');
  if (EXEC_ROLES.has(role.name)) c.add('exec');
  if (EXTERNAL_ROLES.has(role.name)) c.add('external-tools');
  if (officeKinds.length && !officeKinds.includes(role.kind)) c.add('new-provider');
  return c;
}

/**
 * "항상 허용" 자동 추가 (D84 → D91): 순수 읽기 전용, 실행 없음, 이미 쓰는 제공자, 외부 도구 없음, $ runner 없음만.
 * 나머지(qa·perf·쓰기 역할·새 제공자·pm·biz)는 매번 묻는다. 강제(D90)가 들어가기 전에는 호출자가 꺼 둔다
 */
export const canAutoAdd = (role: Pick<RoleDef, 'name' | 'kind' | 'permissions' | 'runner'>, officeKinds: readonly string[]) => roleCapabilities(role, officeKinds).size === 0;

// ─── 모델 이름 (S25-16) ─────────────────────────────────────────────

/** 시작 인자로 들어가는 모델 이름: 글자·숫자로 시작, `-`로 시작하지 않음 (플래그 주입 방지) */
export const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/[\]-]{0,79}$/;
