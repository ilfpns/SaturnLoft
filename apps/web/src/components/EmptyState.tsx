import { DESKTOP_RESTART_PATH, isDesktopServer, useServerState } from '../desktopShell.ts';
import { useCallback, type ReactNode } from 'react';
import { useStore } from '../store.ts';
import { SaturnMark } from './Brand.tsx';
import { tRich } from '../i18n/rich.tsx';
import { t } from '../i18n/index.ts';
import { reconnectNow } from '../ws.ts';
import { useRescan } from './RescanToast.tsx';

/** "How it works" 링크 (새 탭) */
export const README_URL = 'https://github.com/ilfpns/SaturnLoft#readme';
/** "What is a harness?" — README's Delegate list lives under Features (no dedicated harness section yet) */
export const HARNESS_README_URL = 'https://github.com/ilfpns/SaturnLoft#features';

export interface EmptyCardProps {
  title: string;
  body: string;
  /** primary button */
  action: { label: string; onClick: () => void };
  /** secondary button (next to the primary) */
  second?: { label: string; onClick: () => void };
  /** secondary link (new tab, ↗ appended) */
  link?: { label: string; href: string };
  /** a block above the body (e.g. "✓ Change history started", qa-29 B5) */
  lead?: ReactNode;
  /** small note under the actions */
  note?: ReactNode;
  /** center over the parent (station canvas / graph area) instead of a padded block */
  overlay?: boolean;
}

/** 빈 상태 카드 하나 — 오피스·로비·대시보드·작업 그래프가 같은 모양을 쓴다 */
export function EmptyCard({ title, body, action, second, link, note, lead, overlay = false }: EmptyCardProps) {
  const card = (
    <div className="empty-card" role="region" aria-labelledby="empty-card-title">
      <SaturnMark className="empty-card-mark" />
      <h2 id="empty-card-title" className="empty-card-title">
        {title}
      </h2>
      {lead}
      <p className="empty-card-body">{body}</p>
      <div className="empty-card-actions">
        <button type="button" className="empty-card-primary" onClick={action.onClick}>
          {action.label}
        </button>
        {second && (
          <button type="button" className="empty-card-second" onClick={second.onClick}>
            {second.label}
          </button>
        )}
        {link && (
          <a className="empty-card-link" href={link.href} target="_blank" rel="noopener noreferrer">
            {link.label} ↗
          </a>
        )}
      </div>
      {note && <p className="empty-card-note">{note}</p>}
    </div>
  );
  return overlay ? <div className="empty-overlay">{card}</div> : <div className="empty-wrap">{card}</div>;
}

/**
 * 연결된 AI가 하나도 없을 때의 환영 카드 — 오피스·로비·대시보드가 같은 카드를 쓴다.
 * `overlay`면 부모(정거장 그림) 가운데에 띄운다. 서버와 끊긴 동안에는 띄우지 않는다(마지막 데이터 유지).
 */
export function EmptyState({ overlay = false }: { overlay?: boolean }) {
  const setView = useStore((s) => s.setView);
  // "다시 찾기" (brief-30 §8): 끊겼으면 바로 다시 붙고, 서버에 연결 상태를 다시 물은 뒤 새로 보인 에이전트 수를 알려 준다
  const rescan = useRescan(
    useCallback(async () => {
      const before = Object.keys(useStore.getState().agents).length;
      reconnectNow();
      const res = await fetch('/api/sources');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await new Promise((r) => setTimeout(r, 300));
      return Math.max(0, Object.keys(useStore.getState().agents).length - before);
    }, []),
  );
  return (
    <>
      <EmptyCard
        overlay={overlay}
        title={t('empty.title')}
        body={t('empty.body')}
        action={{ label: t('empty.rescan'), onClick: rescan.run }}
        second={{ label: t('empty.open'), onClick: () => setView('connections') }}
        link={{ label: t('empty.how'), href: README_URL }}
      />
      {rescan.toast}
    </>
  );
}

/** 서버와 3초 넘게 끊겼을 때 헤더 아래 전체 폭 배너 (마지막 화면은 그대로, brief-10 §3-17) */
export function DisconnectedBanner({ onReconnect }: { onReconnect?: () => void }) {
  // app-5: the desktop app owns its server; no terminal advice there, [다시 켜기] asks the app to start it again.
  // app-7: while the app is already restarting it, a quiet line and no button
  const serverState = useServerState();
  if (isDesktopServer() && serverState === 'restarting')
    return (
      <div className="disconnected-banner quiet" role="status">
        <span className="disconnected-text">{t('conn.restartingApp')}</span>
      </div>
    );
  if (isDesktopServer())
    return (
      <div className="disconnected-banner" role="alert">
        <span className="disconnected-dot" aria-hidden>
          !
        </span>
        <span className="disconnected-text">{t('conn.bannerApp')}</span>
        <button type="button" className="btn sm" onClick={() => location.assign(DESKTOP_RESTART_PATH)}>
          {t('conn.restartApp')}
        </button>
      </div>
    );
  return (
    <div className="disconnected-banner" role="alert">
      <span className="disconnected-dot" aria-hidden>
        !
      </span>
      <span className="disconnected-text">{tRich('conn.banner')}</span>
      {onReconnect && (
        <button type="button" className="btn sm" onClick={onReconnect}>
          {t('conn.reconnect')}
        </button>
      )}
    </div>
  );
}
