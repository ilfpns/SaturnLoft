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

/** 역할 등급 (plan-12 §2): core = master·dev·git, specialist = 카탈로그 전문가 */
export type RoleTier = 'core' | 'specialist';
export const ROLE_TIERS: readonly RoleTier[] = ['core', 'specialist'];
/** 결과를 읽는 쪽 (D44) */
export type RoleAudience = 'lead' | 'user';
export const ROLE_AUDIENCES: readonly RoleAudience[] = ['lead', 'user'];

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
  /** 언제 이 역할을 쓰나 (행동형 한 문장, 라우팅 매칭 — plan-12 §2.1) */
  description?: string;
  /** 결과에 더 낼 산출물 형식 */
  produces?: string;
  /** core(master·dev·git) | specialist(카탈로그 전문가) */
  tier?: RoleTier;
  /** 할 일 없이 이 분이 지나면 정리 제안 (자동 종료 아님) */
  retireAfterIdleMin?: number;
  /** 결과를 읽는 쪽 (D44): lead면 간결 출력 */
  audience?: RoleAudience;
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
  /** 목표 분해 컴포넌트 켜고 끄기 (plan-12 §5.3). 없으면 모두 켬, 미리보기는 등급 L만 */
  orchestration?: Partial<HarnessOrchestration>;
  lang: HarnessLang;
  /** 역할 경계 훅 등록 동의 (등록은 나중 단계에서) */
  hooksConsent: boolean;
  /** ISO 시각 */
  createdAt: string;
  version: 1;
}

/**
 * 목표 분해 컴포넌트 (plan-12 §5.3, "모델이 못 하는 것"이라는 가정 — 지표로 효과를 보며 끌 수 있다):
 * - acceptanceList: 리더가 기준 목록·Task 그래프로 나눔 (끄면 목표 = Task 1개, 예전처럼)
 * - contracts: contract Task는 계약을 쓰고 멈춤 → 승인 뒤 구현
 * - ledgerExcerpt: 지시에 원장 발췌를 붙임
 * - review: 계획 Task(리뷰어 Task가 없는 쓰기 Task)에 자동 리뷰
 * - replanning: 진전이 없으면 다시 계획
 * - preview: 계획 미리보기 — L(등급 L만, 기본) | always | never (D89)
 */
export interface HarnessOrchestration {
  acceptanceList: boolean;
  contracts: boolean;
  ledgerExcerpt: boolean;
  review: boolean;
  replanning: boolean;
  preview: 'L' | 'always' | 'never';
}
export const DEFAULT_ORCHESTRATION: HarnessOrchestration = { acceptanceList: true, contracts: true, ledgerExcerpt: true, review: true, replanning: true, preview: 'L' };
/** 설정 → 빈 곳은 기본값 */
export const orchestrationOf = (cfg: { orchestration?: Partial<HarnessOrchestration> | undefined } | null | undefined): HarnessOrchestration => ({ ...DEFAULT_ORCHESTRATION, ...(cfg?.orchestration ?? {}) });

/**
 * 사용자 소유 하네스 설정 (`~/.oh-my-agents/config.json` `harness[<repo root>]`, sec-25 S25-4).
 * 게이트를 약하게 하는 값·동의는 에이전트가 쓸 수 있는 `.oma/config.json`에 두지 않는다
 */
export interface HarnessUserSettings {
  orchestration: Partial<HarnessOrchestration>;
  /** 하루 상한 올리기 (없으면 기본값) */
  dailyCaps: { specialists?: number; replans?: number };
  /** 동의 (모두 기본 꺼짐) — 강제(D90)가 들어간 뒤에 쓰는 자리 (S25-7/S25-9 스텁) */
  consent: { alwaysAllowSpecialists: boolean; crossModelReview: boolean; mcpRoles: boolean };
  /**
   * qa-26 M2 / brief-34 §3-6 [Keep previous settings]: the `.oma/config.json` orchestration the user looked at and declined.
   * While the file still says exactly this, it isn't offered again; any other edit is
   */
  declinedLocal?: Partial<HarnessOrchestration>;
}
export const DEFAULT_HARNESS_USER_SETTINGS: HarnessUserSettings = { orchestration: {}, dailyCaps: {}, consent: { alwaysAllowSpecialists: false, crossModelReview: false, mcpRoles: false } };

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
  /** v2 (qa-23 M3): stable machine id (hash), the holder process start time, the holder's periodic heartbeat */
  v?: 2;
  hostId?: string;
  pidStartedAt?: string;
  heartbeatAt?: string;
  /** dev-73 (plan-11 §5.1): random id of the holding server process; `handing-over` while it hands the office to another */
  instanceId?: string;
  state?: 'handing-over';
  /** the holder's local web port (qa-27 U4: "another SaturnLoft (this Mac · port 4427)") */
  port?: number;
}

/**
 * Harness takeover (plan-11 D77, dev-73) as one server sees it, for one office:
 * - incoming: this server holds the office and another asked for it (hands over at `handAt` unless rejected)
 * - outgoing: this server asked to take it over
 * - moved: this server handed it over (shows "moved to another SaturnLoft"); `incomplete` = the other side never took the lock (taken back)
 */
export interface HarnessTakeoverView {
  /** needsConfirm (sec-29 S29-2 c): a takeover once didn't complete here → only [Hand over] on a screen hands it over (handAt 0) */
  incoming?: { host: string; handAt: number; needsConfirm?: boolean; handingOver?: boolean };
  outgoing?: {
    phase: 'waiting' | 'handing-over' | 'rejected' | 'no-answer' | 'busy' | 'done' | 'failed';
    since: number;
    /** holder's planned hand-over time (it saw the request) */
    handAt?: number;
    host?: string;
    /** no answer and the holder's lock is stale → [Take over anyway] */
    canForce?: boolean;
    /** the holder saw the request and waits for its user's [Hand over] (S29-2 c) */
    awaitingConfirm?: boolean;
  };
  moved?: { at: number; host: string };
  incomplete?: { at: number };
}

/** GET /api/offices/:id/harness/takeover */
export interface HarnessTakeoverStatus {
  /** the live holder (another server). Missing = nobody else holds it */
  heldBy?: { host: string; pid: number; sameMachine: boolean; lastBeatMs?: number; stale: boolean; oldVersion?: boolean; port?: number };
  /** this server runs the office */
  mine: boolean;
  takeover?: HarnessTakeoverView;
}

/** GET /api/offices/:id/harness */
export interface HarnessStatus {
  root: string;
  initialized: boolean;
  config?: HarnessConfig;
  /** config.json을 읽지 못했을 때 */
  configError?: string;
  configErrorMsg?: Msg;
  /** `.oma/` is committed to git (HEAD) → the runtime won't start (qa-23 M8: the UI shows the reason and the fix) */
  committed?: boolean;
  /**
   * qa-25 N2: the office folder can't hold a harness — `none` = not inside a git repository, `subfolder` = inside one but not
   * its top (`repoTop`). Only GET /harness reports this (200, everything else empty); init and the other routes still 400
   */
  notRepo?: 'none' | 'subfolder';
  repoTop?: string;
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

/**
 * 결과 파일 2층 형식 (D45) — 지시 파일(renderInstruction)과 핸드셰이크가 같은 글을 쓴다.
 * 요약 `<agent>--<N>-result.md`(필드 + 마지막 줄 `<role> done|failed`), 긴 내용은 `<agent>--<N>-detail.md`.
 * 지금 하네스가 읽는 건 마지막 줄(완료 신호)과 리뷰의 `Blocking:` 줄뿐 — 필드 파싱은 나중 (D44–D47)
 */
export const RESULT_SUMMARY_FIELDS = ['status', 'changed', 'verify', 'risks', 'needs-decision', 'blocking', 'detail'] as const;
export const RESULT_SUMMARY_MAX_LINES = 15;
export const HARNESS_DEFAULT_RESULT = RESULT_SUMMARY_FIELDS.join(' / ');
/** 예전 프리셋 기본값 — 역할 파일에 남아 있으면 새 기본값으로 본다 */
export const HARNESS_LEGACY_DEFAULT_RESULT = '- Summary / Files changed / Verification / Risks';

/** `…-result.md` → `…-detail.md` (`<N>` 자리표시도 그대로) */
export const detailPathOf = (resultPath: string) => resultPath.replace(/-result\.md$/, '-detail.md');

/** 앱 화면 언어 (요약 파일 값의 언어, dev-70). 서버는 웹이 알려 준 값을 기억한다 */
export type SummaryLang = 'en' | 'ko';
export const SUMMARY_LANGS: readonly SummaryLang[] = ['en', 'ko'];
export const isSummaryLang = (v: unknown): v is SummaryLang => v === 'en' || v === 'ko';
const SUMMARY_LANG_NAME: Record<SummaryLang, string> = { en: 'English', ko: 'Korean' };

/**
 * 2층 결과 형식 한 문단 (영어, 한 줄) — 결과 경로·역할 이름·요약 언어만 들어간다.
 * 요약 값은 사용자 화면 언어로, 필드 키와 마지막 줄은 영어 그대로 (파싱용, dev-70)
 */
export function resultFormatText(resultPath: string, roleName: string, lang: SummaryLang = 'en'): string {
  return [
    `Write the result to ${resultPath} in two layers.`,
    `Summary (that file, at most ${RESULT_SUMMARY_MAX_LINES} lines): one line per field — ${RESULT_SUMMARY_FIELDS.map((f) => `${f}:`).join(' ')} (blocking: only for reviews; detail: the detail file path or none).`,
    `Write the summary values in ${SUMMARY_LANG_NAME[lang]} (the user's app language); keep the field keys exactly as written above, in English.`,
    `Details (long logs, diffs, reasoning) go in ${detailPathOf(resultPath)}, in any language; skip it if the summary says everything.`,
    `The last line of the summary must be exactly "${roleName} done" or "${roleName} failed".`,
  ].join(' ');
}
export const PREFIX_MAX = 12;
export const PREFIX_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
