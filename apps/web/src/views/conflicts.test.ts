import { describe, expect, it } from 'vitest';
import type { Conflict } from '@oma/shared';
import { harnessAttentionItems } from './dashModel.ts';
import { splitConflicts } from './ConflictsPanel.tsx';
import { openConflictCount } from '../harness.ts';
import { reduceMessage, type Data } from '../store.ts';

const c = (id: string, over: Partial<Conflict> = {}): Conflict => ({
  id,
  office: 'o1',
  item: 'hooks',
  severity: 'unresolvable',
  key: id,
  what: '`~/.claude/settings.json`의 PreToolUse 훅',
  with: '역할 `dev`',
  fix: ['그 훅에 `oma-*` 예외를 넣으면 해결됩니다'],
  actions: [],
  detectedAt: 10,
  ...over,
});

describe('conflicts (web)', () => {
  const list = [c('a', { code: 'U1', detectedAt: 20 }), c('b', { detectedAt: 10 }), c('r', { resolvedAt: 30 }), c('auto', { severity: 'auto-resolved', resolvedAt: 40, ongoing: true })];

  it('split: open (oldest first) vs history (newest first); count', () => {
    const { open, auto } = splitConflicts(list);
    expect(open.map((x) => x.id)).toEqual(['b', 'a']);
    expect(auto.map((x) => x.id)).toEqual(['auto', 'r']);
    expect(openConflictCount(list)).toBe(2);
    expect(openConflictCount(undefined)).toBe(0);
  });

  it('dashboard attention: one card per open conflict (oldest first), backticks stripped, office filter', () => {
    const items = harnessAttentionItems([], {}, (id) => `office ${id}`, undefined, { o1: list, o2: [c('x', { office: 'o2' })] });
    expect(items.map((i) => [i.kind, i.key])).toEqual([
      ['conflict', 'o1:conflict:b'],
      ['conflict', 'o2:conflict:x'],
      ['conflict', 'o1:conflict:a'],
    ]);
    expect(items[2]).toMatchObject({ title: 'U1 · ~/.claude/settings.json의 PreToolUse 훅', text: '역할 dev → 그 훅에 oma-* 예외를 넣으면 해결됩니다', officeName: 'office o1', since: 20 });
    expect(harnessAttentionItems([], {}, (id) => id, new Set(['o2']), { o1: list, o2: [c('x')] })).toHaveLength(1);
  });

  it('store: conflicts message and snapshot', () => {
    const empty: Data = { agents: {}, tasks: [], events: [], firstSeen: [], repos: {}, runtimes: {}, gates: {}, conflicts: {}, projects: [], inbox: {} };
    expect(reduceMessage(empty, { type: 'conflicts', officeId: 'o1', conflicts: list })).toEqual({ conflicts: { o1: list } });
    expect(reduceMessage(empty, { type: 'snapshot', agents: [], tasks: [], conflicts: { o1: list } }).conflicts).toEqual({ o1: list });
  });
});
