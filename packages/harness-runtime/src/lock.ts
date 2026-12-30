import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { hostname } from 'node:os';
import { lstat, readFile, rename, rm, writeFile } from 'node:fs/promises';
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
 * dev-73 (plan-11 §5.1·plan-13 §5.2): instanceId(서버 프로세스마다 난수 — 이어받기 요청·확인의 주인), state(running|handing-over).
 * 쓰기는 난수 임시 파일(wx) + rename, `.oma`가 진짜 폴더일 때만. 읽은 host는 제어·bidi 문자를 빼고 64자까지.
 */

export const lockPath = (root: string) => join(root, OMA_DIR, 'lock');

/** 다른 컴퓨터의 잠금을 멈췄다고 보는 주기 신호 공백 */
export const STALE_HEARTBEAT_MS = 60_000;
/** 프로세스 시작 시각 비교 허용 오차 (`ps lstart`는 초 단위) */
const START_SLACK_MS = 5_000;

/** 이 서버 프로세스의 id (시작할 때 난수 128비트). 이어받기 요청자·보유자를 pid 재사용·다른 호스트와 헷갈리지 않게 */
export const INSTANCE_ID = randomBytes(16).toString('hex');

export interface LockEnv {
  pid?: number;
  /** 이 서버의 instanceId (테스트용). 기본: pid를 주지 않았으면 INSTANCE_ID */
  instanceId?: string;
  /** this server's local web port, written into the lock so another SaturnLoft can say where the holder is (qa-27 U4) */
  port?: number;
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
  instanceId?: string;
}

/** 이 서버의 instanceId (테스트에서 pid만 주면 없음) */
export const instanceOf = (env: LockEnv = {}): string | undefined => env.instanceId ?? (env.pid === undefined ? INSTANCE_ID : undefined);

async function me(env: LockEnv): Promise<Me> {
  const instanceId = instanceOf(env);
  return { pid: env.pid ?? process.pid, host: env.host ?? hostname(), hostId: env.hostId !== undefined ? env.hostId : await machineId(), ...(instanceId ? { instanceId } : {}) };
}

/** 저장소 파일에서 읽은 이름을 화면에 보일 수 있게: 제어·bidi·폭 없는 문자 제거, 64자까지 (plan-13 S25-12) */
export const cleanHost = (h: string) =>
  h
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '')
    .trim()
    .slice(0, 64);

/** `.oma`가 진짜 폴더인가 (심볼릭 링크면 그 아래에 쓰지 않는다) */
export async function omaDirReal(root: string): Promise<boolean> {
  try {
    const st = await lstat(join(root, OMA_DIR));
    return st.isDirectory() && !st.isSymbolicLink();
  } catch {
    return false;
  }
}

/** 난수 임시 파일(wx, 600) + rename — 제자리 쓰기 없음 (plan-13 S25-12) */
export async function writeAtomic(path: string, text: string): Promise<void> {
  const tmp = `${path}.${randomBytes(8).toString('hex')}.tmp`;
  try {
    await writeFile(tmp, text, { flag: 'wx', mode: 0o600 });
    await rename(tmp, path);
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => undefined);
    throw e;
  }
}

/** 이 컴퓨터의 잠금인가: 둘 다 hostId가 있으면 그것으로, 아니면 호스트 이름 첫 마디로 */
export function sameMachine(lock: HarnessLock, m: { host: string; hostId: string | null }): boolean {
  if (lock.hostId && m.hostId) return lock.hostId === m.hostId;
  return shortHost(lock.host) === shortHost(m.host);
}

function parseLock(text: string): HarnessLock | undefined {
  try {
    const v = JSON.parse(text) as Partial<HarnessLock>;
    if (v.harness !== 'oh-my-agents' || !Number.isSafeInteger(v.pid) || typeof v.host !== 'string') return undefined;
    const lock: HarnessLock = { harness: 'oh-my-agents', pid: v.pid!, startedAt: typeof v.startedAt === 'string' ? v.startedAt.slice(0, 40) : '', host: cleanHost(v.host) };
    if (v.v === 2) lock.v = 2;
    for (const k of ['hostId', 'pidStartedAt', 'heartbeatAt'] as const) if (typeof v[k] === 'string' && v[k]) lock[k] = v[k].slice(0, 64);
    if (typeof v.instanceId === 'string' && /^[0-9a-f]{8,64}$/.test(v.instanceId)) lock.instanceId = v.instanceId;
    if (v.state === 'handing-over') lock.state = 'handing-over';
    if (Number.isInteger(v.port) && v.port! > 0 && v.port! < 65536) lock.port = v.port!;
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

/** 이 프로세스의 잠금인가 (둘 다 instanceId가 있으면 그것도 같아야) */
export async function isMine(lock: HarnessLock, env: LockEnv = {}): Promise<boolean> {
  const m = await me(env);
  if (lock.instanceId && m.instanceId && lock.instanceId !== m.instanceId) return false;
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
    ...(m.instanceId ? { instanceId: m.instanceId } : {}),
    ...(env.port && Number.isInteger(env.port) && env.port > 0 && env.port < 65536 ? { port: env.port } : {}),
    ...(started !== undefined ? { pidStartedAt: new Date(started).toISOString() } : {}),
    heartbeatAt: now,
  };
}

const bodyOf = (l: HarnessLock) => `${JSON.stringify(l, null, 2)}\n`;

async function replace(root: string, lock: HarnessLock): Promise<void> {
  if (!(await omaDirReal(root))) throw new Error('.oma is not a folder');
  await writeAtomic(lockPath(root), bodyOf(lock));
}

/** 잠금을 잡는다: 없으면 새로(wx), 내 것이면 그대로, 멈춘 잠금이면 회수, 살아 있는 남의 것이면 실패 */
export async function acquireLock(root: string, env: LockEnv = {}): Promise<AcquireResult> {
  const mine = await myLock(env);
  if (!(await omaDirReal(root))) throw new Error('.oma is not a folder');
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
 * 잠금을 가져온다 — 이어받기 요청에 15초 동안 한 번도 답하지(seenAt) 않은 보유자 (sec-29 S29-2 a: 살아 있는 SaturnLoft라면 5초 안에 seenAt을 쓴다).
 * pid가 살아 보여도(위조된 잠금·이전 버전) 사용자가 확인한 뒤에만 부른다. 진짜 보유자였다면 다음 주기 신호에서 'lost'로 스스로 내린다
 */
export async function stealLock(root: string, env: LockEnv = {}): Promise<HarnessLock> {
  const mine = await myLock(env);
  await replace(root, mine);
  return mine;
}

/**
 * 보유자의 주기 신호: heartbeatAt을 지금으로 (임시 파일 + rename). 잠금이 내 것이 아니면(다른 서버가 회수함) 'lost', 파일이 없으면 다시 쓴다
 */
export async function heartbeatLock(root: string, env: LockEnv = {}, state?: 'running' | 'handing-over'): Promise<'ok' | 'lost'> {
  const text = await readRegularText(lockPath(root)).catch(() => undefined);
  const held = text === undefined ? undefined : parseLock(text);
  if (held && !(await isMine(held, env))) return 'lost';
  const base: HarnessLock = { ...(held ?? (await myLock(env))), heartbeatAt: (env.now?.() ?? new Date()).toISOString() };
  if (state === 'handing-over') base.state = 'handing-over';
  else if (state === 'running') delete base.state;
  await replace(root, base);
  return 'ok';
}

/** 내 잠금일 때만 지운다 */
export async function releaseLock(root: string, env: LockEnv = {}): Promise<boolean> {
  const held = parseLock(await readRegularText(lockPath(root)).catch(() => ''));
  if (!held || !(await isMine(held, env))) return false;
  await rm(lockPath(root), { force: true });
  return true;
}
