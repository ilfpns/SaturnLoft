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

  it('dev builds report the app (saturnloft = packages/cli) version, not the internal server package version (dev-74 review)', async () => {
    const { readFile } = await import('node:fs/promises');
    const { fileURLToPath } = await import('node:url');
    const cli = JSON.parse(await readFile(fileURLToPath(new URL('../../cli/package.json', import.meta.url)), 'utf8')) as { name: string; version: string };
    expect(cli.name).toBe('saturnloft');
    expect(serverVersion().split('+')[0]).toBe(cli.version);
    // a server dir with a sibling cli package uses the cli version
    const dir = await mkdtemp(join(tmpdir(), 'oma-version-'));
    try {
      await mkdir(join(dir, 'server', 'src'), { recursive: true });
      await mkdir(join(dir, 'cli'));
      await writeFile(join(dir, 'server', 'package.json'), JSON.stringify({ version: '0.4.0' }));
      await writeFile(join(dir, 'cli', 'package.json'), JSON.stringify({ name: 'saturnloft', version: '0.7.1' }));
      expect(serverVersion(join(dir, 'server', 'src'))).toBe('0.7.1');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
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
