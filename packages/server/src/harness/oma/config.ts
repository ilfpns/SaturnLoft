import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PREFIX_MAX, PREFIX_RE, type HarnessConfig, type HarnessLang, type HarnessStall } from '@oma/shared';

export const OMA_DIR = '.oma';
export const CONFIG_FILE = 'config.json';

export const configPath = (root: string) => join(root, OMA_DIR, CONFIG_FILE);

/** 언어 코드 (ko, en, pt-BR …) */
export const LANG_RE = /^[a-z]{2,3}(?:-[A-Za-z]{2,4})?$/;
export const DEFAULT_LANG: HarnessLang = { user: 'ko', worker: 'en' };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function prefixError(prefix: unknown): string | undefined {
  if (typeof prefix !== 'string' || !prefix) return '접두사가 필요합니다';
  if (prefix.length > PREFIX_MAX) return `접두사는 ${PREFIX_MAX}자 이하여야 합니다`;
  if (!PREFIX_RE.test(prefix)) return '접두사는 영문 소문자·숫자·하이픈만 쓸 수 있고 하이픈으로 시작·끝날 수 없습니다';
  return undefined;
}

export function budgetError(v: unknown): string | undefined {
  if (v === null) return undefined;
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return 'dailyBudgetUsd는 양수 또는 null이어야 합니다';
  return undefined;
}

export function langError(v: unknown): string | undefined {
  if (!isObj(v) || typeof v.user !== 'string' || typeof v.worker !== 'string' || !LANG_RE.test(v.user) || !LANG_RE.test(v.worker))
    return 'lang은 { user, worker } 언어 코드여야 합니다';
  return undefined;
}

/** stall: { workingSilentMin, blockedMin } (분, 양수). 없으면 undefined */
export function stallError(v: unknown): string | undefined {
  if (v === undefined) return undefined;
  const pos = (x: unknown) => typeof x === 'number' && Number.isFinite(x) && x > 0;
  if (!isObj(v) || !pos(v.workingSilentMin) || !pos(v.blockedMin)) return 'stall은 { workingSilentMin, blockedMin } 양수(분)여야 합니다';
  return undefined;
}

/** JSON 값 → HarnessConfig. 틀리면 이유 문자열 */
export function validateConfig(v: unknown): HarnessConfig | string {
  if (!isObj(v)) return 'config.json이 객체가 아닙니다';
  if (v.version !== 1) return `지원하지 않는 version (${String(v.version)})`;
  const bad = prefixError(v.prefix) ?? budgetError(v.dailyBudgetUsd ?? null) ?? langError(v.lang) ?? stallError(v.stall);
  if (bad) return bad;
  if (typeof v.testCommand !== 'string') return 'testCommand는 문자열이어야 합니다';
  const tt = v.testTimeoutMin;
  if (tt !== undefined && (typeof tt !== 'number' || !Number.isFinite(tt) || tt <= 0)) return 'testTimeoutMin은 양수(분)여야 합니다';
  const lang = v.lang as HarnessLang;
  const stall = v.stall as HarnessStall | undefined;
  return {
    prefix: v.prefix as string,
    ...(v.prefixPinned === true ? { prefixPinned: true } : {}),
    testCommand: v.testCommand,
    dailyBudgetUsd: (v.dailyBudgetUsd as number | null | undefined) ?? null,
    lang: { user: lang.user, worker: lang.worker },
    hooksConsent: v.hooksConsent === true,
    createdAt: typeof v.createdAt === 'string' ? v.createdAt : '',
    ...(typeof tt === 'number' ? { testTimeoutMin: tt } : {}),
    ...(stall ? { stall: { workingSilentMin: stall.workingSilentMin, blockedMin: stall.blockedMin } } : {}),
    version: 1,
  };
}

/** 없으면 null, 읽거나 검증에 실패하면 { error } */
export async function readConfig(root: string): Promise<HarnessConfig | null | { error: string }> {
  let text: string;
  try {
    text = await readFile(configPath(root), 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    return { error: (e as Error).message };
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    return { error: `JSON 오류: ${(e as Error).message}` };
  }
  const c = validateConfig(json);
  return typeof c === 'string' ? { error: c } : c;
}

/** 임시 파일에 쓰고 이름을 바꾼다 (반쯤 쓴 파일을 남기지 않게) */
export async function writeConfig(root: string, config: HarnessConfig): Promise<void> {
  const path = configPath(root);
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, `${JSON.stringify(config, null, 2)}\n`);
  await rename(tmp, path);
}
