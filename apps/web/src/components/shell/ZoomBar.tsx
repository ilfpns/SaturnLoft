import { t } from '../../i18n/index.ts';
import { Icon } from './icons.tsx';

/** 캔버스 왼쪽 아래 작은 유리 막대: 맞춤 · 확대 · 축소 · 배율 (오피스 보기·블록 보기 공통) */
export function ZoomBar({ percent, onFit, onIn, onOut }: { percent: number; onFit: () => void; onIn: () => void; onOut: () => void }) {
  return (
    <div className="zoombar glass-rim" role="toolbar" aria-label={t('shell.zoomBar')}>
      <button type="button" className="icon-btn" onClick={onFit} aria-label={t('shell.zoomFit')} title={t('shell.zoomFit')}>
        <Icon name="fit" size={16} />
      </button>
      <button type="button" className="icon-btn" onClick={onIn} aria-label={t('shell.zoomIn')} title={t('shell.zoomIn')}>
        <Icon name="plus" size={16} />
      </button>
      <button type="button" className="icon-btn" onClick={onOut} aria-label={t('shell.zoomOut')} title={t('shell.zoomOut')}>
        <Icon name="minus" size={16} />
      </button>
      <span className="zoom-pct" aria-live="polite">
        {Math.round(percent)}%
      </span>
    </div>
  );
}
