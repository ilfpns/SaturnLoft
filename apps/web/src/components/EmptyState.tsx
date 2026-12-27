import { useStore } from '../store.ts';
import { SaturnMark } from './Brand.tsx';
import { tRich } from '../i18n/rich.tsx';
import { t } from '../i18n/index.ts';

/** "How it works" 링크 (새 탭) */
export const README_URL = 'https://github.com/ilfpns/SaturnLoft#readme';

/**
 * 연결된 AI가 하나도 없을 때의 환영 카드 — 오피스·로비·대시보드가 같은 카드를 쓴다.
 * `overlay`면 부모(정거장 그림) 가운데에 띄운다. 서버와 끊긴 동안에는 띄우지 않는다(마지막 데이터 유지).
 */
export function EmptyState({ overlay = false }: { overlay?: boolean }) {
  const setView = useStore((s) => s.setView);
  const card = (
    <div className="empty-card" role="region" aria-labelledby="empty-card-title">
      <SaturnMark className="empty-card-mark" />
      <h2 id="empty-card-title" className="empty-card-title">
        {t('empty.title')}
      </h2>
      <p className="empty-card-body">{t('empty.body')}</p>
      <div className="empty-card-actions">
        <button type="button" className="empty-card-primary" onClick={() => setView('connections')}>
          {t('empty.open')}
        </button>
        <a className="empty-card-link" href={README_URL} target="_blank" rel="noopener noreferrer">
          {t('empty.how')} ↗
        </a>
      </div>
    </div>
  );
  return overlay ? <div className="empty-overlay">{card}</div> : <div className="empty-wrap">{card}</div>;
}

/** 서버와 끊겼을 때 헤더 아래 전체 폭 배너 */
export function DisconnectedBanner() {
  return (
    <div className="disconnected-banner" role="alert">
      <span className="disconnected-led" aria-hidden />
      <span>{tRich('conn.banner')}</span>
    </div>
  );
}
