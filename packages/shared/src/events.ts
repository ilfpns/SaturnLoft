import type { Task } from './task.ts';

export type AgentSource = 'claude-code' | 'codex' | 'api' | 'ollama' | 'webhook' | 'mcp';

export type AgentKind =
  | 'online'
  | 'offline'
  | 'idle'
  | 'thinking'
  | 'tool'
  | 'writing'
  | 'waiting-user'
  | 'error'
  | 'done';

export const AGENT_SOURCES: readonly AgentSource[] = ['claude-code', 'codex', 'api', 'ollama', 'webhook', 'mcp'];

export const AGENT_KINDS: readonly AgentKind[] = [
  'online',
  'offline',
  'idle',
  'thinking',
  'tool',
  'writing',
  'waiting-user',
  'error',
  'done',
];

/** 어댑터가 만들어 내는 통합 이벤트. 캐릭터와 대시보드는 이것만 본다. */
export interface AgentEvent {
  agentId: string;
  source: AgentSource;
  kind: AgentKind;
  name?: string;
  detail?: string;
  taskId?: string;
  tokens?: { in: number; out: number };
  /** epoch ms */
  ts: number;
  meta?: Record<string, unknown>;
  /**
   * 서버 내부용 반영 방식 (기본 'normal'):
   * - 'weak': 지금 thinking/tool/writing 중이면 상태를 덮지 않는다 (더 구체적인 어댑터 우선). 없으면 만든다.
   * - 'meta': 상태·로그는 그대로 두고 name/meta만 갱신한다. 아직 없는 에이전트면 생길 때 적용한다.
   */
  mode?: 'normal' | 'weak' | 'meta';
}

/** 버스가 이벤트를 모아 만든 에이전트 현재 상태. */
export interface AgentState {
  id: string;
  name: string;
  source: AgentSource;
  status: AgentKind;
  detail?: string;
  lastTs: number;
  /** 지금 상태가 시작된 시각 (epoch ms) */
  statusSince?: number;
  /** 누적 토큰 */
  tokens: { in: number; out: number };
  /** 최근 50개 */
  log: AgentEvent[];
  /** meta.displayName(문자열)이 있으면 name보다 우선한다 (예: herdr pane 이름) */
  meta?: Record<string, unknown>;
}

/** GET /api/sources 항목 */
export interface SourceStatus {
  id: string;
  detected: boolean;
  running: boolean;
  /** 어댑터별 추가 정보 (예: herdr { panes }) */
  info?: Record<string, unknown>;
}

/** 서버 → 웹 WebSocket 메시지 */
export type ServerMessage =
  | { type: 'snapshot'; agents: AgentState[]; tasks: Task[] }
  | { type: 'agent'; agent: AgentState }
  | { type: 'event'; event: AgentEvent }
  | { type: 'tasks'; tasks: Task[] }
  /** offline으로 오래 지나 목록에서 지워짐 */
  | { type: 'agent-removed'; id: string };
