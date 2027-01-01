import { useEffect, useRef } from 'react';
import { useStore } from '../store.ts';
import { pushTrap, trapTab } from '../focusTrap.ts';
import { t } from '../i18n/index.ts';
import { useEscLayer } from '../escape.ts';
import { usePresence } from '../presence.ts';
import { REMOTE } from '../remote/mode.ts';
import { useTour } from '../tour/store.ts';

/**
 * [키 (공백으로 나눈 연속 키), 설명]. "/"(대시보드 검색)는 검색 칸이 있는 클래식 대시보드에서만 (qa-24 N2)
 */
export const shortcuts = (classic: boolean): [string[], string][] => [
  ...(classic ? ([[['/'], t('keys.search')]] as [string[], string][]) : []),
  [['g', 'o'], t('tab.officeLevel')],
  [['g', 'l'], t('tab.lobby')],
  [['g', 'd'], t('tab.dashboard')],
  [['g', 't'], t('tab.graph')],
  [['g', 'c'], t('tab.connections')],
  [['[  ]'], t('keys.prevNext')],
  [['Esc'], t('keys.esc')],
  [['?'], t('keys.help')],
];

export function ShortcutHelp() {
  const open = useStore((s) => s.helpOpen);
  const setOpen = useStore((s) => s.setHelpOpen);
  const classic = useStore((s) => s.classicView);
  useEscLayer(() => setOpen(false), { active: open });
  const box = useRef<HTMLDivElement>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);
  // 열리면 닫기 버튼으로 포커스, Tab은 상자 안에서만, 닫히면 연 곳(없으면 그대로)으로 되돌린다 (qa-14 N2)
  useEffect(() => {
    if (!open) return;
    const el = box.current;
    if (!el) return;
    const opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    (closeBtn.current ?? el).focus({ preventScroll: true });
    // 캡처 단계: 포커스가 상자 밖(BODY 등)에 있어도 상자로 데려온다
    const onKey = (e: KeyboardEvent) => void trapTab(el, e);
    document.addEventListener('keydown', onKey, true);
    const popTrap = pushTrap(el);
    return () => {
      popTrap();
      document.removeEventListener('keydown', onKey, true);
      const now = document.activeElement;
      const lost = !now || now === document.body || !now.isConnected || el.contains(now);
      if (lost && opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [open]);
  // 모달과 같은 움직임 (brief-12 §3-3): 덮개는 흐려지고 창은 살짝 떠오른다
  const p = usePresence(open);
  if (!p.mounted) return null;
  return (
    <div className="help-backdrop" onClick={() => setOpen(false)} data-state={p.state} onAnimationEnd={p.onAnimationEnd} inert={!open}>
      <div ref={box} className="help" role="dialog" aria-modal="true" aria-label={t('keys.title')} tabIndex={-1} onClick={(e) => e.stopPropagation()} data-state={p.state}>
        <div className="help-head">
          <h2>{t('keys.title')}</h2>
          <button ref={closeBtn} type="button" className="close" onClick={() => setOpen(false)} aria-label={t('common.close')}>
            ×
          </button>
        </div>
        <dl>
          {shortcuts(classic).map(([k, d]) => (
            <div key={k.join(' ')} style={{ display: 'contents' }}>
              <dt>
                {k.map((part, i) => (
                  <span key={part}>
                    {i > 0 && ` ${t('keys.then')} `}
                    <kbd>{part}</kbd>
                  </span>
                ))}
              </dt>
              <dd>{d}</dd>
            </div>
          ))}
        </dl>
        {/* onb-4: the guided tour again, from Help (laptop only) */}
        {!REMOTE && (
          <p className="help-foot">
            {/* dev-89: the plain-language help page */}
            <button
              type="button"
              className="link-btn"
              onClick={() => {
                setOpen(false);
                useStore.getState().setView('help');
              }}
            >
              {t('keys.fullHelp')}
            </button>
            <button
              type="button"
              className="link-btn"
              onClick={() => {
                setOpen(false);
                useTour.getState().start(0);
              }}
            >
              {t('tour.again')}
            </button>
          </p>
        )}
      </div>
    </div>
  );
}
