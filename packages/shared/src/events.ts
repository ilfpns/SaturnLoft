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
}

/** 버스가 이벤트를 모아 만든 에이전트 현재 상태. */
export interface AgentState {
  id: string;
  name: string;
  source: AgentSource;
  status: AgentKind;
  detail?: string;
  lastTs: number;
  /** 누적 토큰 */
  tokens: { in: number; out: number };
  /** 최근 50개 */
  log: AgentEvent[];
  meta?: Record<string, unknown>;
}

/** 서버 → 웹 WebSocket 메시지 */
export type ServerMessage =
  | { type: 'snapshot'; agents: AgentState[]; tasks: Task[] }
  | { type: 'agent'; agent: AgentState }
  | { type: 'event'; event: AgentEvent }
  | { type: 'tasks'; tasks: Task[] }
  /** offline으로 오래 지나 목록에서 지워짐 */
  | { type: 'agent-removed'; id: string };
