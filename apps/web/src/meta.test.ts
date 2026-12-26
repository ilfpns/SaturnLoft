import { describe, expect, it } from 'vitest';
import { harnessTaskTitle, herdrLine } from './meta.ts';

describe('meta helpers', () => {
  it('harnessTaskTitle reads meta.harnessTask (null = detached)', () => {
    expect(harnessTaskTitle({ officeId: 'o', taskId: 't', title: 'Create hello.txt' })).toBe('Create hello.txt');
    expect(harnessTaskTitle(null)).toBeUndefined();
    expect(harnessTaskTitle({ title: '' })).toBeUndefined();
    expect(harnessTaskTitle('x')).toBeUndefined();
  });
  it('herdrLine', () => {
    expect(herdrLine({ name: 'hdemo-worker', pane_id: 'w:p1' })).toBe('hdemo-worker · w:p1');
  });
});
