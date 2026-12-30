import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { EFFORT_TIERS, TIER_CAPS, type EffortTier } from '@oma/shared';
import { CATALOG_ROLE_NAMES } from './catalog.ts';
import { CORE_ROLE_NAMES } from './plan.ts';

/**
 * 평가 세트 (plan-12 D88, fixtures/eval-goals.yaml = plan-12-kit/eval/goals.yaml) — 마른 검사(dry).
 * 실제 평가(planner LLM + fixture 저장소 + 끝 상태 검사)는 QA가 돌린다. 여기서는 세트 자체가 하네스 규칙과 맞는지:
 * 등급 이름, 등급 상한 안의 caps, 카탈로그·core에 있는 역할, 끝 상태 검사가 있음
 */

interface EvalGoal {
  id: string;
  expect?: string[];
  goal: string;
  tier: string;
  roles: string[];
  check?: string[];
  caps: { tasks: number; replans: number };
}

const goals = parse(readFileSync(join(import.meta.dirname, '..', 'fixtures', 'eval-goals.yaml'), 'utf8')) as EvalGoal[];

/** 목표 하나의 문제 (없으면 []) */
function dryIssues(g: EvalGoal): string[] {
  const out: string[] = [];
  if (!EFFORT_TIERS.includes(g.tier as EffortTier)) return [`unknown tier ${g.tier}`];
  const cap = TIER_CAPS[g.tier as EffortTier];
  if (g.caps.tasks > cap.tasks) out.push(`caps.tasks ${g.caps.tasks} > tier ${g.tier} cap ${cap.tasks}`);
  if (g.caps.replans > cap.replans) out.push(`caps.replans ${g.caps.replans} > tier ${g.tier} cap ${cap.replans}`);
  for (const r of g.roles) if (!CATALOG_ROLE_NAMES.includes(r) && !CORE_ROLE_NAMES.includes(r)) out.push(`role ${r} not in catalogue/core`);
  // 에스컬레이션 목표(e18: 모순)는 Task 없이 사람에게 → 끝 상태 검사 대신 expect
  const escalation = g.caps.tasks === 0 && !!g.expect?.some((e) => /escalation/i.test(e));
  if (!g.check?.length && !escalation) out.push('no end-state check');
  return out;
}

describe('eval set (dry)', () => {
  it('has 20 goals with unique ids covering XS–L', () => {
    expect(goals).toHaveLength(20);
    expect(new Set(goals.map((g) => g.id)).size).toBe(20);
    expect(new Set(goals.map((g) => g.tier))).toEqual(new Set(['XS', 'S', 'M', 'L']));
  });

  it('every goal fits the harness rules (tiers, caps, roles, end-state checks)', () => {
    const report = goals.map((g) => ({ id: g.id, issues: dryIssues(g) })).filter((r) => r.issues.length);
    expect(report).toEqual([]);
  });
});
