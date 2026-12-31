import { join } from 'node:path';
import { watch, type FSWatcher } from 'chokidar';
import { koText, msg, type AgentOffice, type ChangeGroup, type RepoCommitDetail, type RepoDiff, type RepoRemote, type RepoState } from '@oma/shared';
import type { GitRunner } from './exec.ts';
import { collectGithub, collectLocal, commitCount, commitDetail, fileDiff, newLocalCache, resolveRepo, type LocalCache, type RepoDirs } from './collect.ts';

export interface RepoWatcherOptions {
  runner: GitRunner;
  /** 지금 있는 오피스들 (path가 ''면 저장소가 아님) */
  offices: () => AgentOffice[];
  /** 상태가 바뀌었을 때 (updatedAt만 바뀐 경우는 제외) */
  onRepo?: (repo: RepoState) => void;
  /** 로컬 갱신 주기 (기본 5초) */
  localMs?: number;
  /** GitHub 갱신 주기 (기본 60초, 실패하면 두 배씩 최대 15분) */
  githubMs?: number;
  /** .git/HEAD·index·refs 변경 감시 (테스트에서 끈다) */
  watchFiles?: boolean;
  now?: () => number;
}

const GITHUB_MAX_BACKOFF = 15 * 60_000;
/** git 저장소가 아닌 오피스를 다시 확인하는 주기 */
const NOT_REPO_RECHECK = 5 * 60_000;
/** 파일 변경 감지 → 갱신까지 모으는 시간 */
const DEBOUNCE_MS = 300;

interface Entry {
  office: AgentOffice;
  dirs: RepoDirs;
  cache: LocalCache;
  state?: RepoState;
  /** 비교용 (updatedAt 제외) */
  sig?: string;
  remote: RepoRemote;
  githubAt: number;
  githubFails: number;
  githubBusy: boolean;
  localBusy: boolean;
  /** 갱신 중에 또 요청이 오면 끝나고 한 번 더 */
  again: boolean;
  watcher?: FSWatcher;
  debounce?: NodeJS.Timeout;
}

/**
 * 오피스마다(git 저장소인 경우) 저장소 상태를 주기적으로 모은다.
 * 로컬 5초 + .git 파일 변경 시 즉시, GitHub 60초 (실패 시 백오프). 명령은 GitRunner 화이트리스트만.
 */
export class RepoWatcher {
  private readonly entries = new Map<string, Entry>();
  /** 저장소가 아닌 오피스 → 마지막 확인 시각 */
  private readonly notRepo = new Map<string, number>();
  private readonly pending = new Set<string>();

  /** a folder that just became a repository (D119): don't wait for the 5-minute not-a-repo recheck */
  recheck(officeId: string): void {
    this.notRepo.delete(officeId);
  }
  private readonly localMs: number;
  private readonly githubMs: number;
  private readonly now: () => number;
  private timer: NodeJS.Timeout | undefined;
  private syncing = false;

  constructor(private readonly opts: RepoWatcherOptions) {
    this.localMs = opts.localMs ?? 5_000;
    this.githubMs = opts.githubMs ?? 60_000;
    this.now = opts.now ?? Date.now;
  }

  start(): void {
    if (this.timer) return;
    void this.tick();
    this.timer = setInterval(() => void this.tick(), this.localMs);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await Promise.all([...this.entries.values()].map((e) => this.close(e)));
    this.entries.clear();
  }

  list(): RepoState[] {
    return [...this.entries.values()].flatMap((e) => (e.state ? [e.state] : []));
  }

  get(officeId: string): RepoState | undefined {
    return this.entries.get(officeId)?.state;
  }

  /** 한 주기: 오피스 목록을 맞추고 모든 저장소 로컬 갱신 (+ 때가 된 GitHub) */
  async tick(): Promise<void> {
    await this.sync();
    await Promise.all([...this.entries.values()].map((e) => this.refresh(e)));
  }

  /** 새 오피스는 저장소인지 확인해 등록하고, 없어진 오피스는 정리한다 */
  async sync(): Promise<void> {
    if (this.syncing) return;
    this.syncing = true;
    try {
      const offices = new Map<string, AgentOffice>();
      for (const o of this.opts.offices()) if (o.path) offices.set(o.id, o);
      for (const [id, e] of this.entries) {
        if (offices.has(id)) continue;
        this.entries.delete(id);
        await this.close(e);
      }
      const now = this.now();
      await Promise.all(
        [...offices.values()].map(async (o) => {
          if (this.entries.has(o.id) || this.pending.has(o.id)) return;
          const checked = this.notRepo.get(o.id);
          if (checked !== undefined && now - checked < NOT_REPO_RECHECK) return;
          this.pending.add(o.id);
          try {
            const dirs = await resolveRepo(this.opts.runner, o.path);
            if (!dirs) {
              this.notRepo.set(o.id, now);
              return;
            }
            this.notRepo.delete(o.id);
            const e: Entry = {
              office: o,
              dirs,
              cache: newLocalCache(),
              remote: { provider: 'local' },
              githubAt: 0,
              githubFails: 0,
              githubBusy: false,
              localBusy: false,
              again: false,
            };
            this.entries.set(o.id, e);
            if (this.opts.watchFiles !== false) this.watchGit(e);
            await this.refresh(e);
          } finally {
            this.pending.delete(o.id);
          }
        }),
      );
    } finally {
      this.syncing = false;
    }
  }

  /** 조작 대상 (2단계 GitActions): 저장소 최상위와 마지막 상태 */
  target(officeId: string): { root: string; state: RepoState } | undefined {
    const e = this.entries.get(officeId);
    return e?.state?.ok ? { root: e.dirs.root, state: e.state } : undefined;
  }

  /** 한 저장소 즉시 갱신 (id로) */
  async refreshOffice(officeId: string): Promise<RepoState | undefined> {
    const e = this.entries.get(officeId);
    if (!e) return undefined;
    await this.refresh(e);
    return e.state;
  }

  /** 변경 파일 하나의 diff. path는 현재 변경 목록에 있는 것만 받는다 */
  async diff(officeId: string, path: string, group?: string): Promise<RepoDiff | { error: string; status: number }> {
    const e = this.entries.get(officeId);
    if (!e?.state) return { error: 'unknown repo', status: 404 };
    const change = e.state.changes.find((c) => c.path === path && (!group || c.group === (group as ChangeGroup)));
    if (!change) return { error: 'not a changed file', status: 404 };
    try {
      return await fileDiff(this.opts.runner, e.dirs.root, change);
    } catch (err) {
      return { error: (err as Error).message, status: 500 };
    }
  }

  /**
   * commits in this repo today (since day0) and yesterday (the day before day0) — "Done today" comparison (brief-27 §3-7a);
   * with week0 also this week so far (week0..now, today included — dev-85)
   */
  async commitCounts(officeId: string, day0: number, week0?: number, now: number = Date.now()): Promise<{ today?: number; yesterday?: number; week?: number } | { error: string; status: number }> {
    const e = this.entries.get(officeId);
    if (!e?.state) return { error: 'unknown repo', status: 404 };
    const DAY = 86_400_000;
    const until = Math.max(day0 + 1000, now + 1000);
    const [today, yesterday, week] = await Promise.all([
      commitCount(this.opts.runner, e.dirs.root, day0, until),
      commitCount(this.opts.runner, e.dirs.root, day0 - DAY, day0),
      week0 === undefined ? undefined : week0 === day0 ? undefined : commitCount(this.opts.runner, e.dirs.root, week0, until),
    ]);
    const w = week0 === day0 ? today : week;
    return { ...(today !== undefined ? { today } : {}), ...(yesterday !== undefined ? { yesterday } : {}), ...(w !== undefined ? { week: w } : {}) };
  }

  async commit(officeId: string, sha: string): Promise<RepoCommitDetail | { error: string; status: number }> {
    const e = this.entries.get(officeId);
    if (!e?.state) return { error: 'unknown repo', status: 404 };
    if (!/^[0-9a-f]{7,40}$/i.test(sha)) return { error: 'invalid sha', status: 400 };
    const url = e.state.remote.provider === 'github' ? e.state.remote.url : undefined;
    const d = await commitDetail(this.opts.runner, e.dirs.root, sha.toLowerCase(), url);
    return d ?? { error: 'commit not found', status: 404 };
  }

  private watchGit(e: Entry): void {
    const { gitDir, commonDir } = e.dirs;
    const paths = [join(gitDir, 'HEAD'), join(gitDir, 'index'), join(commonDir, 'refs'), join(commonDir, 'packed-refs'), join(commonDir, 'FETCH_HEAD')];
    try {
      const w = watch(paths, { ignoreInitial: true, persistent: false, depth: 4 });
      w.on('all', () => this.schedule(e));
      w.on('error', () => undefined);
      e.watcher = w;
    } catch {
      // 감시를 못 해도 5초 주기 갱신은 된다
    }
  }

  private schedule(e: Entry): void {
    if (e.debounce) clearTimeout(e.debounce);
    e.debounce = setTimeout(() => {
      e.debounce = undefined;
      if (this.entries.get(e.office.id) === e) void this.refresh(e);
    }, DEBOUNCE_MS);
    e.debounce.unref();
  }

  private async close(e: Entry): Promise<void> {
    if (e.debounce) clearTimeout(e.debounce);
    await e.watcher?.close().catch(() => undefined);
    e.watcher = undefined;
  }

  private async refresh(e: Entry): Promise<void> {
    if (e.localBusy) {
      e.again = true;
      return;
    }
    e.localBusy = true;
    try {
      do {
        e.again = false;
        await this.refreshOnce(e);
      } while (e.again);
    } finally {
      e.localBusy = false;
    }
  }

  private async refreshOnce(e: Entry): Promise<void> {
    const now = this.now();
    const defaultBranch = e.remote.provider === 'github' && e.remote.available ? e.remote.defaultBranch : undefined;
    let state: RepoState;
    try {
      const { remoteUrl, slug, ...local } = await collectLocal(this.opts.runner, e.dirs, e.cache, { now, ...(defaultBranch ? { defaultBranch } : {}) });
      if (!slug) e.remote = remoteUrl ? { provider: 'local', url: remoteUrl } : { provider: 'local' };
      else if (e.remote.provider !== 'github') e.remote = { provider: 'github', available: false, reason: koText(msg('gh.loading')), reasonMsg: msg('gh.loading'), repo: slug };
      state = { officeId: e.office.id, name: e.office.name, path: e.dirs.root, ...local, remote: e.remote, updatedAt: now };
      if (slug) this.maybeGithub(e, slug, local.branch);
    } catch (err) {
      state = {
        officeId: e.office.id,
        name: e.office.name,
        path: e.dirs.root,
        ok: false,
        error: (err as Error).message.split('\n')[0] ?? 'git 실패',
        detached: false,
        changes: [],
        stashCount: 0,
        branches: [],
        worktrees: [],
        commits: [],
        remote: e.remote,
        updatedAt: now,
      };
    }
    this.publish(e, state);
  }

  /** GitHub 정보는 주기(실패 시 백오프)가 됐을 때만, 하나씩 */
  private maybeGithub(e: Entry, slug: string, branch: string | undefined): void {
    const now = this.now();
    const wait = Math.min(GITHUB_MAX_BACKOFF, this.githubMs * 2 ** e.githubFails);
    if (e.githubBusy || (e.githubAt && now - e.githubAt < wait)) return;
    e.githubBusy = true;
    e.githubAt = now;
    void collectGithub(this.opts.runner, e.dirs.root, slug, branch, now)
      .then((remote) => {
        e.githubFails = remote.provider === 'github' && !remote.available ? Math.min(e.githubFails + 1, 8) : 0;
        e.remote = remote;
        if (e.state) this.publish(e, { ...e.state, remote, updatedAt: this.now() });
      })
      .finally(() => {
        e.githubBusy = false;
      });
  }

  private publish(e: Entry, state: RepoState): void {
    const { updatedAt: _u, ...rest } = state;
    const sig = JSON.stringify(rest);
    e.state = state;
    if (sig === e.sig) return;
    e.sig = sig;
    this.opts.onRepo?.(state);
  }
}
