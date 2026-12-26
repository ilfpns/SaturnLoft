import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import { LOUNGE_OFFICE, type AgentOffice, type AgentState } from '@oma/shared';

type AgentLike = Pick<AgentState, 'id' | 'meta'>;

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

export function officeId(key: string): string {
  return `o-${createHash('sha1').update(key).digest('hex').slice(0, 10)}`;
}

/** 에이전트의 작업 폴더: meta.cwd, 없으면 herdr pane의 cwd */
export function agentCwd(a: AgentLike): string | undefined {
  const h = a.meta?.herdr;
  return str(a.meta?.cwd) ?? (typeof h === 'object' && h !== null ? str((h as { cwd?: unknown }).cwd) : undefined);
}

/**
 * 에이전트의 오피스 (순수 함수):
 * 1. 서브에이전트(meta.parent)는 부모의 오피스
 * 2. meta.office(문자열)로 직접 지정했으면 그 이름의 오피스 (웹훅 등 외부 에이전트)
 * 3. 작업 폴더가 있으면 그 git 최상위 폴더(아니면 폴더 그대로)
 * 4. 아무것도 없으면 공용 라운지
 */
export function officeFor(
  a: AgentLike,
  parentLookup: (id: string) => AgentLike | undefined,
  gitRootLookup: (cwd: string) => string | undefined,
  depth = 0,
): AgentOffice {
  const parentId = str(a.meta?.parent);
  if (parentId && parentId !== a.id && depth < 5) {
    const parent = parentLookup(parentId);
    if (parent) return officeFor(parent, parentLookup, gitRootLookup, depth + 1);
  }
  const named = str(a.meta?.office);
  if (named) return { id: officeId(`name:${named}`), name: named, path: '' };
  const cwd = agentCwd(a);
  if (cwd) {
    const root = gitRootLookup(cwd) ?? cwd;
    return { id: officeId(root), name: basename(root) || root, path: root };
  }
  return LOUNGE_OFFICE;
}

/**
 * `git -C <cwd> rev-parse --show-toplevel` 결과를 경로별로 캐시한다. git이 아니거나 실패하면 undefined.
 * 에이전트마다 cwd가 몇 개 안 되고 결과가 바뀌지 않아 동기 호출(1초 제한)로 한 번만 묻는다.
 */
export function createGitRootLookup(run: (cwd: string) => string | undefined = runGit): (cwd: string) => string | undefined {
  const cache = new Map<string, string | undefined>();
  return (cwd) => {
    if (cache.has(cwd)) return cache.get(cwd);
    const root = run(cwd);
    cache.set(cwd, root);
    return root;
  };
}

function runGit(cwd: string): string | undefined {
  try {
    const out = execFileSync('git', ['-C', cwd, 'rev-parse', '--show-toplevel'], {
      timeout: 1000,
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf8',
    }).trim();
    return out || undefined;
  } catch {
    return undefined;
  }
}
