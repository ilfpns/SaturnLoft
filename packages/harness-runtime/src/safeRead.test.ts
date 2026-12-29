import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readConfig } from './configFile.ts';
import { readLock } from './lock.ts';
import { loadState } from './store.ts';
import { loadGates } from './gates.ts';
import { TaskFileWatcher } from './watcher.ts';
import { OMA_TEXT_MAX, readRegularText } from './safeRead.ts';

// sec-24 S24-1: repo-controlled .oma/ files must be small regular files (no /dev/zero, FIFO or huge file reads)
let dir: string;
beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'oma-saferead-')));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const code = (p: Promise<unknown>) => p.then(
  () => 'ok',
  (e: NodeJS.ErrnoException) => e.code,
);
const posix = process.platform !== 'win32';

describe('readRegularText', () => {
  it('reads a regular file (also through a symlink to one) and keeps ENOENT', async () => {
    await writeFile(join(dir, 'a.txt'), 'héllo\n');
    await symlink(join(dir, 'a.txt'), join(dir, 'link.txt'));
    expect(await readRegularText(join(dir, 'a.txt'))).toBe('héllo\n');
    expect(await readRegularText(join(dir, 'link.txt'))).toBe('héllo\n');
    expect(await readRegularText(join(dir, 'empty.txt')).catch((e: NodeJS.ErrnoException) => e.code)).toBe('ENOENT');
    await writeFile(join(dir, 'empty.txt'), '');
    expect(await readRegularText(join(dir, 'empty.txt'))).toBe('');
  });

  it('accepts exactly the cap and refuses one byte more', async () => {
    await writeFile(join(dir, 'max.txt'), 'x'.repeat(OMA_TEXT_MAX));
    await writeFile(join(dir, 'over.txt'), 'x'.repeat(OMA_TEXT_MAX + 1));
    expect((await readRegularText(join(dir, 'max.txt'))).length).toBe(OMA_TEXT_MAX);
    expect(await code(readRegularText(join(dir, 'over.txt')))).toBe('EFBIG');
    expect(await code(readRegularText(join(dir, 'max.txt'), 100))).toBe('EFBIG');
  });

  it.skipIf(!posix)('refuses devices and directories without reading them', async () => {
    await symlink('/dev/zero', join(dir, 'zero'));
    await mkdir(join(dir, 'sub'));
    const t0 = Date.now();
    expect(await code(readRegularText(join(dir, 'zero')))).toBe('ENOTREG');
    expect(await code(readRegularText('/dev/zero'))).toBe('ENOTREG');
    expect(await code(readRegularText(join(dir, 'sub')))).toBe('ENOTREG');
    expect(Date.now() - t0).toBeLessThan(2_000);
  });

  it.skipIf(!posix)('a FIFO with no writer does not block (non-blocking open)', async () => {
    execFileSync('mkfifo', [join(dir, 'pipe')]);
    const t0 = Date.now();
    expect(await code(readRegularText(join(dir, 'pipe')))).toBe('ENOTREG');
    expect(Date.now() - t0).toBeLessThan(2_000);
  });
});

describe.skipIf(!posix)('.oma/ readers use it', () => {
  it('config, lock, state, gates and result files pointing at /dev/zero or a FIFO answer at once', async () => {
    await mkdir(join(dir, '.oma', 'tasks'), { recursive: true });
    await symlink('/dev/zero', join(dir, '.oma', 'config.json'));
    await symlink('/dev/zero', join(dir, '.oma', 'lock'));
    await symlink('/dev/zero', join(dir, '.oma', 'tasks', 'state.json'));
    await symlink('/dev/zero', join(dir, '.oma', 'tasks', 'gates.json'));
    execFileSync('mkfifo', [join(dir, '.oma', 'tasks', 'x-dev-1-result.md')]);
    const t0 = Date.now();
    const cfg = await readConfig(dir);
    expect(cfg && 'error' in cfg && cfg.error).toMatch(/not a regular file/);
    expect(await readLock(dir)).toBeNull();
    expect((await loadState(dir)).tasks).toEqual([]);
    expect(await loadGates(dir)).toEqual([]);
    const w = new TaskFileWatcher({ root: dir, noWatch: true, onResult: () => undefined });
    expect(await w.check('.oma/tasks/x-dev-1-result.md')).toBe(false);
    expect(Date.now() - t0).toBeLessThan(3_000);
  });
});
