import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { selectHasHarness, shownMode, useStore, type OfficeMode, type View } from '../../store.ts';
import { pickMainAgent } from '../../control.ts';
import { AssignDialog } from '../../universe/AssignDialog.tsx';
import { openWaiting } from '../../universe/WaitingPop.tsx';
import { FindButton, UniverseCrumb } from '../../universe/HeadExtras.tsx';
import { LucideIcon } from '../../universe/icons.tsx';
import { agentsInOffice } from '../../offices.ts';
import { attentionSummary, buildOffices } from '../../offices.ts';
import { useMedia, useNow } from '../../hooks.ts';
import { getLang, selfName, setLang, t, useLang, type Lang } from '../../i18n/index.ts';
import { useEscLayer } from '../../escape.ts';
import { AboutMenu } from '../About.tsx';
import { MenuButton, type MenuItem } from '../ui.tsx';
import { Icon, RailLogo, SaturnIcon, type IconName } from './icons.tsx';
import { OfficePicker } from './OfficePicker.tsx';
import { REASON_KEYS, REMOTE } from '../../remote/mode.ts';
import { RemoteChip } from '../../remote/RemoteChrome.tsx';
import { pauseNeedsHint, phonePause, usePhoneStatus } from '../../remote/status.ts';

/**
 * 앱 셸 (brief-13 §3-1): 왼쪽 떠 있는 유리 메뉴(rail) + 위 유리 머리 줄. 캔버스·페이지는 화면 전체에 깔리고 그 위에 뜬다.
 * ≤1100 rail은 아이콘만(글자는 툴팁), ≤700 rail은 숨고 머리 줄 메뉴 버튼이 유리 서랍으로 연다.
 */

const NAV: { view: View; icon: IconName; label: () => string }[] = [
  { view: 'lobby', icon: 'lobby', label: () => t('tab.lobby') },
  { view: 'office', icon: 'office', label: () => t('tab.office') },
  { view: 'dashboard', icon: 'dashboard', label: () => t('tab.dashboard') },
  { view: 'graph', icon: 'graph', label: () => t('tab.graph') },
  { view: 'connections', icon: 'connections', label: () => t('tab.connections') },
];

/** Phone (view only, slice 1): home first; no task graph (goal box, harness controls) and no connections (settings) */
const REMOTE_NAV: typeof NAV = [{ view: 'home', icon: 'home', label: () => t('rm.home') }, ...NAV.filter((n) => n.view === 'lobby' || n.view === 'office' || n.view === 'dashboard')];
/** brief-27 §3-4: one "Universe" item (lobby + office are its levels) · Dashboard · Tasks · Connections */
// brief-27 §3-8: no "Tasks" item — Tasks opens from a dashboard project row or "···" › Tasks
const UNIVERSE_NAV: typeof NAV = [{ view: 'office', icon: 'office', label: () => t('u.tab') }, ...NAV.filter((n) => n.view !== 'lobby' && n.view !== 'office' && n.view !== 'graph')];
const navItems = (universe = false) => (REMOTE ? REMOTE_NAV : universe ? UNIVERSE_NAV : NAV);

function useOffices() {
  const agents = useStore((s) => s.agents);
  const pinned = useStore((s) => s.mainPinned);
  const now = useNow(5000);
  return useMemo(() => buildOffices(agents, now, pinned), [agents, now, pinned]);
}

/** 언어 한 줄: 지금 언어 이름 + 오른쪽에 바꿀 언어 (누르면 바뀐다) */
function LangItem() {
  const lang = useLang();
  const other = lang === 'ko' ? 'en' : 'ko';
  const otherName = other === 'en' ? 'EN' : selfName('ko');
  return (
    <button type="button" className="rail-item" onClick={() => setLang(getLang() === 'ko' ? 'en' : 'ko')} title={t('shell.langSwitch', { lang: selfName(other) })} aria-label={`${t('lang.toggle')}: ${selfName(lang)} — ${t('shell.langSwitch', { lang: selfName(other) })}`}>
      <Icon name="globe" />
      <span className="rail-text" lang={lang}>
        {selfName(lang)}
      </span>
      <span className="rail-text rail-aside" lang={other}>
        {otherName}
      </span>
    </button>
  );
}

export function Rail() {
  const view = useStore((s) => s.view);
  const setView = useStore((s) => s.setView);
  const officeId = useStore((s) => s.officeId);
  const drawerOpen = useStore((s) => s.drawerOpen);
  const setDrawerOpen = useStore((s) => s.setDrawerOpen);
  const gatesPending = useStore((s) => (s.officeId ? (s.runtimes[s.officeId]?.gatesPending ?? 0) : 0));
  const offices = useOffices();
  const current = offices.find((o) => o.id === officeId);
  const nav = useRef<HTMLElement>(null);
  const universe = useStore((s) => !s.classicView);
  const teamMode = useStore(selectHasHarness);
  useLang();

  // 서랍: Esc로 닫고 메뉴 버튼으로 돌아간다. 열리면 첫 항목으로 포커스
  useEscLayer(
    () => {
      setDrawerOpen(false);
      document.querySelector<HTMLButtonElement>('.head-menu')?.focus();
    },
    { active: drawerOpen },
  );
  useEffect(() => {
    if (drawerOpen) nav.current?.querySelector<HTMLElement>('.office-btn')?.focus();
  }, [drawerOpen]);

  /** 개수 배지: 오피스 = 확인 필요(대기 + 막힘), 작업 = 내 승인 필요. 0이면 숨김 */
  const badge = (v: View): { n: number; label: string } | undefined => {
    const n = v === 'office' ? (current ? current.waiting + current.errors : 0) : v === 'graph' ? gatesPending : 0;
    if (n <= 0) return undefined;
    return { n, label: v === 'office' ? (universe ? t('u.waitAria', { n }) : t('ez.attn', { n })) : t('shell.approvals', { n }) };
  };
  const go = (v: View) => {
    // universe item while already in the universe: stay on the current level
    if (universe && v === 'office' && (view === 'lobby' || view === 'office')) return setDrawerOpen(false);
    if (v === 'office' && officeId) useStore.getState().enterOffice(officeId);
    else setView(v);
    setDrawerOpen(false);
  };

  return (
    <>
      {drawerOpen && <div className="drawer-backdrop" onClick={() => setDrawerOpen(false)} aria-hidden />}
      <nav ref={nav} className={`rail glass-rim ${drawerOpen ? 'open' : ''}`} aria-label={t('shell.nav')}>
        <div className="rail-brand">
          {/* brief-27: the brand row is the word only; the logo is the Universe menu icon */}
          {!universe && <RailLogo size={26} />}
          {/* brief-30 §20-1: the 64 px icon rail shows "S" instead of the word */}
          {universe && (
            <span className="rail-s" aria-hidden>
              S
            </span>
          )}
          <span className="rail-text brand-word">
            SATURN<span>LOFT</span>
          </span>
        </div>
        <OfficePicker offices={offices} />
        <ul className="rail-nav">
          {navItems(universe).map((item) => {
            const on = view === item.view || (universe && item.view === 'office' && view === 'lobby');
            // Tasks without Team mode: dimmed with a reason, never hidden (brief-27 §3-4)
            const dim = universe && item.view === 'graph' && !teamMode;
            const b = badge(item.view);
            const label = item.label();
            return (
              <li key={item.view}>
                <button type="button" className={`rail-item ${on ? 'on' : ''} ${dim ? 'dim' : ''}`} aria-current={on ? 'page' : undefined} title={dim ? `${label} — ${t('u.teamModeOff')}\n${t('tip.harness')}` : label} aria-label={b && !(universe && item.view === 'office') ? `${label} — ${b.label}` : dim ? `${label} — ${t('u.teamModeOff')}` : label} onClick={() => go(item.view)}>
                  {universe && item.view === 'office' ? <SaturnIcon /> : <Icon name={item.icon} />}
                  <span className="rail-text">{label}</span>
                  {b && !(universe && item.view === 'office') && (
                    <span className="rail-badge" aria-hidden="true">
                      {b.n}
                    </span>
                  )}
                </button>
                {/* brief-30 §32–33: the waiting count is its own button — it opens the Waiting Agents popover */}
                {b && universe && item.view === 'office' && !REMOTE && (
                  <button type="button" className="rail-badge rail-badge-btn" aria-label={b.label} title={b.label} onClick={openWaiting}>
                    {b.n}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
        {universe ? <RailFoot /> : (
        <div className="rail-bottom">
          <button type="button" className="rail-item" onClick={() => useStore.getState().setHelpOpen(true)} title={t('shell.help')} aria-label={t('shell.help')}>
            <Icon name="help" />
            <span className="rail-text">{t('shell.help')}</span>
          </button>
          <LangItem />
          {/* settings write to this computer — laptop only */}
          {!REMOTE && (
            <AboutMenu className="rail-item" label={t('shell.settings')}>
              <Icon name="settings" />
              <span className="rail-text">{t('shell.settings')}</span>
            </AboutMenu>
          )}
        </div>
        )}
      </nav>
      {/* brief-30 §20-1: < 760 px the menu becomes a bottom tab bar (CSS shows it; the rail stays as the ☰ drawer) */}
      {universe && (
        <nav className="tabbar" aria-label={t('shell.nav')}>
          {navItems(true).map((item) => {
            const on = view === item.view || (item.view === 'office' && view === 'lobby');
            const b = badge(item.view);
            const label = item.label();
            return (
              <button key={item.view} type="button" className={`tab-item ${on ? 'on' : ''}`} aria-current={on ? 'page' : undefined} aria-label={b ? `${label} — ${b.label}` : label} onClick={() => go(item.view)}>
                <span className="tab-ico">
                  {item.view === 'office' ? <SaturnIcon size={20} /> : <Icon name={item.icon} />}
                  {b && (
                    <span className="rail-badge" aria-hidden="true">
                      {b.n}
                    </span>
                  )}
                </span>
                <span className="tab-text">{label}</span>
              </button>
            );
          })}
        </nav>
      )}
    </>
  );
}

type ModeTab = { mode: OfficeMode; label: () => string; short: () => string };
const CLASSIC_MODES: ModeTab[] = [
  { mode: 'office', label: () => t('shell.viewOffice'), short: () => t('shell.viewOfficeShort') },
  { mode: 'block', label: () => t('shell.viewBlock'), short: () => t('shell.viewBlockShort') },
  { mode: 'log', label: () => t('shell.viewLog'), short: () => t('shell.viewLogShort') },
];
/** brief-25: two tabs only — Universe · Activity */
const UNIVERSE_MODES: ModeTab[] = [
  { mode: 'universe', label: () => t('u.tab'), short: () => t('u.tab') },
  { mode: 'log', label: () => t('shell.viewLog'), short: () => t('shell.viewLogShort') },
];

/** 오피스 보기 탭: 라디오 그룹 (Tab으로 들어와 ←/→) */
/** "…" 더 보기: 2×2 픽셀 점 3개, 간격 4px (brief-19) */
function PixelDots() {
  return (
    <svg className="hb-dots" width="16" height="4" viewBox="0 0 16 4" aria-hidden>
      <rect x="1" y="1" width="2" height="2" fill="currentColor" />
      <rect x="7" y="1" width="2" height="2" fill="currentColor" />
      <rect x="13" y="1" width="2" height="2" fill="currentColor" />
    </svg>
  );
}

function ModeTabs() {
  const classic = useStore((s) => s.classicView);
  const view = useStore((s) => s.view);
  // the lobby is the universe's galaxy level
  const mode = useStore((s) => (s.view === 'lobby' ? 'universe' : shownMode(s.officeMode, s.classicView)));
  const MODES = classic ? CLASSIC_MODES : UNIVERSE_MODES;
  const setMode = (m: OfficeMode) => {
    const s = useStore.getState();
    s.setOfficeMode(m);
    // Activity from the lobby: the current office's log
    if (view === 'lobby' && m === 'log' && s.officeId) s.enterOffice(s.officeId);
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const i = MODES.findIndex((m) => m.mode === mode);
    const j = (i + step + MODES.length) % MODES.length;
    setMode(MODES[j]!.mode);
    (e.currentTarget.children[j] as HTMLElement | undefined)?.focus();
  };
  return (
    <div className="head-tabs" role="radiogroup" aria-label={t('shell.views')} onKeyDown={onKey}>
      {MODES.map((m) => {
        const on = m.mode === mode;
        return (
          <button key={m.mode} type="button" role="radio" aria-checked={on} tabIndex={on ? 0 : -1} className={on ? 'on' : ''} onClick={() => setMode(m.mode)} aria-label={m.label()}>
            <span className="tab-long">{m.label()}</span>
            <span className="tab-short" aria-hidden="true">
              {m.short()}
            </span>
          </button>
        );
      })}
    </div>
  );
}

export function Head() {
  const view = useStore((s) => s.view);
  const officeId = useStore((s) => s.officeId);
  const hasRuntime = useStore(selectHasHarness);
  const hasRepo = useStore((s) => !!(s.officeId && s.repos[s.officeId]));
  const drawerOpen = useStore((s) => s.drawerOpen);
  const connected = useStore((s) => s.connected);
  const runtime = useStore((s) => (s.officeId ? s.runtimes[s.officeId] : undefined));
  const offices = useOffices();
  const current = offices.find((o) => o.id === officeId);
  const attention = attentionSummary(offices);
  const classic = useStore((s) => s.classicView);
  const dense = useStore((s) => s.denseView);
  const gsHidden = useStore((s) => s.gettingStartedHidden);
  const universe = !classic && (view === 'lobby' || view === 'office');
  // universe mode: "Assign work" opens the hand-off dialog (brief-27 v3); classic keeps the task-graph goal box
  const [assignOpen, setAssignOpen] = useState(false);
  // 확인 필요 숫자가 늘 때만 숫자 칩이 한 번 커졌다 돌아온다 (brief-19, 반복·ping 없음)
  const prevAttn = useRef(attention.total);
  const [bump, setBump] = useState(0);
  useEffect(() => {
    if (attention.total > prevAttn.current) setBump((b) => b + 1);
    prevAttn.current = attention.total;
  }, [attention.total]);
  // 일 맡기기를 지금 쓸 수 없음: 서버와 끊김 · 다른 서버가 이 오피스 하네스를 돌림
  const assignOff = !connected ? t('keys.noServer') : runtime?.state === 'locked' ? t('tg.lockedBanner', { pid: runtime.lockedBy?.pid ?? '?', host: runtime.lockedBy?.host ?? '?' }) : undefined;
  useLang();
  const s = useStore.getState;
  const phone = useMedia('(max-width: 759px)');
  const here = view === 'phone' ? t('ph.title') : (navItems(!classic).find((n) => n.view === view)?.label() ?? '');
  const phoneOn = usePhoneStatus((p) => !REMOTE && !!p.status?.running);
  // paused after a restart / idle-off / network change: a toast once per reason + a header hint (b40-api, qa-16 N3)
  const pause = usePhoneStatus((p) => (REMOTE ? null : phonePause(p.status)));
  const pauseHint = usePhoneStatus((p) => !REMOTE && pauseNeedsHint(p.status));
  const toldPause = useRef<string | null>(null);
  useEffect(() => {
    if (!pause) {
      toldPause.current = null;
      return;
    }
    if (toldPause.current === pause) return;
    toldPause.current = pause;
    if (useStore.getState().view !== 'phone') useStore.getState().notify(t(REASON_KEYS[pause]));
  }, [pause]);

  const more: MenuItem[] = [
    // brief-30 §20-1: < 760 px the Universe / Activity tabs and the rail footer live here
    ...(universe && phone ? [{ label: t('shell.viewLog'), onClick: () => s().setOfficeMode('log') }, { label: t('shell.langSwitch', { lang: selfName(getLang() === 'ko' ? 'en' : 'ko') }), onClick: () => setLang(getLang() === 'ko' ? 'en' : 'ko') }] : []),
    { label: t('shell.help'), onClick: () => s().setHelpOpen(true) },
    { label: classic ? t('topbar.lobbyAll') : t('u.toSpace'), onClick: () => s().setView('lobby') },
    ...(view === 'office' && hasRepo ? [{ label: t('shell.openRepo'), onClick: () => s().setRepoOpen(true) }] : []),
    ...(!REMOTE ? [{ label: t('ph.menu'), onClick: () => s().setView('phone') }] : []),
    // brief-25 addendum: fit (F) · dense mode · classic view toggles
    ...(universe ? [{ label: t('u.fitMenu'), onClick: () => window.dispatchEvent(new Event('oma:universe-fit')) }] : []),
    ...(universe && officeId && !REMOTE ? [{ label: t('tab.graph'), onClick: () => s().openTask(officeId) }] : []),
    ...(universe && !REMOTE && gsHidden ? [{ label: t('gs.menu'), onClick: () => s().setGettingStartedHidden(false) }] : []),
    ...(universe ? [{ label: `${dense ? '✓ ' : ''}${t('u.dense')}`, onClick: () => s().setDenseView(!dense) }] : []),
    ...(!REMOTE ? [{ label: `${classic ? '✓ ' : ''}${t('u.classic')}`, onClick: () => s().setClassicView(!classic) }] : []),
  ];

  return (
    <header className="head glass-rim">
      <button type="button" className="head-menu icon-btn" aria-label={t('topbar.menu')} title={t('topbar.menu')} aria-expanded={drawerOpen} onClick={() => s().setDrawerOpen(!drawerOpen)}>
        <Icon name="menu" />
      </button>
      <div className="crumb">
        {universe ? (
          <UniverseCrumb />
        ) : view === 'office' ? (
          <>
            <span className="crumb-dim">{t('tab.office')} / </span>
            <b>{current?.name ?? (officeId ? t('topbar.emptyOffice') : t('topbar.pickOffice'))}</b>
          </>
        ) : !classic && (view === 'dashboard' || view === 'connections') ? (
          <b className="wm-inline" aria-label={here}>
            <span aria-hidden>{t(view === 'dashboard' ? 'wm.dashboard' : 'wm.connections')}</span>
          </b>
        ) : (
          <b>{here}</b>
        )}
      </div>
      {(view === 'office' || universe) && <ModeTabs />}
      <div className="head-right">
        {REMOTE && <RemoteChip />}
        {/* laptop: always visible while phones can reach this computer (sec-15 S1) */}
        {phoneOn && (
          <button type="button" className="btn hb pa-head-on" onClick={() => s().setView('phone')} title={t('ph.headOnTitle')} aria-label={t('ph.headOn')}>
            <span className="pa-on-sq" aria-hidden />
            <span className="pa-head-text">{t('ph.headOn')}</span>
          </button>
        )}
        {pauseHint && view !== 'phone' && (
          <button type="button" className="btn hb pa-head-on paused" onClick={() => s().setView('phone')} title={t('ph.headPausedTitle')} aria-label={t('ph.headPaused')}>
            <span className="pa-on-sq" aria-hidden />
            <span className="pa-head-text">{t('ph.headPaused')}</span>
          </button>
        )}
        {/* 확인 필요: 모든 오피스의 대기 + 막힘 (0이면 숨김). 누르면 대시보드 "확인 필요" 필터 */}
        {attention.total > 0 && classic && (
          <button type="button" className="btn attn-btn hb" onClick={() => s().openAttention()} title={t('ez.attnTitle', { list: attention.names })} aria-label={t('ez.attn', { n: attention.total })}>
            <span key={bump} className={`attn-n ${bump ? 'bump' : ''}`} aria-hidden>
              {attention.total}
            </span>
            <span className="attn-label">{t('shell.needsYou')}</span>
          </button>
        )}
        {universe && <FindButton onAssign={view === 'office' && officeId && !REMOTE ? () => setAssignOpen(true) : null} />}
        {/* 주 버튼 1개: 오피스 = "일 맡기기" (하네스가 없으면 숨김) */}
        {view === 'office' && (hasRuntime || universe) && officeId && !REMOTE && (
          <button type="button" className="btn head-primary hb" disabled={!!assignOff} title={assignOff} onClick={() => (universe ? setAssignOpen(true) : s().openTask(officeId, undefined, 'goal'))}>
            <svg className="hb-plus" width="14" height="14" viewBox="0 0 14 14" aria-hidden>
              <path d="M7 2v10M2 7h10" stroke="currentColor" strokeWidth="2" strokeLinecap="square" />
            </svg>
            <span className="hb-text">{t('shell.assign')}</span>
          </button>
        )}
        <MenuButton label={t('shell.more')} items={more} className="head-more" icon={<PixelDots />} />
        {assignOpen && officeId && <AssignDialog officeId={officeId} onClose={() => setAssignOpen(false)} />}
      </div>
    </header>
  );
}

/**
 * Rail footer (brief-27 §3-9): a divider, the language switch (한국어 | English, radiogroup, switches at once) and
 * two buttons side by side — Help (? key) and Settings (About is the first tab inside). Collapsed rail: three icons + tooltips.
 */
/**
 * Rail footer v2 (brief-30 §11, replaces brief-27 §3-9): three stacked rows — Language (current name; opens a small menu
 * above the row with the supported languages, a check on the current one), Help (? key cap), Settings.
 */
const LANGS: readonly Lang[] = ['ko', 'en'];
function RailFoot() {
  const lang = useLang();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  useEscLayer(() => setOpen(false), { active: open });
  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
    const close = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [open]);
  const pick = (l: Lang) => {
    if (getLang() !== l) setLang(l);
    setOpen(false);
    box.current?.querySelector<HTMLElement>('.foot-lang')?.focus();
  };
  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const items = [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? [])];
    const i = items.indexOf(document.activeElement as HTMLElement);
    items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
  };
  return (
    <div className="rail-foot">
      <div className="foot-lang-wrap" ref={box}>
        {open && (
          <div className="foot-menu" role="menu" aria-label={t('lang.toggle')} ref={menu} onKeyDown={onMenuKey}>
            {LANGS.map((l) => (
              <button key={l} type="button" role="menuitemradio" aria-checked={lang === l} className="foot-menu-item" lang={l} onClick={() => pick(l)}>
                <span className="ez-grow">{selfName(l)}</span>
                {lang === l && <LucideIcon name="check" size={14} />}
              </button>
            ))}
          </div>
        )}
        <button type="button" className="foot-btn foot-lang" aria-haspopup="menu" aria-expanded={open} aria-label={`${t('lang.toggle')}: ${selfName(lang)}`} title={`${t('lang.toggle')}: ${selfName(lang)}`} onClick={() => setOpen((o) => !o)}>
          <LucideIcon name="languages" size={16} />
          <span className="foot-text">{t('lang.toggle')}</span>
          <span className="foot-val">{selfName(lang)}</span>
        </button>
      </div>
      <button type="button" className="foot-btn" onClick={() => useStore.getState().setHelpOpen(true)} title={t('shell.help')} aria-label={t('shell.help')} aria-keyshortcuts="?">
        <LucideIcon name="book-open" size={16} />
        <span className="foot-text">{t('u.help')}</span>
        <kbd className="foot-kbd" aria-hidden>
          ?
        </kbd>
      </button>
      {!REMOTE && (
        <AboutMenu className="foot-btn" label={t('u.settings')}>
          <LucideIcon name="settings" size={16} />
          <span className="foot-text">{t('u.settings')}</span>
        </AboutMenu>
      )}
    </div>
  );
}
