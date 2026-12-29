import { t, type Key } from '../i18n/index.ts';

/** 그대로 쓰는 기술 용어 (사용자 결정 12-29): 하네스 · 컨텍스트 · 게이트 — 짧은 설명은 `term.*Tip` */
export type TermKey = 'harness' | 'context' | 'gate';

/** 용어 설명 한 줄 (title·aria 툴팁에 붙인다) */
export const termTip = (k: TermKey): string => t(`term.${k}Tip` as Key);

/** 점선 밑줄 단어 + 툴팁 (마우스를 올리거나 포커스하면 title이 뜬다) */
export function Term({ k, children }: { k: TermKey; children?: string }) {
  const tip = termTip(k);
  return (
    <span className="term" title={tip} tabIndex={0} aria-label={`${children ?? t(`term.${k}` as Key)} — ${tip}`}>
      {children ?? t(`term.${k}` as Key)}
    </span>
  );
}
