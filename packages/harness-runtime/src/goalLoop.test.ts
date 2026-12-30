import { describe, expect, it } from 'vitest';
import { appendSection, confirmedCriteria, contractVerdict, countRound, emptyProgress, ledgerExcerpt, ledgerSection, ledgerText, openItems, replaceSection, stallReason } from './goalLoop.ts';
import { parseResult } from './watcher.ts';

const MD = ['# Task Ledger — g-abc123', 'goal: x', '', '## Facts (verified, with source)', '- f1 — source: a.ts:1', '', '## Guesses (need verification)', '', '## Decisions (interfaces, names, approaches — and why)', '- D1: dueDate is ISO — why: api', '', '## Plan (current task graph summary)', '- a — queued', '', '## Open needs-decision', ''].join('\n');

describe('task ledger sections', () => {
  it('reads, replaces and appends sections; excerpt = Decisions + Facts', () => {
    expect(ledgerSection(MD, 'facts')).toEqual(['- f1 — source: a.ts:1']);
    const md2 = replaceSection(MD, 'plan', ['- a — done', '- b — queued']);
    expect(ledgerSection(md2, 'plan')).toEqual(['- a — done', '- b — queued']);
    expect(ledgerSection(md2, 'decisions')).toEqual(['- D1: dueDate is ISO — why: api']);
    const md3 = appendSection(md2, 'open', ['- [risks] slow — from a']);
    expect(appendSection(md3, 'open', ['- [risks] slow — from a'])).toBe(md3); // 같은 줄은 한 번
    expect(ledgerSection(md3, 'open')).toEqual(['- [risks] slow — from a']);
    expect(ledgerExcerpt(md3)).toBe('## Decisions\n- D1: dueDate is ISO — why: api\n## Facts\n- f1 — source: a.ts:1');
    expect(ledgerExcerpt('# empty\n')).toBe('');
  });

  it('agent text becomes one safe line', () => {
    expect(ledgerText('## heading\n<!-- x -->  more\n')).toBe('heading x more');
    expect(openItems('status: done\nrisks: none\nneeds-decision: pick the date format\n- risks: migration lock on big tables')).toEqual([
      { field: 'needs-decision', text: 'pick the date format' },
      { field: 'risks', text: 'migration lock on big tables' },
    ]);
  });
});

describe('verifier verdicts', () => {
  it('reviewer confirmations, never not-confirmed or author claims', () => {
    expect(confirmedCriteria('criteria: c2: confirmed, c3: not-confirmed\nc5: **confirmed**\nc4: claimed-pass')).toEqual(['c2', 'c5']);
    expect(confirmedCriteria('c1: not confirmed')).toEqual([]);
  });

  it('contract verdict line', () => {
    expect(contractVerdict('notes\nContract: approved')).toEqual({ approved: true, why: '' });
    expect(contractVerdict('- **Contract:** rejected — misses c4 verification')).toEqual({ approved: false, why: 'misses c4 verification' });
    expect(contractVerdict('looks fine')).toBeNull();
  });

  it('the watcher accepts `<role> contract` as a terminal line', () => {
    expect(parseResult('r.md', 'status: contract written\ndev contract\n')).toMatchObject({ role: 'dev', outcome: 'contract' });
  });
});

describe('progress', () => {
  it('stall after 3 rounds without progress, or 2 failures on one criterion; progress resets', () => {
    let p = emptyProgress();
    p = countRound(p, { ok: true, merged: false, covers: ['c1'] }, 0);
    p = countRound(p, { ok: true, merged: false, covers: ['c1'] }, 0);
    expect(stallReason(p)).toBeUndefined();
    p = countRound(p, { ok: true, merged: false, covers: ['c1'] }, 0);
    expect(p).toMatchObject({ rounds: 3, stallRounds: 3 });
    expect(stallReason(p)).toContain('3 task results');
    p = countRound(p, { ok: true, merged: true, covers: [] }, 0);
    expect(p).toMatchObject({ stallRounds: 0, merged: 1 });
    p = countRound(p, { ok: true, merged: false, covers: [] }, 1); // 통과 수가 오름
    expect(p.stallRounds).toBe(0);
    let q = countRound(emptyProgress(), { ok: false, merged: false, covers: ['c2'] }, 0);
    q = countRound(q, { ok: false, merged: false, covers: ['c2', 'c3'] }, 0);
    expect(q.failuresByCriterion).toEqual({ c2: 2, c3: 1 });
    expect(stallReason(q)).toBe('tasks covering c2 failed 2 times');
  });
});
