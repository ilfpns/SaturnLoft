/** 저장소 하나의 상태를 모은다 (읽기 전용 git/gh 호출만, GitRunner 경유) */
import { lstat, open, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { koText, type ChangeGroup, type GithubPr, type RepoBranch, type RepoCommit, type RepoCommitDetail, type RepoCommitFile, type RepoDiff, type RepoRemote, type RepoState, type RepoWorktree } from '@oma/shared';
import type { GitRunner } from './exec.ts';
import {
  attachNumstat,
  BRANCH_FORMAT,
  ghFailureReason,
  githubSlug,
  hasClaudeTrailer,
  LOG_FORMAT,
  parseBranches,
  parseGhPrs,
  parseGhRepo,
  parseGhRuns,
  parseLeftRight,
  parseLog,
  parseNumstatZ,
  parseRemotes,
  parseStatusV2,
  parseWorktrees,
  PR_FIELDS,
  redactUrl,
  RUN_FIELDS,
} from './parse.ts';

export const COMMIT_LIMIT = 30;
/** main 대비 ahead/behind를 계산할 최근 브랜치 수 */
export const BRANCH_LIMIT = 30;
export const DIFF_LIMIT = 200 * 1024;
/** 추적 안 된 파일의 줄 수를 셀 최대 크기 */
const UNTRACKED_COUNT_MAX = 512 * 1024;

export interface RepoDirs {
  root: string;
  gitDir: string;
  commonDir: string;
}

/** office.path가 git 최상위인지 확인하고 .git 폴더 위치를 얻는다. 아니면 undefined */
export async function resolveRepo(git: GitRunner, path: string): Promise<RepoDirs | undefined> {
  try {
    const out = await git.git(['rev-parse', '--show-toplevel', '--absolute-git-dir', '--git-common-dir'], { cwd: path });
    const [top, gitDir, common] = out.split('\n').map((s) => s.trim());
    if (!top || !gitDir || !common) return undefined;
    if (resolve(top) !== resolve(path)) return undefined;
    return { root: top, gitDir, commonDir: resolve(path, common) };
  } catch {
    return undefined;
  }
}

/** 갱신 사이에 재사용하는 값 (HEAD·브랜치가 그대로면 log·rev-list를 다시 부르지 않는다) */
export interface LocalCache {
  commitsFor?: string;
  commits?: RepoCommit[];
  /** `${기준 sha}..${브랜치 sha}` → ahead/behind */
  ab: Map<string, { ahead: number; behind: number }>;
  worktreesFor?: string;
  worktrees?: RepoWorktree[];
  remotes?: { at: number; map: Map<string, string>; originHead?: string };
}

export function newLocalCache(): LocalCache {
  return { ab: new Map() };
}

type Local = Omit<RepoState, 'officeId' | 'name' | 'path' | 'remote' | 'updatedAt'> & { remoteUrl?: string; slug?: string };

/** 로컬 정보: status, numstat, 브랜치, 커밋, worktree, 원격 URL */
export async function collectLocal(git: GitRunner, dirs: RepoDirs, cache: LocalCache, opts: { defaultBranch?: string; now: number }): Promise<Local> {
  const cwd = dirs.root;
  const run = (args: string[]) => git.git(args, { cwd });
  const [statusOut, unstagedOut, stagedOut, branchOut] = await Promise.all([
    run(['status', '--porcelain=v2', '--branch', '--show-stash', '-z']),
    run(['diff', '--numstat', '-z', '--no-ext-diff', '--no-textconv', '--no-color']),
    run(['diff', '--cached', '--numstat', '-z', '--no-ext-diff', '--no-textconv', '--no-color']).catch(() => ''),
    run(['for-each-ref', `--format=${BRANCH_FORMAT}`, '--sort=-committerdate', 'refs/heads']),
  ]);
  const st = parseStatusV2(statusOut);
  attachNumstat(st.changes, 'unstaged', parseNumstatZ(unstagedOut));
  attachNumstat(st.changes, 'staged', parseNumstatZ(stagedOut));
  await Promise.all(st.changes.filter((c) => c.group === 'untracked' && !c.path.endsWith('/')).map((c) => countUntracked(join(cwd, c.path), c)));

  // 원격 목록은 1분마다
  if (!cache.remotes || opts.now - cache.remotes.at > 60_000) {
    const map = parseRemotes(await run(['remote', '-v']).catch(() => ''));
    const originHead = map.has('origin') ? (await run(['rev-parse', '--abbrev-ref', 'origin/HEAD']).catch(() => '')).trim() : '';
    cache.remotes = { at: opts.now, map, ...(originHead && originHead !== 'origin/HEAD' ? { originHead: originHead.replace(/^origin\//, '') } : {}) };
  }
  const remoteUrl = cache.remotes.map.get('origin') ?? [...cache.remotes.map.values()][0];

  const branches = parseBranches(branchOut);
  const names = new Set(branches.map((b) => b.name));
  const defaultBranch =
    opts.defaultBranch ?? cache.remotes.originHead ?? (names.has('main') ? 'main' : names.has('master') ? 'master' : st.branch);

  // 커밋: HEAD가 바뀔 때만
  if (st.head && cache.commitsFor !== st.head) {
    cache.commits = parseLog(await run(['log', `-n${COMMIT_LIMIT}`, `--format=${LOG_FORMAT}`, '--numstat', '-z', '--no-ext-diff', '--no-textconv', '--no-color']));
    cache.commitsFor = st.head;
  }
  const commits = st.head ? (cache.commits ?? []) : [];

  // 기본 브랜치 대비 ahead/behind (최근 브랜치만, 캐시)
  const base = defaultBranch && names.has(defaultBranch) ? branches.find((b) => b.name === defaultBranch) : undefined;
  const recent = branches.slice(0, BRANCH_LIMIT);
  const used = new Set<string>();
  await Promise.all(
    recent.map(async (b: RepoBranch) => {
      if (!base || b.name === base.name) return;
      const key = `${base.sha}..${b.sha}`;
      used.add(key);
      let ab = cache.ab.get(key);
      if (!ab) {
        const lr = parseLeftRight(await run(['rev-list', '--left-right', '--count', `${base.sha}...${b.sha}`]).catch(() => ''));
        if (!lr) return;
        ab = { behind: lr.left, ahead: lr.right };
        cache.ab.set(key, ab);
      }
      b.aheadMain = ab.ahead;
      b.behindMain = ab.behind;
    }),
  );
  for (const k of cache.ab.keys()) if (!used.has(k)) cache.ab.delete(k);

  // worktree: 브랜치 상태가 바뀔 때만
  const sig = branchOut;
  if (cache.worktreesFor !== sig) {
    cache.worktrees = parseWorktrees(await run(['worktree', 'list', '--porcelain']).catch(() => ''), dirs.root);
    cache.worktreesFor = sig;
  }

  const out: Local = {
    ok: true,
    detached: st.detached,
    changes: st.changes,
    stashCount: st.stashCount,
    branches: recent,
    worktrees: cache.worktrees ?? [],
    commits,
  };
  if (st.branch) out.branch = st.branch;
  if (st.head) out.head = st.head;
  if (st.upstream) out.upstream = st.upstream;
  if (st.ahead !== undefined) out.ahead = st.ahead;
  if (st.behind !== undefined) out.behind = st.behind;
  if (defaultBranch) out.defaultBranch = defaultBranch;
  const fetchTs = await mtime(join(dirs.commonDir, 'FETCH_HEAD'));
  if (fetchTs !== undefined) out.lastFetchTs = fetchTs;
  if (remoteUrl) {
    out.remoteUrl = redactUrl(remoteUrl);
    const slug = githubSlug(remoteUrl);
    if (slug) out.slug = slug;
  }
  return out;
}

async function mtime(p: string): Promise<number | undefined> {
  try {
    return (await stat(p)).mtimeMs;
  } catch {
    return undefined;
  }
}

/** 추적 안 된 텍스트 파일은 줄 수를 +로 센다 (바이너리면 binary) */
async function countUntracked(file: string, c: { added?: number; binary?: boolean }): Promise<void> {
  try {
    const s = await lstat(file);
    if (!s.isFile() || s.size > UNTRACKED_COUNT_MAX) return;
    const buf = await readLimited(file, s.size);
    if (buf.subarray(0, 8000).includes(0)) {
      c.binary = true;
      return;
    }
    const text = buf.toString('utf8');
    c.added = text.length === 0 ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
  } catch {
    // 사라졌거나 읽을 수 없음
  }
}

async function readLimited(file: string, size: number): Promise<Buffer> {
  const fh = await open(file, 'r');
  try {
    const buf = Buffer.alloc(Math.min(size, UNTRACKED_COUNT_MAX));
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

// ─── GitHub ─────────────────────────────────────────────────

/** GitHub 정보: 저장소, 열린 PR, 현재 브랜치 PR, 최근 워크플로 실행 5개 */
export async function collectGithub(git: GitRunner, root: string, slug: string, branch: string | undefined, now: number): Promise<RepoRemote> {
  const gh = (args: string[]) => git.gh(args, { cwd: root });
  try {
    const [repoOut, prOut, runOut] = await Promise.all([
      gh(['repo', 'view', slug, '--json', 'nameWithOwner,url,defaultBranchRef']),
      gh(['pr', 'list', '--repo', slug, '--state', 'open', '--limit', '30', '--json', PR_FIELDS]),
      gh(['run', 'list', '--repo', slug, '--limit', '5', '--json', RUN_FIELDS]),
    ]);
    const info = parseGhRepo(repoOut);
    const prs = parseGhPrs(prOut);
    let currentPr: GithubPr | undefined = branch ? prs.find((p) => p.branch === branch) : undefined;
    if (!currentPr && branch && branch !== info?.defaultBranch) {
      const mine = parseGhPrs(await gh(['pr', 'list', '--repo', slug, '--head', branch, '--state', 'all', '--limit', '1', '--json', PR_FIELDS]));
      currentPr = mine[0];
    }
    const remote: RepoRemote = {
      provider: 'github',
      available: true,
      repo: info?.repo ?? slug,
      url: info?.url ?? `https://github.com/${slug}`,
      defaultBranch: info?.defaultBranch ?? 'main',
      prs,
      runs: parseGhRuns(runOut),
      fetchedAt: now,
    };
    if (currentPr) remote.currentPr = currentPr;
    return remote;
  } catch (err) {
    const reasonMsg = ghFailureReason(err as { code?: unknown; stderr?: string; message?: string });
    return { provider: 'github', available: false, reason: koText(reasonMsg), reasonMsg, repo: slug, url: `https://github.com/${slug}` };
  }
}

// ─── diff / commit 상세 ──────────────────────────────────────

function clip(text: string): { text: string; truncated: boolean } {
  if (Buffer.byteLength(text) <= DIFF_LIMIT) return { text, truncated: false };
  return { text: Buffer.from(text).subarray(0, DIFF_LIMIT).toString('utf8').replace(/\n[^\n]*$/, '\n'), truncated: true };
}

/**
 * 변경 파일 하나의 diff. path·group은 호출하는 쪽이 현재 변경 목록에서 찾은 값이어야 한다 (사용자 입력 그대로 X).
 * 추적 안 된 파일은 git을 부르지 않고 파일을 읽어 + 줄로 만든다.
 */
export async function fileDiff(git: GitRunner, root: string, change: { path: string; group: ChangeGroup; binary?: boolean }): Promise<RepoDiff> {
  const base: RepoDiff = { path: change.path, group: change.group, binary: !!change.binary, truncated: false, diff: '' };
  if (change.binary) return base;
  if (change.group === 'untracked') {
    if (change.path.endsWith('/')) return base;
    const file = join(root, change.path);
    try {
      // lstat: an untracked symlink must not show its target's content (may point outside the repo); FIFOs would hang
      const s = await lstat(file);
      if (!s.isFile()) return base;
      const buf = await readFileLimited(file, s.size);
      if (buf.subarray(0, 8000).includes(0)) return { ...base, binary: true };
      const text = buf.toString('utf8');
      const lines = text.split('\n');
      if (text.endsWith('\n')) lines.pop();
      const body = `--- /dev/null\n+++ b/${change.path}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join('\n')}\n`;
      const c = clip(body);
      return { ...base, diff: c.text, truncated: c.truncated || s.size > DIFF_LIMIT };
    } catch {
      return base;
    }
  }
  const args = ['diff', '--no-color', '--no-ext-diff', '--no-textconv'];
  if (change.group === 'staged') args.push('--cached');
  args.push('--', change.path);
  const out = await git.git(args, { cwd: root, maxBuffer: 32 * 1024 * 1024 });
  if (/^Binary files .* differ$/m.test(out) && !/^@@/m.test(out)) return { ...base, binary: true };
  const c = clip(out);
  return { ...base, diff: c.text, truncated: c.truncated };
}

async function readFileLimited(file: string, size: number): Promise<Buffer> {
  const fh = await open(file, 'r');
  try {
    const buf = Buffer.alloc(Math.min(size, DIFF_LIMIT + 1));
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

const DETAIL_FORMAT = '%H%x00%h%x00%P%x00%an%x00%ae%x00%ct%x00%D%x00%s%x00%B%x1e';

/**
 * Commits reachable from HEAD whose committer time is in [since, until) (epoch ms). Read-only, fixed argv
 * (rev-list --count with numeric @timestamps). undefined when git fails — the caller then shows no comparison.
 */
export async function commitCount(git: GitRunner, root: string, since: number, until: number): Promise<number | undefined> {
  const sec = (ms: number) => Math.floor(ms / 1000);
  try {
    const out = await git.git(['rev-list', '--count', `--since=@${sec(since)}`, `--until=@${sec(until) - 1}`, 'HEAD'], { cwd: root });
    const n = Number.parseInt(out.trim(), 10);
    return Number.isFinite(n) && n >= 0 ? n : undefined;
  } catch {
    return undefined;
  }
}

/** 커밋 상세 (sha는 호출하는 쪽에서 16진수로 검증) */
export async function commitDetail(git: GitRunner, root: string, sha: string, webUrl?: string): Promise<RepoCommitDetail | undefined> {
  const run = (args: string[]) => git.git(args, { cwd: root, maxBuffer: 32 * 1024 * 1024 });
  let head: string;
  try {
    head = await run(['show', '-s', `--format=${DETAIL_FORMAT}`, `${sha}^{commit}`]);
  } catch {
    return undefined;
  }
  const [meta = ''] = head.split('\x1e');
  const f = meta.split('\0');
  if (f.length < 9) return undefined;
  const [full, short, parents, author, email, ct, refs, subject, body] = f as [string, string, string, string, string, string, string, string, string];
  const [numOut, patchOut] = await Promise.all([
    run(['show', '--format=', '--numstat', '-z', '--no-ext-diff', '--no-textconv', '--no-color', full]),
    run(['show', '--format=', '--patch', '--no-ext-diff', '--no-textconv', '--no-color', full]),
  ]);
  const files: RepoCommitFile[] = parseNumstatZ(numOut).map((n) => ({
    path: n.path,
    ...(n.binary ? { binary: true } : { added: n.added ?? 0, deleted: n.deleted ?? 0 }),
  }));
  const p = clip(patchOut);
  const d: RepoCommitDetail = {
    sha: full,
    short,
    subject,
    author,
    email,
    ts: Number(ct) * 1000,
    parents: parents ? parents.split(' ').filter(Boolean) : [],
    claude: hasClaudeTrailer(body),
    body: body.trim(),
    files,
    patch: p.text,
    truncated: p.truncated,
    stats: { files: files.length, added: files.reduce((s, x) => s + (x.added ?? 0), 0), deleted: files.reduce((s, x) => s + (x.deleted ?? 0), 0) },
  };
  const refList = refs.split(', ').map((r) => r.trim()).filter(Boolean);
  if (refList.length) d.refs = refList;
  if (webUrl) d.url = `${webUrl}/commit/${full}`;
  return d;
}
