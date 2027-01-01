import { useSyncExternalStore } from 'react';
import { ADAPTER_DETAIL, formatMsg, interpolate, isMsg, SRV_KO, type AdapterDetailKey, type Conflict, type ConflictAction, type Msg } from '@oma/shared';
import { en, enSrv } from './en.ts';
import { ko, koSrv } from './ko.ts';

/** Tiny in-house i18n: t(key, params), `{name}` interpolation, ICU-style `{n, plural, one {# file} other {# files}}`. */

export type Lang = 'en' | 'ko';
export type Key = keyof typeof en;
export type Params = Record<string, string | number>;

const UI: Record<Lang, Record<string, string>> = { en, ko };
const SRV: Record<Lang, Record<string, string>> = { en: enSrv, ko: koSrv };
const STORAGE_KEY = 'oma.lang';

/**
 * 시작 언어: 사용자가 고른 언어(저장값)가 있으면 그것. 없으면(처음 실행) 브라우저 언어 — 한국어 브라우저면 한국어,
 * 그 밖에는 영어 (onb-3 U10, dev2-12의 "영어 고정"을 바꿈). 사용자가 한 번 고르면 그 뒤로는 저장값만 따른다
 */
export function pickLang(saved: string | null | undefined, browser: readonly string[] = []): Lang {
  if (saved === 'en' || saved === 'ko') return saved;
  for (const b of browser) {
    const base = b.toLowerCase().split('-')[0];
    if (base === 'ko') return 'ko';
    if (base === 'en') return 'en';
  }
  return 'en';
}

function browserLangs(): string[] {
  const nav = (globalThis as { navigator?: { languages?: readonly string[]; language?: string } }).navigator;
  return nav?.languages?.length ? [...nav.languages] : nav?.language ? [nav.language] : [];
}

function initialLang(): Lang {
  try {
    return pickLang(globalThis.localStorage?.getItem(STORAGE_KEY), browserLangs());
  } catch {
    // 저장소를 못 쓰는 환경
    return pickLang(null, browserLangs());
  }
}

let lang: Lang = initialLang();
const listeners = new Set<() => void>();

function applyHtmlLang() {
  if (typeof document !== 'undefined') document.documentElement.lang = lang;
}
applyHtmlLang();

export function getLang(): Lang {
  return lang;
}

export function setLang(next: Lang, persist = true): void {
  if (persist) {
    try {
      globalThis.localStorage?.setItem(STORAGE_KEY, next);
    } catch {
      // 저장 실패는 무시 (이번 세션만 바뀜)
    }
  }
  if (next === lang) return;
  lang = next;
  applyHtmlLang();
  for (const l of listeners) l();
}

export function subscribeLang(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** 언어가 바뀌면 다시 그린다 */
export function useLang(): Lang {
  return useSyncExternalStore(subscribeLang, getLang, getLang);
}

/** UI 문자열 */
/** no-break space before a middle dot: "name ·" stays together, no line starts with "·" (brief-28 §3-6) */
export const NBSP_DOT = '\u00a0· ';
export const bindDots = (s: string): string => s.replace(/ · /g, NBSP_DOT);

export function t(key: Key, params?: Params): string {
  return bindDots(interpolate(plural(UI[lang][key] ?? en[key] ?? key, params, locale()), params));
}

const pluralRules = new Map<string, Intl.PluralRules>();

/**
 * `{n, plural, =0 {none} one {# file} other {# files}}` → 수에 맞는 형태 (Intl.PluralRules). `#`은 그 수.
 * 고를 형태가 없으면 other. 수가 아닌 값(이미 줄여 쓴 "1.2k" 등)은 other. 한국어 문구는 이 문법을 쓰지 않는다.
 */
export function plural(tpl: string, params: Params | undefined, loc: string): string {
  if (!params || !tpl.includes(', plural,')) return tpl;
  let out = '';
  let i = 0;
  const head = /\{(\w+), plural,/g;
  for (let m = head.exec(tpl); m; m = head.exec(tpl)) {
    const parsed = parseOptions(tpl, m.index + m[0].length);
    if (!parsed) continue;
    const name = m[1]!;
    out += tpl.slice(i, m.index);
    i = parsed.end;
    head.lastIndex = parsed.end;
    if (!(name in params)) {
      out += tpl.slice(m.index, parsed.end);
      continue;
    }
    const raw = params[name]!;
    const n = typeof raw === 'number' ? raw : /^-?\d+(\.\d+)?$/.test(raw) ? Number(raw) : NaN;
    let rules = pluralRules.get(loc);
    if (!rules) pluralRules.set(loc, (rules = new Intl.PluralRules(loc)));
    const form = Number.isNaN(n) ? undefined : (parsed.options.get(`=${n}`) ?? parsed.options.get(rules.select(n)));
    out += (form ?? parsed.options.get('other') ?? '').replaceAll('#', String(raw));
  }
  return out + tpl.slice(i);
}

/** `one {…} other {…}}` 를 읽는다 (선택지 안의 `{name}` 중괄호는 짝을 맞춰 건너뛴다). end = 닫는 `}` 다음 */
function parseOptions(tpl: string, from: number): { options: Map<string, string>; end: number } | null {
  const options = new Map<string, string>();
  let i = from;
  for (;;) {
    while (tpl[i] === ' ') i++;
    if (tpl[i] === '}') return options.size ? { options, end: i + 1 } : null;
    const sel = /^(=\d+|\w+)\s*\{/.exec(tpl.slice(i));
    if (!sel) return null;
    i += sel[0].length;
    const start = i;
    let depth = 1;
    for (; i < tpl.length && depth > 0; i++) {
      if (tpl[i] === '{') depth++;
      else if (tpl[i] === '}') depth--;
    }
    if (depth !== 0) return null;
    options.set(sel[1]!, tpl.slice(start, i - 1));
  }
}

/** 서버 메시지 코드 → 지금 언어. Msg가 없으면 예전 문자열(한국어) 그대로. 영어 문구의 `{n, plural, …}`도 고른다 */
export function msgText(m: Msg | undefined, fallback?: string): string {
  if (!m) return fallback ?? '';
  // 모르는 코드(서버가 더 새 버전)면 코드 이름 대신 서버가 같이 보낸 문장 (qa-8 P2-6)
  if (fallback && SRV[lang][m.code] === undefined && !(m.code in SRV_KO)) return fallback;
  return formatSrv(m);
}

function formatSrv(m: Msg): string {
  const tpl = SRV[lang][m.code];
  if (tpl === undefined) return formatMsg(m, (code) => SRV[lang][code]);
  if (!m.params) return tpl;
  const flat: Params = {};
  for (const [k, v] of Object.entries(m.params)) flat[k] = isMsg(v) ? formatSrv(v) : v;
  return interpolate(plural(tpl, flat, locale()), flat);
}

/** 그 언어로 쓴 언어 이름 (토글 라벨) */
export function selfName(l: Lang): string {
  return UI[l]['lang.self'] ?? l;
}

/** Intl 로캘 (숫자·날짜) */
export function locale(): string {
  return lang === 'ko' ? 'ko-KR' : 'en-US';
}

/** 오피스 표시 이름 (공용 라운지는 지금 언어로) */
export function officeLabel(o: { id: string; name: string } | undefined): string | undefined {
  if (!o) return undefined;
  return o.id === 'lounge' ? t('office.lounge') : o.name;
}

/** 충돌 문구 (메시지 코드가 있으면 지금 언어로, 없으면 서버가 보낸 한국어) */
export function conflictText(c: Conflict): { what: string; with: string; fix: string[]; resolution?: string } {
  const out: { what: string; with: string; fix: string[]; resolution?: string } = {
    what: msgText(c.whatMsg, c.what),
    with: msgText(c.withMsg, c.with),
    fix: c.fixMsg?.length ? c.fixMsg.map((m) => msgText(m)) : c.fix,
  };
  const resolution = c.resolutionMsg || c.resolution ? msgText(c.resolutionMsg, c.resolution) : undefined;
  if (resolution !== undefined) out.resolution = resolution;
  return out;
}

export function actionLabel(a: ConflictAction): string {
  return msgText(a.labelMsg, a.label);
}

/**
 * 키 → 지금 언어 문구를 읽을 때마다 고르는 표 (모듈 상수 `X_LABEL[k]` 호출부를 그대로 두려고).
 * 값은 getter라 언어를 바꾼 뒤 읽으면 새 언어다.
 */
export function labels<K extends string>(keys: Record<K, Key>): Record<K, string> {
  const out = {} as Record<K, string>;
  for (const k of Object.keys(keys) as K[]) Object.defineProperty(out, k, { get: () => t(keys[k]), enumerable: true });
  return out;
}

/** 순서 있는 라벨 목록 (각 원소가 getter) */
export function labelList(keys: readonly Key[]): readonly string[] {
  const out: string[] = [];
  keys.forEach((k, i) => Object.defineProperty(out, i, { get: () => t(k), enumerable: true }));
  out.length = keys.length;
  return out;
}

/**
 * Fixed adapter status words → the app language (qa-28 N5). The server sends the wire codes of `ADAPTER_DETAIL` (shared), so a copy
 * edit in the ko catalog can't break the match any more; the ko catalog's own `ad.*` text still maps too (older logs)
 */
const AD_KEYS = (Object.keys(ko) as Key[]).filter((k) => k.startsWith('ad.'));
const AD_BY_WIRE = new Map<string, Key>([
  ...AD_KEYS.map((k) => [ko[k], k] as const),
  ...(Object.keys(ADAPTER_DETAIL) as AdapterDetailKey[]).map((k) => [ADAPTER_DETAIL[k], `ad.${k}` as Key] as const),
]);
export function detailText(s: string | undefined): string | undefined {
  if (s === undefined) return s;
  const k = AD_BY_WIRE.get(s);
  if (k) return t(k);
  // dev-88 C17: an API key check answers "HTTP 401" — say what it means
  const http = /^HTTP (\d{3})$/.exec(s);
  if (http) return http[1] === '401' || http[1] === '403' ? t('ad.badKey') : t('ad.httpFail', { status: http[1]! });
  return s;
}
