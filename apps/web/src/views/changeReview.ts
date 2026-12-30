import { DEFAULT_ORCHESTRATION, type HarnessOrchestration } from '@oma/shared';

/**
 * qa-26 M2 / brief-34 §3-6: changes an agent could have made (`.oma/config.json` orchestration, role files) are shown before the
 * user uses them, with one line about what gets weaker. Pure helpers (tested).
 */
export type OrchKey = keyof HarnessOrchestration;
export interface OrchChange {
  key: OrchKey;
  from: HarnessOrchestration[OrchKey];
  to: HarnessOrchestration[OrchKey];
  /** turns a gate off / makes it looser (sec-25 S25-4 list) */
  weaker: boolean;
}

/** gates whose "off" makes the harness less careful */
const GATES: readonly OrchKey[] = ['review', 'contracts', 'acceptanceList', 'replanning', 'ledgerExcerpt'];
const PREVIEW_RANK: Record<HarnessOrchestration['preview'], number> = { always: 2, L: 1, never: 0 };

/** effective = defaults + the user's approved settings; pending = what the `.oma` file says differently */
export function orchestrationChanges(approved: Partial<HarnessOrchestration>, pending: Partial<HarnessOrchestration>): OrchChange[] {
  const eff: HarnessOrchestration = { ...DEFAULT_ORCHESTRATION, ...approved };
  const out: OrchChange[] = [];
  for (const key of Object.keys(pending) as OrchKey[]) {
    const to = pending[key];
    if (to === undefined || to === eff[key]) continue;
    const from = eff[key];
    const weaker = key === 'preview' ? PREVIEW_RANK[to as HarnessOrchestration['preview']] < PREVIEW_RANK[from as HarnessOrchestration['preview']] : GATES.includes(key) && from === true && to === false;
    out.push({ key, from, to, weaker } as OrchChange);
  }
  return out;
}

export type DiffLine = { op: ' ' | '+' | '-'; text: string };

/** line diff (LCS) of two texts; long files are capped so the browser stays quick */
export function lineDiff(before: string | undefined, after: string | undefined, max = 600): DiffLine[] {
  const a = (before ?? '').split('\n').slice(0, max);
  const b = (after ?? '').split('\n').slice(0, max);
  if (before === undefined) return b.map((text) => ({ op: '+', text }));
  if (after === undefined) return a.map((text) => ({ op: '-', text }));
  const n = a.length;
  const m = b.length;
  const L: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i]![j] = a[i] === b[j] ? L[i + 1]![j + 1]! + 1 : Math.max(L[i + 1]![j]!, L[i]![j + 1]!);
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) out.push({ op: ' ', text: a[i++]! }), j++;
    else if (L[i + 1]![j]! >= L[i]![j + 1]!) out.push({ op: '-', text: a[i++]! });
    else out.push({ op: '+', text: b[j++]! });
  }
  while (i < n) out.push({ op: '-', text: a[i++]! });
  while (j < m) out.push({ op: '+', text: b[j++]! });
  return out;
}

/** only the changed lines with up to `ctx` unchanged lines around them ("…" for the gaps) */
export function compactDiff(lines: readonly DiffLine[], ctx = 2): (DiffLine | { op: '…'; text: '' })[] {
  const keep = new Set<number>();
  lines.forEach((l, i) => {
    if (l.op !== ' ') for (let k = Math.max(0, i - ctx); k <= Math.min(lines.length - 1, i + ctx); k++) keep.add(k);
  });
  const out: (DiffLine | { op: '…'; text: '' })[] = [];
  let last = -1;
  [...keep].sort((x, y) => x - y).forEach((i) => {
    if (last >= 0 && i > last + 1) out.push({ op: '…', text: '' });
    out.push(lines[i]!);
    last = i;
  });
  return out;
}

/** frontmatter lines that change what the role may do or how it runs (role-file change → extra warning) */
const RISKY_FRONT = /^\s*(write|git|paths|owns|permissionMode|runner|model|kind|orchestrator)\s*:/;
export function roleRiskChanged(approved: string | undefined, current: string | undefined): boolean {
  const front = (s: string | undefined) => {
    const m = /^---\n([\s\S]*?)\n---/.exec(s ?? '');
    return (m?.[1] ?? '').split('\n').filter((l) => RISKY_FRONT.test(l));
  };
  const a = front(approved);
  const b = front(current);
  return a.length !== b.length || a.some((l, i) => l !== b[i]);
}
