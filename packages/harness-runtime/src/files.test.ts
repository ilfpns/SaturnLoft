import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HarnessConfig } from '@oma/shared';
import { validateConfig } from '@oma/harness-core';
import { readConfig, writeConfig } from './configFile.ts';
import { acquireLock, heartbeatLock, readLock, releaseLock, STALE_HEARTBEAT_MS, type LockEnv } from './lock.ts';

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
  const env = (pid: number, alive: Set<number>, over: LockEnv = {}): LockEnv => ({ pid, host: 'h1', hostId: null, alive: (p: number) => alive.has(p), procStart: async () => undefined, now: () => new Date('2026-01-01T00:00:00Z'), ...over });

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

  const T0 = Date.parse('2026-01-01T00:00:00Z');
  const lockFile = (l: Record<string, unknown>) => writeFile(join(dir, '.oma/lock'), JSON.stringify({ harness: 'oh-my-agents', startedAt: '2026-01-01T00:00:00.000Z', ...l }));

  it('qa-23 M3: the same machine under another hostname spelling (.local / .lan) with a dead pid is reclaimed', async () => {
    await mkdir(join(dir, '.oma'));
    await lockFile({ pid: 999999, host: 'Sehyeonui-MacBookAir.lan' });
    expect(await acquireLock(dir, env(5, new Set([5]), { host: 'Sehyeonui-MacBookAir.local' }))).toMatchObject({ ok: true, reclaimed: true });
    // same stable host id beats a renamed host
    await lockFile({ pid: 999999, host: 'old-name', hostId: 'abc' });
    expect(await acquireLock(dir, env(6, new Set([6]), { host: 'new-name', hostId: 'abc' }))).toMatchObject({ ok: true, reclaimed: true });
    // a different machine that happens to share the hostname is not "this machine"
    await lockFile({ pid: 999999, host: 'mac.local', hostId: 'other' });
    expect(await acquireLock(dir, env(7, new Set([7]), { host: 'mac.local', hostId: 'abc' }))).toMatchObject({ ok: false });
  });

  it('qa-23 M3: a reused pid (process started after the lock / not at pidStartedAt) is stale; the real holder is not', async () => {
    await mkdir(join(dir, '.oma'));
    const alive = new Set([1, 5]);
    // v1 lock, pid 1 = launchd started after the lock was written (reboot)
    await lockFile({ pid: 1, host: 'h1' });
    expect(await readLock(dir, env(5, alive, { procStart: async () => T0 + 60_000 }))).toMatchObject({ stale: true });
    expect(await readLock(dir, env(5, alive, { procStart: async () => T0 - 60_000 }))).toMatchObject({ stale: false });
    // v2 lock: compare with the holder's own start time
    await lockFile({ v: 2, pid: 1, host: 'h1', pidStartedAt: new Date(T0 - 3_600_000).toISOString() });
    expect(await readLock(dir, env(5, alive, { procStart: async () => T0 - 3_600_000 + 800 }))).toMatchObject({ stale: false });
    expect(await readLock(dir, env(5, alive, { procStart: async () => T0 - 60_000 }))).toMatchObject({ stale: true });
    // unknown start time → the old rule (alive = held)
    expect(await readLock(dir, env(5, alive))).toMatchObject({ stale: false });
  });

  it('qa-23 M3: another machine is stale once its heartbeat stops for over a minute; a v1 lock without heartbeat stays live', async () => {
    await mkdir(join(dir, '.oma'));
    await lockFile({ v: 2, pid: 1, host: 'far', heartbeatAt: new Date(T0 - STALE_HEARTBEAT_MS + 5_000).toISOString() });
    expect(await readLock(dir, env(5, new Set()))).toMatchObject({ stale: false });
    await lockFile({ v: 2, pid: 1, host: 'far', heartbeatAt: new Date(T0 - STALE_HEARTBEAT_MS - 5_000).toISOString() });
    expect(await readLock(dir, env(5, new Set()))).toMatchObject({ stale: true });
    // same machine, holder alive and the same process: a long sleep (old heartbeat) never takes its lock
    await lockFile({ v: 2, pid: 1, host: 'h1', pidStartedAt: new Date(T0 - 1_000).toISOString(), heartbeatAt: new Date(T0 - 3_600_000).toISOString() });
    expect(await readLock(dir, env(5, new Set([1]), { procStart: async () => T0 - 1_000 }))).toMatchObject({ stale: false });
  });

  it('heartbeat refreshes my lock and reports a lock that another server took', async () => {
    await mkdir(join(dir, '.oma'));
    let now = T0;
    const mine = env(5, new Set([5, 6]), { now: () => new Date(now), startedAtMs: T0 - 10 });
    expect(await acquireLock(dir, mine)).toMatchObject({ ok: true, lock: { v: 2, pid: 5, heartbeatAt: '2026-01-01T00:00:00.000Z', pidStartedAt: new Date(T0 - 10).toISOString() } });
    now += 7_000;
    expect(await heartbeatLock(dir, mine)).toBe('ok');
    expect(await readLock(dir, mine)).toMatchObject({ pid: 5, heartbeatAt: new Date(T0 + 7_000).toISOString(), startedAt: '2026-01-01T00:00:00.000Z' });
    await lockFile({ v: 2, pid: 6, host: 'h1' });
    expect(await heartbeatLock(dir, mine)).toBe('lost');
    expect(await readLock(dir, mine)).toMatchObject({ pid: 6 });
  });
});
