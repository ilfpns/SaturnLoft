import { describe, expect, it } from 'vitest';
import { CommandFailed } from '@oma/harness-core';
import { overwrittenFiles } from './worktree.ts';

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
