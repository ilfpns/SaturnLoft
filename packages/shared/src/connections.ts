export type Provider = 'anthropic' | 'openai' | 'openai-compatible' | 'gemini';

export const PROVIDERS: readonly Provider[] = ['anthropic', 'openai', 'openai-compatible', 'gemini'];

/** GET /api/connections 항목 — apiKey는 마스킹된 것만 내려간다 */
export interface ConnectionInfo {
  id: string;
  provider: Provider;
  name: string;
  model: string;
  baseUrl?: string;
  /** 예: sk-...abcd */
  apiKeyMasked: string;
}

/** POST /api/connections 본문 */
export interface ConnectionInput {
  provider: Provider;
  name: string;
  apiKey: string;
  model: string;
  baseUrl?: string;
}
