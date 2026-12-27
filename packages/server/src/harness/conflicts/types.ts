import type { AgentState, ConflictAction, ConflictCode, ConflictItem, HarnessLimit, RoleDef, Task } from '@oma/shared';
import type { Msg } from '@oma/shared';

/** herdr pane (필요한 것만, HerdrPane과 호환) */
export interface ScanPane {
  name?: string | undefined;
  paneId?: string | undefined;
  cwd?: string | undefined;
  /** claude, codex, … */
  agent?: string | undefined;
  agentId?: string | undefined;
  status?: string | undefined;
}

export type SettingsScope = 'global' | 'project' | 'local';

/** Claude Code settings 파일 하나 (읽기만) */
export interface SettingsFile {
  scope: SettingsScope;
  /** 사람에게 보일 경로 (`~/.claude/settings.json`, `.claude/settings.local.json`) */
  label: string;
  json: unknown;
}

/** 지시문 파일 (CLAUDE.md / AGENTS.md) */
export interface DocFile {
  scope: 'global' | 'project';
  /** 사람에게 보일 경로 */
  label: string;
  /** label의 메시지 코드 (전역/프로젝트 표시) */
  labelMsg?: Msg;
  /** 이 파일을 읽는 종류 (CLAUDE.md → claude, AGENTS.md → codex) */
  kind: 'claude' | 'codex';
  text: string;
}

/** 다른 오피스(저장소)의 하네스 접두사 */
export interface OtherOffice {
  prefix: string;
  root: string;
}

/** 감지기가 보는 세상 (모아서 넘긴다 → 감지기는 순수 함수) */
export interface ScanWorld {
  officeId: string;
  /** 저장소 최상위 */
  root: string;
  prefix: string;
  prefixPinned: boolean;
  roles: RoleDef[];
  /** herdr pane (herdr가 없으면 undefined) */
  panes: ScanPane[] | undefined;
  others: OtherOffice[];
  agents: AgentState[];
  settings: SettingsFile[];
  /** 훅 명령 → 그 명령이 부르는 스크립트 내용 (읽을 수 있을 때만) */
  scripts: Readonly<Record<string, string>>;
  /** 스크립트를 부르는 훅 명령인데 그 스크립트를 읽지 못한 것 */
  unreadable?: readonly string[] | undefined;
  /** 사용자 홈 (훅의 `~`·`$HOME` 범위 풀이) */
  home?: string | undefined;
  /** 이 저장소의 `owner/repo` (git remote) */
  slugs?: readonly string[] | undefined;
  docs: DocFile[];
  /** `git worktree list` (못 읽으면 undefined) */
  worktrees?: { path: string; branch?: string | undefined }[] | undefined;
  /** 런타임이 떠 있으면 */
  runtime?: { tasks: Task[]; worktrees: boolean; lockedBy?: { pid: number; host: string } | undefined } | undefined;
  /** 시작할 때 죽은 pid의 `.oma/lock`을 회수했다 */
  reclaimedLock?: { at: number } | undefined;
  /** 레이트리밋 쿨다운 중인 종류 */
  limits: HarnessLimit[];
  /** 사용자가 하네스에서 뺀 pane (herdr 이름) */
  excluded: readonly string[];
  /** 지금도 계속되는 자동 처리 기록의 처음 감지 시각 (key → epoch ms). 오래 계속되면 해결 불가로 올린다 */
  firstSeen: Readonly<Record<string, number>>;
  now: number;
}

/** 감지 결과 하나 (스캐너가 id·시각을 붙여 Conflict로 만든다) */
export interface Finding {
  key: string;
  item: ConflictItem;
  severity: 'auto-resolved' | 'unresolvable';
  code?: ConflictCode;
  /** auto-resolved의 정도 (Conflict.level) */
  level?: 'info' | 'warning';
  what: string;
  with: string;
  fix: string[];
  /** what/with/fix의 메시지 코드 */
  whatMsg?: Msg;
  withMsg?: Msg;
  fixMsg?: Msg[];
  actions: ConflictAction[];
  /** 앱이 할 일 (자동 회피) */
  effect?: Effect;
}

/**
 * 자동 회피:
 * - change-prefix: 접두사를 바꾼다 (사용자가 고정하지 않았을 때)
 * - hold-agent: 이 담당에게 새 배정을 하지 않는다
 * - hold-writes: 쓰기 Task 배정을 보류한다
 */
export type Effect = { kind: 'change-prefix'; to: string } | { kind: 'hold-agent'; name: string; reason: string; reasonMsg?: Msg } | { kind: 'hold-writes'; reason: string; reasonMsg?: Msg };

export type Detector = (w: ScanWorld) => Finding[];
