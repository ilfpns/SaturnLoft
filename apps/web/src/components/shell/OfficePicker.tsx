import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useStore } from '../../store.ts';
import { projectStatusLine, type OfficeSummary } from '../../offices.ts';
import { t } from '../../i18n/index.ts';
import { useEscLayer } from '../../escape.ts';
import { usePresence } from '../../presence.ts';

/** 오피스 약자 (타일 26px): 단어 첫 글자 두 개, 한 단어면 앞 두 글자 */
export function officeInitials(name: string): string {
  const words = name.split(/[\s\-_./]+/).filter(Boolean);
  const s = words.length >= 2 ? words[0]![0]! + words[1]![0]! : (words[0] ?? '?').slice(0, 2);
  return s.toUpperCase();
}

/**
 * 왼쪽 메뉴의 오피스 고르기 카드 (예전 TopBar 오피스 칩과 같은 동작): 약자 타일 · 이름 · "오피스 · N명" · ⌄.
 * 목록은 listbox — ↑/↓·Home·End로 옮기고 Enter로 고른다. 맨 아래 = 로비 (전체 지도)
 */
export function OfficePicker({ offices }: { offices: readonly OfficeSummary[] }) {
  const classic = useStore((s) => s.classicView);
  const officeId = useStore((s) => s.officeId);
  const enterOffice = useStore((s) => s.enterOffice);
  const setView = useStore((s) => s.setView);
  const current = offices.find((o) => o.id === officeId);
  const [open, setOpen] = useState(false);
  const menuPop = usePresence(open);
  /** 키보드로 가리키는 항목 (offices.length = 로비) */
  const [active, setActive] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const count = offices.length + 1;

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [open]);

  // 가리키는 항목으로 포커스 (스크린 리더가 읽고, 스크롤도 따라간다)
  useEffect(() => {
    if (open) (list.current?.children[active] as HTMLElement | undefined)?.focus();
  }, [open, active]);

  const openMenu = (at?: number) => {
    const i = offices.findIndex((o) => o.id === officeId);
    setActive(at ?? Math.max(0, i));
    setOpen(true);
  };
  const closeMenu = (refocus: boolean) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };
  // 열린 메뉴도 Esc 겹: 아래 서랍·대화 상자보다 먼저 닫힌다
  useEscLayer(() => closeMenu(true), { active: open });
  const pick = (i: number) => {
    const o = offices[i];
    if (o) enterOffice(o.id);
    else setView('lobby');
    closeMenu(true);
    useStore.getState().setDrawerOpen(false);
  };
  const onMenuKey = (e: KeyboardEvent<HTMLUListElement>) => {
    const keys: Record<string, () => void> = {
      ArrowDown: () => setActive((i) => (i + 1) % count),
      ArrowUp: () => setActive((i) => (i - 1 + count) % count),
      Home: () => setActive(0),
      End: () => setActive(count - 1),
      Enter: () => pick(active),
      ' ': () => pick(active),
      Escape: () => closeMenu(true),
    };
    if (e.key === 'Tab') return setOpen(false);
    const fn = keys[e.key];
    if (!fn) return;
    e.preventDefault();
    e.stopPropagation(); // 전역 단축키(Esc → 오피스 등)로 번지지 않게
    fn();
  };

  const name = current?.name ?? (officeId ? t('topbar.emptyOffice') : t('topbar.pickOffice'));
  return (
    <div className="office-switch" ref={box}>
      <button
        ref={button}
        type="button"
        className="office-btn"
        onClick={() => (open ? closeMenu(false) : openMenu())}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            openMenu(e.key === 'ArrowUp' ? count - 1 : undefined);
          }
        }}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`${name}, ${t('topbar.switchTitle')}`}
        title={t('topbar.switchTitle')}
      >
        <span className="office-tile" aria-hidden="true">
          {officeInitials(current?.name ?? '?')}
        </span>
        <span className="office-btn-text rail-text">
          <span className="office-btn-name">{name}</span>
          {/* dev-88 C24: an empty chip says "프로젝트 고르기" once (no second "프로젝트" line); dev3-58 R8: the line has a title */}
          {current &&
            (() => {
              const line = projectStatusLine(current);
              return <small title={line}>{line}</small>;
            })()}
        </span>
        <span className="caret rail-text" aria-hidden="true">
          ⌄
        </span>
      </button>
      {menuPop.mounted && (
        <ul className="office-menu" role="listbox" aria-label={t(classic ? 'tab.office' : 'u.project')} ref={list} onKeyDown={onMenuKey} data-state={menuPop.state} onAnimationEnd={menuPop.onAnimationEnd} inert={!open}>
          {offices.map((o, i) => (
            <li
              key={o.id}
              role="option"
              tabIndex={-1}
              aria-selected={o.id === officeId}
              className={`${o.id === officeId ? 'on' : ''} ${i === active ? 'active' : ''}`}
              onMouseMove={() => i !== active && setActive(i)}
              onClick={() => pick(i)}
            >
              <span className="om-name">{o.name}</span>
              <span className="muted small">
                {projectStatusLine(o)}
              </span>
              {o.waiting > 0 && <span className="pill warn" role="img" aria-label={t('chip.aria.waiting', { n: o.waiting })}>{t('topbar.waiting', { n: o.waiting })}</span>}
              {o.errors > 0 && <span className="pill err" role="img" aria-label={t('chip.aria.failing', { n: o.errors })}>{t('topbar.errors', { n: o.errors })}</span>}
            </li>
          ))}
          <li
            role="option"
            tabIndex={-1}
            aria-selected={false}
            className={`om-lobby ${active === offices.length ? 'active' : ''}`}
            onMouseMove={() => active !== offices.length && setActive(offices.length)}
            onClick={() => pick(offices.length)}
          >
            🏢 {t('topbar.lobbyAll')}
          </li>
        </ul>
      )}
    </div>
  );
}
