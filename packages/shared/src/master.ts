import type { Msg } from './messages.ts';
import type { EffortTier } from './plan.ts';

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
  state: 'open' | 'accepted' | 'dismissed';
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
}

/** merge.done data — 결과 요약 (요약 글은 에이전트 출력: summaryLang으로 쓰인 결과 요약, 신뢰 안 함) */
export interface MergeDoneData {
  gateId: string;
  files: { path: string; status: 'A' | 'M' | 'D' }[];
  summaries: { taskId: string; title: string; text: string }[];
}

/** GET …/master/permissions — pane이 권한 질문에서 기다림 (최소 경로 B) */
export interface PermissionWait {
  agent: string;
  role?: string;
  taskId?: string;
  /** Bash · Edit · Write … (화면 제목에서) */
  tool: string;
  /** 명령·대상 (제어 문자 뺌, 4 KB) */
  command: string;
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
