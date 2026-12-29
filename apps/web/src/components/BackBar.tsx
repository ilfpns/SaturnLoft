import type { ReactNode } from 'react';
import { useStore } from '../store.ts';
import { t } from '../i18n/index.ts';

/** 각 뷰 좌상단: "← 오피스로" + 제목 (+ 한 줄 요약) + 오른쪽 부가 요소. label = 화면 읽기용 이름 (wordmark 제목일 때, brief-30 §12) */
export function BackBar({ title, sub, children, label, wordmark = false }: { title: string; sub?: ReactNode; children?: ReactNode; label?: string; wordmark?: boolean }) {
  const setView = useStore((s) => s.setView);
  return (
    <div className="backbar">
      <button className="back" onClick={() => setView('office')} title={t('backbar.toOfficeTitle')}>
        {t('backbar.toOffice')}
      </button>
      <h1 className={`view-title${wordmark ? ' wordmark' : ''}`} aria-label={label}>
        {title}
      </h1>
      {sub && <span className="backbar-sub">{sub}</span>}
      <div className="backbar-extra">{children}</div>
    </div>
  );
}
