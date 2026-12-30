import { randomBytes } from 'node:crypto';
import { mkdir, readdir, realpath, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { koText, msg, type Msg } from '@oma/shared';
import { CommandFailed } from '@oma/harness-core';

/**
 * 하네스 worktree·통합 브랜치 (H4, D12·D17).
 * - 쓰기 담당마다 `<repo부모>/<repo이름>.oma-wt/<담당>/` worktree 하나 (Task마다 `oma/<taskId>` 브랜치로 바꿔 쓴다)
 * - 통합 브랜치 `oma/integration` (없으면 기본 브랜치에서 만든다) + 머지 전용 worktree `.oma-wt/_integration/`
 * 모든 git 쓰기는 GitRunner 쓰기 화이트리스트(oma/* 브랜치·.oma-wt 경로만)를 거친다. push는 없다.
 */

/** GitRunner의 필요한 부분 (테스트에서 바꿀 수 있게) */
export interface GitPort {
  git(args: string[], opts: { cwd: string; timeoutMs?: number }): Promise<string>;
  gitWrite(args: string[], opts: { cwd: string; timeoutMs?: number }): Promise<string>;
}

export const INTEGRATION_BRANCH = 'oma/integration';
export const INTEGRATION_DIR = '_integration';

export const worktreesRoot = (root: string) => join(dirname(root), `${basename(root)}.oma-wt`);
export const agentWorktree = (root: string, agent: string) => join(worktreesRoot(root), agent);
/** 바뀐 항목 하나 (owns·보호 경로 게이트) */
export interface ChangedEntry {
  path: string;
  /** A M D T … */
  status: string;
  /** 심볼릭 링크면 링크 내용 */
  symlinkTarget?: string;
}

export const integrationWorktree = (root: string) => join(worktreesRoot(root), INTEGRATION_DIR);

/** sec-35 S35-1: branch names the harness keeps for itself (`oma/integration`, `oma/parked-*`, `oma/leftover-*`) — a task id never maps onto them */
const RESERVED_TASK_BRANCH = /^(?:integration|parked-.*|leftover-.*)$/i;

/** Task id → 브랜치 이름 (`oma/<id>`, 브랜치에 못 쓰는 글자는 `-`; 하네스 전용 이름이면 `oma/task-<id>`) */
export function taskBranch(taskId: string): string {
  const safe = taskId
    .replace(/[^\w.-]+/g, '-')
    .replace(/\.{2,}/g, '.')
    .replace(/^[-.]+|[-.]+$/g, '')
    .replace(/\.lock$/i, '-lock');
  const name = safe || 'task';
  return `oma/${RESERVED_TASK_BRANCH.test(name) ? `task-${name}` : name}`;
}

/**
 * qa-29 N5: git refused a merge because files in the folder would be overwritten (git runs with LC_ALL=C, so the text is stable).
 * untracked = a file not recorded yet has the same name as a new file; local = uncommitted changes to tracked files
 */
export function overwrittenFiles(e: unknown): { kind: 'untracked' | 'local'; files: string[] } | undefined {
  if (!(e instanceof CommandFailed)) return undefined;
  const text = `${e.stderr}\n${e.stdout}`;
  const m = /(untracked working tree files|local changes to the following files) would be (?:overwritten|removed) by (?:merge|checkout)[^\n]*:\n((?:\t[^\n]*\n?)+)/.exec(text);
  if (!m) return undefined;
  const files = m[2]!.split('\n').map((l) => l.trim()).filter(Boolean);
  return files.length ? { kind: m[1]!.startsWith('untracked') ? 'untracked' : 'local', files } : undefined;
}

/** a short file list for a message (first 5, then "+n") */
const fileList = (files: readonly string[]) => (files.length > 5 ? `${files.slice(0, 5).join(', ')} +${files.length - 5}` : files.join(', '));

/** git 오류 → 사람용 한 줄 */
export function gitErrorText(e: unknown): string {
  if (e instanceof CommandFailed) return (e.stderr || e.stdout || e.message).trim().split('\n').slice(-3).join(' ').slice(0, 300);
  return String((e as Error)?.message ?? e).slice(0, 300);
}

/** `status --porcelain=v2` 줄 중 변경 (무시 파일 제외). untracked=false면 `?` 줄도 뺀다 */
export function changedLines(porcelain: string, untracked = true): string[] {
  return porcelain.split('\n').filter((l) => l && !l.startsWith('#') && !l.startsWith('!') && (untracked || !l.startsWith('?')));
}

/** `worktree list --porcelain` → [{ path, branch? }] */
export function parseWorktreeList(text: string): { path: string; branch?: string; detached: boolean }[] {
  const out: { path: string; branch?: string; detached: boolean }[] = [];
  let cur: { path: string; branch?: string; detached: boolean } | undefined;
  for (const line of text.split('\n')) {
    if (line.startsWith('worktree ')) {
      cur = { path: line.slice(9), detached: false };
      out.push(cur);
    } else if (cur && line.startsWith('branch ')) cur.branch = line.slice(7).replace(/^refs\/heads\//, '');
    else if (cur && line === 'detached') cur.detached = true;
  }
  return out;
}

/** `diff --numstat` → 파일별 +/− (바이너리는 0) */
export function parseNumstat(text: string): { path: string; added: number; deleted: number }[] {
  return text
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [a, d, ...p] = l.split('\t');
      return { path: p.join('\t'), added: Number(a) || 0, deleted: Number(d) || 0 };
    });
}

/** dev2-44 (qa-29 B2): uncommitted changes a failed task left in a role worktree, kept on their own branch (nothing is thrown away) */
export interface KeptLeftovers {
  /** the task branch they were left on */
  from: string;
  /** `oma/leftover-<task>[-n]` — the user (or a later task) can look at or merge it */
  branch: string;
  files: number;
}
export type PrepareResult = { ok: true; path: string; branch: string; created: boolean; kept?: KeptLeftovers[] } | { ok: false; dirty: boolean; reason: string; reasonMsg?: Msg };
export type MergeResult = { ok: true; commit: string } | { ok: false; conflict: true; files: string[]; reason: string; reasonMsg?: Msg } | { ok: false; conflict: false; reason: string; reasonMsg?: Msg };

/** 실패 사유: 한국어 reason + 메시지 코드 */
const why = (m: Msg): { reason: string; reasonMsg: Msg } => ({ reason: koText(m), reasonMsg: m });

/**
 * 저장소 하나의 하네스 worktree 관리. git 쓰기는 한 번에 하나 (lock).
 */
/**
 * 담당 worktree 자리: `<repo>.oma-wt/<agent>`. 그 자리에 git worktree가 아닌 폴더(손으로 만들었거나 지난 정리에서 남은 것)가
 * 있으면 지우지 않고 `<agent>.wt2`, `.wt3` … 중 비었거나 이미 worktree인 자리를 쓴다 (qa-23 N5: "already exists"로 매번 실패하지 않게)
 */
export async function freeWorktreePath(root: string, agent: string, wts: readonly { path: string }[]): Promise<string> {
  const base = agentWorktree(root, agent);
  for (let i = 1; i <= 9; i++) {
    const path = i === 1 ? base : `${base}.wt${i}`;
    if (wts.some((w) => w.path === path)) return path;
    const entries = await readdir(path).catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : ['?']));
    if (entries === null || entries.length === 0) return path;
  }
  return base; // 모두 막힘 → git이 이유를 말하게 둔다
}

export class Worktrees {
  private lock: Promise<unknown> = Promise.resolve();

  constructor(
    readonly root: string,
    private readonly gitp: GitPort,
  ) {}

  private git = (args: string[], cwd = this.root) => this.gitp.git(args, { cwd, timeoutMs: 30_000 });
  private write = (args: string[], cwd = this.root) => this.gitp.gitWrite(args, { cwd, timeoutMs: 120_000 });

  /** git 쓰기를 차례로 (같은 저장소의 ref·worktree 목록을 함께 바꾸므로) */
  serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.lock.then(fn, fn);
    this.lock = run.catch(() => undefined);
    return run;
  }

  /** HEAD 커밋이 있는 git 저장소인가 (worktree 병렬을 쓸 수 있나) */
  async usable(): Promise<boolean> {
    try {
      await this.git(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
      return true;
    } catch {
      return false;
    }
  }

  async branchExists(name: string): Promise<boolean> {
    try {
      await this.git(['rev-parse', '--verify', '--quiet', `refs/heads/${name}`]);
      return true;
    } catch {
      return false;
    }
  }

  /** main worktree의 지금 브랜치 (detached면 undefined) */
  async currentBranch(cwd = this.root): Promise<string | undefined> {
    const b = (await this.git(['rev-parse', '--abbrev-ref', 'HEAD'], cwd)).trim();
    return b && b !== 'HEAD' ? b : undefined;
  }

  /** 기본 브랜치: origin/HEAD → main/master → main worktree의 지금 브랜치 */
  async defaultBranch(): Promise<string> {
    try {
      const r = (await this.git(['rev-parse', '--abbrev-ref', 'origin/HEAD'])).trim();
      if (r.startsWith('origin/') && r !== 'origin/HEAD') {
        const b = r.slice(7);
        if (await this.branchExists(b)) return b;
      }
    } catch {
      // 원격 없음
    }
    for (const b of ['main', 'master']) if (await this.branchExists(b)) return b;
    const cur = await this.currentBranch().catch(() => undefined);
    if (cur && !cur.startsWith('oma/')) return cur;
    throw new Error('기본 브랜치를 찾지 못했습니다');
  }

  async list(): Promise<{ path: string; branch?: string; detached: boolean }[]> {
    return parseWorktreeList(await this.git(['worktree', 'list', '--porcelain']));
  }

  async status(cwd: string, untracked = true): Promise<string[]> {
    return changedLines(await this.git(['status', '--porcelain=v2', '--untracked-files=all'], cwd), untracked);
  }

  /** `oma/integration`과 그 worktree가 있게 한다 */
  ensureIntegration(): Promise<string> {
    return this.serial(() => this.ensureIntegrationNow());
  }

  private async ensureIntegrationNow(): Promise<string> {
    if (!(await this.branchExists(INTEGRATION_BRANCH))) await this.write(['branch', INTEGRATION_BRANCH, await this.defaultBranch()]);
    const path = integrationWorktree(this.root);
    const wts = await this.list();
    const here = wts.find((w) => w.path === path);
    if (here) {
      if (here.branch !== INTEGRATION_BRANCH) throw new Error(`${path}가 ${INTEGRATION_BRANCH}가 아닌 ${here.branch ?? '(detached)'}에 있습니다`);
      return path;
    }
    const elsewhere = wts.find((w) => w.branch === INTEGRATION_BRANCH);
    if (elsewhere) throw new Error(`${INTEGRATION_BRANCH}가 다른 작업 트리(${elsewhere.path})에 체크아웃되어 있습니다`);
    await mkdir(worktreesRoot(this.root), { recursive: true });
    await this.write(['worktree', 'prune']);
    await this.write(['worktree', 'add', path, INTEGRATION_BRANCH]);
    return path;
  }

  /**
   * 담당 worktree를 Task 브랜치로 준비한다.
   * - 브랜치가 없으면 `oma/integration`에서 만든다 (있으면 그대로 = 재시도는 지난 작업 위에서)
   * - worktree가 없으면 만든다. 있으면 그 브랜치로 바꾼다 — 단, 다른 브랜치에 커밋 안 된 변경이 있으면 멈춘다 (needs-human)
   * - 브랜치가 다른 담당 worktree에 체크아웃돼 있으면 (다른 담당에게 재시도) 그쪽이 깨끗할 때 떼어 낸다
   */
  prepare(agent: string, taskId: string): Promise<PrepareResult> {
    return this.serial(async () => {
      const branch = taskBranch(taskId);
      // sec-35 S35-1 backstop: never hand a harness branch to a worker as its task branch
      if (branch === INTEGRATION_BRANCH || /^oma\/(?:parked|leftover)-/i.test(branch)) return { ok: false, dirty: false, ...why(msg('wt.prepareFailed', { error: branch })) };
      try {
        await this.ensureIntegrationNow();
        const wts = await this.list();
        const path = await freeWorktreePath(this.root, agent, wts);
        const mine = wts.find((w) => w.path === path);
        if (mine && mine.branch === branch) return { ok: true, path, branch, created: false };
        const kept: KeptLeftovers[] = [];
        if (mine) {
          const dirty = await this.status(path);
          if (dirty.length) {
            // a failed task's leftovers (qa-29 B2): keep them on their own branch instead of blocking every later task of this role
            const k = mine.branch ? await this.keepLeftovers(path, mine.branch, dirty.length) : undefined;
            if (!k) return { ok: false, dirty: true, ...why(msg('wt.dirty', { path, n: dirty.length, branch: mine.branch ?? 'detached' })) };
            kept.push(k);
          }
        }
        const holder = wts.find((w) => w.branch === branch && w.path !== path);
        if (holder) {
          if (!holder.path.startsWith(worktreesRoot(this.root))) return { ok: false, dirty: false, ...why(msg('wt.branchOutside', { branch, path: holder.path })) };
          const dirty = await this.status(holder.path);
          if (dirty.length) {
            // this task's earlier try by another agent: same rule — kept, and the holder then sits on the kept branch
            const k = await this.keepLeftovers(holder.path, branch, dirty.length);
            if (!k) return { ok: false, dirty: true, ...why(msg('wt.holderDirty', { branch, path: holder.path })) };
            kept.push(k);
          } else await this.write(['switch', '--detach'], holder.path);
        }
        if (!(await this.branchExists(branch))) await this.write(['branch', branch, INTEGRATION_BRANCH]);
        if (mine) await this.write(['switch', branch], path);
        else {
          await mkdir(worktreesRoot(this.root), { recursive: true });
          await this.write(['worktree', 'prune']);
          await this.write(['worktree', 'add', path, branch]);
        }
        return { ok: true, path, branch, created: !mine, ...(kept.length ? { kept } : {}) };
      } catch (e) {
        return { ok: false, dirty: false, ...why(msg('wt.prepareFailed', { error: gitErrorText(e) })) };
      }
    });
  }

  /**
   * Uncommitted changes in a harness worktree on a task branch `oma/<task>` → commit them on a new `oma/leftover-<task>[-n]`
   * branch (that worktree then sits there, clean). The task branch itself is untouched, so a retry starts from its last
   * commit. Only harness branches; anything else (detached, the user's branch, a merge in progress) → undefined (ask a human).
   * Uses only the write forms the git whitelist already has (`switch -c`, `add -- .`, `commit -m`). Call inside `serial`.
   */
  private async keepLeftovers(path: string, from: string, files: number): Promise<KeptLeftovers | undefined> {
    if (!from.startsWith('oma/') || from === INTEGRATION_BRANCH || !path.startsWith(worktreesRoot(this.root))) return undefined;
    const merging = await this.git(['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'], path).then(
      () => true,
      () => false,
    );
    if (merging) return undefined;
    const base = `oma/leftover-${from.slice(4).replace(/^leftover-/, '')}`.slice(0, 120);
    let name = base;
    for (let i = 2; (await this.branchExists(name)) && i < 100; i++) name = `${base}-${i}`;
    if (await this.branchExists(name)) return undefined;
    try {
      await this.write(['switch', '-c', name], path); // the changes come along
    } catch {
      return undefined;
    }
    try {
      await this.write(['add', '--', '.'], path);
      await this.write(['commit', '-m', `oma: unfinished changes left on ${from} (kept so nothing is lost)`], path);
      return { from, branch: name, files };
    } catch {
      // e.g. a commit hook refused: go back with the changes as they were (the branch stays, empty — harmless)
      await this.write(['switch', from], path).catch(() => undefined);
      return undefined;
    }
  }

  /** 담당이 커밋하지 않은 변경을 커밋한다 (진행 중인 머지도 마무리). 커밋했으면 true */
  commitAll(path: string, message: string): Promise<boolean> {
    return this.serial(async () => {
      const merging = await this.git(['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'], path).then(
        () => true,
        () => false,
      );
      if (!merging && !(await this.status(path)).length) return false;
      await this.write(['add', '--', '.'], path); // worktree 최상위에서: 삭제까지 모두
      if (!merging && !(await this.git(['diff', '--cached', '--name-only'], path)).trim()) return false;
      await this.write(['commit', '-m', message], path);
      return true;
    });
  }

  /**
   * base에 head를 머지하면 충돌할 파일 (작업 트리를 건드리지 않는 `merge-tree`). 충돌 없으면 [].
   * git이 오래돼(<2.38) 확인할 수 없으면 undefined.
   */
  async conflicts(base: string, head: string): Promise<string[] | undefined> {
    try {
      await this.write(['merge-tree', '--write-tree', '--name-only', '--no-messages', base, head]);
      return [];
    } catch (e) {
      if (e instanceof CommandFailed && e.code === 1 && e.stdout.trim()) return e.stdout.trim().split('\n').slice(1).filter(Boolean);
      return undefined;
    }
  }

  /**
   * 충돌로 돌아온 Task를 다시 보낼 때: 담당 worktree에서 `oma/integration`을 Task 브랜치로 머지해 둔다.
   * 충돌이면 머지를 진행 중으로 남겨(충돌 표시) 담당이 내용만 고치게 한다 — 커밋은 하네스가 (commitAll).
   */
  mergeIntegrationInto(path: string): Promise<{ ok: true; conflicts: string[] } | { ok: false; reason: string }> {
    return this.serial(async () => {
      try {
        await this.write(['merge', '--no-ff', '-m', `oma: merge ${INTEGRATION_BRANCH} to resolve conflicts`, INTEGRATION_BRANCH], path);
        return { ok: true, conflicts: [] };
      } catch (e) {
        const files = await this.git(['diff', '--name-only', '--diff-filter=U'], path).then(
          (o) => o.split('\n').filter(Boolean),
          () => [],
        );
        if (files.length) return { ok: true, conflicts: files };
        return { ok: false, reason: gitErrorText(e) };
      }
    });
  }

  /** head가 base에서 갈라진 뒤 바꾼 파일 (저장소 기준 경로, 이름 바꾸기는 옛·새 경로 둘 다) — owns 게이트 */
  async changedFiles(base: string, head: string): Promise<string[]> {
    const out = await this.git(['diff', '--no-ext-diff', '--no-textconv', '--name-only', '--no-renames', '-z', `${base}...${head}`]);
    return [...new Set(out.split('\0').filter(Boolean))];
  }

  /**
   * head가 바꾼 항목 (sec-25 S25-6): 이름 바꾸기는 옛·새 경로 둘 다, 지움·모드 변경 포함.
   * 심볼릭 링크(120000)는 가리키는 곳(링크 내용)도 읽는다
   */
  async changedEntries(base: string, head: string): Promise<ChangedEntry[]> {
    const out = await this.git(['diff', '--no-ext-diff', '--no-textconv', '--raw', '--no-renames', '-z', `${base}...${head}`]);
    const parts = out.split('\0');
    const entries: ChangedEntry[] = [];
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const meta = parts[i]!.replace(/^:/, '').split(' ');
      const path = parts[i + 1]!;
      if (meta.length < 5 || !path) continue;
      const e: ChangedEntry = { path, status: meta[4]!.charAt(0) };
      // 링크 내용 (blob). 읽지 못하면 저장소 밖으로 보고 위반 처리 (실패 닫힘)
      if (meta[1] === '120000') e.symlinkTarget = (await this.git(['show', '--no-textconv', '--no-ext-diff', meta[3]!]).catch(() => '/<unreadable link>')).slice(0, 4096);
      entries.push(e);
    }
    return entries;
  }

  /** head가 바꾼 몇 파일의 diff 글 (P2 사용자 확인, D101). 경로는 글자 그대로 (pathspec 마법 없음), 최대 maxBytes */
  async diffText(base: string, head: string, paths: readonly string[], maxBytes = 64 * 1024): Promise<string> {
    if (!paths.length) return '';
    const out = await this.git(['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--no-color', `${base}...${head}`, '--', ...paths.map((p) => `:(literal)${p}`)]);
    return out.length > maxBytes ? `${out.slice(0, maxBytes)}\n… (truncated)\n` : out;
  }

  /** base에 없는 head 커밋 수 */
  async ahead(base: string, head: string): Promise<number> {
    return Number((await this.git(['rev-list', '--count', `${base}..${head}`])).trim()) || 0;
  }

  async commits(base: string, head: string, max = 50): Promise<{ short: string; subject: string }[]> {
    const out = await this.git(['log', `--max-count=${max}`, '--format=%h%x09%s', `${base}..${head}`]);
    return out
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        const [short, ...s] = l.split('\t');
        return { short: short!, subject: s.join('\t') };
      });
  }

  async files(base: string, head: string): Promise<{ path: string; added: number; deleted: number }[]> {
    return parseNumstat(await this.git(['diff', '--numstat', `${base}...${head}`]));
  }

  /** cwd의 지금 브랜치에 branch를 --no-ff로 머지. 충돌이면 머지를 취소하고 파일 목록 */
  private async mergeIn(cwd: string, branch: string, message: string): Promise<MergeResult> {
    try {
      await this.write(['merge', '--no-ff', '-m', message, branch], cwd);
    } catch (e) {
      let files: string[] = [];
      try {
        files = (await this.git(['diff', '--name-only', '--diff-filter=U'], cwd)).split('\n').filter(Boolean);
      } catch {
        // 목록 없이
      }
      if (files.length) {
        await this.write(['merge', '--abort'], cwd).catch(() => undefined);
        return { ok: false, conflict: true, files, ...why(msg('wt.mergeConflict', { files: files.join(', ') })) };
      }
      // qa-29 N5: the project folder has files in the way → name them, no raw git text
      const o = cwd === this.root ? overwrittenFiles(e) : undefined;
      if (o) return { ok: false, conflict: false, ...why(msg(o.kind === 'untracked' ? 'wt.untrackedInTheWay' : 'wt.localChangesInTheWay', { files: fileList(o.files) })) };
      return { ok: false, conflict: false, ...why(msg('wt.mergeFailed', { error: gitErrorText(e) })) };
    }
    return { ok: true, commit: (await this.git(['rev-parse', 'HEAD'], cwd)).trim() };
  }

  /** 등록 안 된 `<repo>.oma-wt/_fix-*` 폴더 지우기 (링크는 링크만, 다른 이름은 건드리지 않는다) */
  private async removeStaleFix(wts: readonly { path: string }[]): Promise<void> {
    const dir = worktreesRoot(this.root);
    const registered = new Set(wts.map((w) => w.path));
    for (const name of await readdir(dir).catch(() => [] as string[])) {
      if (!name.startsWith('_fix-')) continue;
      const path = join(dir, name);
      if (registered.has(path)) continue;
      await rm(path, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /**
   * 그 Task 브랜치가 체크아웃된 하네스 worktree에서 fn (D106). 없으면 임시 worktree(`<repo>.oma-wt/_fix-<브랜치>`)를 만들고 끝나면 지운다.
   * 작업 경로는 하네스 worktree만 (사용자 트리·다른 하네스 브랜치는 건드리지 않는다)
   */
  private async onTaskBranch<T>(branch: string, fn: (path: string) => Promise<T>): Promise<T> {
    if (!branch.startsWith('oma/') || branch === INTEGRATION_BRANCH) throw new Error(`not a task branch: ${branch}`);
    const wts = await this.list();
    const here = wts.find((w) => w.branch === branch);
    if (here) {
      if (!here.path.startsWith(`${worktreesRoot(this.root)}/`)) throw new Error(`${branch} is checked out outside the harness worktrees (${here.path})`);
      await this.assertOn(here.path, branch);
      return fn(here.path);
    }
    // S28-6: 이름마다 새 꼬리 (남은 폴더와 겹치지 않게) + 등록 안 된 지난 `_fix-*` 폴더는 지운다 (충돌·수동 복사로 남은 것)
    const tmp = join(worktreesRoot(this.root), `_fix-${branch.slice(4).replace(/[^\w.-]/g, '-')}-${randomBytes(4).toString('hex')}`);
    await mkdir(worktreesRoot(this.root), { recursive: true });
    await this.write(['worktree', 'prune']);
    await this.removeStaleFix(wts);
    await this.write(['worktree', 'add', tmp, branch]);
    try {
      await this.assertOn(tmp, branch);
      return await fn(tmp);
    } finally {
      await this.write(['worktree', 'remove', tmp]).catch(() => undefined);
    }
  }

  /**
   * sec-28 S28-4: right before a write in a harness worktree, check what git actually sees there — its top level is this folder
   * (not a link to the user's tree or another checkout) and HEAD is the task branch
   */
  private async assertOn(path: string, branch: string): Promise<void> {
    const [top, real, head] = await Promise.all([
      this.git(['rev-parse', '--show-toplevel'], path).then((s) => realpath(s.trim())),
      realpath(path),
      this.git(['rev-parse', '--abbrev-ref', 'HEAD'], path).then((s) => s.trim()),
    ]);
    if (top !== real || head !== branch) throw new Error(`${path} is not a harness worktree on ${branch} (top ${top}, HEAD ${head})`);
  }

  /**
   * P2 거절 되돌리기 (D106): Task 브랜치에서 files만 갈라진 커밋(merge-base with `oma/integration`)의 내용으로 (거기 없으면 지움) + 커밋.
   * worktree가 깨끗할 때만. 실패하면 이유 (서버는 몰래 다시 하지 않는다 — 사용자가 [브랜치 버리고 처음부터 다시])
   */
  revertFiles(branch: string, files: readonly string[]): Promise<{ ok: true; commit: string } | { ok: false; reason: string; reasonMsg?: Msg }> {
    return this.serial(async () => {
      try {
        return await this.onTaskBranch(branch, async (path) => {
          if ((await this.status(path)).length) return { ok: false as const, ...why(msg('wt.cwdDirty', { path })) };
          const lit = (f: string) => `:(literal)${f}`;
          // 갈라진 커밋의 내용으로 (Task의 변경만 되돌린다 — 그 뒤 integration에 들어온 변경은 머지 때 그대로 온다)
          const base = (await this.git(['merge-base', INTEGRATION_BRANCH, branch], path)).trim();
          const inBase = new Set((await this.git(['ls-tree', '-r', '-z', '--name-only', base, '--', ...files.map(lit)], path)).split('\0').filter(Boolean));
          const restore = files.filter((f) => inBase.has(f));
          const drop = files.filter((f) => !inBase.has(f));
          if (restore.length) await this.write(['checkout', base, '--', ...restore.map(lit)], path);
          if (drop.length) {
            const tracked = new Set((await this.git(['ls-tree', '-r', '-z', '--name-only', 'HEAD', '--', ...drop.map(lit)], path)).split('\0').filter(Boolean));
            const rm = drop.filter((f) => tracked.has(f));
            if (rm.length) await this.write(['rm', '--quiet', '--', ...rm.map(lit)], path);
          }
          await this.write(['commit', '-m', 'revert protected change (rejected by user)'], path);
          return { ok: true as const, commit: (await this.git(['rev-parse', 'HEAD'], path)).trim() };
        });
      } catch (e) {
        return { ok: false, ...why(msg('wt.revertFailed', { error: gitErrorText(e) })) };
      }
    });
  }

  /** [브랜치 버리고 처음부터 다시] (D106): Task 브랜치를 `oma/integration`에서 새로 (커밋 안 된 변경도 버림, 그 하네스 worktree 안에서만) */
  restartBranch(branch: string): Promise<{ ok: true } | { ok: false; reason: string; reasonMsg?: Msg }> {
    return this.serial(async () => {
      try {
        if (!(await this.branchExists(branch))) {
          await this.write(['branch', branch, INTEGRATION_BRANCH]);
          return { ok: true as const };
        }
        await this.onTaskBranch(branch, (path) => this.write(['switch', '--discard-changes', '-C', branch, INTEGRATION_BRANCH], path));
        return { ok: true as const };
      } catch (e) {
        return { ok: false, ...why(msg('wt.restartFailed', { error: gitErrorText(e) })) };
      }
    });
  }

  /** 브랜치 끝 커밋 SHA (S27-5) */
  async headOf(branch: string): Promise<string> {
    return (await this.git(['rev-parse', '--verify', `${branch}^{commit}`])).trim();
  }

  /**
   * Task 브랜치 → `oma/integration` (통합 worktree에서).
   * expectHead (S27-5): 테스트·리뷰·확인한 커밋. 브랜치 끝이 그 뒤로 움직였으면 머지하지 않는다 (같은 직렬 구간에서 확인)
   */
  mergeToIntegration(branch: string, message: string, expectHead?: string): Promise<MergeResult> {
    return this.serial(async () => {
      let cwd: string;
      try {
        cwd = await this.ensureIntegrationNow();
        const dirty = await this.status(cwd, false);
        if (dirty.length) return { ok: false, conflict: false, ...why(msg('wt.cwdDirty', { path: cwd })) };
      } catch (e) {
        return { ok: false, conflict: false, ...why(msg('wt.integrationPrepareFailed', { error: gitErrorText(e) })) };
      }
      if (expectHead) {
        const now = await this.headOf(branch).catch(() => '');
        if (now !== expectHead) return { ok: false, conflict: false, ...why(msg('wt.tipMoved', { branch, from: expectHead.slice(0, 7), to: now.slice(0, 7) || '?' })) };
      }
      return this.mergeIn(cwd, branch, message);
    });
  }

  /**
   * "통합 비우기" (qa-23 M5): 지금 `oma/integration` 내용을 parked 브랜치로 남기고(지우지 않음), 통합 브랜치를 기본 브랜치로 되돌린다.
   * 통합 worktree에 커밋 안 된 변경이 있으면 하지 않는다. 사용자 브랜치는 건드리지 않는다 (oma/integration만, 통합 worktree 안에서)
   */
  resetIntegration(parked: string): Promise<{ ok: true; to: string; parked?: string } | { ok: false; reason: string; reasonMsg?: Msg }> {
    return this.serial(async () => {
      try {
        const to = await this.defaultBranch();
        if (!(await this.branchExists(INTEGRATION_BRANCH)) || (await this.ahead(to, INTEGRATION_BRANCH)) === 0) return { ok: true, to };
        const cwd = await this.ensureIntegrationNow();
        if ((await this.status(cwd)).length) return { ok: false, ...why(msg('wt.cwdDirty', { path: cwd })) };
        await this.write(['branch', parked, INTEGRATION_BRANCH]);
        await this.write(['switch', '-C', INTEGRATION_BRANCH, to], cwd);
        return { ok: true, to, parked };
      } catch (e) {
        return { ok: false, ...why(msg('wt.integrationPrepareFailed', { error: gitErrorText(e) })) };
      }
    });
  }

  /**
   * `oma/integration` → 기본 브랜치 (main worktree에서, 사람이 승인한 뒤에만).
   * main worktree가 기본 브랜치가 아니거나 커밋 안 된 변경(추적 파일)이 있으면 하지 않는다.
   */
  mergeToMain(message: string): Promise<MergeResult & { branch?: string }> {
    return this.serial(async () => {
      let branch: string;
      try {
        branch = await this.defaultBranch();
        const cur = await this.currentBranch();
        if (cur !== branch) return { ok: false, conflict: false, ...why(msg('wt.mainWrongBranch', { branch, current: cur ?? '(detached)' })), branch };
        if ((await this.status(this.root, false)).length) return { ok: false, conflict: false, ...why(msg('wt.mainDirty')), branch };
      } catch (e) {
        return { ok: false, conflict: false, reason: gitErrorText(e) };
      }
      return { ...(await this.mergeIn(this.root, INTEGRATION_BRANCH, message)), branch };
    });
  }
}
