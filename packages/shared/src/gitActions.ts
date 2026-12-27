import type { Msg } from './messages.ts';
/** 저장소 안전 조작 (2단계): 미리보기 → 토큰 → 실행. 파괴적인 명령은 없다 */

export type GitActionKind = 'fetch' | 'switch' | 'branch' | 'stage' | 'unstage' | 'commit' | 'push' | 'pr' | 'delegate';

/** POST /api/repos/:officeId/actions/preview 본문 */
export type GitActionRequest =
  | { kind: 'fetch' }
  /** 기존 로컬 브랜치로 전환 (작업 트리가 깨끗해야 함) */
  | { kind: 'switch'; branch: string }
  /** 새 브랜치를 만들고 전환 */
  | { kind: 'branch'; name: string }
  | { kind: 'stage'; paths: string[] }
  | { kind: 'unstage'; paths: string[] }
  | { kind: 'commit'; message: string }
  | { kind: 'push' }
  | { kind: 'pr'; title: string; body: string; base: string }
  /** 직접 실행하지 않고 오피스의 git 에이전트(herdr 이름이 -git으로 끝남)에게 부탁 */
  | { kind: 'delegate'; request: string };

/** 확인 창이 필요한 동작 (기록을 남기거나 컴퓨터 밖으로 나가는 것) */
export const CONFIRM_ACTIONS: ReadonlySet<GitActionKind> = new Set(['commit', 'push', 'pr']);

export interface GitActionFile {
  path: string;
  /** git 상태 글자 (M A D R …) */
  status: string;
}

export interface GitActionCommit {
  sha: string;
  short: string;
  subject: string;
}

/** 미리보기 결과: 정확히 무엇이 일어나는지 + 짧게 사는 실행 토큰 */
export interface GitActionPreview {
  token: string;
  expiresAt: number;
  kind: GitActionKind;
  /** 한 줄 설명 (한국어) */
  summary: string;
  summaryMsg?: Msg;
  /** 실제로 실행할 명령 (보여 주기용) */
  command: string;
  /** command in the active language (placeholders like `<message>` are translated) */
  commandMsg?: Msg;
  needsConfirm: boolean;
  /** 기본 브랜치로 push: 이 글자(브랜치 이름)를 그대로 입력해야 실행된다 */
  confirmText?: string;
  files?: GitActionFile[];
  commits?: GitActionCommit[];
  /** 커밋 메시지·PR 제목 */
  message?: string;
  body?: string;
  target?: { remote?: string; branch?: string; base?: string; setUpstream?: boolean };
  /** delegate: 부탁받을 에이전트 */
  agent?: { id: string; name: string; status: string };
}

/** POST /api/repos/:officeId/actions 본문 */
export interface GitActionExecute {
  token: string;
  /** 기본 브랜치 push일 때 입력한 브랜치 이름 */
  confirmText?: string;
}

/** ~/.oh-my-agents/git-actions.log 한 줄 */
export interface GitActionLogEntry {
  ts: number;
  officeId: string;
  office: string;
  action: GitActionKind;
  ok: boolean;
  summary: string;
  summaryMsg?: Msg;
  /** 커밋 해시 (commit) */
  commit?: string;
  /** PR URL (pr) */
  url?: string;
  error?: string;
  errorMsg?: Msg;
}

export interface GitActionResult {
  ok: boolean;
  kind: GitActionKind;
  summary: string;
  summaryMsg?: Msg;
  /** git/gh 출력 (stdout + stderr, 잘림) */
  output: string;
  commit?: string;
  url?: string;
  error?: string;
  errorMsg?: Msg;
}

/** GET /api/repos/:officeId/actions */
export interface GitActionsInfo {
  log: GitActionLogEntry[];
  autoFetch: boolean;
  /** 지금 실행 중인 동작 */
  busy?: GitActionKind;
  /** 이 오피스의 git 에이전트 (있으면) */
  gitAgent?: { id: string; name: string; status: string };
  /** 커밋 초안을 만들면 스테이징된 diff를 보낼 곳 (API 키 연결이 있을 때, 예: Anthropic) */
  draftProvider?: string;
}

/** POST /api/repos/:officeId/actions/draft */
export interface CommitDraft {
  message: string;
  source: 'llm' | 'template';
  /** LLM이 실패해서 템플릿으로 대신한 이유 */
  note?: string;
  noteMsg?: Msg;
}

/** 기본 브랜치로 보이는 이름 (두 번 확인) */
export function isProtectedBranch(branch: string, defaultBranch: string | undefined): boolean {
  return branch === defaultBranch || branch === 'main' || branch === 'master';
}

/** PR 본문 끝에 붙는 한 줄 */
export const PR_FOOTER = '— Created with SaturnLoft';

/** Co-Authored-By 토글이 붙이는 트레일러 */
export const CLAUDE_TRAILER = 'Co-Authored-By: Claude <noreply@anthropic.com>';
