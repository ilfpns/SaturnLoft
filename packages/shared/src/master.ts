import type { Msg } from './messages.ts';
import type { EffortTier } from './plan.ts';
import type { TeamRoleSummary } from './roles.ts';

/**
 * NS1a — Master 대화의 카드·진행 줄 (plan-16 D108/D117/D118, brief-34 §3-2–3-4, brief-34-coord harness reply #3).
 * 진행 줄은 서버가 만든 이벤트다 (에이전트 글 아님). 같은 Task·목표·합치기·권한 줄은 같은 id로 제자리에서 바뀐다.
 * 기록: `.oma/chat/progress.jsonl` (dev3-46 대화 기록 `.oma/chat/<lead>.jsonl`과 따로 — 웹이 시각 순으로 섞는다)
 */

/** 진행 이벤트 종류 (coord reply #3 + addendum task.done; NS1a는 chat.proposal·merge.card 데이터도 같은 줄로) */
export type ProgressKind =
  | 'chat.proposal'
  | 'chat.proposal.invalid'
  | 'role.proposed'
  | 'role.accepted'
  | 'role.rejected'
  | 'agent.created'
  | 'pane.started'
  | 'pane.waitingPermission'
  | 'goal.created'
  | 'plan.ready'
  | 'task.dispatched'
  | 'task.working'
  | 'test.passed'
  | 'test.failed'
  | 'review.passed'
  | 'review.failed'
  | 'protected.waiting'
  | 'replan.done'
  | 'goal.escalated'
  | 'task.failed'
  | 'task.done'
  | 'held'
  | 'merge.waiting'
  | 'merge.done'
  | 'goal.done'
  | 'goal.stopped'
  | 'team.approval'
  | 'question.asked'
  | 'question.answered';

/** 실패 원인 6종 (plan-16 D113) */
export type FailCause = 'agent' | 'test' | 'conflict' | 'permission' | 'budget' | 'environment';

/** 화면에서 누를 수 있는 곳 (웹이 그 화면을 연다) */
export interface ProgressLink {
  kind: 'task' | 'goal' | 'gate' | 'agent' | 'plan';
  id: string;
}

export interface ProgressEvent {
  /** 줄 id (안정): `proposal:<n>` · `goal:<goalId>` · `plan:<goalId>` · `task:<taskId>` · `merge:<gateId>` · `perm:<agent>` */
  id: string;
  kind: ProgressKind;
  /** 마지막으로 바뀐 시각 (줄 순서는 firstAt) */
  at: number;
  firstAt: number;
  goalId?: string;
  taskId?: string;
  /** herdr 이름 */
  agent?: string;
  role?: string;
  link?: ProgressLink;
  /** 종류별 데이터 (아래 *Data 형식) */
  data?: Record<string, unknown>;
}

/** chat.proposal data — "이걸 목표로 만들까요?" 카드 (서버가 검증해 다시 쓴 값만) */
export interface ProposalCard {
  /** `p<n>` — 대화 턴 번호 */
  proposalId: string;
  goal: string;
  criteria: string[];
  /** 오피스에 이미 있는 역할 중 제안이 고른 것 (NS1a: 새 역할 없음) */
  roles: string[];
  tierHint?: EffortTier;
  /** 제안이 새 역할을 원했지만 만들지 않음 (카탈로그 없이 검사했을 때) */
  deferredRoles?: string[];
  /** 새 역할 블록 0..2 (D116, 서버가 검사해 다시 쓴 값) */
  newRoles?: NewRoleCard[];
  /** partial: 수락 중 새 역할 일부만 만들어짐 (sec-31 S31-3) — 다시 수락하면 이어서 한다 */
  state: 'open' | 'partial' | 'accepted' | 'dismissed';
  /** 이 카드가 이미 만든 새 역할 (다시 수락할 때 건너뛴다) */
  createdRoles?: string[];
  /** 수락해서 생긴 목표 (리더 계획이 없으면 Task id) */
  goalId?: string;
  taskIds?: string[];
}

/** GET …/master/merge-card/:gateId — "바뀐 내용을 프로젝트에 합칠까요?" (brief-34 M3) */
export interface MergeCard {
  gateId: string;
  status: 'pending' | 'approved' | 'rejected';
  /** 만든 담당·확인한 담당 (herdr 이름) */
  by: string[];
  reviewedBy: string[];
  files: { total: number; added: number; changed: number; deleted: number; list: { path: string; status: 'A' | 'M' | 'D' }[] };
  tests: { taskId: string; ok: boolean; command: string }[];
  reviews: { taskId: string; blocking: number | null }[];
  /** 합친 뒤에도 한 번에 되돌릴 수 있나 (merge 커밋 하나) */
  revertible: boolean;
  /** 자세히 (개발자용): `oma/integration → main` */
  from: string;
  to: string;
  commits: { short: string; subject: string }[];
  /** 이 카드의 Task들 (다시 고쳐 달라고 하기 대상) */
  taskIds: string[];
  /**
   * qa-30 A1: 보여 준 내용의 판 (Task들 + 통합 브랜치 머리 + 파일 목록). [합치기]는 이 값을 같이 보내고,
   * 그 사이 다른 Task가 들어와 내용이 바뀌었으면 409 master.mergeChanged
   */
  rev: string;
}

/** merge.done data — 결과 요약 (요약 글은 에이전트 출력: summaryLang으로 쓰인 결과 요약, 신뢰 안 함) */
export interface MergeDoneData {
  gateId: string;
  files: { path: string; status: 'A' | 'M' | 'D' }[];
  summaries: { taskId: string; title: string; text: string }[];
}

/** GET …/master/permissions — pane이 권한 질문에서 기다림 (최소 경로 B) */
/** a numbered answer the app may show (hidden "always" / "auto mode" options never leave the server — dev2-48) */
export interface WaitOption {
  n: number;
  label: string;
  /** "Type something": the answer is the user's text */
  text?: true;
}

export interface PermissionWait {
  agent: string;
  role?: string;
  taskId?: string;
  /** permission (default, older servers) · choice = a numbered question (AskUserQuestion, "Which option…") */
  kind?: 'permission' | 'choice';
  /** the question line ("Do you want to proceed?", "Which database…") */
  question?: string;
  /** the visible options (permission: for reading; choice: the buttons) */
  options?: WaitOption[];
  /** warning lines under the command ("Brace expansion") */
  notes?: string[];
  /** choice: the short tag above the question ("☐ Database") */
  header?: string;
  /** choice: the app can type a free-text answer (a "Type something" option and the pane id is known) */
  freeText?: boolean;
  /** on the progress line: false = a task the Master chat doesn't follow (API / Tasks-box goal) → inbox and panels only (dev2-49) */
  inChat?: boolean;
  /** Bash · Edit · Write … (화면 제목에서) */
  tool: string;
  /** 명령·대상 (제어 문자 뺌, 4 KB) — Bash는 설명 줄을 뺀 명령만 */
  command: string;
  /** "무엇을 하려는지" 한 줄 (Claude가 붙인 설명, 에이전트 글 — 신뢰 안 함). 없을 수 있다 */
  description?: string;
  /** 파일을 바꾸나 (파일 도구는 true, Bash는 명령으로 추정) */
  writes: boolean;
  /** [이번 한 번 실행하기]를 줄 수 있나 — 아니면 [터미널에서 보기]만 */
  oneTimeAllowed: boolean;
  refusal?: Msg;
  /** 답할 때 같이 보낸다 (화면이 바뀌었으면 409) */
  fingerprint: string;
}

/** question.asked / question.answered data — 작업자 질문 (D111) */
export interface QuestionData {
  qid: string;
  taskId: string;
  taskTitle: string;
  /** 작업자 글 (needs-decision, 한 줄로 다듬음 — 신뢰 안 함) */
  text: string;
  /** 누가 답하나: Master가 먼저, 기준·권한·비용·보호 파일은 사용자 */
  to: 'master' | 'user';
  topic?: 'criteria' | 'permissions' | 'cost' | 'protected' | 'master-unavailable' | 'master-deferred';
  state: 'queued' | 'asked' | 'open' | 'answered';
  answer?: string;
  by?: 'master' | 'user';
}

/** 제안 카드의 새 역할 블록 (brief-34 M1): 편집 가능 = name·description·base·paths(좁히기만)·kind */
export interface NewRoleCard {
  name: string;
  /** herdr 이름 (`<prefix>-<name>`) */
  agent: string;
  base: string;
  description: string;
  /** 고칠 수 있는 곳 (비면 읽기 전용) */
  paths: string[];
  kind: 'claude' | 'codex';
  /** base에서 온 권한 (보여 주기만) */
  write: boolean;
  git: 'none' | 'read' | 'write';
}

/** agent.created data — 새 행성 도착 연출 (brief-30 §44) */
export interface AgentCreatedData {
  agent: string;
  role: string;
  base: string;
  kind: 'claude' | 'codex';
  /** 행성 색 씨앗 (0–359, 이름 해시) */
  colorSeed: number;
  /** 첫 Task가 끝날 때까지 true (초록 테두리, 사용자 결정) */
  new: boolean;
}

// ─── "지금 확인할 것" 함 (plan-16 §5.1 D109, brief-34 §3-1 내 차례 띠) ───────────────

export type InboxKind =
  | 'merge-main'
  | 'gate'
  | 'protected-review'
  | 'permission'
  | 'question'
  | 'team-settings'
  | 'plan-preview'
  | 'contract-review'
  | 'goal-escalated'
  | 'task-failed'
  /** dev2-51: the user said no to an agent's command; the task waits for "try another way" or "drop it" */
  | 'user-denied'
  /** dev2-56 (qa-38 B1): a team made outside the app, never OK'd — "이 팀에 일을 맡길까요?" before the first task goes out */
  | 'team-approval';

/** 항목의 버튼 하나: 이 API를 부르면 답이 된다 (웹은 label만 그린다) */
export interface InboxAction {
  id: string;
  label: Msg;
  method: 'POST' | 'PATCH';
  url: string;
  body?: Record<string, unknown>;
}

export interface InboxItem {
  /** 안정 id: `gate:<id>` · `protected:<task>` · `perm:<agent>` · `question:<qid>` · `team-settings` · `preview:<goal>` · `contract:<task>` · `escalated:<goal>` · `failed:<cause>` */
  id: string;
  kind: InboxKind;
  risk: 'low' | 'medium' | 'high';
  /** 기다리기 시작한 시각 */
  since: number;
  /** 무엇 (한 줄) · 왜 묻는지 · 무시하면 (항상 "이 목표만 멈춰 있어요" 류) */
  what: Msg;
  why?: Msg;
  ifIgnored: Msg;
  /** 추천 버튼 하나 + 다른 선택 하나 (없을 수 있음). [자세히]는 link로 */
  primary?: InboxAction;
  secondary?: InboxAction;
  link?: ProgressLink;
  /** 같은 원인 묶음 (테스트 실패 3건) */
  count?: number;
  taskIds?: string[];
  goalId?: string;
  /** 진행 줄·대화 카드와 같은 id (한쪽에서 답하면 양쪽에서 닫힌다) */
  feedId?: string;
  /** task-failed (하나일 때): 실패 표준 데이터 (D113) — actions가 버튼 전부 (primary/secondary는 그 앞 두 API 버튼) */
  failure?: FailureInfo;
  /** team-settings: 역할 파일 변경과 설정 대기는 한 항목, 버튼은 따로 (design 합의) */
  roles?: string[];
  settingsPending?: boolean;
  /** permission: the parsed question, so the inbox row can show it and answer a choice (dev2-48) */
  perm?: PermissionWait;
  /** user-denied: the held task and the refused command (the row offers "try another way" / "drop the task") */
  denied?: { taskId: string; command: string; agent?: string };
  /** team-approval: each role and what it may do (write · git · paths), the lead first */
  team?: { prefix?: string; roles: TeamRoleSummary[] };
}

/** Master 머리 상태 칩 (서버가 정한다, 영어 소문자 그대로) */
export type MasterChip = 'idle' | 'planning' | 'working' | 'waiting' | 'blocked';

/** Master 머리 (D115 7상태 → 머리 다음 행동 1개) */
export interface MasterHead {
  chip: MasterChip;
  /** D115: no-harness · lead-off · idle · working · waiting · handing-over · moved */
  phase: 'no-harness' | 'lead-off' | 'idle' | 'working' | 'waiting' | 'handing-over' | 'moved';
  /** 머리 다음 행동 (없으면 버튼 숨김) */
  next?: 'setup' | 'start-lead' | 'take-over-here' | 'open-inbox';
}

/** GET /api/offices/:id/inbox */
export interface OfficeInbox {
  officeId: string;
  items: InboxItem[];
  /** 배지 숫자 (묶음은 1개로) */
  count: number;
  head: MasterHead;
}

// ─── 실패·복구 표준 (plan-16 §5.2 D113, brief-34 §3-5) ───────────────────

/** 실패 카드·함 항목의 버튼 (API를 부르거나 화면을 연다). 첫 번째가 Master 추천 (why 한 줄) */
export interface FailureAction {
  id: 'retry' | 'retry-latest' | 'hand-to' | 'restart' | 'open-budget' | 'open-terminal' | 'stop';
  label: Msg;
  /** 추천 이유 한 줄 (첫 번째 버튼에만) */
  why?: Msg;
  method?: 'POST' | 'PATCH';
  url?: string;
  body?: Record<string, unknown>;
  /** API 대신 화면 열기: budget = 한도 설정, terminal = 그 담당 pane */
  open?: { kind: 'budget' | 'terminal'; id?: string };
}

export interface FailureInfo {
  cause: FailCause;
  /** 사람 말 한 줄 (지금 언어) */
  reason: Msg;
  /** 원래 사유 (자세히, 개발자용) */
  detail?: Msg | string;
  /** Master가 이미 한 것: 시도 횟수, 목표의 재계획 횟수 */
  tried: { attempts: number; replans?: number };
  /** 이 작업의 결과가 아직 어디에도 합쳐지지 않음 (통합 브랜치에도) */
  nothingMerged: boolean;
  /** 프로젝트(main)는 그대로 — 승인된 main 합치기에 이 작업이 없음 */
  projectUnchanged: boolean;
  /** 보장 문구 ("아직 아무것도 합치지 않았어요. 프로젝트는 그대로예요") — 사실일 때만 */
  guarantee?: Msg;
  /** 끝내지 못한 변경을 남겨 둔 곳 (qa-29 B2) — "버린 건 없어요" */
  kept?: Msg;
  /** 순서대로 최대 3개 + 그만두기 (첫 번째 = Master 추천) */
  actions: FailureAction[];
}
