import { basename } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { AGENT_KINDS, AGENT_SOURCES, type AgentEvent, type AgentKind, type AgentSource } from '@oma/shared';

type Emit = (e: AgentEvent) => void;

const SUMMARY_MAX = 60;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** 한 줄로 접고 길면 자른다. */
function oneLine(s: string, max = SUMMARY_MAX): string {
  const flat = s.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/**
 * 외부에서 받은 값을 AgentEvent로 검증·정규화한다.
 * 필수: agentId(비어 있지 않은 문자열), kind. source 기본 'webhook', ts 기본 now.
 */
export function parseAgentEvent(raw: unknown, now: number): AgentEvent | string {
  if (!isRecord(raw)) return 'event must be an object';
  const { agentId, kind, source, name, detail, taskId, tokens, ts, meta } = raw;
  if (typeof agentId !== 'string' || agentId === '') return 'agentId is required';
  if (typeof kind !== 'string' || !AGENT_KINDS.includes(kind as AgentKind)) return 'kind is invalid';
  if (source !== undefined && !AGENT_SOURCES.includes(source as AgentSource)) return 'source is invalid';
  if (name !== undefined && typeof name !== 'string') return 'name must be a string';
  if (detail !== undefined && typeof detail !== 'string') return 'detail must be a string';
  if (taskId !== undefined && typeof taskId !== 'string') return 'taskId must be a string';
  if (ts !== undefined && (typeof ts !== 'number' || !Number.isFinite(ts))) return 'ts must be a number';
  if (meta !== undefined && !isRecord(meta)) return 'meta must be an object';
  if (
    tokens !== undefined &&
    !(isRecord(tokens) && Number.isFinite(tokens.in) && Number.isFinite(tokens.out))
  ) {
    return 'tokens must be { in: number, out: number }';
  }

  const e: AgentEvent = {
    agentId,
    source: (source as AgentSource | undefined) ?? 'webhook',
    kind: kind as AgentKind,
    ts: (ts as number | undefined) ?? now,
  };
  if (name !== undefined) e.name = name;
  if (detail !== undefined) e.detail = detail;
  if (taskId !== undefined) e.taskId = taskId;
  if (tokens !== undefined) e.tokens = { in: tokens.in as number, out: tokens.out as number };
  if (meta !== undefined) e.meta = meta;
  return e;
}

/** 도구 입력에서 사람이 알아볼 만한 한 줄을 뽑는다. */
function summarizeToolInput(input: unknown): string | undefined {
  if (!isRecord(input)) return undefined;
  for (const key of ['command', 'file_path', 'path', 'pattern', 'url', 'query', 'description', 'prompt']) {
    const v = input[key];
    if (typeof v === 'string' && v.trim()) return oneLine(v);
  }
  const first = Object.values(input).find((v): v is string => typeof v === 'string' && v.trim() !== '');
  return first ? oneLine(first) : undefined;
}

const CLAUDE_HOOK_KINDS: Record<string, AgentKind> = {
  SessionStart: 'online',
  UserPromptSubmit: 'thinking',
  PreToolUse: 'tool',
  PostToolUse: 'thinking',
  Notification: 'waiting-user',
  Stop: 'waiting-user',
  SubagentStop: 'thinking',
  SessionEnd: 'offline',
};

/**
 * Claude Code hook 원본 payload(stdin JSON)를 AgentEvent로 바꾼다.
 * session_id가 없거나 모르는 hook 이벤트면 null.
 */
export function mapClaudeHook(payload: unknown, now: number = Date.now()): AgentEvent | null {
  if (!isRecord(payload)) return null;
  const { session_id: sessionId, hook_event_name: hookName, cwd } = payload;
  if (typeof sessionId !== 'string' || sessionId === '' || typeof hookName !== 'string') return null;
  const kind = CLAUDE_HOOK_KINDS[hookName];
  if (!kind) return null;

  const e: AgentEvent = { agentId: `cc:${sessionId}`, source: 'claude-code', kind, ts: now, meta: { hook: hookName } };
  if (typeof cwd === 'string' && cwd) {
    e.name = basename(cwd);
    e.meta = { ...e.meta, cwd };
  }

  if (hookName === 'PreToolUse') {
    const tool = typeof payload.tool_name === 'string' ? payload.tool_name : 'tool';
    const summary = summarizeToolInput(payload.tool_input);
    e.detail = summary ? `${tool}: ${summary}` : tool;
  } else if (hookName === 'Notification' && typeof payload.message === 'string') {
    e.detail = payload.message;
  }
  return e;
}

/** webhook 어댑터 라우트: POST /api/events, POST /api/hooks/claude */
export function registerWebhookRoutes(app: FastifyInstance, emit: Emit, now: () => number = Date.now): void {
  app.post('/api/events', async (req, reply) => {
    const body = req.body;
    const items = Array.isArray(body) ? body : [body];
    if (items.length === 0) return reply.code(400).send({ error: 'no events' });

    const t = now();
    const events: AgentEvent[] = [];
    for (const [i, raw] of items.entries()) {
      const parsed = parseAgentEvent(raw, t);
      if (typeof parsed === 'string') {
        return reply.code(400).send({ error: Array.isArray(body) ? `[${i}] ${parsed}` : parsed });
      }
      events.push(parsed);
    }
    // 전부 검증된 뒤에만 반영한다 (일부만 들어가는 일 없음).
    for (const e of events) emit(e);
    return { accepted: events.length };
  });

  app.post('/api/hooks/claude', async (req, reply) => {
    const e = mapClaudeHook(req.body, now());
    if (!e) return reply.code(204).send();
    emit(e);
    return { accepted: 1 };
  });
}
