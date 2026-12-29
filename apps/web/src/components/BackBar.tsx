import type { ReactNode } from 'react';
import { useStore } from '../store.ts';
import { t } from '../i18n/index.ts';

/** 각 뷰 좌상단: "← 오피스로" + 제목 (+ 한 줄 요약) + 오른쪽 부가 요소 */
/** wordmark: the title is drawn like the logo (brief-30 §12) and `label` is what screen readers hear */
export function BackBar({ title, sub, children, wordmark }: { title: string; sub?: ReactNode; children?: ReactNode; wordmark?: { label: string } }) {
  const setView = useStore((s) => s.setView);
  return (
    <div className="backbar">
      <button className="back" onClick={() => setView('office')} title={t('backbar.toOfficeTitle')}>
        {t('backbar.toOffice')}
      </button>
      {wordmark ? (
        <h1 className="view-title wm-title" aria-label={wordmark.label}>
          <span aria-hidden>{title}</span>
        </h1>
      ) : (
        <h1 className="view-title">{title}</h1>
      )}
      {sub && <span className="backbar-sub">{sub}</span>}
      <div className="backbar-extra">{children}</div>
    </div>
  );
}
