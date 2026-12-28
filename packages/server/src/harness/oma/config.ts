import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isMsg, koText, msg, PREFIX_MAX, PREFIX_RE, type HarnessConfig, type HarnessLang, type HarnessStall, type Msg } from '@oma/shared';

export const OMA_DIR = '.oma';
export const CONFIG_FILE = 'config.json';

export const configPath = (root: string) => join(root, OMA_DIR, CONFIG_FILE);

/** 언어 코드 (ko, en, pt-BR …) */
export const LANG_RE = /^[a-z]{2,3}(?:-[A-Za-z]{2,4})?$/;
export const DEFAULT_LANG: HarnessLang = { user: 'ko', worker: 'en' };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** 검증 함수는 메시지 코드를 돌려준다 (웹이 지금 언어로 그린다. 한국어 문자열은 koText) */
export function prefixError(prefix: unknown): Msg | undefined {
  if (typeof prefix !== 'string' || !prefix) return msg('cfg.prefixRequired');
  if (prefix.length > PREFIX_MAX) return msg('cfg.prefixLong', { max: PREFIX_MAX });
  if (!PREFIX_RE.test(prefix)) return msg('cfg.prefixFormat');
  return undefined;
}

export function budgetError(v: unknown): Msg | undefined {
  if (v === null) return undefined;
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return msg('cfg.budget');
  return undefined;
}

export function langError(v: unknown): Msg | undefined {
  if (!isObj(v) || typeof v.user !== 'string' || typeof v.worker !== 'string' || !LANG_RE.test(v.user) || !LANG_RE.test(v.worker)) return msg('cfg.lang');
  return undefined;
}

/** stall: { workingSilentMin, blockedMin } (분, 양수). 없으면 undefined */
export function stallError(v: unknown): Msg | undefined {
  if (v === undefined) return undefined;
  const pos = (x: unknown) => typeof x === 'number' && Number.isFinite(x) && x > 0;
  if (!isObj(v) || !pos(v.workingSilentMin) || !pos(v.blockedMin)) return msg('cfg.stall');
  return undefined;
}

/** JSON 값 → HarnessConfig. 틀리면 이유 (메시지 코드) */
export function validateConfig(v: unknown): HarnessConfig | Msg {
  if (!isObj(v)) return msg('cfg.notObject');
  if (v.version !== 1) return msg('cfg.version', { version: String(v.version) });
  const bad = prefixError(v.prefix) ?? budgetError(v.dailyBudgetUsd ?? null) ?? langError(v.lang) ?? stallError(v.stall);
  if (bad) return bad;
  if (typeof v.testCommand !== 'string') return msg('val.string', { field: 'testCommand' });
  const tt = v.testTimeoutMin;
  if (tt !== undefined && (typeof tt !== 'number' || !Number.isFinite(tt) || tt <= 0)) return msg('cfg.testTimeout');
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

/** 없으면 null, 읽거나 검증에 실패하면 { error, errorMsg? } */
export async function readConfig(root: string): Promise<HarnessConfig | null | { error: string; errorMsg?: Msg }> {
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
    const m = msg('val.json', { error: (e as Error).message });
    return { error: koText(m), errorMsg: m };
  }
  const c = validateConfig(json);
  return isMsg(c) ? { error: koText(c), errorMsg: c } : c;
}

/** 임시 파일에 쓰고 이름을 바꾼다 (반쯤 쓴 파일을 남기지 않게) */
export async function writeConfig(root: string, config: HarnessConfig): Promise<void> {
  const path = configPath(root);
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, `${JSON.stringify(config, null, 2)}\n`);
  await rename(tmp, path);
}
