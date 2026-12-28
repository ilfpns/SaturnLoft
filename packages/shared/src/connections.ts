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

/**
 * baseUrl이 이 컴퓨터(loopback)를 가리키는지. LM Studio · llama.cpp처럼 로컬 OpenAI 호환 서버는
 * 키 없이 쓰므로 openai-compatible + loopback이면 apiKey를 비워도 된다.
 */
export function isLoopbackBaseUrl(baseUrl: string | undefined): boolean {
  // shared에는 URL 전역이 없어(lib: ES만) 호스트를 직접 떼어 낸다. userinfo(@)가 있으면 거절
  const m = /^https?:\/\/(\[[^\]]*\]|[^/:?#@]+)(?::\d+)?(?:[/?#]|$)/i.exec(baseUrl ?? '');
  if (!m) return false;
  const host = m[1]!.toLowerCase();
  return host === 'localhost' || host === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(host);
}

/** apiKey가 필요 없는 연결인지 (openai-compatible + loopback baseUrl) */
export const keyOptional = (c: { provider: Provider; baseUrl?: string | undefined }): boolean =>
  c.provider === 'openai-compatible' && isLoopbackBaseUrl(c.baseUrl);
