import type { Msg } from './messages.ts';
import type { HarnessBudget, HarnessLimit } from './task.ts';

/** OMA 하네스 (`.oma/` 형식): 역할 파일·설정·잠금. 오피스(git 저장소)마다 하나 */

export type RoleKind = 'claude' | 'codex';
export type RoleGitPerm = 'none' | 'read' | 'write';

/** Task를 실행시키는 방식 (plan-5 §6.2, D50): herdr pane / Task마다 프로세스(headless) / 사용자 세션이 MCP로 가져감 */
export type RunnerId = 'herdr' | 'headless' | 'mcp';
/** 역할 파일 `runner:` (D51). auto = 연결된 MCP 세션 → herdr → headless */
export type RunnerPref = 'auto' | RunnerId;
export const RUNNER_PREFS: readonly RunnerPref[] = ['auto', 'herdr', 'headless', 'mcp'];

/** `.oma/roles/<name>.md`의 frontmatter (+ 본문). 기본값이 채워진 상태 */
export interface RoleDef {
  /** herdr 이름 = <접두사>-<name> */
  name: string;
  kind: RoleKind;
  model?: string;
  /** 같은 역할 후보가 여러 종류일 때 선호 */
  prefer?: RoleKind;
  /** 분해·배정 담당 (오피스당 최대 1개) */
  orchestrator: boolean;
  permissions: { write: boolean; git: RoleGitPerm; paths: string[] };
  /** clearAt: 완료 시 컨텍스트 %가 이 값 이상이면 정리 */
  context: { clearAt: number; keepForFollowUp: boolean };
  /** 지시·결과 언어 */
  lang: string;
  /** 결과 파일에 반드시 들어갈 항목 */
  result?: string;
  /** 실행 방식 (D51). 없으면 auto */
  runner?: RunnerPref;
  /** 모르는 frontmatter 키 (그대로 보존) */
  extra: Record<string, unknown>;
  /** frontmatter 뒤 마크다운 본문 */
  body: string;
}

export interface RoleIssue {
  /** frontmatter 필드 (예: kind, permissions.git). 파일 전체면 '' */
  field: string;
  /** Korean text (compatibility); the web shows `messageMsg` in the active language when present */
  message: string;
  messageMsg?: Msg;
  severity: 'error' | 'warning';
}

/** 역할 파일 하나의 읽기 결과. 오류가 있으면 role이 없을 수 있다 */
export interface RoleFileInfo {
  /** `.oma/roles/` 아래 파일 이름 */
  file: string;
  role?: RoleDef;
  issues: RoleIssue[];
}

export interface HarnessLang {
  /** 사용자와 대화하는 역할(오케스트레이터)의 언어 */
  user: string;
  /** 작업자 지시·결과 언어 */
  worker: string;
}

/** `.oma/config.json` */
export interface HarnessConfig {
  prefix: string;
  /** 사용자가 접두사를 직접 정했다 → 이름이 겹쳐도 앱이 바꾸지 않는다 (U7) */
  prefixPinned?: boolean;
  /** 오피스 테스트 명령 (빈 문자열 = 없음) */
  testCommand: string;
  /** 테스트 게이트 제한 시간 (분). 없으면 10 */
  testTimeoutMin?: number;
  /** 일일 예산 (USD). null = 상한 없음 */
  dailyBudgetUsd: number | null;
  /** 멈춤 감지 (분). 없으면 기본값 { workingSilentMin: 10, blockedMin: 3 } */
  stall?: HarnessStall;
  lang: HarnessLang;
  /** 역할 경계 훅 등록 동의 (등록은 나중 단계에서) */
  hooksConsent: boolean;
  /** ISO 시각 */
  createdAt: string;
  version: 1;
}

export interface HarnessStall {
  /** 실행 중 담당이 working인데 이만큼 이벤트가 없으면 경고 */
  workingSilentMin: number;
  /** 담당이 blocked로 이만큼 있으면 "승인 대기" */
  blockedMin: number;
}

export const DEFAULT_STALL: HarnessStall = { workingSilentMin: 10, blockedMin: 3 };

/** `.oma/lock` */
export interface HarnessLock {
  harness: 'oh-my-agents';
  pid: number;
  startedAt: string;
  host: string;
}

/** GET /api/offices/:id/harness */
export interface HarnessStatus {
  root: string;
  initialized: boolean;
  config?: HarnessConfig;
  /** config.json을 읽지 못했을 때 */
  configError?: string;
  configErrorMsg?: Msg;
  roles: RoleFileInfo[];
  /** 역할 사이의 점검 (orchestrator 중복, git: write 여러 개 등) */
  officeIssues: RoleIssue[];
  lock: (HarnessLock & { stale: boolean }) | null;
  excludeRegistered: boolean;
  /** 온보딩 기본값 */
  suggestedPrefix: string;
  suggestedTestCommand: string;
  /** 런타임이 떠 있으면: 오늘 예산 사용 */
  budget?: HarnessBudget;
  /** 런타임이 떠 있으면: 레이트리밋 쿨다운 중인 종류 */
  limits?: HarnessLimit[];
}

/** preset = master·dev·git, small = master·dev (합치기는 사용자가), empty = 역할 없음 */
export type HarnessRoleSet = 'preset' | 'small' | 'empty';

/** POST /api/offices/:id/harness/init */
export interface HarnessInitRequest {
  prefix: string;
  /** 사용자가 제안과 다른 접두사를 직접 입력했다 */
  prefixPinned?: boolean;
  testCommand: string;
  dailyBudgetUsd: number | null;
  lang: HarnessLang;
  roleSet: HarnessRoleSet;
  addExclude: boolean;
  hooksConsent: boolean;
  /** 기존 config.json 덮어쓰기 (UI에는 없음) */
  force?: boolean;
}

export interface HarnessInitResult {
  /** 저장소 기준 상대 경로 (`.git/info/exclude`는 실제 위치) */
  created: string[];
  /** 이미 있어서 건드리지 않은 것 */
  skipped: string[];
  status: HarnessStatus;
}

/** GET /api/offices/:id/harness/prefix-check */
export interface PrefixCheck {
  ok: boolean;
  /** 형식 오류 */
  error?: string;
  errorMsg?: Msg;
  /** 이미 쓰는 곳 (herdr 이름 + 경로, 또는 다른 오피스 경로) */
  takenBy?: string;
  suggestion: string;
}

export const HARNESS_DEFAULT_RESULT = '- Summary / Files changed / Verification / Risks';
export const PREFIX_MAX = 12;
export const PREFIX_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
