import { SRV_KO, type Msg } from './messages.ts';
import type { RoleDef, RoleFileInfo, RoleGitPerm, RoleIssue, RoleKind } from './harness.ts';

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
  return d;
}

/** 쓰기 역할 (pane을 auto 권한 모드로 띄운다) */
export const isWriteRole = (r: Pick<RoleDef, 'permissions'>): boolean => r.permissions.write || r.permissions.git === 'write';
