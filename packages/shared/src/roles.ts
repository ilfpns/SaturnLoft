import { SRV_KO, type Msg } from './messages.ts';
import type { RoleDef, RoleFileInfo, RoleGitPerm, RoleIssue, RoleKind, RunnerPref } from './harness.ts';
import type { ConflictAction } from './conflicts.ts';

/** 하네스 "역할" 탭 (plan-2 §2.3, §9.1): 역할 폼·pane 띄우기·`/oma-agent` 스킬 설치 */

/** 역할 폼 입력 (= RoleDef에서 extra 뺀 것). 편집이면 기존 파일의 모르는 키는 서버가 보존한다 */
export interface RoleDraft {
  name: string;
  kind: RoleKind;
  model?: string;
  prefer?: RoleKind;
  orchestrator: boolean;
  permissions: { write: boolean; git: RoleGitPerm; paths: string[] };
  context: { clearAt: number; keepForFollowUp: boolean };
  lang: string;
  result?: string;
  /** 없으면 auto */
  runner?: RunnerPref;
  body: string;
}

/** POST /api/offices/:id/roles/preview, PUT 저장 결과 */
export interface RolePreview {
  /** `.oma/roles/<name>.md` */
  file: string;
  /** 쓸(쓴) 파일 내용 그대로 */
  text: string;
  /** 파서가 다시 읽은 결과 (폼 ↔ 파서 왕복). error가 있으면 저장 안 함 */
  issues: RoleIssue[];
  /** 다른 역할과의 겹침 (git: write 둘, orchestrator 둘 …) */
  overlaps: RoleIssue[];
  /** 같은 이름 파일이 이미 있다 (새 역할이면 저장 거절) */
  exists: boolean;
  /** 저장해도 되나 (issues·overlaps에 error 없음) */
  ok: boolean;
}

/** 역할에 연결된 herdr pane (`<prefix>-<role>`) */
export interface RolePane {
  name: string;
  paneId?: string;
  /** idle | working | blocked | done | unknown */
  status: string;
  agent?: string;
}

export interface RoleRow extends RoleFileInfo {
  /** 연결된 pane (살아 있는 것) */
  panes: RolePane[];
}

/** GET /api/offices/:id/roles */
export interface OfficeRoles {
  prefix: string;
  roles: RoleRow[];
  /**
   * dev3-54 (qa-33 N2): live panes of this project (`<prefix>-…`) whose role was deleted — still running a task, or not
   * closed yet. Listed so they can be closed once idle (DELETE /autostart/retired/:agent); they count toward the cap until then
   */
  retired?: { role: string; pane: RolePane }[];
  officeIssues: RoleIssue[];
  /** herdr를 찾을 수 없으면 false (pane 띄우기 불가) */
  herdr: boolean;
}

/** POST /api/offices/:id/roles/:name/start/preview — 실행 전에 보여 줄 정확한 명령 */
export interface PaneStartPlan {
  agent: string;
  /** 이 오피스 herdr 탭 (라벨 = 접두사). 없으면 만든다 */
  tab: { label: string; exists: boolean; tabId?: string };
  /** 사람이 읽는 명령 줄들 (그대로 실행) */
  commands: string[];
  /** commands in the active language (the new-pane placeholder is translated) */
  commandsMsg?: Msg[];
  cwd: string;
  /** 항상 default (D49). 'auto'는 예전 응답 호환 */
  permissionMode?: 'auto' | 'default';
  /** 시작을 막는 열린 충돌 (이름 공간·권한) — 있으면 시작 거절 */
  blockers: string[];
  blockersMsg?: Msg[];
}

/** POST /api/offices/:id/roles/:name/start */
export interface PaneStartResult {
  agent: string;
  paneId?: string;
  /**
   * ready: 에이전트가 떠서 입력을 받을 수 있음
   * trust-pending: 폴더 신뢰 등 승인 화면에서 멈춤 (agent_not_ready) — 사용자가 새 pane에서 직접 승인
   */
  state: 'ready' | 'trust-pending';
  message: string;
  messageMsg?: Msg;
}

// ─── 빠진 역할 자동 시작 (dev2-20, D49) ─────────────────────

/** 한 번에 새로 띄우는 pane 최대 수 */
export const AUTO_START_MAX_PANES = 4;

/** "한 명 더" (dev2-46): 쓰기 역할 하나가 가질 수 있는 pane 수 (기본 `<prefix>-<role>` + `-2`, `-3`) */
export const ROLE_MAX_PANES = 3;

/**
 * "한 명 더" before the user's OK (dev3-57): nothing started, the web asks "한 명 더 띄울까요?" and sends { approve: true }.
 * A normal 200 answer, not an error (qa-40 c1: a 403 here logged a console error on every first press)
 */
export interface RoleScaleAsk {
  ask: 'scale.notApproved' | 'scale.roleChanged';
  message: string;
  messageMsg: Msg;
}

/**
 * POST   /api/offices/:id/roles/:name/scale → 같은 역할 pane 하나 더 (`<prefix>-<role>-N`, 결과는 PaneStartResult, OK 전이면 RoleScaleAsk)
 * DELETE /api/offices/:id/roles/:name/scale → 쉬고 있는 추가 pane 하나 닫기 (기본 pane·일하는 pane은 닫지 않음)
 */
export interface RoleScaleDown {
  /** 닫은 herdr 이름 */
  stopped: string;
}

/**
 * 자동 시작한 담당의 상태
 * - starting: pane을 만들고 `herdr agent start` 중
 * - trust-pending: 폴더 신뢰 등 시작 화면에서 멈춤 — 사용자가 그 pane에서 직접 승인
 * - handshake: 첫 메시지(역할·결과 형식)를 보냈고 답을 기다림
 * - connected: 메시지를 받고 쉬는 중 → 배정 가능
 * - failed: 시작·메시지 실패 (message에 이유)
 */
export type AutoStartState = 'starting' | 'trust-pending' | 'handshake' | 'connected' | 'failed';

export interface AutoStartAgent {
  role: string;
  /** herdr 이름 `<prefix>-<role>` */
  agent: string;
  kind: RoleKind;
  paneId?: string;
  state: AutoStartState;
  /**
   * trust-pending에서 사용자가 "에이전트 준비됨"을 눌러야 핸드셰이크를 보낸다 (codex — sec-10 S10-2).
   * herdr가 Codex의 폴더 신뢰 화면을 idle로 보고하면 핸드셰이크의 Enter가 신뢰를 승인할 수 있어서, herdr 상태만 믿지 않는다.
   */
  confirm?: boolean;
  /** trust-pending: 화면이 사람 할 일을 보여 준다 (로그인·첫 실행·폴더 신뢰·권한 질문 — qa-23 M1). 앱은 키를 보내지 않는다 */
  need?: 'login' | 'first-run' | 'trust' | 'permission';
  message?: string;
  messageMsg?: Msg;
  /** 마지막으로 상태가 바뀐 시각 */
  at: number;
}

/** 새 pane 자리: tab = 새 탭의 첫 pane(왼쪽 큰 칸), right = 오른쪽 열 첫 칸, below = 오른쪽 열 아래에 쌓기 */
export type AutoStartPlace = 'tab' | 'right' | 'below';

export interface AutoStartPlanItem {
  role: string;
  agent: string;
  kind: RoleKind;
  orchestrator: boolean;
  place: AutoStartPlace;
  /** 실행할 `herdr agent start …` (새 pane 자리표시자 포함) */
  command: string;
  commandMsg?: Msg;
  /** claude: 항상 default (일반 승인 모드, D49) */
  permissionMode?: 'default';
}

/** GET /api/offices/:id/autostart/plan — 확인 창에 보여 줄 것 (실행하지 않음) */
export interface AutoStartPlan {
  /** 오피스 herdr 탭 (라벨 = 접두사) */
  tab: { label: string; exists: boolean };
  cwd: string;
  items: AutoStartPlanItem[];
  /** 한도(maxPanes)를 넘어 이번에는 띄우지 않는 역할 */
  deferred: string[];
  maxPanes: number;
  /** 시작을 막는 것 (충돌·예산·레이트리밋) — 있으면 시작 거절 */
  blockers: string[];
  blockersMsg?: Msg[];
  /** 막는 충돌 중 앱에서 바로 고를 수 있는 것 (위험 수용·Claude로 바꾸기 — qa-23 M7: 막힌 이유만 보이고 할 일이 없지 않게) */
  blockerActions?: { conflictId: string; code?: string; what: string; whatMsg?: Msg; actions: ConflictAction[] }[];
  /**
   * dev3-54 (qa-33 B1): the approved team changed (D78) and these planned roles got more power — they start only with
   * `approveTeam: true` on POST /autostart (the dialog lists `team.changes` as "Newly allowed: …")
   */
  teamPending?: { roles: string[]; team: TeamCheckView };
}

/** GET /api/offices/:id/autostart */
export interface AutoStartStatus {
  /** herdr가 없으면 false (자동 시작 불가 → 복사할 명령 안내) */
  herdr: boolean;
  /** "빠진 에이전트 자동 시작" (오피스마다, 기본 꺼짐) */
  enabled: boolean;
  maxPanes: number;
  /** 대기 중인 Task가 필요로 하는데 herdr에 없는 역할 */
  needed: string[];
  agents: AutoStartAgent[];
  /** herdr가 설치돼 있지만 응답하지 않는다 (서버가 꺼짐 — qa-23 M2) */
  herdrDown?: 'not-running' | 'error';
  /** 지금 에이전트를 띄우는 중 (취소할 수 있다 — N3) */
  starting?: boolean;
  /**
   * D78 (plan-11 §5.5, dev-79): the team the user approved for this project vs now. ok = reconnects without asking;
   * changed = only these changes need a look (weaker ones ask once); none / repo-changed = no approval for this repository
   */
  team?: TeamCheckView;
  /**
   * dev3-55: roles in `team.changes` whose file changed outside the app (role-trust hold, D92). Their card is the role-trust
   * card, which also lists the team change and approves both — the D78 card leaves them out (one card per change)
   */
  roleTrust?: string[];
}

/** one role as it counts for approval (D78 rolesFingerprint — the role body is not part of it) */
export interface TeamRoleSummary {
  name: string;
  kind: string;
  runner: string;
  model: string;
  orchestrator: boolean;
  write: boolean;
  git: string;
  paths: string[];
  permissionMode: string;
}

/** what identifies the repository the approval was given for (plan-13 §5.3); '' = unknown */
export interface RepoIdentity {
  rootCommit: string;
  commonDir: string;
  origin: string;
}

/** `~/.oh-my-agents/config.json` autoStart[<repo root>] — the approved team (replaces the old `true`) */
export interface TeamRecord {
  v: 1;
  approvedAt: string;
  repo: RepoIdentity;
  prefix: string;
  fingerprint: string;
  roles: TeamRoleSummary[];
}

/** one difference from the approved team. weaker = gives an agent more than before (asks once) */
export interface TeamChange {
  role: string;
  kind: 'added' | 'removed' | 'changed' | 'prefix';
  field?: 'kind' | 'runner' | 'model' | 'orchestrator' | 'write' | 'git' | 'paths' | 'permissionMode';
  from?: string;
  to?: string;
  weaker: boolean;
}

export type TeamCheckView = { state: 'ok' } | { state: 'none' } | { state: 'repo-changed' } | { state: 'changed'; changes: TeamChange[] };

/** GET /api/skills/oma-agent — `~/.claude/skills/oma-agent/` */
export interface SkillStatus {
  name: 'oma-agent';
  /** 설치 위치 (홈은 ~로) */
  path: string;
  /** missing: 없음 / installed: 같은 내용 / conflict: 같은 이름의 다른 스킬 (덮어쓰지 않음) */
  state: 'missing' | 'installed' | 'conflict';
  /** 앱에 든 SKILL.md (설치할 내용) */
  source: string;
}

export const OMA_AGENT_SKILL = 'oma-agent';
export const TRUST_PENDING_MESSAGE: string = SRV_KO['pane.trustPending'];

/** 역할 → 폼 입력 */
export function roleToDraft(r: RoleDef): RoleDraft {
  const d: RoleDraft = {
    name: r.name,
    kind: r.kind,
    orchestrator: r.orchestrator,
    permissions: { write: r.permissions.write, git: r.permissions.git, paths: [...r.permissions.paths] },
    context: { ...r.context },
    lang: r.lang,
    body: r.body,
  };
  if (r.model) d.model = r.model;
  if (r.prefer) d.prefer = r.prefer;
  if (r.result) d.result = r.result;
  if (r.runner) d.runner = r.runner;
  return d;
}

/** 쓰기 역할 (파일·git 쓰기). pane은 역할과 상관없이 일반 승인 모드로 띄운다 (D49) */
export const isWriteRole = (r: Pick<RoleDef, 'permissions'>): boolean => r.permissions.write || r.permissions.git === 'write';
