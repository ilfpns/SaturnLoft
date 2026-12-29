import { useEffect, useRef, type KeyboardEvent } from 'react';
import { t } from '../i18n/index.ts';
import type { Level } from './model.ts';

/**
 * Telescope dial (brief-25 appendix): one control for level, zoom and fit.
 * [ − ] [ galaxy · system · close-up ] [ + ] (fit lives on F and in the "···" menu — addendum 2). A green corner-bracket lens slides to the current level
 * (0.45 s) and flashes once when it lands. Level cells are a radiogroup (←/→). Phone: a vertical dial top right.
 */

/** 16-cell pixel icons: spiral galaxy · sun with an orbit and a planet · ringed planet close up */
const ICONS: Record<Level, string> = {
  0: 'M7 3h3v1h2v1h1v2h-1v1h-1V6h-1V5H8v1H7v1H6v2h1v1h2v1h3v-1h1v1h-1v1H8v-1H6v-1H5V9H4V6h1V5h1V4h1zM7 7h2v2H7zM2 10h1v1H2zM13 3h1v1h-1z',
  1: 'M7 7h2v2H7zM6 2h4v1H6zM6 13h4v1H6zM2 6h1v4H2zM13 6h1v4h-1zM4 3h2v1H4zM10 3h2v1h-2zM4 12h2v1H4zM10 12h2v1h-2zM3 4h1v2H3zM12 4h1v2h-1zM3 10h1v2H3zM12 10h1v2h-1zM11 2h3v3h-3z',
  2: 'M6 4h4v1h1v1h1v4h-1v1h-1v1H6v-1H5v-1H4V6h1V5h1zM1 10h3v1H1zM12 5h3v1h-3zM2 9h2v1H2zM12 6h2v1h-2zM4 11h2v1H4zM10 4h2v1h-2z',
};
const MINUS = 'M3 7h10v2H3z';
const PLUS = 'M7 3h2v4h4v2H9v4H7V9H3V7h4z';
const LEVELS: readonly Level[] = [0, 1, 2];

const Px = ({ d }: { d: string }) => (
  <svg viewBox="0 0 16 16" aria-hidden="true">
    <path d={d} />
  </svg>
);

export function Dial({ level, canIn, onLevel, vertical }: { level: Level; canIn: boolean; onLevel: (l: Level) => void; vertical: boolean }) {
  const names = [t('u.lvGalaxy'), t('u.lvSystem'), t('u.lvClose')];
  const box = useRef<HTMLDivElement>(null);
  const last = useRef(level);
  // one focus flash when the lens lands on a new level
  useEffect(() => {
    if (last.current === level) return;
    last.current = level;
    const el = box.current;
    if (!el) return;
    el.classList.remove('moving');
    void el.offsetWidth;
    el.classList.add('moving');
  }, [level]);
  const go = (l: number) => {
    if (l < 0 || l > 2 || (l === 2 && !canIn && level < 2)) return;
    onLevel(l as Level);
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = Math.max(0, Math.min(2, level + step));
    go(next);
    (e.currentTarget.querySelectorAll<HTMLElement>('.u-lvl')[next] ?? null)?.focus();
  };
  const plusOff = level >= 2 || (level === 1 && !canIn);
  const minus = (
    <button type="button" className="u-sb" disabled={level <= 0} onClick={() => go(level - 1)} aria-label={`${t('shell.zoomOut')} (−)`} title={`${t('shell.zoomOut')} −`}>
      <Px d={MINUS} />
    </button>
  );
  const plus = (
    <button type="button" className="u-sb" disabled={plusOff} onClick={() => go(level + 1)} aria-label={`${t('shell.zoomIn')} (+)`} title={`${t('shell.zoomIn')} +`}>
      <Px d={PLUS} />
    </button>
  );
  return (
    <div ref={box} className={`u-dial ${vertical ? 'vert' : ''}`} role="group" aria-label={t('shell.zoomBar')} style={{ '--lv': level } as React.CSSProperties}>
      {vertical ? plus : minus}
      <div className="u-track" role="radiogroup" aria-label={t('u.levels')} onKeyDown={onKey}>
        <span className="u-lens" aria-hidden="true">
          <i />
          <i />
          <i />
          <i />
        </span>
        {LEVELS.map((l) => (
          <span key={l} className="u-lvl-wrap">
            {l > 0 && <span className="u-link" aria-hidden="true" />}
            <button
              type="button"
              role="radio"
              aria-checked={level === l}
              tabIndex={level === l ? 0 : -1}
              className={`u-lvl ${level === l ? 'on' : ''}`}
              disabled={l === 2 && !canIn && level < 2}
              onClick={() => go(l)}
              aria-label={names[l]}
              title={names[l]}
            >
              <Px d={ICONS[l]} />
              <em>{names[l]}</em>
            </button>
          </span>
        ))}
      </div>
      {vertical ? minus : plus}
    </div>
  );
}
