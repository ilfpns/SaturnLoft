import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HarnessConfig } from '@oma/shared';
import { validateConfig } from '@oma/harness-core';
import { readConfig, writeConfig } from './configFile.ts';
import { acquireLock, readLock, releaseLock } from './lock.ts';

let dir: string;
beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'oma-harness-')));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('config', () => {
  const cfg: HarnessConfig = { prefix: 'demo', testCommand: 'pnpm test', dailyBudgetUsd: null, lang: { user: 'ko', worker: 'en' }, hooksConsent: false, createdAt: '2026-01-01T00:00:00.000Z', version: 1 };

  it('round-trips', async () => {
    await mkdir(join(dir, '.oma'));
    expect(await readConfig(dir)).toBeNull();
    await writeConfig(dir, cfg);
    expect(await readConfig(dir)).toEqual(cfg);
    await writeConfig(dir, { ...cfg, dailyBudgetUsd: 12.5, hooksConsent: true });
    expect(await readConfig(dir)).toMatchObject({ dailyBudgetUsd: 12.5, hooksConsent: true });
  });

  it('validates', async () => {
    // 이유는 메시지 코드 (qa-8 P2-1)
    expect(validateConfig({ ...cfg, version: 2 })).toEqual({ code: 'cfg.version', params: { version: '2' } });
    expect(validateConfig({ ...cfg, prefix: 'Bad_Prefix' })).toEqual({ code: 'cfg.prefixFormat' });
    expect(validateConfig({ ...cfg, dailyBudgetUsd: -1 })).toEqual({ code: 'cfg.budget' });
    await mkdir(join(dir, '.oma'));
    await writeFile(join(dir, '.oma/config.json'), '{oops');
    expect(await readConfig(dir)).toMatchObject({ error: expect.stringContaining('JSON') as string });
  });
});

describe('lock', () => {
  const env = (pid: number, alive: Set<number>) => ({ pid, host: 'h1', alive: (p: number) => alive.has(p), now: () => new Date('2026-01-01T00:00:00Z') });

  it('acquires, refuses a live holder, reclaims a dead one', async () => {
    await mkdir(join(dir, '.oma'));
    const alive = new Set([100, 200]);
    expect(await readLock(dir)).toBeNull();
    expect(await acquireLock(dir, env(100, alive))).toMatchObject({ ok: true, reclaimed: false, lock: { pid: 100, host: 'h1', harness: 'oh-my-agents' } });
    expect(await acquireLock(dir, env(100, alive))).toMatchObject({ ok: true, reclaimed: false });
    expect(await acquireLock(dir, env(200, alive))).toMatchObject({ ok: false, heldBy: { pid: 100 } });
    expect(await readLock(dir, env(200, alive))).toMatchObject({ pid: 100, stale: false });

    alive.delete(100);
    expect(await readLock(dir, env(200, alive))).toMatchObject({ pid: 100, stale: true });
    expect(await acquireLock(dir, env(200, alive))).toMatchObject({ ok: true, reclaimed: true, lock: { pid: 200 } });
    expect(await releaseLock(dir, env(100, alive))).toBe(false);
    expect(await releaseLock(dir, env(200, alive))).toBe(true);
    expect(await readLock(dir)).toBeNull();
  });

  it('treats other-host locks as live and broken locks as stale', async () => {
    await mkdir(join(dir, '.oma'));
    await writeFile(join(dir, '.oma/lock'), JSON.stringify({ harness: 'oh-my-agents', pid: 1, startedAt: '', host: 'elsewhere' }));
    expect(await acquireLock(dir, env(5, new Set()))).toMatchObject({ ok: false });
    await writeFile(join(dir, '.oma/lock'), 'garbage');
    expect(await readLock(dir)).toMatchObject({ stale: true });
    expect(await acquireLock(dir, env(5, new Set()))).toMatchObject({ ok: true, reclaimed: true });
  });
});
