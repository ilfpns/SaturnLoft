/**
 * 실패 뒤 다음 단계 (D16): 같은 담당 1회 재시도 → 같은 역할의 다른 담당 → 사람.
 * failedOn = 이 Task에서 실패한 담당 이름 (이번 실패 포함, 순서대로).
 * others = 지금 herdr에 있는 같은 역할 담당 이름 (상태 무관).
 */
export type RetryDecision = { action: 'retry-same'; agent: string } | { action: 'retry-other'; avoid: string[] } | { action: 'needs-human' };

export function decideRetry(failedOn: readonly string[], roleAgents: readonly string[], pin?: string): RetryDecision {
  const last = failedOn[failedOn.length - 1];
  if (!last) return { action: 'needs-human' };
  if (failedOn.length === 1) return { action: 'retry-same', agent: last };
  if (pin) return { action: 'needs-human' };
  const fresh = roleAgents.filter((n) => !failedOn.includes(n));
  return fresh.length ? { action: 'retry-other', avoid: [...new Set(failedOn)] } : { action: 'needs-human' };
}

/** 다음 지시에 붙일 지난 실패 설명 */
export function failureNote(agent: string, reason: string | undefined, summary: string | undefined): string {
  const lines = [`Previous attempt by ${agent} failed: ${reason ?? 'failed'}`];
  const s = summary?.trim();
  if (s) lines.push('', 'Its result/output (excerpt):', '', ...s.split('\n').slice(-20).map((l) => `> ${l}`));
  return lines.join('\n');
}
