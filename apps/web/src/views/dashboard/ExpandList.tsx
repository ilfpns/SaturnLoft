import { useState, type ReactNode } from 'react';
import { t } from '../../i18n/index.ts';
import { loadExpanded, saveExpanded } from './expand.ts';

/** expanded state of one dashboard list, remembered on this device (`u.dash.expand.<id>`) */
export function useExpanded(id: string): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(() => loadExpanded(id));
  return [
    open,
    (next: boolean) => {
      saveExpanded(id, next);
      setOpen(next);
    },
  ];
}

const Chevron = ({ up }: { up: boolean }) => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={up ? { transform: 'rotate(180deg)' } : undefined}>
    <path d="m6 9 6 6 6-6" />
  </svg>
);

/** "+N개 더 보기" / "접기" row under a list (brief-30 §45 ②: 36 px, centred, muted, chevron 14) */
export function MoreRow({ rest, open, onToggle, controls, label }: { rest: number; open: boolean; onToggle: () => void; controls: string; label?: ReactNode }) {
  if (!open && rest <= 0) return null;
  return (
    <button type="button" className="dh-more" aria-expanded={open} aria-controls={controls} onClick={onToggle}>
      {label ?? (open ? t('dh.less') : t('dh.more', { n: rest }))}
      <Chevron up={open} />
    </button>
  );
}
