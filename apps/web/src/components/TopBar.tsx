import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useStore, type View } from '../store.ts';
import { buildOffices, otherOfficeAlerts } from '../offices.ts';
import { useNow } from '../hooks.ts';
import { ConnStatus } from './Brand.tsx';
import { AboutMenu } from './About.tsx';
import { selfName, setLang, t, useLang } from '../i18n/index.ts';
import { useEscLayer } from '../escape.ts';

const TABS: { view: View; label: () => string }[] = [
  { view: 'lobby', label: () => t('tab.lobby') },
  { view: 'office', label: () => t('tab.office') },
  { view: 'dashboard', label: () => t('tab.dashboard') },
  { view: 'graph', label: () => t('tab.graph') },
  { view: 'connections', label: () => t('tab.connections') },
];

/** 헤더 언어 전환: EN | 한국어 */
function LangToggle() {
  const lang = useLang();
  return (
    <div className="lang-toggle" role="group" aria-label={t('lang.toggle')}>
      {(['en', 'ko'] as const).map((l) => (
        <button key={l} type="button" className={`lang-btn ${lang === l ? 'on' : ''}`} aria-pressed={lang === l} lang={l} onClick={() => setLang(l)}>
          {l === 'en' ? 'EN' : selfName('ko')}
        </button>
      ))}
    </div>
  );
}

export function TopBar() {
  const view = useStore((s) => s.view);
  const setView = useStore((s) => s.setView);
  const connected = useStore((s) => s.connected);
  const agents = useStore((s) => s.agents);
  const pinned = useStore((s) => s.mainPinned);
  const officeId = useStore((s) => s.officeId);
  const enterOffice = useStore((s) => s.enterOffice);
  const now = useNow(5000);
  const offices = useMemo(() => buildOffices(agents, now, pinned), [agents, now, pinned]);
  const current = offices.find((o) => o.id === officeId);
  const alerts = otherOfficeAlerts(offices, officeId);
  const [open, setOpen] = useState(false);
  /** 메뉴에서 키보드로 가리키는 항목 (offices.length = 로비) */
  const [active, setActive] = useState(0);
  const menu = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const navMenu = useRef<HTMLDetailsElement>(null);
  const count = offices.length + 1;

  const [navOpen, setNavOpen] = useState(false);
  // 햄버거 메뉴도 Esc 겹: Esc는 메뉴만 닫고 메뉴 버튼으로 포커스를 돌린다 (qa-4 N-2)
  useEscLayer(
    () => {
      const el = navMenu.current;
      el?.removeAttribute('open');
      setNavOpen(false);
      el?.querySelector('summary')?.focus();
    },
    { active: navOpen },
  );

  // 메뉴 바깥을 누르면 햄버거 메뉴를 닫는다
  useEffect(() => {
    const close = (e: MouseEvent) => {
      const el = navMenu.current;
      if (el?.open && !el.contains(e.target as Node)) el.removeAttribute('open');
    };
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, []);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!menu.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [open]);

  // 가리키는 항목으로 포커스를 옮긴다 (스크린 리더가 읽고, 스크롤도 따라간다)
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

  return (
    <header className="topbar">
      <div className="brand">
        <AboutMenu />
        <div className="office-switch" ref={menu}>
          <button
            ref={button}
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
            title={t('topbar.switchTitle')}
          >
            <span className="office-btn-name">{current?.name ?? (officeId ? t('topbar.emptyOffice') : t('topbar.pickOffice'))}</span>
            {current && <span className="muted"> · {current.total}</span>}
            <span className="caret">▾</span>
          </button>
          {open && (
            <ul className="office-menu" role="listbox" aria-label={t('tab.office')} ref={list} onKeyDown={onMenuKey}>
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
                    {t('topbar.people', { n: o.total })}{o.working ? ` · ${t('topbar.working', { n: o.working })}` : ''}
                  </span>
                  {o.waiting > 0 && <span className="pill warn">{t('topbar.waiting', { n: o.waiting })}</span>}
                  {o.errors > 0 && <span className="pill err">{t('topbar.errors', { n: o.errors })}</span>}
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
        {/* 탭을 밀어내지 않게 칩은 하나만 + 나머지는 "+N" (좁으면 칩이 말줄임으로 줄어든다) */}
        {alerts.slice(0, 1).map((o) => {
          const label = [o.name, o.waiting > 0 && t('topbar.waiting', { n: o.waiting }), o.errors > 0 && t('topbar.errors', { n: o.errors })].filter(Boolean).join(' · ');
          return (
            <button key={o.id} className="office-alert" onClick={() => enterOffice(o.id)} title={`${t('topbar.goOffice', { name: o.name })} — ${label}`} aria-label={label}>
              {/* 1000px 미만에서는 이름 대신 "⚠ 개수"만 (CSS) */}
              <span className="office-alert-label">{label}</span>
              <span className="office-alert-count" aria-hidden="true">⚠ {o.waiting + o.errors}</span>
            </button>
          );
        })}
        {alerts.length > 1 && (
          <button className="office-alert office-alert-more" onClick={() => setView('lobby')} title={t('topbar.moreAlerts', { n: alerts.length - 1 })} aria-label={t('topbar.moreAlerts', { n: alerts.length - 1 })}>
            +{alerts.length - 1}
          </button>
        )}
      </div>
      <div className="topbar-right">
        <nav className="tabs">
          {TABS.map((t) => (
            <button key={t.view} className={`tab ${view === t.view ? 'active' : ''}`} onClick={() => setView(t.view)}>
              {t.label()}
            </button>
          ))}
        </nav>
        {/* <900px: 탭 대신 메뉴 버튼 (랜딩과 같은 햄버거 <details>) */}
        <details className="nav-menu" ref={navMenu} onToggle={(e) => setNavOpen(e.currentTarget.open)}>
          <summary aria-label={t('topbar.menu')} title={t('topbar.menu')}>
            <span className="bars" aria-hidden="true" />
          </summary>
          <div className="nav-menu-panel">
            {TABS.map((t) => (
              <button
                key={t.view}
                className={`nav-menu-item ${view === t.view ? 'active' : ''}`}
                aria-current={view === t.view ? 'page' : undefined}
                onClick={() => {
                  setView(t.view);
                  navMenu.current?.removeAttribute('open');
                }}
              >
                {t.label()}
              </button>
            ))}
          </div>
        </details>
        {/* 연결 상태는 로고와 떼어 탭 영역 오른쪽 끝에 둔다 */}
        <LangToggle />
        <ConnStatus connected={connected} />
      </div>
    </header>
  );
}
