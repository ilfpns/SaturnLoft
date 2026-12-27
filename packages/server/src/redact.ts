/**
 * 화면(WS·API)으로 나가는 글에서 뚜렷한 비밀 값을 가린다 (sec-2 F9).
 * 원문은 따로 보관하지 않는다 — 들어오는 지점(버스·하네스 Task·Task 파일)에서 바로 가린다.
 * 패턴은 접두사가 분명한 것만 (오탐을 줄이려고): 일반 고엔트로피 문자열은 건드리지 않는다.
 */

export const REDACTED = '«redacted»';

/** 통째로 가리는 토큰 */
const TOKEN_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/g,
  /\bsk-ant-[A-Za-z0-9_-]{16,}/g, // Anthropic
  /\bsk-[A-Za-z0-9_-]{20,}/g, // OpenAI (sk-, sk-proj-, sk-svcacct-) 등
  /\b[rs]k_(?:live|test)_[A-Za-z0-9]{16,}/g, // Stripe
  /\bgh[pousr]_[A-Za-z0-9]{30,}/g, // GitHub 토큰
  /\bgithub_pat_[A-Za-z0-9_]{22,}/g,
  /\bglpat-[A-Za-z0-9_-]{20,}/g, // GitLab
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, // AWS access key id
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/g, // Slack
  /\bAIza[0-9A-Za-z_-]{35}\b/g, // Google API key
  /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, // JWT
];

/** `Bearer <토큰>` — 접두사는 남긴다 */
const BEARER = /\b(Bearer\s+)[A-Za-z0-9._~+/-]{16,}=*/g;

/** `password=…`, `"api_key": "…"`, `SECRET: …` — 이름과 구분자는 남기고 값만 */
const ASSIGNMENT =
  /\b((?:[A-Za-z0-9]+[_-])*(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?key|private[_-]?key|auth[_-]?token|access[_-]?token|refresh[_-]?token|client[_-]?secret|token)(?:["'])?\s*[:=]\s*["']?)([^\s"'`&,;]{4,})/gi;

/** 글 하나 가리기. 바뀐 것이 없으면 같은 문자열 */
export function redactSecrets(text: string): string {
  if (!text) return text;
  let out = text;
  for (const re of TOKEN_PATTERNS) out = out.replace(re, REDACTED);
  out = out.replace(BEARER, (_m, p: string) => `${p}${REDACTED}`);
  out = out.replace(ASSIGNMENT, (m, k: string, v: string) => (v === REDACTED || v.startsWith('«') ? m : `${k}${REDACTED}`));
  return out;
}

/** 객체 안의 모든 문자열 값을 가린다 (키는 그대로). 바뀐 것이 없으면 같은 객체 */
export function redactDeep<T>(value: T, depth = 0): T {
  if (typeof value === 'string') return redactSecrets(value) as T;
  if (depth > 8 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    let changed = false;
    const arr = value.map((v) => {
      const r = redactDeep(v, depth + 1);
      if (r !== v) changed = true;
      return r;
    });
    return (changed ? arr : value) as T;
  }
  let out: Record<string, unknown> | undefined;
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const r = redactDeep(v, depth + 1);
    if (r !== v) (out ??= { ...(value as Record<string, unknown>) })[k] = r;
  }
  return (out ?? value) as T;
}

/**
 * meta 안의 문자열 값을 가린다 (sec-7 S7-5). 오피스 매핑·부모 연결에 쓰는 식별/경로 키는 그대로 둔다
 * (경로가 바뀌면 오피스가 갈라진다). 바뀐 것이 없으면 같은 객체.
 */
const META_IDENTITY_KEYS: ReadonlySet<string> = new Set(['cwd', 'office', 'parent', 'transcript', 'herdr']);
export function redactMeta(meta: Record<string, unknown>): Record<string, unknown> {
  let out: Record<string, unknown> | undefined;
  for (const [k, v] of Object.entries(meta)) {
    if (META_IDENTITY_KEYS.has(k)) continue;
    const r = redactDeep(v, 1);
    if (r !== v) (out ??= { ...meta })[k] = r;
  }
  return out ?? meta;
}
