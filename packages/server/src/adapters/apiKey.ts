import { ADAPTER_DETAIL, isLoopbackBaseUrl, koText, msg, type AgentEvent, type Msg } from '@oma/shared';
import type { Adapter } from './types.ts';
import type { Connection, ConnectionStore } from '../connections.ts';
import { isRecord } from './summary.ts';

type Emit = (e: AgentEvent) => void;
type FetchFn = typeof fetch;

const ANTHROPIC_BASE = 'https://api.anthropic.com';
const OPENAI_BASE = 'https://api.openai.com/v1';
const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const ANTHROPIC_VERSION = '2023-06-01';
const PING_TIMEOUT_MS = 8000;
const COMPLETE_TIMEOUT_MS = 120_000;
const MAX_TOKENS = 1024;

export const apiAgentId = (c: Pick<Connection, 'id'>) => `api:${c.id}`;

/** Agent meta for a key: provider · model, plus `local` when it points at this computer (web shows the "local model" kind) */
const keyMeta = (c: Connection): Record<string, unknown> => ({ provider: c.provider, model: c.model, ...(isLoopbackBaseUrl(c.baseUrl) ? { local: true } : {}) });

export interface PingResult {
  ok: boolean;
  /** HTTP 상태 (응답이 왔을 때) */
  status?: number;
  /** 사람이 읽을 설명. 키·URL은 넣지 않는다 */
  message: string;
}

/** OpenAI 계열 인증 헤더. 로컬 서버(LM Studio 등)는 키가 비어 있을 수 있어 그때는 보내지 않는다 */
const bearer = (c: Connection): Record<string, string> => (c.apiKey ? { authorization: `Bearer ${c.apiKey}` } : {});

/** Gemini 인증 헤더. 키는 URL 쿼리(?key=)가 아니라 헤더로만 보낸다 (URL은 로그·오류에 섞이기 쉽다) */
const geminiAuth = (c: Connection): Record<string, string> => ({ 'x-goog-api-key': c.apiKey });

/** 연결 확인 요청 (models 목록). 키는 헤더에만 들어간다 — URL에는 절대 넣지 않는다. */
export function pingRequest(c: Connection): { url: string; headers: Record<string, string> } {
  switch (c.provider) {
    case 'anthropic':
      return {
        url: `${c.baseUrl ?? ANTHROPIC_BASE}/v1/models`,
        headers: { 'x-api-key': c.apiKey, 'anthropic-version': ANTHROPIC_VERSION },
      };
    case 'openai':
    case 'openai-compatible':
      return { url: `${c.baseUrl ?? OPENAI_BASE}/models`, headers: bearer(c) };
    case 'gemini':
      return { url: `${c.baseUrl ?? GEMINI_BASE}/models`, headers: geminiAuth(c) };
  }
}

/** Gemini generateContent 주소. 모델 이름은 "models/…" 접두어가 있어도 받는다 */
export const geminiGenerateUrl = (c: Connection): string =>
  `${c.baseUrl ?? GEMINI_BASE}/models/${encodeURIComponent(c.model.replace(/^models\//, ''))}:generateContent`;

export async function ping(c: Connection, fetchFn: FetchFn = fetch): Promise<PingResult> {
  const { url, headers } = pingRequest(c);
  try {
    // never follow redirects: a cross-origin 3xx would re-send x-api-key (undici strips only authorization/cookie) — sec-7 S7-4
    const res = await fetchFn(url, { headers, redirect: 'error', signal: AbortSignal.timeout(PING_TIMEOUT_MS) });
    if (res.ok) return { ok: true, status: res.status, message: ADAPTER_DETAIL.connected };
    return { ok: false, status: res.status, message: `HTTP ${res.status}` };
  } catch {
    // 오류 원문에는 URL·호스트가 섞일 수 있어 쓰지 않는다
    return { ok: false, message: ADAPTER_DETAIL.connectFailed };
  }
}

function pingEvent(c: Connection, r: PingResult, ts: number): AgentEvent {
  return {
    agentId: apiAgentId(c),
    source: 'api',
    name: c.name,
    kind: r.ok ? 'idle' : 'error',
    detail: r.ok ? c.model : r.message,
    ts,
    meta: keyMeta(c),
  };
}

export interface ApiKeyOptions {
  fetch?: FetchFn;
  now?: () => number;
}

/** 등록된 API 키를 확인해 연결마다 "대기 중" 캐릭터를 만든다. 실제 호출은 LlmClient가 한다. */
export class ApiKeyAdapter implements Adapter {
  readonly id = 'api-key';
  private readonly fetchFn: FetchFn;
  private readonly now: () => number;
  private emit: Emit | undefined;

  constructor(
    private readonly store: ConnectionStore,
    opts: ApiKeyOptions = {},
  ) {
    this.fetchFn = opts.fetch ?? fetch;
    this.now = opts.now ?? Date.now;
  }

  /** 수동 연결이라 항상 쓸 수 있다 */
  async detect(): Promise<boolean> {
    return true;
  }

  async start(emit: Emit): Promise<void> {
    this.emit = emit;
    await Promise.all((await this.store.list()).map((c) => this.check(c)));
  }

  stop(): void {
    this.emit = undefined;
  }

  /** 연결 하나를 확인하고 결과를 이벤트로 낸다 (start 전이면 이벤트 없이 결과만). */
  async check(c: Connection, emit: Emit | undefined = this.emit): Promise<PingResult> {
    const r = await ping(c, this.fetchFn);
    emit?.(pingEvent(c, r, this.now()));
    return r;
  }
}

/** 하네스가 쓰는 최소 LLM 호출 */
export class LlmClient {
  private readonly fetchFn: FetchFn;
  private readonly now: () => number;

  constructor(
    private readonly store: ConnectionStore,
    private readonly emit: Emit,
    opts: ApiKeyOptions = {},
  ) {
    this.fetchFn = opts.fetch ?? fetch;
    this.now = opts.now ?? Date.now;
  }

  /** 프롬프트 하나를 보내고 텍스트를 받는다. 앞뒤로 thinking → done(토큰 포함), 실패하면 error. */
  async complete(connectionId: string, prompt: string): Promise<string> {
    const c = await this.store.get(connectionId);
    if (!c) throw new LlmError(msg('llm.notFound', { id: connectionId }));
    const agentId = apiAgentId(c);
    const base = { agentId, source: 'api' as const, name: c.name, meta: keyMeta(c) };
    this.emit({ ...base, kind: 'thinking', detail: c.model, ts: this.now() });
    try {
      const { text, tokens } = await this.call(c, prompt);
      this.emit({ ...base, kind: 'done', detail: text.replace(/\s+/g, ' ').slice(0, 80), tokens, ts: this.now() });
      return text;
    } catch (err) {
      const reason: Msg = err instanceof LlmHttpError ? (err.reason ?? msg('raw', { s: err.message })) : msg('llm.callFailed');
      this.emit({ ...base, kind: 'error', detail: koText(reason), ts: this.now() });
      throw new LlmError(msg('join.colon', { a: c.name, b: reason }));
    }
  }

  private async call(c: Connection, prompt: string): Promise<{ text: string; tokens: { in: number; out: number } }> {
    const signal = AbortSignal.timeout(COMPLETE_TIMEOUT_MS);
    if (c.provider === 'anthropic') {
      const res = await this.fetchFn(`${c.baseUrl ?? ANTHROPIC_BASE}/v1/messages`, {
        method: 'POST',
        signal,
        redirect: 'error', // sec-7 S7-4: a redirect would re-send the key to whatever host Location names
        headers: { 'content-type': 'application/json', 'x-api-key': c.apiKey, 'anthropic-version': ANTHROPIC_VERSION },
        body: JSON.stringify({ model: c.model, max_tokens: MAX_TOKENS, messages: [{ role: 'user', content: prompt }] }),
      });
      if (!res.ok) throw new LlmHttpError(res.status);
      const json: unknown = await res.json();
      const content = isRecord(json) && Array.isArray(json.content) ? json.content : [];
      const text = content
        .map((b) => (isRecord(b) && b.type === 'text' && typeof b.text === 'string' ? b.text : ''))
        .join('');
      const u = isRecord(json) && isRecord(json.usage) ? json.usage : {};
      return { text, tokens: { in: Number(u.input_tokens) || 0, out: Number(u.output_tokens) || 0 } };
    }
    if (c.provider === 'openai' || c.provider === 'openai-compatible') {
      const res = await this.fetchFn(`${c.baseUrl ?? OPENAI_BASE}/chat/completions`, {
        method: 'POST',
        signal,
        redirect: 'error', // sec-7 S7-4: a redirect would re-send the key to whatever host Location names
        headers: { 'content-type': 'application/json', ...bearer(c) },
        body: JSON.stringify({ model: c.model, messages: [{ role: 'user', content: prompt }] }),
      });
      if (!res.ok) throw new LlmHttpError(res.status);
      const json: unknown = await res.json();
      const choice = isRecord(json) && Array.isArray(json.choices) && isRecord(json.choices[0]) ? json.choices[0] : {};
      const msg = isRecord(choice.message) ? choice.message : {};
      const u = isRecord(json) && isRecord(json.usage) ? json.usage : {};
      return {
        text: typeof msg.content === 'string' ? msg.content : '',
        tokens: { in: Number(u.prompt_tokens) || 0, out: Number(u.completion_tokens) || 0 },
      };
    }
    if (c.provider === 'gemini') {
      const res = await this.fetchFn(geminiGenerateUrl(c), {
        method: 'POST',
        signal,
        redirect: 'error', // sec-7 S7-4: a redirect would re-send the key to whatever host Location names
        headers: { 'content-type': 'application/json', ...geminiAuth(c) },
        body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }] }),
      });
      if (!res.ok) throw new LlmHttpError(res.status);
      const json: unknown = await res.json();
      const cand = isRecord(json) && Array.isArray(json.candidates) && isRecord(json.candidates[0]) ? json.candidates[0] : {};
      const content = isRecord(cand.content) && Array.isArray(cand.content.parts) ? cand.content.parts : [];
      // thinking 모델의 생각 요약(thought: true)은 답이 아니라 뺀다
      const text = content.map((p) => (isRecord(p) && p.thought !== true && typeof p.text === 'string' ? p.text : '')).join('');
      const u = isRecord(json) && isRecord(json.usageMetadata) ? json.usageMetadata : {};
      return {
        text,
        tokens: { in: Number(u.promptTokenCount) || 0, out: (Number(u.candidatesTokenCount) || 0) + (Number(u.thoughtsTokenCount) || 0) },
      };
    }
    throw new LlmHttpError(0, msg('llm.unsupported', { provider: c.provider }));
  }
}

class LlmHttpError extends Error {
  constructor(
    readonly status: number,
    readonly reason?: Msg,
  ) {
    super(reason ? koText(reason) : `HTTP ${status}`);
  }
}

/** LlmClient.complete 실패: message는 한국어(호환), msg는 웹이 지금 언어로 그릴 코드 */
export class LlmError extends Error {
  constructor(readonly msg: Msg) {
    super(koText(msg));
  }
}
