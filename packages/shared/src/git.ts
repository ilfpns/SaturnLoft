import type { Msg } from './messages.ts';

/** 저장소(오피스) 개발물 모니터링 — 읽기 전용 상태 */

export type ChangeGroup = 'staged' | 'unstaged' | 'untracked' | 'conflict';

/** 변경 파일 하나. 같은 파일이 staged·unstaged에 함께 있을 수 있다 */
export interface RepoFileChange {
  /** 저장소 최상위 기준 상대 경로 ('/' 구분). 추적 안 된 폴더는 끝이 '/' */
  path: string;
  /** 이름이 바뀐 경우 원래 경로 */
  origPath?: string;
  group: ChangeGroup;
  /** git 상태 글자: M A D R C T U ? */
  status: string;
  added?: number;
  deleted?: number;
  binary?: boolean;
}

export interface RepoCommit {
  sha: string;
  short: string;
  subject: string;
  author: string;
  /** 커밋(committer) 시각 epoch ms */
  ts: number;
  parents: string[];
  /** Co-Authored-By 트레일러에 Claude가 있음 */
  claude: boolean;
  /** 이 커밋을 가리키는 브랜치·태그 (HEAD -> main, origin/main 등) */
  refs?: string[];
  stats?: { files: number; added: number; deleted: number };
}

export interface RepoBranch {
  name: string;
  sha: string;
  /** 마지막 커밋 시각 epoch ms */
  ts: number;
  current: boolean;
  upstream?: string;
  /** 기본 브랜치 대비 (기본 브랜치 자신이면 없음) */
  aheadMain?: number;
  behindMain?: number;
}

export interface RepoWorktree {
  path: string;
  head?: string;
  branch?: string;
  detached?: boolean;
  bare?: boolean;
  /** 이 오피스 경로와 같은 worktree */
  current: boolean;
}

export interface CheckSummary {
  total: number;
  passed: number;
  failed: number;
  pending: number;
}

export interface GithubPr {
  number: number;
  title: string;
  url: string;
  branch: string;
  base: string;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  draft: boolean;
  /** APPROVED | CHANGES_REQUESTED | REVIEW_REQUIRED | '' */
  review: string;
  checks: CheckSummary;
  author?: string;
  createdAt: number;
  updatedAt: number;
}

export interface GithubRun {
  id: number;
  name: string;
  title: string;
  branch: string;
  event: string;
  /** queued | in_progress | completed ... */
  status: string;
  /** success | failure | cancelled | skipped ... (진행 중이면 '') */
  conclusion: string;
  url: string;
  createdAt: number;
  updatedAt: number;
}

export type RepoRemote =
  | { provider: 'local'; url?: string }
  | { provider: 'github'; available: false; reason: string; reasonMsg?: Msg; repo?: string; url?: string }
  | {
      provider: 'github';
      available: true;
      /** owner/name */
      repo: string;
      url: string;
      defaultBranch: string;
      prs: GithubPr[];
      /** 현재 브랜치의 PR (열린 것이 없으면 가장 최근 것) */
      currentPr?: GithubPr;
      runs: GithubRun[];
      fetchedAt: number;
    };

/** 오피스 하나(= git 최상위 폴더)의 저장소 상태. 서버는 저장소를 바꾸는 명령을 실행하지 않는다 */
export interface RepoState {
  officeId: string;
  name: string;
  path: string;
  /** 읽기에 실패하면 false + error */
  ok: boolean;
  error?: string;
  /** 현재 브랜치 (detached면 없음) */
  branch?: string;
  head?: string;
  detached: boolean;
  upstream?: string;
  /** upstream 대비 (마지막 fetch 기준) */
  ahead?: number;
  behind?: number;
  /** .git/FETCH_HEAD 수정 시각 (한 번도 fetch 안 했으면 없음) */
  lastFetchTs?: number;
  defaultBranch?: string;
  changes: RepoFileChange[];
  stashCount: number;
  branches: RepoBranch[];
  worktrees: RepoWorktree[];
  /** 최근 30개 (최신 → 오래된) */
  commits: RepoCommit[];
  remote: RepoRemote;
  updatedAt: number;
}

/** GET /api/repos/:officeId/diff */
export interface RepoDiff {
  path: string;
  group: ChangeGroup;
  binary: boolean;
  /** 200KB에서 잘렸음 */
  truncated: boolean;
  /** unified diff 본문 (바이너리면 '') */
  diff: string;
}

export interface RepoCommitFile {
  path: string;
  added?: number;
  deleted?: number;
  binary?: boolean;
}

/** GET /api/repos/:officeId/commits/:sha */
export interface RepoCommitDetail extends RepoCommit {
  email: string;
  body: string;
  files: RepoCommitFile[];
  patch: string;
  truncated: boolean;
  /** GitHub 원격이 있으면 커밋 URL */
  url?: string;
}

export interface TouchedFile {
  /** 저장소 상대 경로 */
  path: string;
  count: number;
  lastTs: number;
  /** 지금 변경 파일 목록에 있음 (이 세션이 바꿨고 아직 커밋 안 됨) */
  uncommitted?: boolean;
}

/** 에이전트(세션)가 만든 개발물 */
export interface AgentWork {
  /** 최근 순 */
  touchedFiles: TouchedFile[];
  /** 이 세션이 만든 커밋 sha (최신 → 오래된) */
  commits: string[];
  prs: number[];
}

/** 커밋 상태 배지 색 (웹·서버 공통): 실패 > 진행 > 성공 > 없음 */
export function checkState(c: CheckSummary | undefined): 'failed' | 'pending' | 'passed' | 'none' {
  if (!c || c.total === 0) return 'none';
  if (c.failed > 0) return 'failed';
  if (c.pending > 0) return 'pending';
  return 'passed';
}

/** 저장소의 CI 상태: 현재 브랜치 PR의 체크, 없으면 현재 브랜치의 마지막 워크플로 실행 */
export function repoCiState(repo: RepoState | undefined): 'failed' | 'pending' | 'passed' | 'none' {
  const r = repo?.remote;
  if (!r || r.provider !== 'github' || !r.available) return 'none';
  if (r.currentPr && r.currentPr.checks.total > 0) return checkState(r.currentPr.checks);
  const run = r.runs.find((x) => x.branch === repo.branch);
  if (!run) return 'none';
  if (run.status !== 'completed') return 'pending';
  if (run.conclusion === 'success' || run.conclusion === 'skipped' || run.conclusion === 'neutral') return 'passed';
  return 'failed';
}
