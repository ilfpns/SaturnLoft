import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { hostname } from 'node:os';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { readRegularText } from './safeRead.ts';
import { join } from 'node:path';
import type { HarnessLock } from '@oma/shared';
import { OMA_DIR } from '@oma/harness-core';

/**
 * `.oma/lock`: 이 저장소의 하네스를 지금 어느 프로세스가 맡고 있는지. 멈춘 잠금은 회수한다.
 * v2 (qa-23 M3, plan-11 §5.1과 맞춤): hostId(이 컴퓨터의 고정 id, 해시) · pidStartedAt(보유 프로세스 시작 시각) · heartbeatAt(보유자가 주기적으로 갱신).
 * 멈춘 잠금:
 * - 이 컴퓨터(hostId가 같거나, 없으면 호스트 이름 첫 마디가 같음 — `.local`·`.lan` 차이 무시): pid가 죽었거나, 그 pid의 프로세스가
 *   잠금의 프로세스가 아니다 (시작 시각이 다름 = 재부팅 뒤 pid 재사용)
 * - 다른 컴퓨터: heartbeatAt이 STALE_HEARTBEAT_MS 넘게 멈춤. v1 잠금(주기 신호 없음)은 살아 있다고 본다 (예전 규칙)
 * 같은 컴퓨터에서 pid가 살아 있고 같은 프로세스면 heartbeat가 오래돼도(잠자기) 회수하지 않는다.
 */

export const lockPath = (root: string) => join(root, OMA_DIR, 'lock');

/** 다른 컴퓨터의 잠금을 멈췄다고 보는 주기 신호 공백 */
export const STALE_HEARTBEAT_MS = 60_000;
/** 프로세스 시작 시각 비교 허용 오차 (`ps lstart`는 초 단위) */
const START_SLACK_MS = 5_000;

export interface LockEnv {
  pid?: number;
  host?: string;
  /** 이 컴퓨터의 고정 id (테스트용). 기본: machineId() */
  hostId?: string | null;
  /** 이 프로세스의 시작 시각 (ms, 테스트용) */
  startedAtMs?: number;
  now?: () => Date;
  /** pid가 살아 있나 (테스트용) */
  alive?: (pid: number) => boolean;
  /** pid의 프로세스 시작 시각 (ms, 모르면 undefined — 테스트용) */
  procStart?: (pid: number) => Promise<number | undefined>;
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

const run = (cmd: string, args: string[]) =>
  new Promise<string>((resolve, reject) => execFile(cmd, args, { timeout: 3000, env: { ...process.env, LC_ALL: 'C', LANG: 'C' } }, (err, out) => (err ? reject(err) : resolve(String(out)))));

/** `ps -o lstart=`로 pid의 시작 시각 (macOS·Linux). 모르면 undefined */
export async function processStart(pid: number): Promise<number | undefined> {
  if (process.platform === 'win32' || !Number.isInteger(pid) || pid <= 0) return undefined;
  try {
    const t = Date.parse((await run('/bin/ps', ['-o', 'lstart=', '-p', String(pid)])).trim());
    return Number.isFinite(t) ? t : undefined;
  } catch {
    return undefined;
  }
}

let machine: Promise<string | null> | undefined;
/** 이 컴퓨터의 고정 id (macOS IOPlatformUUID · Linux machine-id)의 해시 앞 16자. 저장소에 원래 값을 남기지 않는다 */
export function machineId(): Promise<string | null> {
  machine ??= (async () => {
    let raw: string | undefined;
    try {
      if (process.platform === 'darwin') raw = /"IOPlatformUUID"\s*=\s*"([^"]+)"/.exec(await run('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice']))?.[1];
      else if (process.platform === 'linux') raw = (await readFile('/etc/machine-id', 'utf8').catch(() => readFile('/var/lib/dbus/machine-id', 'utf8'))).trim();
    } catch {
      raw = undefined;
    }
    return raw ? createHash('sha256').update(`oma-host:${raw}`).digest('hex').slice(0, 16) : null;
  })();
  return machine;
}

/** 호스트 이름 첫 마디 (소문자): `Mac.local` = `mac.lan` = `MAC` */
export const shortHost = (h: string) => h.split('.')[0]!.toLowerCase();

interface Me {
  pid: number;
  host: string;
  hostId: string | null;
}

async function me(env: LockEnv): Promise<Me> {
  return { pid: env.pid ?? process.pid, host: env.host ?? hostname(), hostId: env.hostId !== undefined ? env.hostId : await machineId() };
}

/** 이 컴퓨터의 잠금인가: 둘 다 hostId가 있으면 그것으로, 아니면 호스트 이름 첫 마디로 */
export function sameMachine(lock: HarnessLock, m: { host: string; hostId: string | null }): boolean {
  if (lock.hostId && m.hostId) return lock.hostId === m.hostId;
  return shortHost(lock.host) === shortHost(m.host);
}

function parseLock(text: string): HarnessLock | undefined {
  try {
    const v = JSON.parse(text) as Partial<HarnessLock>;
    if (v.harness !== 'oh-my-agents' || typeof v.pid !== 'number' || typeof v.host !== 'string') return undefined;
    const lock: HarnessLock = { harness: 'oh-my-agents', pid: v.pid, startedAt: typeof v.startedAt === 'string' ? v.startedAt : '', host: v.host };
    if (v.v === 2) lock.v = 2;
    for (const k of ['hostId', 'pidStartedAt', 'heartbeatAt'] as const) if (typeof v[k] === 'string' && v[k]) lock[k] = v[k];
    return lock;
  } catch {
    return undefined;
  }
}

const ms = (iso: string | undefined) => (iso ? Date.parse(iso) : NaN);

/** 형식이 깨진 잠금은 stale. 규칙은 파일 위 설명 */
export async function isStale(lock: HarnessLock | undefined, env: LockEnv = {}): Promise<boolean> {
  if (!lock) return true;
  const m = await me(env);
  const now = (env.now?.() ?? new Date()).getTime();
  if (!sameMachine(lock, m)) {
    const beat = ms(lock.heartbeatAt);
    return Number.isFinite(beat) && now - beat > STALE_HEARTBEAT_MS;
  }
  if (!(env.alive ?? pidAlive)(lock.pid)) return true;
  if (lock.pid === m.pid) return false; // 이 프로세스 (내 잠금)
  // pid는 살아 있다: 같은 프로세스인가 (재부팅 뒤 pid 재사용이면 시작 시각이 다르다)
  const started = await (env.procStart ?? processStart)(lock.pid);
  if (started === undefined) return false;
  const pidStarted = ms(lock.pidStartedAt);
  if (Number.isFinite(pidStarted)) return Math.abs(started - pidStarted) > START_SLACK_MS;
  const written = ms(lock.startedAt); // v1: 잠금을 쓴 프로세스는 그 전에 시작했다
  return Number.isFinite(written) && started > written + START_SLACK_MS;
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
  return { ...lock, stale: await isStale(lock, env) };
}

/** 이 프로세스의 잠금인가 */
export async function isMine(lock: HarnessLock, env: LockEnv = {}): Promise<boolean> {
  const m = await me(env);
  return lock.pid === m.pid && sameMachine(lock, m);
}

export type AcquireResult = { ok: true; lock: HarnessLock; reclaimed: boolean } | { ok: false; heldBy: HarnessLock };

async function myLock(env: LockEnv): Promise<HarnessLock> {
  const m = await me(env);
  const now = (env.now?.() ?? new Date()).toISOString();
  const started = env.startedAtMs ?? (env.pid === undefined ? Date.now() - process.uptime() * 1000 : undefined);
  return {
    harness: 'oh-my-agents',
    v: 2,
    pid: m.pid,
    startedAt: now,
    host: m.host,
    ...(m.hostId ? { hostId: m.hostId } : {}),
    ...(started !== undefined ? { pidStartedAt: new Date(started).toISOString() } : {}),
    heartbeatAt: now,
  };
}

const bodyOf = (l: HarnessLock) => `${JSON.stringify(l, null, 2)}\n`;

async function replace(root: string, lock: HarnessLock): Promise<void> {
  const tmp = `${lockPath(root)}.${lock.pid}.tmp`;
  await writeFile(tmp, bodyOf(lock));
  await rename(tmp, lockPath(root));
}

/** 잠금을 잡는다: 없으면 새로(wx), 내 것이면 그대로, 멈춘 잠금이면 회수, 살아 있는 남의 것이면 실패 */
export async function acquireLock(root: string, env: LockEnv = {}): Promise<AcquireResult> {
  const mine = await myLock(env);
  try {
    await writeFile(lockPath(root), bodyOf(mine), { flag: 'wx' });
    return { ok: true, lock: mine, reclaimed: false };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
  }
  const text = await readRegularText(lockPath(root)).catch(() => '');
  const held = parseLock(text);
  if (held && (await isMine(held, env))) return { ok: true, lock: held, reclaimed: false };
  if (held && !(await isStale(held, env))) return { ok: false, heldBy: held };
  await replace(root, mine);
  return { ok: true, lock: mine, reclaimed: true };
}

/**
 * 보유자의 주기 신호: heartbeatAt을 지금으로 (임시 파일 + rename). 잠금이 내 것이 아니면(다른 서버가 회수함) 'lost', 파일이 없으면 다시 쓴다
 */
export async function heartbeatLock(root: string, env: LockEnv = {}): Promise<'ok' | 'lost'> {
  const text = await readRegularText(lockPath(root)).catch(() => undefined);
  const held = text === undefined ? undefined : parseLock(text);
  if (held && !(await isMine(held, env))) return 'lost';
  const base = held ?? (await myLock(env));
  await replace(root, { ...base, heartbeatAt: (env.now?.() ?? new Date()).toISOString() });
  return 'ok';
}

/** 내 잠금일 때만 지운다 */
export async function releaseLock(root: string, env: LockEnv = {}): Promise<boolean> {
  const held = parseLock(await readRegularText(lockPath(root)).catch(() => ''));
  if (!held || !(await isMine(held, env))) return false;
  await rm(lockPath(root), { force: true });
  return true;
}
