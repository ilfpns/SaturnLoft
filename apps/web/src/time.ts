import { locale, t } from './i18n/index.ts';

/** 상대 시간 ("방금", "12초 전", "3분 전", "2시간 전", "3일 전" / "just now", "12s ago", …) */
export function relTime(ts: number, now: number): string {
  const s = Math.max(0, Math.floor((now - ts) / 1000));
  if (s < 5) return t('time.justNow');
  return t('time.ago', { d: duration(s * 1000, true) });
}

/** 경과 시간: 45초 · 12분 · 1시간 23분 · 3일 (영어: 45s · 12 min · 1h 23m · 3d) */
export function durationKo(ms: number): string {
  return duration(ms, false);
}

/** 경과 시간, 한 단위만: 45초 · 12분 · 2시간 · 3일 (영어: 45s · 12 min · 2h · 3d) — 칩처럼 좁은 자리 (dev3-56) */
export function durationCoarse(ms: number): string {
  return duration(ms, true);
}

/** coarse = 시간 단위에서 분을 뺀다 (상대 시간) */
function duration(ms: number, coarse: boolean): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const n = (x: number) => x.toLocaleString(locale());
  if (s < 60) return t('time.sec', { n: n(s) });
  const m = Math.floor(s / 60);
  if (m < 60) return t('time.min', { n: n(m) });
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 && !coarse ? t('time.hourMin', { h: n(h), m: m % 60 }) : t('time.hour', { n: n(h) });
  return t('time.day', { n: n(Math.floor(h / 24)) });
}

/** HH:MM:SS */
export function clock(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
