import { describe, expect, it } from 'vitest';
import { CommandFailed } from '@oma/harness-core';
import { overwrittenFiles, taskBranch } from './worktree.ts';

describe('overwrittenFiles (qa-29 N5)', () => {
  it('reads the files git names when a merge would overwrite them; anything else → undefined', () => {
    const untracked = new CommandFailed('x', 1, 'error: The following untracked working tree files would be overwritten by merge:\n\tsrc/app.ts\n\tdocs/a b.md\nPlease move or remove them before you merge.\nAborting\nMerge with strategy ort failed.\n');
    expect(overwrittenFiles(untracked)).toEqual({ kind: 'untracked', files: ['src/app.ts', 'docs/a b.md'] });
    const local = new CommandFailed('x', 1, 'error: Your local changes to the following files would be overwritten by merge:\n\tREADME.md\nPlease commit your changes or stash them before you merge.\nAborting\n');
    expect(overwrittenFiles(local)).toEqual({ kind: 'local', files: ['README.md'] });
    expect(overwrittenFiles(new CommandFailed('x', 1, 'fatal: refusing to merge unrelated histories\n'))).toBeUndefined();
    expect(overwrittenFiles(new Error('x'))).toBeUndefined();
  });
});

describe('taskBranch (sec-35 S35-1)', () => {
  it('never maps a task id onto a harness branch (integration, parked-*, leftover-*), any case', () => {
    expect(taskBranch('integration')).toBe('oma/task-integration');
    expect(taskBranch('Integration')).toBe('oma/task-Integration');
    expect(taskBranch('leftover-foo')).toBe('oma/task-leftover-foo');
    expect(taskBranch('parked-20261230-1')).toBe('oma/task-parked-20261230-1');
    expect(taskBranch('/integration/')).toBe('oma/task-integration');
    // ordinary ids unchanged
    expect(taskBranch('integration-api')).toBe('oma/integration-api');
    expect(taskBranch('foo')).toBe('oma/foo');
    expect(taskBranch('parked')).toBe('oma/parked');
    expect(taskBranch('')).toBe('oma/task');
  });
});
