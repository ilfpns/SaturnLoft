import { describe, expect, it } from 'vitest';
import { chatTurnNote, proposalGoalText, proposalRel, validateChatProposal } from './proposal.ts';

const roles = ['master', 'dev', 'git', 'docs'];
const ok = (v: unknown) => validateChatProposal(JSON.stringify(v), roles);

describe('chat proposal (D117, NS1a)', () => {
  it('accepts a goal with criteria and existing roles; rewrites values (one line, control chars out)', () => {
    const r = ok({ goal: '  README에 사용법\n한 줄 추가 ', criteria: ['README has a "Usage" line‮'], roles: ['docs', 'docs'], tierHint: 'XS' });
    expect(r).toEqual({ ok: true, value: { goal: 'README에 사용법 한 줄 추가', criteria: ['README has a "Usage" line'], roles: ['docs'], tierHint: 'XS', deferredRoles: [] } });
    expect(ok({ goal: 'x' })).toEqual({ ok: true, value: { goal: 'x', criteria: [], roles: [], deferredRoles: [] } });
  });

  it('NS1a: new roles are only named (deferred), never created; names checked', () => {
    expect(ok({ goal: 'g', newRoles: [{ name: 'onboarding', base: 'frontend' }] })).toMatchObject({ ok: true, value: { deferredRoles: ['onboarding'] } });
    expect(ok({ goal: 'g', newRoles: [{ name: 'dev' }] })).toEqual({ ok: false, reason: 'role dev already exists' });
    expect(ok({ goal: 'g', newRoles: [{ name: 'Bad Name' }] }).ok).toBe(false);
    expect(ok({ goal: 'g', newRoles: [{ name: 'a' }, { name: 'b' }, { name: 'c' }] }).ok).toBe(false);
  });

  it('rejects: bad JSON, extra fields, long goal, too many criteria, unknown roles, bad tier, huge file', () => {
    const bad = [
      '{not json',
      '[]',
      JSON.stringify({ goal: 'g', run: 'rm -rf /' }),
      JSON.stringify({ goal: '' }),
      JSON.stringify({ goal: 'x'.repeat(201) }),
      JSON.stringify({ goal: 'g', criteria: Array.from({ length: 9 }, () => 'c') }),
      JSON.stringify({ goal: 'g', criteria: [''] }),
      JSON.stringify({ goal: 'g', roles: ['ghost'] }),
      JSON.stringify({ goal: 'g', roles: 'dev' }),
      JSON.stringify({ goal: 'g', tierHint: 'XL' }),
      JSON.stringify({ goal: 'g', criteria: [] }) + ' '.repeat(17 * 1024),
    ];
    for (const b of bad) expect(validateChatProposal(b, roles).ok, b.slice(0, 40)).toBe(false);
  });

  it('paths, turn note and goal text', () => {
    expect(proposalRel('app-master', 3)).toBe('.oma/tasks/app-master--chat-3-proposal.json');
    const note = chatTurnNote('app-master', 3, '/r');
    expect(note).toContain('/r/.oma/tasks/app-master--chat-3-proposal.json');
    expect(note).toContain('For plain conversation write no file');
    expect(proposalGoalText({ goal: 'g', criteria: [] })).toBe('g');
    expect(proposalGoalText({ goal: 'g', criteria: ['a', 'b'] })).toBe('g\n\nAcceptance criteria the user confirmed in chat:\n- a\n- b');
  });
});
