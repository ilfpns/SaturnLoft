import { randomBytes } from 'node:crypto';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { OMA_DIR } from '@oma/harness-core';
import { cleanHost, omaDirReal, writeAtomic } from './lock.ts';
import { readRegularText } from './safeRead.ts';

/**
 * 하네스 이어받기 요청 파일 `.oma/lock.takeover` (plan-11 §5.2 D77, plan-13 §5.2). 파일 신호만 — 다른 프로세스를 죽이지 않는다.
 * 1. 요청자가 wx로 만든다 `{ requester, nonce, at, expiresAt(+60초) }` (이미 살아 있는 요청이 있으면 busy)
 * 2. 보유자가 보면 `seenAt`·`handAt`을 적는다 (화면이 열려 있으면 10초 뒤, 아니면 바로). 거절하면 `rejected`
 * 3. 보유자가 넘겨준 뒤(배정 중지 → 상태 저장 → 런타임 정지 → 잠금 삭제) `ack: nonce`
 * 4. 요청자가 ack를 보면 잠금을 잡고 런타임을 띄운 뒤 이 파일을 지운다
 * 읽기는 4 KB 일반 파일 + 엄격한 형식. 쓰기는 `.oma`가 진짜 폴더일 때 난수 임시 파일 + rename.
 */

export const TAKEOVER_FILE = 'lock.takeover';
/** 요청이 살아 있는 시간 */
export const TAKEOVER_TTL_MS = 60_000;
/** an acked request stays this long so the real requester can read the ack (sec-29 S29-4) */
export const TAKEOVER_ACK_KEEP_MS = 10_000;
/** a live holder writes seenAt within one scan (5 s); none after this → it isn't a running SaturnLoft (sec-29 S29-2 a) */
export const TAKEOVER_LIVENESS_MS = 15_000;
/** 화면이 열려 있는 보유자가 넘겨주기 전에 기다리는 시간 ([거절] 기회) */
export const TAKEOVER_NOTICE_MS = 10_000;
/** 넘겨줄 때 진행 중인 배정·단계를 기다리는 최대 시간 */
export const TAKEOVER_DRAIN_MS = 10_000;
const TAKEOVER_MAX = 4096;

export const takeoverPath = (root: string) => join(root, OMA_DIR, TAKEOVER_FILE);

export interface TakeoverParty {
  instanceId: string;
  pid: number;
  host: string;
}

export interface TakeoverRequest {
  v: 1;
  requester: TakeoverParty;
  nonce: string;
  at: string;
  expiresAt: string;
  seenAt?: string;
  handAt?: string;
  rejected?: true;
  ack?: string;
  /** when the holder acked (S29-4: a fresh ack isn't removed by a third requester) */
  ackAt?: string;
}

const HEX = /^[0-9a-f]{8,64}$/;
const isIso = (v: unknown): v is string => typeof v === 'string' && v.length <= 40 && Number.isFinite(Date.parse(v));

/** 엄격한 형식 (모르는 값이면 undefined) */
export function parseTakeover(text: string): TakeoverRequest | undefined {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof v !== 'object' || v === null) return undefined;
  const o = v as Record<string, unknown>;
  const r = o.requester as Record<string, unknown> | undefined;
  if (o.v !== 1 || typeof r !== 'object' || r === null) return undefined;
  if (typeof r.instanceId !== 'string' || !HEX.test(r.instanceId) || !Number.isSafeInteger(r.pid) || typeof r.host !== 'string') return undefined;
  if (typeof o.nonce !== 'string' || !HEX.test(o.nonce) || !isIso(o.at) || !isIso(o.expiresAt)) return undefined;
  const req: TakeoverRequest = { v: 1, requester: { instanceId: r.instanceId, pid: r.pid as number, host: cleanHost(r.host) }, nonce: o.nonce, at: o.at, expiresAt: o.expiresAt };
  if (isIso(o.seenAt)) req.seenAt = o.seenAt;
  if (isIso(o.handAt)) req.handAt = o.handAt;
  if (o.rejected === true) req.rejected = true;
  if (typeof o.ack === 'string' && HEX.test(o.ack)) req.ack = o.ack;
  if (isIso(o.ackAt)) req.ackAt = o.ackAt;
  return req;
}

/** 지금 요청 (없거나 형식이 틀리면 null) */
export async function readTakeover(root: string): Promise<TakeoverRequest | null> {
  try {
    return parseTakeover(await readRegularText(takeoverPath(root), TAKEOVER_MAX)) ?? null;
  } catch {
    return null;
  }
}

export const takeoverExpired = (req: TakeoverRequest, now: number) => now > Date.parse(req.expiresAt);
/** 아직 답을 기다리는 요청 (만료·거절·확인 전) */
export const takeoverOpen = (req: TakeoverRequest, now: number) => !takeoverExpired(req, now) && !req.rejected && !req.ack;

const body = (req: TakeoverRequest) => `${JSON.stringify(req, null, 2)}\n`;

export type RequestResult = { ok: true; request: TakeoverRequest } | { ok: false; busy: TakeoverParty } | { ok: false; error: string };

/**
 * 요청을 만든다 (wx). 같은 서버의 열린 요청이 있으면 그것. 다른 서버의 열린 요청이 있으면 busy.
 * 만료·거절·확인됐거나 형식이 틀린 남은 파일은 지우고 한 번 더
 */
export async function requestTakeover(root: string, me: TakeoverParty, now: number): Promise<RequestResult> {
  if (!(await omaDirReal(root))) return { ok: false, error: '.oma is not a folder' };
  for (let i = 0; i < 2; i++) {
    const req: TakeoverRequest = {
      v: 1,
      requester: { ...me, host: cleanHost(me.host) },
      nonce: randomBytes(16).toString('hex'),
      at: new Date(now).toISOString(),
      expiresAt: new Date(now + TAKEOVER_TTL_MS).toISOString(),
    };
    try {
      await writeFile(takeoverPath(root), body(req), { flag: 'wx', mode: 0o600 });
      return { ok: true, request: req };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') return { ok: false, error: (e as Error).message };
    }
    const have = await readTakeover(root);
    if (have && takeoverOpen(have, now)) {
      if (have.requester.instanceId === me.instanceId) return { ok: true, request: have };
      return { ok: false, busy: have.requester };
    }
    // S29-4: a fresh ack belongs to the requester that is about to take the lock — leave it
    if (have?.ack && have.requester.instanceId !== me.instanceId && now - Date.parse(have.ackAt ?? have.at) < TAKEOVER_ACK_KEEP_MS) return { ok: false, busy: have.requester };
    await rm(takeoverPath(root), { force: true });
  }
  return { ok: false, error: 'takeover file keeps coming back' };
}

/** 같은 요청(nonce)일 때만 고쳐 쓴다 (보유자: seenAt·handAt·rejected·ack) */
export async function answerTakeover(root: string, nonce: string, patch: Partial<Pick<TakeoverRequest, 'seenAt' | 'handAt' | 'rejected' | 'ack' | 'ackAt'>>): Promise<boolean> {
  const have = await readTakeover(root);
  if (!have || have.nonce !== nonce || !(await omaDirReal(root))) return false;
  await writeAtomic(takeoverPath(root), body({ ...have, ...patch }));
  return true;
}

/** 요청 파일을 지운다 (nonce를 주면 그 요청일 때만) */
export async function clearTakeover(root: string, nonce?: string): Promise<boolean> {
  if (nonce !== undefined) {
    const have = await readTakeover(root);
    if (have && have.nonce !== nonce) return false;
  }
  await rm(takeoverPath(root), { force: true });
  return true;
}
