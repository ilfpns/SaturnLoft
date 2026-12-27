import type { ReactNode } from 'react';
import { useStore } from '../store.ts';
import { t } from '../i18n/index.ts';

/** 각 뷰 좌상단: "← 오피스로" + 제목 (+ 한 줄 요약) + 오른쪽 부가 요소 */
export function BackBar({ title, sub, children }: { title: string; sub?: ReactNode; children?: ReactNode }) {
  const setView = useStore((s) => s.setView);
  return (
    <div className="backbar">
      <button className="back" onClick={() => setView('office')} title={t('backbar.toOfficeTitle')}>
        {t('backbar.toOffice')}
      </button>
      <h1 className="view-title">{title}</h1>
      {sub && <span className="backbar-sub">{sub}</span>}
      <div className="backbar-extra">{children}</div>
    </div>
  );
}
