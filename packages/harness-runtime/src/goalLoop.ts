import { TIER_CAPS, type AcceptanceList, type GoalProgress, type HarnessGoal, type ProgressLedger, type Task } from '@oma/shared';
import { LEDGER_EXCERPT_MAX_LINES } from './instruction.ts';

/**
 * 목표 바깥 루프 (plan-12 §3.4–3.5, H7c) — 순수 도우미. 런타임(runtime.ts)이 이벤트·파일을 넘긴다.
 * - Task Ledger(md) 절 편집과 지시용 발췌 (Decisions + Facts)
 * - 검증자 판정 읽기: 리뷰어 `c#: confirmed`, 계약 `Contract: approved|rejected`
 * - 진전 판단: 기준 통과 수·머지 수가 오르지 않은 채 stallRounds(3)번, 또는 한 기준에 실패 2번 → 재계획
 */

export const STALL_ROUNDS = 3;
export const CRITERION_FAILS = 2;

// ─── Task Ledger (md) ─────────────────────────────────────────────

const HEADINGS = { facts: '## Facts', guesses: '## Guesses', decisions: '## Decisions', plan: '## Plan', open: '## Open needs-decision' } as const;
export type LedgerSection = keyof typeof HEADINGS;

/** 절의 [시작 줄(제목), 끝(다음 ## 제목 또는 파일 끝)) */
function sectionRange(lines: string[], section: LedgerSection): [number, number] | null {
  const start = lines.findIndex((l) => l.startsWith(HEADINGS[section]));
  if (start < 0) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++)
    if (lines[i]!.startsWith('## ')) {
      end = i;
      break;
    }
  return [start, end];
}

/** 절 본문 (빈 줄 제외) */
export function ledgerSection(md: string, section: LedgerSection): string[] {
  const lines = md.split('\n');
  const r = sectionRange(lines, section);
  return r ? lines.slice(r[0] + 1, r[1]).filter((l) => l.trim()) : [];
}

/** 절 본문 바꾸기 (절이 없으면 끝에 새로) */
export function replaceSection(md: string, section: LedgerSection, body: readonly string[]): string {
  const lines = md.replace(/\n+$/, '').split('\n');
  const r = sectionRange(lines, section);
  if (!r) return [...lines, '', HEADINGS[section], ...body, ''].join('\n');
  return [...lines.slice(0, r[0] + 1), ...body, '', ...lines.slice(r[1])].join('\n').replace(/\n{3,}/g, '\n\n').replace(/\n*$/, '\n');
}

/** 절 끝에 줄 더하기 (같은 줄이 이미 있으면 빼고) */
export function appendSection(md: string, section: LedgerSection, add: readonly string[]): string {
  const have = ledgerSection(md, section);
  const fresh = add.filter((l) => !have.includes(l));
  return fresh.length ? replaceSection(md, section, [...have, ...fresh]) : md;
}

/** 지시에 붙이는 발췌: Decisions + Facts (각 제목 포함, 합쳐서 40줄까지) */
export function ledgerExcerpt(md: string): string {
  const decisions = ledgerSection(md, 'decisions');
  const facts = ledgerSection(md, 'facts');
  if (!decisions.length && !facts.length) return '';
  return ['## Decisions', ...decisions, '## Facts', ...facts]
    .slice(0, LEDGER_EXCERPT_MAX_LINES + 1)
    .map((l) => l.slice(0, 300))
    .join('\n');
}

/** 에이전트가 쓴 한 줄 → 원장 한 줄 (한 줄로, 길이 제한, 제목·주석이 되지 않게) */
export const ledgerText = (s: string, max = 240) => s.replace(/<!--|-->/g, ' ').replace(/\s+/g, ' ').replace(/^[#>\-*\s]+/, '').trim().slice(0, max);

/** 2층 요약의 `needs-decision:`·`risks:` 값 (none·없음 제외) */
export function openItems(summary: string): { field: 'needs-decision' | 'risks'; text: string }[] {
  const out: { field: 'needs-decision' | 'risks'; text: string }[] = [];
  for (const line of summary.split(/\r?\n/)) {
    const m = /^\s*(?:[-*]\s*)?(needs-decision|risks)\s*:\s*(.+)$/i.exec(line);
    if (!m) continue;
    const text = ledgerText(m[2]!);
    if (!text || /^(none|no|n\/a|-|없음|없어요)\.?$/i.test(text)) continue;
    out.push({ field: m[1]!.toLowerCase() as 'needs-decision' | 'risks', text });
  }
  return out;
}

// ─── 검증자 판정 ───────────────────────────────────────────────────

/** 리뷰어·QA 결과의 `c#: confirmed` (not-confirmed는 아님). 저자의 claimed-pass는 여기서 읽지 않는다 */
export function confirmedCriteria(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/(?<![\w-])(c\d{1,3})\s*:\s*\**\s*(confirmed|not-confirmed|not confirmed)\b/gi)) if (m[2]!.toLowerCase() === 'confirmed') out.add(m[1]!.toLowerCase());
  return [...out];
}

/** 계약 판정 줄 `Contract: approved` / `Contract: rejected — 이유` (마지막 것). 없으면 null */
export function contractVerdict(text: string): { approved: boolean; why: string } | null {
  let found: { approved: boolean; why: string } | null = null;
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:[-*>]\s*)?(?:\*\*)?contract(?:\*\*)?\s*:\s*(?:\*\*)?\s*(approved|rejected)\b\s*(?:[—–:-]\s*)?(.*)$/i.exec(line);
    if (m) found = { approved: m[1]!.toLowerCase() === 'approved', why: ledgerText(m[2] ?? '', 300) };
  }
  return found;
}

// ─── 진전 ─────────────────────────────────────────────────────────

export const emptyProgress = (): GoalProgress => ({ rounds: 0, stallRounds: 0, criteriaPassed: 0, criteriaTotal: 0, merged: 0, failuresByCriterion: {} });

export const passedCount = (acc: AcceptanceList | undefined) => acc?.criteria.filter((c) => c.passes).length ?? 0;

/**
 * Task 하나가 끝남(성공·실패·재시도) → 한 라운드. 통과 수나 머지 수가 오르면 stallRounds = 0, 아니면 +1.
 * 실패면 덮는 기준마다 실패 +1
 */
export function countRound(p: GoalProgress, ev: { ok: boolean; merged: boolean; covers: readonly string[] }, passedNow: number): GoalProgress {
  const next: GoalProgress = { ...p, failuresByCriterion: { ...p.failuresByCriterion }, rounds: p.rounds + 1 };
  if (ev.merged) next.merged += 1;
  const rose = passedNow > p.criteriaPassed || ev.merged;
  next.criteriaPassed = passedNow;
  next.stallRounds = rose ? 0 : p.stallRounds + 1;
  if (!ev.ok) for (const c of ev.covers) next.failuresByCriterion[c] = (next.failuresByCriterion[c] ?? 0) + 1;
  return next;
}

/** 정체 사유 (없으면 undefined) */
export function stallReason(p: GoalProgress): string | undefined {
  if (p.stallRounds >= STALL_ROUNDS) return `no criterion passed and nothing merged in the last ${p.stallRounds} task results`;
  const hit = Object.entries(p.failuresByCriterion).find(([, n]) => n >= CRITERION_FAILS);
  if (hit) return `tasks covering ${hit[0]} failed ${hit[1]} times`;
  return undefined;
}

/** 재계획 상한 (등급별) */
export const replanCap = (goal: Pick<HarnessGoal, 'tier'>) => TIER_CAPS[goal.tier ?? 'M'].replans;

/** 진행 원장 (`.oma/ledger/<goalId>.progress.json`, schema oma/progress-ledger/v1 + metrics) */
export function progressLedger(goal: HarnessGoal, p: GoalProgress, tasks: readonly Task[], metrics: Record<string, number>): ProgressLedger & { metrics: Record<string, number> } {
  const next = tasks
    .filter((t) => t.planGoalId === goal.goalId && !t.kind && (t.status === 'queued' || t.status === 'running'))
    .slice(0, 10)
    .map((t) => ({ taskId: t.id, ...(t.assigneeName ? { assignee: t.assigneeName } : {}) }));
  const out: ProgressLedger & { metrics: Record<string, number> } = {
    goalId: goal.goalId,
    planRev: goal.rev,
    criteriaPassed: p.criteriaPassed,
    criteriaTotal: p.criteriaTotal,
    merged: p.merged,
    rounds: p.rounds,
    stallRounds: p.stallRounds,
    replans: goal.replans,
    replanCap: replanCap(goal),
    failuresByCriterion: p.failuresByCriterion,
    state: goal.state,
    next,
    metrics,
  };
  if (goal.escalation) out.escalation = goal.escalation;
  return out;
}
