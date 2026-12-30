import { parse } from 'yaml';
import { ROUTING_YAML } from './catalogFiles.ts';
import { globMatch, sampleOf } from './glob.ts';

/**
 * 역할 라우팅 (plan-12 §4, D86) — 순수 규칙. 단계마다 처음 맞는 규칙이 이긴다:
 * 1) task.role이 오피스에 있으면 그대로 2) owns 경로 (byPath) 3) 제목·목표 키워드 (byKeyword) 4) planner 판단(H7b) 5) dev
 */

export interface RoutingRules {
  byPath: { glob: string; role: string }[];
  /** 역할 → 키워드 (대소문자 무시. 영문은 단어 단위, 한글은 포함 여부 — 조사가 붙기 때문) */
  byKeyword: Record<string, string[]>;
}

/** 내장 규칙 (catalog/routing.yaml) */
export const ROUTING_RULES: RoutingRules = (() => {
  const y = parse(ROUTING_YAML) as { byPath?: RoutingRules['byPath']; byKeyword?: Record<string, unknown[]> };
  const byKeyword: Record<string, string[]> = {};
  for (const [role, words] of Object.entries(y.byKeyword ?? {})) byKeyword[role] = (words ?? []).map(String);
  return { byPath: y.byPath ?? [], byKeyword };
})();

export interface RouteTask {
  role?: string | undefined;
  title?: string | undefined;
  /** 목표 문장 (Task.goal 또는 계획의 objective) */
  goal?: string | undefined;
  owns?: readonly string[] | undefined;
}

export interface RouteResult {
  role: string;
  /** 어느 단계에서 정했나 */
  stage: 'task' | 'path' | 'keyword' | 'fallback';
  /** 오피스에 이 역할이 있나 (false = 전문가 추가 필요, D84) */
  inOffice: boolean;
  /** 맞은 규칙 (glob 또는 키워드) */
  matched?: string;
}

export const FALLBACK_ROLE = 'dev';

const HANGUL = /[ㄱ-ㆎ가-힣]/;
const kwCache = new Map<string, RegExp>();
function keywordHit(word: string, text: string): boolean {
  const w = word.trim().toLowerCase();
  if (!w) return false;
  if (HANGUL.test(w)) return text.toLowerCase().includes(w);
  let re = kwCache.get(w);
  if (!re) {
    const body = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    re = new RegExp(`(?<![\\p{L}\\p{N}_])${body}(?![\\p{L}\\p{N}_])`, 'iu');
    kwCache.set(w, re);
  }
  return re.test(text);
}

/** Task 하나 → 역할. officeRoles = 지금 오피스의 역할 이름 */
export function route(task: RouteTask, officeRoles: readonly string[], rules: RoutingRules = ROUTING_RULES): RouteResult {
  const has = (r: string) => officeRoles.includes(r);
  if (task.role && has(task.role)) return { role: task.role, stage: 'task', inOffice: true };
  const samples = (task.owns ?? []).filter((g) => !g.trim().startsWith('!')).map(sampleOf);
  for (const rule of rules.byPath)
    if (samples.some((s) => globMatch(rule.glob, s))) return { role: rule.role, stage: 'path', inOffice: has(rule.role), matched: rule.glob };
  const text = `${task.title ?? ''}\n${task.goal ?? ''}`;
  for (const [role, words] of Object.entries(rules.byKeyword)) {
    const hit = words.find((w) => keywordHit(w, text));
    if (hit) return { role, stage: 'keyword', inOffice: has(role), matched: hit };
  }
  return { role: FALLBACK_ROLE, stage: 'fallback', inOffice: has(FALLBACK_ROLE) };
}
