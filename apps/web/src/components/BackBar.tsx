import type { ReactNode } from 'react';
import { useStore } from '../store.ts';
import { t } from '../i18n/index.ts';

/** 각 뷰 좌상단: "← 오피스로" + 제목 + 오른쪽 부가 요소 */
export function BackBar({ title, children }: { title: string; children?: ReactNode }) {
  const setView = useStore((s) => s.setView);
  return (
    <div className="backbar">
      <button className="back" onClick={() => setView('office')} title={t('backbar.toOfficeTitle')}>
        {t('backbar.toOffice')}
      </button>
      <h1 className="view-title">{title}</h1>
      <div className="backbar-extra">{children}</div>
    </div>
  );
}
