import type { HarnessLimit } from '@oma/shared';
import { isRecord } from '../../adapters/summary.ts';
import { koText, msg, type Msg } from '@oma/shared';

/**
 * 계정 레이트리밋 감지 (D32). 신호 문자열은 실제 도구에서 확인한 것:
 * - Claude Code 트랜스크립트: API 오류 줄 = `{"type":"assistant","isApiErrorMessage":true,"error":"<code>", message.content[text]}`.
 *   code는 rate_limit | overloaded | billing_error(사용 한도) | server_error | authentication_failed …
 *   구독 한도 문구: "You've hit your <limit> · resets 3pm", "You've reached your …", 예전 형식 "Claude AI usage limit reached|<epoch초>".
 * - Codex 세션: `event_msg` payload `token_count.rate_limits.{primary,secondary}.used_percent`(100이면 한도) + `resets_at`(epoch초),
 *   payload type `error`/`stream_error`의 message.
 * - herdr 화면(blocked·결과 없음): 같은 문구 + "rate limit", "429", "overloaded".
 */

export const LIMIT_COOLDOWN_MS = 15 * 60_000;
/** `overloaded`(서버 과부하, 계정 한도 아님)는 짧게 */
export const OVERLOADED_COOLDOWN_MS = 2 * 60_000;

/** 감지 결과 (종류는 부르는 쪽이 붙인다) */
export interface LimitSignal {
  until: number;
  reason: string;
  reasonMsg?: Msg;
}

const CLAUDE_CODES = new Set(['rate_limit', 'overloaded', 'billing_error']);
const LIMIT_TEXT_RE =
  /(you['’]ve (?:hit|reached) your[^\n]{0,60}limit|usage limit reached|claude ai usage limit reached|out of usage credits|rate[ _-]?limit(?:ed|_error)?\b|(?:status|error|http)[ :]*429\b|\b429 too many|overloaded(?:_error)?\b|too many requests)/i;

/** 과부하가 아닌 한도 문구 (LIMIT_TEXT_RE에서 overloaded만 뺀 것) */
const ACCOUNT_LIMIT_RE =
  /(you['’]ve (?:hit|reached) your[^\n]{0,60}limit|usage limit reached|out of usage credits|rate[ _-]?limit(?:ed|_error)?\b|(?:status|error|http)[ :]*429\b|\b429 too many|too many requests)/i;

const MIN = 60_000;

/** 문구 속 리셋 시각. 모르면 undefined */
export function parseReset(text: string, now: number): number | undefined {
  const epoch = /usage limit reached\|(\d{10,13})/i.exec(text);
  if (epoch) {
    const n = Number(epoch[1]);
    return n < 1e12 ? n * 1000 : n;
  }
  const rel = /resets in\s+(?:(\d+)\s*d(?:ays?)?\s*)?(?:(\d+)\s*h(?:ours?|r)?\s*)?(?:(\d+)\s*m(?:in(?:ute)?s?)?)?/i.exec(text);
  if (rel && (rel[1] || rel[2] || rel[3])) return now + ((Number(rel[1] ?? 0) * 24 + Number(rel[2] ?? 0)) * 60 + Number(rel[3] ?? 0)) * MIN;
  // "resets 3pm", "resets at 3:30 pm", "resets 15:00" (서버 로컬 시간대로 본다, 괄호 속 시간대는 무시)
  const at = /resets\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i.exec(text);
  if (at && (at[2] || at[3])) {
    let h = Number(at[1]);
    const m = Number(at[2] ?? 0);
    const ap = at[3]?.toLowerCase();
    if (ap === 'pm' && h < 12) h += 12;
    if (ap === 'am' && h === 12) h = 0;
    if (h > 23 || m > 59) return undefined;
    const d = new Date(now);
    d.setHours(h, m, 0, 0);
    let t = d.getTime();
    if (t <= now) t += 24 * 60 * MIN;
    return t;
  }
  return undefined;
}

/** 리셋 시각을 모를 때: 과부하 문구만 있으면 2분, 아니면 15분 */
function fallbackCooldown(text: string): number {
  return /overloaded/i.test(text) && !ACCOUNT_LIMIT_RE.test(text) ? OVERLOADED_COOLDOWN_MS : LIMIT_COOLDOWN_MS;
}

const firstLine = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 160);

/** 문구 → 신호 (레이트리밋 문구가 없으면 null) */
export function detectLimitText(text: string, now: number): LimitSignal | null {
  const m = LIMIT_TEXT_RE.exec(text);
  if (!m) return null;
  // 신호 문구가 있는 줄을 사유로
  const line = text.split('\n').find((l) => LIMIT_TEXT_RE.test(l)) ?? m[0];
  return { until: parseReset(text, now) ?? now + fallbackCooldown(text), reason: firstLine(line) };
}

function claudeText(obj: Record<string, unknown>): string {
  const msg = obj.message;
  if (!isRecord(msg)) return '';
  const c = msg.content;
  if (typeof c === 'string') return c;
  if (!Array.isArray(c)) return '';
  return c.map((b) => (isRecord(b) && b.type === 'text' && typeof b.text === 'string' ? b.text : '')).join('\n');
}

/** Claude Code 트랜스크립트 한 줄 → 신호. API 오류 줄만 본다 (일반 대화 속 "rate limit" 단어는 무시) */
export function detectClaudeLimit(obj: unknown, now: number): LimitSignal | null {
  if (!isRecord(obj) || obj.isApiErrorMessage !== true) return null;
  const text = claudeText(obj);
  const code = typeof obj.error === 'string' ? obj.error : '';
  if (CLAUDE_CODES.has(code)) return { until: parseReset(text, now) ?? now + (code === 'overloaded' ? OVERLOADED_COOLDOWN_MS : LIMIT_COOLDOWN_MS), reason: firstLine(text) || `API ${code}` };
  return detectLimitText(text, now);
}

const limitWhy = (m: Msg): { reason: string; reasonMsg: Msg } => ({ reason: koText(m), reasonMsg: m });

/** Codex 세션 한 줄 → 신호 */
export function detectCodexLimit(obj: unknown, now: number): LimitSignal | null {
  if (!isRecord(obj) || obj.type !== 'event_msg' || !isRecord(obj.payload)) return null;
  const p = obj.payload;
  if (p.type === 'token_count' && isRecord(p.rate_limits)) {
    for (const key of ['primary', 'secondary'] as const) {
      const w = p.rate_limits[key];
      if (!isRecord(w) || typeof w.used_percent !== 'number' || w.used_percent < 100) continue;
      const reset = typeof w.resets_at === 'number' ? w.resets_at * 1000 : undefined;
      return { until: reset && reset > now ? reset : now + LIMIT_COOLDOWN_MS, ...limitWhy(msg('limit.codex', { key, pct: w.used_percent })) };
    }
    return null;
  }
  if ((p.type === 'error' || p.type === 'stream_error') && typeof p.message === 'string') return detectLimitText(p.message, now);
  return null;
}

/**
 * 종류별 쿨다운 (모든 오피스가 함께 쓴다 — 계정 한도는 종류 단위).
 * 같은 종류에 다시 걸리면 더 늦은 until을 남긴다.
 */
export class RateLimits {
  private readonly map = new Map<HarnessLimit['kind'], HarnessLimit>();
  private readonly listeners = new Set<() => void>();

  constructor(private readonly now: () => number = Date.now) {}

  mark(kind: HarnessLimit['kind'], s: LimitSignal): boolean {
    if (s.until <= this.now()) return false;
    const have = this.map.get(kind);
    if (have && have.until >= s.until) return false;
    this.map.set(kind, { kind, until: s.until, reason: s.reason, ...(s.reasonMsg ? { reasonMsg: s.reasonMsg } : {}) });
    for (const l of this.listeners) l();
    return true;
  }

  /** 지금 쿨다운 중인 것 (지난 것은 지운다) */
  active(): HarnessLimit[] {
    const now = this.now();
    for (const [k, v] of this.map) if (v.until <= now) this.map.delete(k);
    return [...this.map.values()].map((l) => ({ ...l }));
  }

  limited(kind: string): HarnessLimit | undefined {
    return this.active().find((l) => l.kind === kind);
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
}
