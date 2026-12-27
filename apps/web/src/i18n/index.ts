import { useSyncExternalStore } from 'react';
import { formatMsg, interpolate, type Conflict, type ConflictAction, type Msg } from '@oma/shared';
import { en, enSrv } from './en.ts';
import { ko, koSrv } from './ko.ts';

/** Tiny in-house i18n: t(key, params), `{name}` interpolation, no plurals. */

export type Lang = 'en' | 'ko';
export type Key = keyof typeof en;
export type Params = Record<string, string | number>;

const UI: Record<Lang, Record<string, string>> = { en, ko };
const SRV: Record<Lang, Record<string, string>> = { en: enSrv, ko: koSrv };
const STORAGE_KEY = 'oma.lang';

/** navigator.language가 ko로 시작하면 한국어, 아니면 영어 */
export function detectLang(nav: string | undefined): Lang {
  return nav?.toLowerCase().startsWith('ko') ? 'ko' : 'en';
}

function initialLang(): Lang {
  try {
    const saved = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (saved === 'en' || saved === 'ko') return saved;
  } catch {
    // 저장소를 못 쓰는 환경
  }
  return detectLang(globalThis.navigator?.language);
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
export function t(key: Key, params?: Params): string {
  return interpolate(UI[lang][key] ?? en[key] ?? key, params);
}

/** 서버 메시지 코드 → 지금 언어. Msg가 없으면 예전 문자열(한국어) 그대로 */
export function msgText(m: Msg | undefined, fallback?: string): string {
  if (!m) return fallback ?? '';
  return formatMsg(m, (code) => SRV[lang][code]);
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

/** 어댑터가 보내는 고정 상태 문구 (서버는 한국어 문자열만 보낸다) → 지금 언어. ko 카탈로그의 `ad.*` 값과 정확히 같을 때만 */
const AD_KEYS = (Object.keys(ko) as Key[]).filter((k) => k.startsWith('ad.'));
const AD_BY_KO = new Map(AD_KEYS.map((k) => [ko[k], k] as const));
export function detailText(s: string | undefined): string | undefined {
  if (s === undefined) return s;
  const k = AD_BY_KO.get(s);
  return k ? t(k) : s;
}
