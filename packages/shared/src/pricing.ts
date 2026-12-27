import type { AgentUsage } from './events.ts';

/** USD / 1M 토큰. context = 컨텍스트 창 크기(토큰) */
export interface ModelPrice {
  input: number;
  output: number;
  cacheRead: number;
  context: number;
}

export type PricingTable = Record<string, ModelPrice>;

const M = 1_000_000;
const K200 = 200_000;

/**
 * 기본 단가표 (2026-10 공개가 기준 — 화면에는 "추정"으로 표시).
 * 캐시 쓰기는 input 단가에서 계산한다: 5분 = ×1.25, 1시간 = ×2.
 * OpenAI 등은 넣지 않는다(비용 없이 토큰만).
 */
export const DEFAULT_PRICING: PricingTable = {
  'claude-fable-5-1': { input: 10, output: 50, cacheRead: 0.25, context: M },
  'claude-fable-5': { input: 10, output: 50, cacheRead: 0.25, context: M },
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, context: M },
  'claude-opus-5': { input: 5, output: 25, cacheRead: 0.5, context: M },
  'claude-opus-4-8': { input: 5, output: 25, cacheRead: 0.5, context: M },
  'claude-opus-4-7': { input: 5, output: 25, cacheRead: 0.5, context: M },
  'claude-opus-4-6': { input: 5, output: 25, cacheRead: 0.5, context: M },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.2, context: M },
  'claude-sonnet-5': { input: 2, output: 10, cacheRead: 0.2, context: M },
  'claude-sonnet-4-6': { input: 3, output: 15, cacheRead: 0.3, context: M },
  'claude-sonnet-4-5': { input: 3, output: 15, cacheRead: 0.3, context: K200 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01, context: M },
  'claude-haiku-4-5': { input: 1, output: 5, cacheRead: 0.1, context: K200 },
};

export const CACHE_WRITE_5M = 1.25;
export const CACHE_WRITE_1H = 2;

/** 모델 id 정규화: 소문자, `[1m]` 같은 꼬리표와 날짜 접미사(-20260101) 제거 */
export function normalizeModel(model: string): string {
  return model
    .trim()
    .toLowerCase()
    .replace(/\[[^\]]*\]$/, '')
    .replace(/-\d{8}$/, '');
}

/** 접두사 매칭(가장 긴 키 우선, 경계는 끝 또는 '-'). 모르는 모델이면 undefined. */
export function findPrice(model: string | undefined, table: PricingTable = DEFAULT_PRICING): ModelPrice | undefined {
  if (!model) return undefined;
  const m = normalizeModel(model);
  let best: string | undefined;
  for (const key of Object.keys(table)) {
    const k = normalizeModel(key);
    if ((m === k || m.startsWith(`${k}-`)) && (!best || k.length > normalizeModel(best).length)) best = key;
  }
  return best ? table[best] : undefined;
}

/** 사용량 × 단가 → USD */
export function estimateCost(u: Pick<AgentUsage, 'input' | 'output' | 'cacheRead' | 'cacheWrite5m' | 'cacheWrite1h'>, p: ModelPrice): number {
  return (
    (u.input * p.input +
      u.output * p.output +
      u.cacheRead * p.cacheRead +
      u.cacheWrite5m * p.input * CACHE_WRITE_5M +
      u.cacheWrite1h * p.input * CACHE_WRITE_1H) /
    1_000_000
  );
}

/** 단가표를 적용해 costUsd·contextWindow를 채운 usage (모르는 모델이면 비용 없음). 날짜 버킷도 같은 모델 단가로. */
export function priceUsage(u: AgentUsage, table: PricingTable = DEFAULT_PRICING): AgentUsage {
  const p = findPrice(u.model, table);
  const out: AgentUsage = { ...u };
  delete out.costUsd;
  if (u.daily) {
    out.daily = {};
    for (const [k, d] of Object.entries(u.daily)) {
      const day = { ...d };
      delete day.costUsd;
      if (p) day.costUsd = estimateCost(d, p);
      out.daily[k] = day;
    }
  }
  if (!p) return out;
  out.costUsd = estimateCost(u, p);
  if (out.contextWindow === undefined) out.contextWindow = p.context;
  return out;
}

/** usage → 호환용 tokens */
export function usageTokens(u: AgentUsage): { in: number; out: number } {
  return { in: u.input + u.cacheRead + u.cacheWrite5m + u.cacheWrite1h, out: u.output };
}

/** 설정 파일의 pricing 값 검증 (잘못된 항목은 버린다) */
export function parsePricing(raw: unknown): PricingTable {
  const out: PricingTable = {};
  if (typeof raw !== 'object' || raw === null) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== 'object' || v === null) continue;
    const r = v as Record<string, unknown>;
    const n = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : undefined);
    const input = n(r.input);
    const output = n(r.output);
    if (input === undefined || output === undefined) continue;
    out[k] = { input, output, cacheRead: n(r.cacheRead) ?? input * 0.1, context: n(r.context) ?? K200 };
  }
  return out;
}
