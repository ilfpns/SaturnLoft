import { basename } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { AGENT_KINDS, AGENT_SOURCES, type AgentEvent, type AgentKind, type AgentSource, type UsageDelta } from '@oma/shared';
import { isRecord, plainLine, toolDetail } from './summary.ts';

type Emit = (e: AgentEvent) => void;

/**
 * 외부에서 받은 값을 AgentEvent로 검증·정규화한다.
 * 필수: agentId(비어 있지 않은 문자열), kind. source 기본 'webhook', ts 기본 now.
 */
export const MAX_AGENT_ID = 200;
export const MAX_NAME = 120;
const MAX_MODEL = 200;
const USAGE_KEYS = ['input', 'output', 'cacheRead', 'cacheWrite5m', 'cacheWrite1h'] as const;

/** 웹훅 usage: input/output 필수, cache* 생략 = 0. 모두 0 이상 유한한 수 */
function parseUsage(raw: unknown, model: string | undefined): UsageDelta | string {
  if (!isRecord(raw)) return 'usage must be an object';
  const out: UsageDelta = { input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 };
  for (const k of USAGE_KEYS) {
    const v = raw[k];
    if (v === undefined && k !== 'input' && k !== 'output') continue;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return `usage.${k} must be a number >= 0`;
    out[k] = v;
  }
  if (model !== undefined) out.model = model;
  return out;
}

export function parseAgentEvent(raw: unknown, now: number): AgentEvent | string {
  if (!isRecord(raw)) return 'event must be an object';
  const { agentId, kind, source, name, detail, taskId, tokens, ts, meta, model, usage } = raw;
  if (typeof agentId !== 'string' || agentId === '') return 'agentId is required';
  if (agentId.length > MAX_AGENT_ID) return `agentId must be at most ${MAX_AGENT_ID} characters`;
  if (typeof kind !== 'string' || !AGENT_KINDS.includes(kind as AgentKind)) return 'kind is invalid';
  if (source !== undefined && !AGENT_SOURCES.includes(source as AgentSource)) return 'source is invalid';
  if (name !== undefined && typeof name !== 'string') return 'name must be a string';
  if (typeof name === 'string' && name.length > MAX_NAME) return `name must be at most ${MAX_NAME} characters`;
  if (model !== undefined && (typeof model !== 'string' || model === '' || model.length > MAX_MODEL)) return 'model must be a non-empty string';
  const delta = usage === undefined ? undefined : parseUsage(usage, model as string | undefined);
  if (typeof delta === 'string') return delta;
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
  if (delta) e.usageDelta = delta;
  // usage 없이 model만 오면 사용량 0으로 모델만 알린다 (단가·컨텍스트 창 표시)
  else if (typeof model === 'string') e.usageDelta = { model, input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 };
  return e;
}

const CLAUDE_HOOK_KINDS: Record<string, AgentKind> = {
  SessionStart: 'online',
  UserPromptSubmit: 'thinking',
  PreToolUse: 'tool',
  PostToolUse: 'thinking',
  Notification: 'waiting-user',
  Stop: 'done',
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
    e.meta = { ...e.meta, cwd };
    // 이름은 세션 시작 때만 준다. 이후엔 트랜스크립트 어댑터의 aiTitle을 덮어쓰지 않도록.
    if (hookName === 'SessionStart') e.name = basename(cwd);
  }

  if (hookName === 'PreToolUse') {
    const tool = typeof payload.tool_name === 'string' ? payload.tool_name : 'tool';
    e.detail = toolDetail(tool, payload.tool_input);
  } else if (hookName === 'Notification' && typeof payload.message === 'string') {
    e.detail = plainLine(payload.message, 80);
  } else if (hookName === 'Stop' && typeof payload.last_assistant_message === 'string' && payload.last_assistant_message.trim()) {
    // payload에 마지막 응답(last_assistant_message)이 있으면 detail로 쓴다
    e.detail = plainLine(payload.last_assistant_message, 80);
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
