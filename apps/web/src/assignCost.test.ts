import { describe, expect, it } from 'vitest';
import { costCap } from './components/AssignDialog.tsx';

// sec-21 S21-2: the dialog shows only what the server enforces — today's remaining daily budget, no per-job ceiling
describe('assign dialog cost', () => {
  it('is the remaining daily budget, not capped at a per-job amount', () => {
    expect(costCap({ limitUsd: 20, todayUsd: 3, state: 'ok' })).toBe(17);
    expect(costCap({ limitUsd: 5, todayUsd: 7, state: 'stop' })).toBe(0);
  });
  it('is null when no daily budget is set', () => {
    expect(costCap({ limitUsd: null, todayUsd: 3, state: 'none' })).toBeNull();
    expect(costCap(undefined)).toBeNull();
  });
});
