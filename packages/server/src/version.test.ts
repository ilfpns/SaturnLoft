import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { serverVersion } from './version.ts';

describe('serverVersion', () => {
  it('is <package version>+<short hash> inside this repo', () => {
    expect(serverVersion()).toMatch(/^\d+\.\d+\.\d+(\+[0-9a-f]{4,40})?$/);
    expect(serverVersion()).toBe(serverVersion()); // 한 번만 계산
  });

  it('falls back to the package version outside git', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'oma-version-'));
    try {
      await mkdir(join(dir, 'src'));
      await writeFile(join(dir, 'package.json'), JSON.stringify({ version: '9.8.7' }));
      expect(serverVersion(join(dir, 'src'))).toBe('9.8.7');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
