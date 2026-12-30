import { goalTitle, type Task } from '@oma/shared';
import { t } from '../i18n/index.ts';
import { en } from '../i18n/en.ts';
import { ko } from '../i18n/ko.ts';

/**
 * System title prefixes the runtime puts on tasks it makes (plan · replan · review · contract review). The runtime wrote them in
 * Korean before (qa-26 N4: "리뷰: …" in the English UI) and writes English now; either way the UI shows them in the app language.
 * Longer prefixes first ("Contract review:" before "Review:"). Idempotent: an already localized title maps to itself.
 */
const KEYS = ['tt.contract', 'tt.replan', 'tt.plan', 'tt.review'] as const;
/** both languages' forms come from the catalogs (no Hangul in code) — the runtime's old Korean prefixes equal ko's */
const PREFIXES = KEYS.map((key) => ({ key, forms: [ko[key], en[key]] }));

export function localizeTitle(title: string): string {
  for (const p of PREFIXES) {
    const form = p.forms.find((f) => title.startsWith(f));
    if (form) return `${t(p.key)}${title.slice(form.length)}`;
  }
  return title;
}

/** only system-made tasks (plan/replan/review) get their prefix translated; a user's own "Review: …" title stays as typed */
export function localizeTask(task: Task): Task {
  if (!task.kind && !task.reviewOf && !task.contractOf) return task;
  const title = localizeTitle(planTitle(task));
  return title === task.title ? task : { ...task, title };
}

/**
 * qa-28 N1: a plan/replan task stored by an older build has the whole goal in its title, chat criteria included
 * ("Plan: Add greet() Acceptance criteria the user confirmed in chat: - …"). Rebuild it from the goal's first line
 */
function planTitle(task: Task): string {
  if ((task.kind !== 'plan' && task.kind !== 'replan') || !task.goal?.includes('\n')) return task.title;
  const p = PREFIXES.find((x) => x.key === (task.kind === 'plan' ? 'tt.plan' : 'tt.replan'))!;
  const form = p.forms.find((f) => task.title.startsWith(f)) ?? p.forms[1]!;
  return `${form}${goalTitle(task.goal)}`.slice(0, 120);
}
