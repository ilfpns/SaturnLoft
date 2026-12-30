import { ADAPTER_DETAIL, type AgentEvent } from '@oma/shared';
import type { Adapter } from './types.ts';
import { isRecord } from './summary.ts';

type Emit = (e: AgentEvent) => void;
type FetchFn = typeof fetch;

export const SERVER_AGENT = 'ollama:server';

export interface OllamaOptions {
  /** 기본 env OLLAMA_HOST 또는 http://127.0.0.1:11434 */
  host?: string;
  fetch?: FetchFn;
  intervalMs?: number;
  timeoutMs?: number;
  now?: () => number;
}

function normalizeHost(h: string): string {
  const withProto = /^https?:\/\//.test(h) ? h : `http://${h}`;
  return withProto.replace(/\/+$/, '');
}

/** /api/ps 응답 → 로드된 모델 이름 목록. 형식이 이상하면 빈 목록. */
export function parseOllamaPs(json: unknown): string[] {
  if (!isRecord(json) || !Array.isArray(json.models)) return [];
  const names: string[] = [];
  for (const m of json.models) {
    if (!isRecord(m)) continue;
    const name = typeof m.name === 'string' && m.name ? m.name : typeof m.model === 'string' ? m.model : '';
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

/** 로컬 Ollama의 로드된 모델을 5초마다 확인한다. 모델마다 캐릭터 하나, 없으면 서버 하나. */
export class OllamaAdapter implements Adapter {
  readonly id = 'ollama';
  readonly host: string;
  private readonly fetchFn: FetchFn;
  private readonly intervalMs: number;
  private readonly timeoutMs: number;
  private readonly now: () => number;
  /** 지금 살아 있다고 알린 agentId들 */
  private live = new Set<string>();
  private timer: NodeJS.Timeout | undefined;

  constructor(opts: OllamaOptions = {}) {
    this.host = normalizeHost(opts.host ?? process.env.OLLAMA_HOST ?? 'http://127.0.0.1:11434');
    this.fetchFn = opts.fetch ?? fetch;
    this.intervalMs = opts.intervalMs ?? 5000;
    this.timeoutMs = opts.timeoutMs ?? 2000;
    this.now = opts.now ?? Date.now;
  }

  /** 응답하면 모델 목록, 못 하면 null */
  private async ps(): Promise<string[] | null> {
    try {
      const res = await this.fetchFn(`${this.host}/api/ps`, { signal: AbortSignal.timeout(this.timeoutMs) });
      if (!res.ok) return null;
      return parseOllamaPs(await res.json());
    } catch {
      return null;
    }
  }

  async detect(): Promise<boolean> {
    return (await this.ps()) !== null;
  }

  async start(emit: Emit): Promise<void> {
    if (this.timer) return;
    await this.poll(emit);
    this.timer = setInterval(() => void this.poll(emit), this.intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.live.clear();
  }

  sourceInfo(): Record<string, unknown> {
    return { host: this.host, models: [...this.live].filter((id) => id !== SERVER_AGENT).length };
  }

  /** 한 번 확인하고, 바뀐 에이전트만 이벤트로 낸다. */
  async poll(emit: Emit): Promise<void> {
    const models = await this.ps();
    const ts = this.now();
    const next = new Map<string, string>(); // agentId → 이름
    if (models) {
      if (models.length === 0) next.set(SERVER_AGENT, 'Ollama');
      for (const m of models) next.set(`ollama:${m}`, m);
    }
    for (const [id, name] of next) {
      if (this.live.has(id)) continue;
      emit({ agentId: id, source: 'ollama', kind: 'idle', name, ts, detail: id === SERVER_AGENT ? ADAPTER_DETAIL.noModels : ADAPTER_DETAIL.modelLoaded, meta: { host: this.host } });
    }
    for (const id of this.live) {
      if (!next.has(id)) emit({ agentId: id, source: 'ollama', kind: 'offline', ts, detail: models ? ADAPTER_DETAIL.modelUnloaded : ADAPTER_DETAIL.ollamaDown });
    }
    this.live = new Set(next.keys());
  }
}
