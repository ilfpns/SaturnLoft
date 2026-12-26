/** git/gh 출력 파서 (순수 함수) */
import type { CheckSummary, GithubPr, GithubRun, RepoBranch, RepoCommit, RepoFileChange, RepoWorktree } from '@oma/shared';
import { isRecord } from '../adapters/summary.ts';

// ─── git status --porcelain=v2 --branch --show-stash -z ─────────────

export interface StatusInfo {
  head?: string;
  branch?: string;
  detached: boolean;
  upstream?: string;
  ahead?: number;
  behind?: number;
  stashCount: number;
  changes: RepoFileChange[];
}

/** 변경 목록 상한 (아주 큰 작업 트리에서 메시지가 커지지 않게) */
export const MAX_CHANGES = 500;

/**
 * `git status --porcelain=v2 --branch --show-stash -z` 출력.
 * 1/2 항목은 X(인덱스)·Y(작업 트리) 글자에 따라 staged·unstaged 항목으로 각각 나뉜다.
 * 2(이름 바뀜)는 경로 다음 NUL 뒤에 원래 경로가 온다.
 */
export function parseStatusV2(out: string): StatusInfo {
  const info: StatusInfo = { detached: false, stashCount: 0, changes: [] };
  const parts = out.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const line = parts[i]!;
    if (!line) continue;
    if (line.startsWith('# ')) {
      const [key, ...vals] = line.slice(2).split(' ');
      const val = vals.join(' ');
      if (key === 'branch.oid' && val !== '(initial)') info.head = val;
      else if (key === 'branch.head') {
        if (val === '(detached)') info.detached = true;
        else info.branch = val;
      } else if (key === 'branch.upstream') info.upstream = val;
      else if (key === 'branch.ab') {
        const m = /^\+(\d+) -(\d+)$/.exec(val);
        if (m) {
          info.ahead = Number(m[1]);
          info.behind = Number(m[2]);
        }
      } else if (key === 'stash') info.stashCount = Number(val) || 0;
      continue;
    }
    if (info.changes.length >= MAX_CHANGES) continue;
    const kind = line[0];
    if (kind === '?') {
      info.changes.push({ path: line.slice(2), group: 'untracked', status: '?' });
    } else if (kind === '1' || kind === '2') {
      // 1 XY sub mH mI mW hH hI path / 2 XY sub mH mI mW hH hI Xscore path
      const fields = kind === '1' ? 8 : 9;
      const sp = splitN(line, fields);
      const xy = sp[1] ?? '..';
      const path = sp[fields] ?? '';
      const orig = kind === '2' ? parts[++i] : undefined;
      const x = xy[0] ?? '.';
      const y = xy[1] ?? '.';
      if (x !== '.') info.changes.push({ path, group: 'staged', status: x, ...(orig ? { origPath: orig } : {}) });
      if (y !== '.') info.changes.push({ path, group: 'unstaged', status: y });
    } else if (kind === 'u') {
      const sp = splitN(line, 10);
      info.changes.push({ path: sp[10] ?? '', group: 'conflict', status: 'U' });
    }
  }
  return info;
}

/** 앞에서 n개의 공백으로 나누고 나머지는 통째로 (경로에 공백이 있을 수 있다) */
function splitN(line: string, n: number): string[] {
  const out: string[] = [];
  let rest = line;
  for (let k = 0; k < n; k++) {
    const sp = rest.indexOf(' ');
    if (sp < 0) break;
    out.push(rest.slice(0, sp));
    rest = rest.slice(sp + 1);
  }
  out.push(rest);
  return out;
}

// ─── git diff --numstat -z ─────────────────────────────────────

export interface NumstatEntry {
  path: string;
  origPath?: string;
  added?: number;
  deleted?: number;
  binary: boolean;
}

/**
 * `git diff --numstat -z` / `git show --numstat -z`.
 * 보통: `<add>\t<del>\t<path>\0`, 이름 바뀜: `<add>\t<del>\t\0<old>\0<new>\0`, 바이너리는 `-\t-`.
 */
export function parseNumstatZ(out: string): NumstatEntry[] {
  const parts = out.split('\0');
  const list: NumstatEntry[] = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!.replace(/^\n+/, '');
    const m = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(p);
    if (!m) continue;
    const binary = m[1] === '-' && m[2] === '-';
    const e: NumstatEntry = { path: m[3]!, binary };
    if (!binary) {
      e.added = Number(m[1]);
      e.deleted = Number(m[2]);
    }
    if (m[3] === '') {
      e.origPath = parts[++i] ?? '';
      e.path = parts[++i] ?? '';
    }
    list.push(e);
  }
  return list;
}

/** status 항목에 numstat(+/−)를 붙인다 (같은 그룹·경로) */
export function attachNumstat(changes: RepoFileChange[], group: 'staged' | 'unstaged', stats: readonly NumstatEntry[]): void {
  const by = new Map(stats.map((s) => [s.path, s]));
  for (const c of changes) {
    if (c.group !== group) continue;
    const s = by.get(c.path);
    if (!s) continue;
    if (s.binary) c.binary = true;
    else {
      c.added = s.added ?? 0;
      c.deleted = s.deleted ?? 0;
    }
  }
}

// ─── git log ─────────────────────────────────────────────────

/** 레코드 앞에 RS(0x1e), 필드는 NUL. 마지막 필드는 Co-Authored-By 트레일러 값들(US 0x1f로 구분) */
export const LOG_FORMAT = '%x1e%H%x00%h%x00%P%x00%an%x00%ct%x00%D%x00%s%x00%(trailers:key=Co-authored-by,valueonly,separator=%x1f)%x00';

/** Co-Authored-By 트레일러 값 중 Claude가 있는가 (이름 Claude 또는 noreply@anthropic.com) */
export function isClaudeCoAuthor(values: readonly string[]): boolean {
  return values.some((v) => /\bclaude\b/i.test(v) || /noreply@anthropic\.com/i.test(v));
}

/** 커밋 메시지 전체에서 트레일러 줄을 찾는다 (커밋 상세용) */
export function hasClaudeTrailer(message: string): boolean {
  const values: string[] = [];
  for (const m of message.matchAll(/^co-authored-by:\s*(.+)$/gim)) values.push(m[1]!);
  return isClaudeCoAuthor(values);
}

/** `git log --format=LOG_FORMAT --numstat -z` → 커밋 목록 (numstat은 통계로 합친다) */
export function parseLog(out: string): RepoCommit[] {
  const commits: RepoCommit[] = [];
  for (const rec of out.split('\x1e')) {
    if (!rec.trim()) continue;
    const f = rec.split('\0');
    if (f.length < 8) continue;
    const [sha, short, parents, author, ct, refs, subject, trailers] = f as [string, string, string, string, string, string, string, string];
    const c: RepoCommit = {
      sha,
      short,
      subject,
      author,
      ts: Number(ct) * 1000,
      parents: parents ? parents.split(' ').filter(Boolean) : [],
      claude: isClaudeCoAuthor(trailers.split('\x1f').map((s) => s.trim()).filter(Boolean)),
    };
    const refList = refs
      .split(', ')
      .map((r) => r.trim())
      .filter(Boolean);
    if (refList.length) c.refs = refList;
    const stats = parseNumstatZ(f.slice(8).join('\0'));
    if (stats.length) {
      c.stats = { files: stats.length, added: 0, deleted: 0 };
      for (const s of stats) {
        c.stats.added += s.added ?? 0;
        c.stats.deleted += s.deleted ?? 0;
      }
    }
    commits.push(c);
  }
  return commits;
}

// ─── for-each-ref / rev-list / worktree / remote ───────────────────

export const BRANCH_FORMAT = '%(refname:short)%00%(objectname)%00%(committerdate:unix)%00%(upstream:short)%00%(HEAD)';

/** `git for-each-ref --format=BRANCH_FORMAT refs/heads` */
export function parseBranches(out: string): RepoBranch[] {
  const list: RepoBranch[] = [];
  for (const line of out.split('\n')) {
    if (!line) continue;
    const [name, sha, ct, upstream, head] = line.split('\0');
    if (!name || !sha) continue;
    const b: RepoBranch = { name, sha, ts: Number(ct) * 1000, current: head === '*' };
    if (upstream) b.upstream = upstream;
    list.push(b);
  }
  return list;
}

/** `git rev-list --left-right --count A...B` → [A에만, B에만] */
export function parseLeftRight(out: string): { left: number; right: number } | undefined {
  const m = /^(\d+)\s+(\d+)/.exec(out.trim());
  return m ? { left: Number(m[1]), right: Number(m[2]) } : undefined;
}

/** `git worktree list --porcelain` */
export function parseWorktrees(out: string, currentPath: string): RepoWorktree[] {
  const list: RepoWorktree[] = [];
  for (const block of out.split(/\n\n+/)) {
    let w: RepoWorktree | undefined;
    for (const line of block.split('\n')) {
      const sp = line.indexOf(' ');
      const key = sp < 0 ? line : line.slice(0, sp);
      const val = sp < 0 ? '' : line.slice(sp + 1);
      if (key === 'worktree') w = { path: val, current: val === currentPath };
      else if (!w) continue;
      else if (key === 'HEAD') w.head = val;
      else if (key === 'branch') w.branch = val.replace(/^refs\/heads\//, '');
      else if (key === 'detached') w.detached = true;
      else if (key === 'bare') w.bare = true;
    }
    if (w) list.push(w);
  }
  return list;
}

/** `git remote -v` → 이름별 fetch URL */
export function parseRemotes(out: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const line of out.split('\n')) {
    const m = /^(\S+)\s+(\S+)\s+\(fetch\)$/.exec(line.trim());
    if (m && !map.has(m[1]!)) map.set(m[1]!, m[2]!);
  }
  return map;
}

/** github.com 원격 URL → owner/name. GitHub가 아니면 undefined */
export function githubSlug(url: string): string | undefined {
  const m =
    /^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com(?::\d+)?\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(url.trim());
  return m ? `${m[1]}/${m[2]}` : undefined;
}

/** 원격 URL에서 사용자 정보(토큰 등)를 지운다 (웹으로 보내기 전에) */
export function redactUrl(url: string): string {
  return url.replace(/^(\w+:\/\/)[^@/]+@/, '$1');
}

// ─── gh JSON ─────────────────────────────────────────────────

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const time = (v: unknown): number => {
  const t = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? t : 0;
};

/**
 * statusCheckRollup 항목들 → 성공/실패/진행 수.
 * CheckRun: status(COMPLETED…) + conclusion, StatusContext: state(SUCCESS/FAILURE/PENDING/ERROR).
 */
export function summarizeChecks(rollup: unknown): CheckSummary {
  const s: CheckSummary = { total: 0, passed: 0, failed: 0, pending: 0 };
  if (!Array.isArray(rollup)) return s;
  for (const c of rollup) {
    if (!isRecord(c)) continue;
    s.total++;
    const state = str(c.state).toUpperCase();
    const status = str(c.status).toUpperCase();
    const conclusion = str(c.conclusion).toUpperCase();
    if (state) {
      if (state === 'SUCCESS') s.passed++;
      else if (state === 'PENDING' || state === 'EXPECTED') s.pending++;
      else s.failed++;
    } else if (status && status !== 'COMPLETED') s.pending++;
    else if (conclusion === 'SUCCESS' || conclusion === 'NEUTRAL' || conclusion === 'SKIPPED') s.passed++;
    else s.failed++;
  }
  return s;
}

export const PR_FIELDS = 'number,title,url,headRefName,baseRefName,state,isDraft,reviewDecision,statusCheckRollup,author,createdAt,updatedAt';

export function parseGhPr(v: unknown): GithubPr | undefined {
  if (!isRecord(v) || typeof v.number !== 'number') return undefined;
  const state = str(v.state).toUpperCase();
  const pr: GithubPr = {
    number: v.number,
    title: str(v.title),
    url: str(v.url),
    branch: str(v.headRefName),
    base: str(v.baseRefName),
    state: state === 'MERGED' ? 'MERGED' : state === 'CLOSED' ? 'CLOSED' : 'OPEN',
    draft: v.isDraft === true,
    review: str(v.reviewDecision),
    checks: summarizeChecks(v.statusCheckRollup),
    createdAt: time(v.createdAt),
    updatedAt: time(v.updatedAt),
  };
  if (isRecord(v.author) && typeof v.author.login === 'string') pr.author = v.author.login;
  return pr;
}

/** `gh pr list --json PR_FIELDS` */
export function parseGhPrs(json: string): GithubPr[] {
  const v: unknown = JSON.parse(json);
  if (!Array.isArray(v)) return [];
  return v.map(parseGhPr).filter((p): p is GithubPr => !!p);
}

export const RUN_FIELDS = 'databaseId,name,displayTitle,headBranch,event,status,conclusion,url,createdAt,updatedAt';

/** `gh run list --json RUN_FIELDS` */
export function parseGhRuns(json: string): GithubRun[] {
  const v: unknown = JSON.parse(json);
  if (!Array.isArray(v)) return [];
  const runs: GithubRun[] = [];
  for (const r of v) {
    if (!isRecord(r) || typeof r.databaseId !== 'number') continue;
    runs.push({
      id: r.databaseId,
      name: str(r.name),
      title: str(r.displayTitle),
      branch: str(r.headBranch),
      event: str(r.event),
      status: str(r.status),
      conclusion: str(r.conclusion),
      url: str(r.url),
      createdAt: time(r.createdAt),
      updatedAt: time(r.updatedAt),
    });
  }
  return runs;
}

/** `gh repo view --json nameWithOwner,url,defaultBranchRef` */
export function parseGhRepo(json: string): { repo: string; url: string; defaultBranch: string } | undefined {
  const v: unknown = JSON.parse(json);
  if (!isRecord(v) || typeof v.nameWithOwner !== 'string') return undefined;
  const def = isRecord(v.defaultBranchRef) ? str(v.defaultBranchRef.name) : '';
  return { repo: v.nameWithOwner, url: str(v.url), defaultBranch: def || 'main' };
}

/** gh 실패 메시지 → 사용자에게 보여 줄 이유 */
export function ghFailureReason(err: { code?: unknown; stderr?: string; message?: string }): string {
  if (err.code === 'ENOENT') return 'gh CLI가 설치되어 있지 않습니다';
  const text = `${err.stderr ?? ''} ${err.message ?? ''}`;
  if (/auth login|not logged|authentication/i.test(text)) return 'gh에 로그인되어 있지 않습니다 (gh auth login)';
  if (/rate limit/i.test(text)) return 'GitHub API 사용 한도에 걸렸습니다 — 잠시 뒤 다시 시도합니다';
  if (/could not resolve|not found|404/i.test(text)) return 'GitHub에서 저장소를 찾을 수 없습니다 (권한 확인)';
  if (/ETIMEDOUT|timed out|SIGTERM/i.test(text)) return 'GitHub 응답이 늦습니다 — 잠시 뒤 다시 시도합니다';
  return `gh 호출 실패: ${text.trim().split('\n')[0]?.slice(0, 160) ?? ''}`;
}
