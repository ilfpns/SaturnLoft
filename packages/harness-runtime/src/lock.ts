import { hostname } from 'node:os';
import { rename, rm, writeFile } from 'node:fs/promises';
import { readRegularText } from './safeRead.ts';
import { join } from 'node:path';
import type { HarnessLock } from '@oma/shared';
import { OMA_DIR } from '@oma/harness-core';

/** `.oma/lock`: 이 저장소의 하네스를 지금 어느 프로세스가 맡고 있는지. 죽은 pid의 잠금은 회수한다 */

export const lockPath = (root: string) => join(root, OMA_DIR, 'lock');

export interface LockEnv {
  pid?: number;
  host?: string;
  now?: () => Date;
  /** pid가 살아 있나 (테스트용) */
  alive?: (pid: number) => boolean;
}

export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM = 살아 있지만 다른 사용자 프로세스
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function parseLock(text: string): HarnessLock | undefined {
  try {
    const v = JSON.parse(text) as Partial<HarnessLock>;
    if (v.harness !== 'oh-my-agents' || typeof v.pid !== 'number' || typeof v.host !== 'string') return undefined;
    return { harness: 'oh-my-agents', pid: v.pid, startedAt: typeof v.startedAt === 'string' ? v.startedAt : '', host: v.host };
  } catch {
    return undefined;
  }
}

/** 다른 호스트의 잠금은 pid를 확인할 수 없어 살아 있다고 본다. 형식이 깨진 잠금은 stale */
export function isStale(lock: HarnessLock | undefined, env: LockEnv = {}): boolean {
  if (!lock) return true;
  if (lock.host !== (env.host ?? hostname())) return false;
  return !(env.alive ?? pidAlive)(lock.pid);
}

export async function readLock(root: string, env: LockEnv = {}): Promise<(HarnessLock & { stale: boolean }) | null> {
  let text: string;
  try {
    text = await readRegularText(lockPath(root));
  } catch {
    return null;
  }
  const lock = parseLock(text);
  if (!lock) return { harness: 'oh-my-agents', pid: 0, startedAt: '', host: '', stale: true };
  return { ...lock, stale: isStale(lock, env) };
}

export type AcquireResult = { ok: true; lock: HarnessLock; reclaimed: boolean } | { ok: false; heldBy: HarnessLock };

/** 잠금을 잡는다: 없으면 새로(wx), 내 것이면 그대로, 죽은 pid면 회수, 살아 있는 남의 것이면 실패 */
export async function acquireLock(root: string, env: LockEnv = {}): Promise<AcquireResult> {
  const mine: HarnessLock = {
    harness: 'oh-my-agents',
    pid: env.pid ?? process.pid,
    startedAt: (env.now?.() ?? new Date()).toISOString(),
    host: env.host ?? hostname(),
  };
  const body = `${JSON.stringify(mine, null, 2)}\n`;
  try {
    await writeFile(lockPath(root), body, { flag: 'wx' });
    return { ok: true, lock: mine, reclaimed: false };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
  }
  const text = await readRegularText(lockPath(root)).catch(() => '');
  const held = parseLock(text);
  if (held && held.pid === mine.pid && held.host === mine.host) return { ok: true, lock: held, reclaimed: false };
  if (held && !isStale(held, env)) return { ok: false, heldBy: held };
  const tmp = `${lockPath(root)}.${mine.pid}.tmp`;
  await writeFile(tmp, body);
  await rename(tmp, lockPath(root));
  return { ok: true, lock: mine, reclaimed: true };
}

/** 내 잠금일 때만 지운다 */
export async function releaseLock(root: string, env: LockEnv = {}): Promise<boolean> {
  const held = parseLock(await readRegularText(lockPath(root)).catch(() => ''));
  if (!held || held.pid !== (env.pid ?? process.pid) || held.host !== (env.host ?? hostname())) return false;
  await rm(lockPath(root), { force: true });
  return true;
}
