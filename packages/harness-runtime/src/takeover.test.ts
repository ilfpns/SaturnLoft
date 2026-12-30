import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { acquireLock, cleanHost, heartbeatLock, isMine, readLock, releaseLock, type LockEnv } from './lock.ts';
import { answerTakeover, clearTakeover, parseTakeover, readTakeover, requestTakeover, takeoverExpired, takeoverOpen, takeoverPath, TAKEOVER_TTL_MS } from './takeover.ts';

let dir: string;
beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'oma-takeover-')));
  await mkdir(join(dir, '.oma'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const T0 = Date.parse('2026-01-01T00:00:00Z');
const A = { instanceId: 'a'.repeat(32), pid: 100, host: 'mac-a' };
const B = { instanceId: 'b'.repeat(32), pid: 200, host: 'mac-b' };
const C = { instanceId: 'c'.repeat(32), pid: 300, host: 'mac-c' };

describe('lock.takeover lifecycle (dev-73, plan-11 §5.2)', () => {
  it('accept: request (wx) → holder sees it (handAt) → ack → requester takes the lock → file cleared', async () => {
    const r = await requestTakeover(dir, B, T0);
    expect(r).toMatchObject({ ok: true, request: { v: 1, requester: B } });
    if (!r.ok) throw new Error();
    expect((await stat(takeoverPath(dir))).mode & 0o777).toBe(0o600);
    const req = (await readTakeover(dir))!;
    expect(takeoverOpen(req, T0)).toBe(true);
    expect(Date.parse(req.expiresAt) - T0).toBe(TAKEOVER_TTL_MS);
    // same requester asking again gets the same request back (idempotent)
    expect(await requestTakeover(dir, B, T0 + 1000)).toMatchObject({ ok: true, request: { nonce: req.nonce } });
    expect(await answerTakeover(dir, req.nonce, { seenAt: new Date(T0).toISOString(), handAt: new Date(T0 + 10_000).toISOString() })).toBe(true);
    expect(await answerTakeover(dir, 'f'.repeat(32), { rejected: true })).toBe(false); // other nonce → untouched
    expect(await answerTakeover(dir, req.nonce, { ack: req.nonce })).toBe(true);
    const acked = (await readTakeover(dir))!;
    expect(acked).toMatchObject({ ack: req.nonce, handAt: new Date(T0 + 10_000).toISOString() });
    expect(takeoverOpen(acked, T0)).toBe(false);
    expect(await clearTakeover(dir, 'f'.repeat(32))).toBe(false);
    expect(await clearTakeover(dir, req.nonce)).toBe(true);
    expect(await readTakeover(dir)).toBeNull();
    // no stray temp files from the atomic writes
    expect((await readdir(join(dir, '.oma'))).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('reject: the requester sees rejected; a new request replaces the answered one', async () => {
    const r = await requestTakeover(dir, B, T0);
    if (!r.ok) throw new Error();
    await answerTakeover(dir, r.request.nonce, { rejected: true });
    expect(await readTakeover(dir)).toMatchObject({ rejected: true });
    const again = await requestTakeover(dir, C, T0 + 1000);
    expect(again).toMatchObject({ ok: true, request: { requester: C } });
  });

  it('S29-4: a fresh ack is kept for the real requester (a third server gets busy for 10 s)', async () => {
    const r = await requestTakeover(dir, B, T0);
    if (!r.ok) throw new Error();
    await answerTakeover(dir, r.request.nonce, { ack: r.request.nonce, ackAt: new Date(T0 + 1000).toISOString() });
    expect(await requestTakeover(dir, C, T0 + 5_000)).toMatchObject({ ok: false, busy: { host: 'mac-b' } });
    expect(await readTakeover(dir)).toMatchObject({ ack: r.request.nonce }); // still there for B
    expect(await requestTakeover(dir, C, T0 + 11_001)).toMatchObject({ ok: true, request: { requester: C } });
  });

  it('expire: after 60 s the request is no longer open and another server may ask', async () => {
    const r = await requestTakeover(dir, B, T0);
    if (!r.ok) throw new Error();
    expect(takeoverExpired(r.request, T0 + TAKEOVER_TTL_MS)).toBe(false);
    expect(takeoverExpired(r.request, T0 + TAKEOVER_TTL_MS + 1)).toBe(true);
    expect(await requestTakeover(dir, C, T0 + TAKEOVER_TTL_MS + 1)).toMatchObject({ ok: true, request: { requester: C } });
  });

  it('concurrent requests: exactly one wins, the other is told who is asking (busy)', async () => {
    const [x, y] = await Promise.all([requestTakeover(dir, B, T0), requestTakeover(dir, C, T0)]);
    const wins = [x, y].filter((r) => r.ok);
    expect(wins).toHaveLength(1);
    const lose = [x, y].find((r) => !r.ok)!;
    expect(lose).toMatchObject({ ok: false, busy: { host: expect.stringMatching(/^mac-[bc]$/) } });
  });

  it('stale force: a dead holder is simply reclaimed (no request needed)', async () => {
    const env = (pid: number, alive: Set<number>, instanceId: string): LockEnv => ({ pid, instanceId, host: 'h1', hostId: null, alive: (p) => alive.has(p), procStart: async () => undefined });
    const alive = new Set([100, 200]);
    expect(await acquireLock(dir, env(100, alive, A.instanceId))).toMatchObject({ ok: true });
    expect(await acquireLock(dir, env(200, alive, B.instanceId))).toMatchObject({ ok: false });
    alive.delete(100);
    expect(await readLock(dir, env(200, alive, B.instanceId))).toMatchObject({ stale: true });
    expect(await acquireLock(dir, env(200, alive, B.instanceId))).toMatchObject({ ok: true, reclaimed: true, lock: { instanceId: B.instanceId } });
  });

  it('strict schema, 4 KB cap and a real .oma folder', async () => {
    expect(parseTakeover('{"v":1}')).toBeUndefined();
    expect(parseTakeover(JSON.stringify({ v: 1, requester: { instanceId: 'zz', pid: 1, host: 'x' }, nonce: 'a'.repeat(16), at: '2026-01-01T00:00:00Z', expiresAt: '2026-01-01T00:01:00Z' }))).toBeUndefined();
    expect(parseTakeover(JSON.stringify({ v: 1, requester: { ...B, pid: 1.5 }, nonce: 'a'.repeat(16), at: '2026-01-01T00:00:00Z', expiresAt: '2026-01-01T00:01:00Z' }))).toBeUndefined();
    const ok = parseTakeover(JSON.stringify({ v: 1, requester: { ...B, host: 'evil‮\u0007host' }, nonce: 'a'.repeat(16), at: '2026-01-01T00:00:00Z', expiresAt: '2026-01-01T00:01:00Z', extra: 1 }));
    expect(ok?.requester.host).toBe('evilhost');
    await writeFile(takeoverPath(dir), `${JSON.stringify({ v: 1, pad: 'x'.repeat(5000) })}`);
    expect(await readTakeover(dir)).toBeNull();
    // `.oma` as a symlink → nothing written through it
    const real = join(dir, 'elsewhere');
    await mkdir(real);
    const other = join(dir, 'proj');
    await mkdir(other);
    await symlink(real, join(other, '.oma'));
    expect(await requestTakeover(other, B, T0)).toMatchObject({ ok: false });
    expect(await readdir(real)).toEqual([]);
  });
});

describe('lock v2 fields for takeover', () => {
  const env = (pid: number, instanceId?: string): LockEnv => ({ pid, ...(instanceId ? { instanceId } : {}), host: 'h1', hostId: null, alive: () => true, procStart: async () => undefined });

  it('records instanceId; the same pid with another instanceId is not mine; handing-over state round-trips', async () => {
    expect(await acquireLock(dir, env(100, A.instanceId))).toMatchObject({ ok: true, lock: { instanceId: A.instanceId } });
    const lock = (await readLock(dir, env(100, A.instanceId)))!;
    expect(await isMine(lock, env(100, A.instanceId))).toBe(true);
    expect(await isMine(lock, env(100, B.instanceId))).toBe(false);
    expect(await heartbeatLock(dir, env(100, A.instanceId), 'handing-over')).toBe('ok');
    expect(await readLock(dir)).toMatchObject({ state: 'handing-over' });
    expect(await heartbeatLock(dir, env(100, A.instanceId), 'running')).toBe('ok');
    expect((await readLock(dir))?.state).toBeUndefined();
    expect(await releaseLock(dir, env(100, A.instanceId))).toBe(true);
  });

  it('qa-27 U4: the lock records the holder\'s web port (valid ports only)', async () => {
    expect(await acquireLock(dir, { ...env(100, A.instanceId), port: 4427 })).toMatchObject({ ok: true, lock: { port: 4427 } });
    expect(await readLock(dir)).toMatchObject({ port: 4427 });
    await releaseLock(dir, env(100, A.instanceId));
    expect((await acquireLock(dir, { ...env(100, A.instanceId), port: 70000 })).ok).toBe(true);
    expect((await readLock(dir))?.port).toBeUndefined();
  });

  it('cleans the host read from the file (control/bidi, 64 chars) and refuses a non-integer pid', async () => {
    expect(cleanHost(`a\u0000b‮c${'x'.repeat(100)}`)).toHaveLength(64);
    await writeFile(join(dir, '.oma/lock'), JSON.stringify({ harness: 'oh-my-agents', pid: 1.5, host: 'x', startedAt: '' }));
    expect(await readLock(dir)).toMatchObject({ pid: 0, stale: true });
    expect(JSON.parse(await readFile(join(dir, '.oma/lock'), 'utf8')).pid).toBe(1.5);
  });
});
