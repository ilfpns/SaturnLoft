import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ensureExcluded, excludePath, isExcluded } from '@oma/harness-runtime';
import { GitRunner } from '../../git/exec.ts';
import { resolveRepo } from '../../git/collect.ts';

// roleFile·presets·prefix 테스트는 packages/harness-core, config·lock은 packages/harness-runtime으로 옮겼다.
// exclude는 서버의 GitRunner·resolveRepo(공통 git 디렉터리)와 함께 확인하므로 여기 남는다.

const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

let dir: string;
beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'oma-harness-')));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('exclude', () => {
  it('is idempotent and covers worktrees via the common dir', async () => {
    const root = join(dir, 'repo');
    await mkdir(root);
    sh(root, 'init', '-b', 'main');
    sh(root, '-c', 'user.name=F', '-c', 'user.email=f@e.x', '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', 'init');
    await writeFile(join(root, '.gitignore'), 'node_modules\n');
    const wt = join(dir, 'repo.oma-wt', 'dev');
    sh(root, 'worktree', 'add', '-b', 'wt', wt);

    const runner = new GitRunner();
    const main = (await resolveRepo(runner, root))!;
    const other = (await resolveRepo(runner, wt))!;
    expect(other.commonDir).toBe(main.commonDir);

    expect(await isExcluded(main.commonDir)).toBe(false);
    expect(await ensureExcluded(other.commonDir)).toBe(true);
    expect(await ensureExcluded(main.commonDir)).toBe(false);
    const text = await readFile(excludePath(main.commonDir), 'utf8');
    expect(text.match(/^\.oma\/$/gm)).toHaveLength(1);
    expect(await isExcluded(main.commonDir)).toBe(true);
    expect(await readFile(join(root, '.gitignore'), 'utf8')).toBe('node_modules\n');

    // .oma/는 두 트리 모두에서 추적 대상이 아니다
    for (const t of [root, wt]) {
      await mkdir(join(t, '.oma'), { recursive: true });
      await writeFile(join(t, '.oma/config.json'), '{}');
      expect(sh(t, 'status', '--porcelain', '--untracked-files=all')).not.toContain('.oma');
    }
  });

  it('creates info/exclude when missing, keeps existing lines', async () => {
    const common = join(dir, 'git');
    expect(await ensureExcluded(common)).toBe(true);
    expect(await readFile(excludePath(common), 'utf8')).toContain('.oma/\n');
    await writeFile(excludePath(common), '*.log');
    expect(await ensureExcluded(common)).toBe(true);
    expect(await readFile(excludePath(common), 'utf8')).toBe('*.log\n# SaturnLoft harness\n.oma/\n');
  });
});
