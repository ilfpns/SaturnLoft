import { execFileSync } from 'node:child_process';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GitRunner } from './exec.ts';
import { commitCount } from './collect.ts';

/** fixture repo with commits at fixed committer dates (the test writes; the server code only reads) */
let dir: string;
const DAY = 86_400_000;
const day0 = new Date(2026, 11, 29).getTime();
const commitAt = async (ts: number, name: string) => {
  await writeFile(join(dir, `${name}.txt`), name);
  const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_DATE: `@${ts / 1000}`, GIT_COMMITTER_DATE: `@${ts / 1000}` };
  execFileSync('git', ['add', '.'], { cwd: dir, env });
  execFileSync('git', ['commit', '-q', '-m', name], { cwd: dir, env });
};

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'oma-cc-')));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } });
  await commitAt(day0 - 2 * DAY + 3_600_000, 'old');
  await commitAt(day0 - DAY + 3_600_000, 'y1');
  await commitAt(day0 - 60_000, 'y2');
  await commitAt(day0 + 3_600_000, 't1');
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('commitCount (read-only rev-list, brief-27 §3-7a)', () => {
  it('counts commits per local day window', async () => {
    const git = new GitRunner();
    expect(await commitCount(git, dir, day0 - DAY, day0)).toBe(2);
    expect(await commitCount(git, dir, day0, day0 + DAY)).toBe(1);
  });
  it('undefined when git cannot answer (not a repo)', async () => {
    expect(await commitCount(new GitRunner(), tmpdir(), day0, day0 + DAY)).toBeUndefined();
  });
});
