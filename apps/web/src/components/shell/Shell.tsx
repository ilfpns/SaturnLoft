import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { selectHasHarness, shownMode, useStore, type OfficeMode, type View } from '../../store.ts';
import { pickMainAgent } from '../../control.ts';
import { openWaiting } from '../../universe/WaitingPop.tsx';
import { FindButton, UniverseCrumb } from '../../universe/HeadExtras.tsx';
import { LucideIcon } from '../../universe/icons.tsx';
import { agentsInOffice } from '../../offices.ts';
import { buildOffices, waitingFor, waitingTotal } from '../../offices.ts';
import { useMedia, useNow } from '../../hooks.ts';
import { getLang, selfName, setLang, t, useLang, type Lang } from '../../i18n/index.ts';
import { useEscLayer } from '../../escape.ts';
import { AboutMenu } from '../About.tsx';
import { MenuButton, type MenuItem } from '../ui.tsx';
import { Icon, SaturnIcon, type IconName } from './icons.tsx';
import { OfficePicker } from './OfficePicker.tsx';
import { REASON_KEYS, REMOTE } from '../../remote/mode.ts';
import { forgetProject } from '../../api.ts';
import { RemoteChip } from '../../remote/RemoteChrome.tsx';
import { markPauseSeen, pauseEventKey, pauseNeedsHint, pauseSeen, phonePause, usePhoneStatus } from '../../remote/status.ts';

/**
 * 앱 셸 (brief-13 §3-1): 왼쪽 떠 있는 유리 메뉴(rail) + 위 유리 머리 줄. 캔버스·페이지는 화면 전체에 깔리고 그 위에 뜬다.
 * ≤1100 rail은 아이콘만(글자는 툴팁), ≤700 rail은 숨고 머리 줄 메뉴 버튼이 유리 서랍으로 연다.
 */

const NAV: { view: View; icon: IconName; label: () => string }[] = [
  { view: 'lobby', icon: 'lobby', label: () => t('tab.lobby') },
  { view: 'office', icon: 'office', label: () => t('tab.officeLevel') },
  { view: 'dashboard', icon: 'dashboard', label: () => t('tab.dashboard') },
  { view: 'graph', icon: 'graph', label: () => t('tab.graph') },
  { view: 'connections', icon: 'connections', label: () => t('tab.connections') },
  // brief-30 §42-1: Mobile access is a menu tab (laptop only — REMOTE_NAV leaves it out)
  { view: 'phone', icon: 'phone', label: () => t('tab.mobile') },
];

/** Phone (view only, slice 1): home first; no task graph (goal box, harness controls) and no connections (settings) */
const REMOTE_NAV: typeof NAV = [{ view: 'home', icon: 'home', label: () => t('rm.home') }, ...NAV.filter((n) => n.view === 'lobby' || n.view === 'office' || n.view === 'dashboard')];
/** brief-27 §3-4: one "Universe" item (lobby + office are its levels) · Dashboard · Tasks · Connections · Mobile */
// qa-27 U6: Tasks (results and approvals) is a menu item again — it was only under "···" and the dashboard project rows
const UNIVERSE_NAV: typeof NAV = [{ view: 'office', icon: 'office', label: () => t('u.tab') }, ...NAV.filter((n) => n.view !== 'lobby' && n.view !== 'office')];
const navItems = (universe = false) => (REMOTE ? REMOTE_NAV : universe ? UNIVERSE_NAV : NAV);
/** 위쪽 경로에서 로고 글씨로 쓰는 화면 이름 (brief-30 §12) */
const WORDMARK: Partial<Record<View, 'wm.space' | 'wm.dashboard' | 'wm.connections' | 'wm.mobile'>> = { lobby: 'wm.space', dashboard: 'wm.dashboard', connections: 'wm.connections', phone: 'wm.mobile' };

type PhoneMark = 'on' | 'paused' | 'off';
/**
 * Mobile tab state mark (brief-30 §42-1): on = 8 px green square, paused = amber outlined square with two pause bars
 * (a different shape, not just a colour), off = nothing. Screen readers get the state in the item name.
 */
function PhoneMarkIcon({ mark }: { mark: PhoneMark }) {
  if (mark === 'off') return null;
  return (
    <span className={`ph-mark ${mark}`} aria-hidden="true">
      {mark === 'paused' && (
        <>
          <i />
          <i />
        </>
      )}
    </span>
  );
}

function useOffices() {
  const agents = useStore((s) => s.agents);
  const pinned = useStore((s) => s.mainPinned);
  const now = useNow(5000);
  const kept = useStore((s) => s.projects);
  return useMemo(() => buildOffices(agents, now, pinned, kept), [agents, now, pinned, kept]);
}

export function Rail() {
  const view = useStore((s) => s.view);
  const setView = useStore((s) => s.setView);
  const officeId = useStore((s) => s.officeId);
  const drawerOpen = useStore((s) => s.drawerOpen);
  const setDrawerOpen = useStore((s) => s.setDrawerOpen);
  // Tasks badge: what this project's inbox holds (qa-28 M2), else its pending approvals
  const gatesPending = useStore((s) => (s.officeId ? (s.inbox[s.officeId]?.n ?? s.runtimes[s.officeId]?.gatesPending ?? 0) : 0));
  const hasHarness = useStore(selectHasHarness);
  const offices = useOffices();
  const current = offices.find((o) => o.id === officeId);
  const nav = useRef<HTMLElement>(null);
  const universe = useStore((s) => !s.classicView);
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

  /** 개수 배지: 0이면 숨김. Tasks = 내 승인 필요 */
  // qa-21 M1: one "waiting for you" number everywhere — agents waiting for a reply + pending merge approvals (failing
  // agents are not waiting for you). Space / Universe = across projects (qa-19 B2), classic Project = this project
  // qa-28 M2: the server inbox per project (failed work, escalated goals, permissions…), not only approvals and needs-a-human
  const waitingAll = useStore((s) => waitingTotal(s.agents, s.runtimes, s.tasks, s.inbox));
  const waitingOffice = useStore((s) => (s.officeId ? waitingFor(s.agents, s.runtimes, s.officeId, s.tasks, s.inbox).n : 0));
  const phoneMark = usePhoneStatus((p): PhoneMark => (REMOTE ? 'off' : p.status?.running ? 'on' : pauseNeedsHint(p.status) ? 'paused' : 'off'));
  const markLabel = (label: string) => `${label} · ${t(phoneMark === 'on' ? 'ph.markOn' : phoneMark === 'paused' ? 'ph.markPaused' : 'ph.markOff')}`;
  const waitingHere = current ? waitingOffice : 0;
  const badge = (v: View): { n: number; label: string } | undefined => {
    const n = v === 'lobby' ? waitingAll : v === 'office' ? (universe ? waitingAll : waitingHere) : v === 'graph' ? gatesPending : 0;
    if (n <= 0) return undefined;
    return { n, label: v === 'graph' ? t('ez.attn', { n }) : v === 'office' && universe ? t('u.waitAria', { n }) : t('ez.attn', { n }) };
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
            const b = badge(item.view);
            const label = item.label();
            // 하네스가 없는 프로젝트면 "작업"은 흐리게 + 설명 (숨기지 않는다, brief-27 §3-4)
            const dim = item.view === 'graph' && !hasHarness;
            const tip = dim ? `${label}: ${t(universe ? 'u.teamModeOff' : 'shell.tasksOff')}` : label;
            return (
              <li key={item.view}>
                <button type="button" data-tour={tourName(item.view, universe)} className={`rail-item ${on ? 'on' : ''}${dim ? ' dim' : ''}`} aria-current={on ? 'page' : undefined} title={dim && universe ? `${tip}\n${t('tip.harness')}` : tip} aria-label={item.view === 'phone' ? markLabel(tip) : b && !(universe && item.view === 'office') ? `${tip}, ${b.label}` : tip} onClick={() => go(item.view)}>
                  {universe && item.view === 'office' ? <SaturnIcon /> : <Icon name={item.icon} />}
                  <span className="rail-text">{label}</span>
                  {item.view === 'phone' && <PhoneMarkIcon mark={phoneMark} />}
                  {b && !(universe && item.view === 'office') && (
                    <span className="rail-badge" data-tour="waiting-badge" aria-hidden="true">
                      {b.n}
                    </span>
                  )}
                </button>
                {/* brief-30 §32–33: the waiting count is its own button — it opens the Waiting Agents popover */}
                {b && universe && item.view === 'office' && !REMOTE && (
                  <button type="button" className="rail-badge rail-badge-btn" data-tour="waiting-badge" aria-label={b.label} title={b.label} onClick={openWaiting}>
                    {b.n}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
        <RailFoot />
      </nav>
      {/* brief-30 §20-1: < 760 px the menu becomes a bottom tab bar (CSS shows it; the rail stays as the ☰ drawer) */}
      {/* qa-21 M1: the phone (remote mode) has its own tab bar (RemoteTabs) — this one must not exist there, not even hidden */}
      {universe && !REMOTE && (
        <nav className="tabbar" aria-label={t('shell.nav')}>
          {navItems(true).map((item) => {
            const on = view === item.view || (item.view === 'office' && view === 'lobby');
            const b = badge(item.view);
            const label = item.label();
            return (
              <button key={item.view} type="button" data-tour={item.view === 'connections' || item.view === 'phone' ? 'nav-more' : undefined} className={`tab-item ${on ? 'on' : ''}`} aria-current={on ? 'page' : undefined} aria-label={item.view === 'phone' ? markLabel(label) : b ? `${label}, ${b.label}` : label} onClick={() => go(item.view)}>
                <span className="tab-ico">
                  {item.view === 'office' ? <SaturnIcon size={20} /> : <Icon name={item.icon} />}
                  {item.view === 'phone' && <PhoneMarkIcon mark={phoneMark} />}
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

/**
 * qa-19 B1: the universe head never overlaps. While the crumb (+ chips) is squeezed by the tabs and the right-hand
 * buttons, step the head down one class at a time (see styles.css "head fit steps"); re-fit on resize, content change
 * (names, chip counts, language) and after the entrance animations. Past the last step the crumb clips with "…".
 */
// dev-88 A11: words go from the empty (0) chips first, then from all chips
const HEAD_FIT = ['hf-zero', 'hf-words', 'hf-find', 'hf-chips', 'hf-assign', 'hf-phone', 'hf-root'] as const;
function useHeadFit(ref: RefObject<HTMLElement | null>, on: boolean) {
  useLayoutEffect(() => {
    const head = ref.current;
    if (!head) return;
    if (!on) {
      head.classList.remove(...HEAD_FIT);
      return;
    }
    let raf = 0;
    const fit = () => {
      raf = 0;
      head.classList.remove(...HEAD_FIT);
      const crumb = head.querySelector<HTMLElement>('.crumb');
      if (!crumb) return;
      // measure the crumb at its natural width (hf-measure turns off the name shrinking for the read)
      head.classList.add('hf-measure');
      for (const c of HEAD_FIT) {
        if (crumb.scrollWidth <= crumb.clientWidth + 1) break;
        head.classList.add(c);
      }
      head.classList.remove('hf-measure');
    };
    const later = () => {
      if (!raf) raf = requestAnimationFrame(fit);
    };
    fit();
    const ro = new ResizeObserver(later);
    ro.observe(head);
    const mo = new MutationObserver(later);
    mo.observe(head, { childList: true, subtree: true, characterData: true });
    head.addEventListener('animationend', later);
    void document.fonts?.ready.then(later);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      mo.disconnect();
      head.removeEventListener('animationend', later);
      head.classList.remove(...HEAD_FIT, 'hf-measure');
    };
  }, [ref, on]);
}

/** onb-4 tour hooks on the menu: the Universe item carries the waiting count, Connections + Mobile are one stop */
function tourName(v: View, universe: boolean): string | undefined {
  if (v === 'office' && universe) return 'waiting';
  return v === 'connections' || v === 'phone' ? 'nav-more' : undefined;
}

export function Head() {
  const view = useStore((s) => s.view);
  const officeId = useStore((s) => s.officeId);
  const hasRepo = useStore((s) => !!(s.officeId && s.repos[s.officeId]));
  const drawerOpen = useStore((s) => s.drawerOpen);
  const connected = useStore((s) => s.connected);
  const runtime = useStore((s) => (s.officeId ? s.runtimes[s.officeId] : undefined));
  const offices = useOffices();
  const current = offices.find((o) => o.id === officeId);
  // qa-38 A1: a kept project with no agent here right now can be taken off the list
  const forgettable = useStore((s) => view === 'office' && !!officeId && s.projects.some((p) => p.id === officeId)) && current?.total === 0;
  const classic = useStore((s) => s.classicView);
  const dense = useStore((s) => s.denseView);
  const gsHidden = useStore((s) => s.gettingStartedHidden);
  const universe = !classic && (view === 'lobby' || view === 'office');
  // 일 맡기기를 지금 쓸 수 없음: 서버와 끊김 · 다른 서버가 이 오피스 하네스를 돌림
  const assignOff = !connected ? t('keys.noServer') : runtime?.state === 'locked' ? t('tg.lockedBanner', { pid: runtime.lockedBy?.pid ?? '?', host: runtime.lockedBy?.host ?? '?' }) : undefined;
  useLang();
  const s = useStore.getState;
  const phone = useMedia('(max-width: 759px)');
  const here = view === 'phone' ? t('ph.title') : view === 'help' ? t('hp.title') : (navItems(!classic).find((n) => n.view === view)?.label() ?? '');
  // paused after a restart / idle-off / network change: a toast once per reason + a header hint (b40-api, qa-16 N3)
  // once per pause event (reason + server time) across reloads and tabs (qa-17 B3)
  const pauseKey = usePhoneStatus((p) => (REMOTE ? null : pauseEventKey(p.status)));
  const toldPause = useRef<string | null>(null);
  const headRef = useRef<HTMLElement>(null);
  useHeadFit(headRef, !classic);
  useEffect(() => {
    if (!pauseKey) {
      toldPause.current = null;
      return;
    }
    if (toldPause.current === pauseKey || pauseSeen(pauseKey)) return;
    toldPause.current = pauseKey;
    markPauseSeen(pauseKey);
    const pause = phonePause(usePhoneStatus.getState().status);
    if (pause && useStore.getState().view !== 'phone') useStore.getState().notify(t(REASON_KEYS[pause]));
  }, [pauseKey]);

  const more: MenuItem[] = [
    // brief-30 §20-1: < 760 px the Universe / Activity tabs and the rail footer live here
    ...(universe && phone ? [{ label: t('shell.viewLog'), onClick: () => s().setOfficeMode('log') }, { label: t('shell.langSwitch', { lang: selfName(getLang() === 'ko' ? 'en' : 'ko') }), onClick: () => setLang(getLang() === 'ko' ? 'en' : 'ko') }] : []),
    // dev-89: the menu's Help opens the plain-language page (the "?" key keeps the shortcut list)
    // qa-42 N6: a phone has no keyboard shortcuts, so the item is just "도움말" there
    { label: REMOTE || phone ? t('shell.helpPhone') : t('shell.help'), onClick: () => s().setView('help') },
    ...(view !== 'lobby' ? [{ label: classic ? t('topbar.lobbyAll') : t('u.toSpace'), onClick: () => s().setView('lobby') }] : []),
    ...(!REMOTE && classic ? [{ label: t('fr.menu'), onClick: () => s().setFirstRunHidden(false) }] : []),
    ...(view === 'office' && hasRepo ? [{ label: t('shell.openRepo'), onClick: () => s().setRepoOpen(true) }] : []),
    ...(!REMOTE ? [{ label: t('ph.menu'), onClick: () => s().setView('phone') }] : []),
    // brief-25 addendum: fit (F) · dense mode · classic view toggles
    ...(universe ? [{ label: t('u.fitMenu'), onClick: () => window.dispatchEvent(new Event('oma:universe-fit')) }] : []),
    ...(universe && officeId && !REMOTE ? [{ label: t('tab.graph'), onClick: () => s().openTask(officeId) }] : []),
    ...(universe && !REMOTE && gsHidden ? [{ label: t('gs.menu'), onClick: () => s().setGettingStartedHidden(false) }] : []),
    ...(universe ? [{ label: `${dense ? '✓ ' : ''}${t('u.dense')}`, onClick: () => s().setDenseView(!dense) }] : []),
    ...(!REMOTE ? [{ label: `${classic ? '✓ ' : ''}${t('u.classic')}`, onClick: () => s().setClassicView(!classic) }] : []),
    ...(!REMOTE && forgettable && officeId
      ? [
          {
            label: t('proj.forget'),
            onClick: () => {
              const name = current?.name ?? '';
              void forgetProject(officeId).then(
                () => {
                  s().setView('lobby');
                  s().notify(t('proj.forgot', { name }));
                },
                (e: Error) => s().notify(e.message),
              );
            },
          },
        ]
      : []),
  ];

  return (
    <header ref={headRef} className="head glass-rim">
      <button type="button" className="head-menu icon-btn" aria-label={t('topbar.menu')} title={t('topbar.menu')} aria-expanded={drawerOpen} onClick={() => s().setDrawerOpen(!drawerOpen)}>
        <Icon name="menu" />
      </button>
      <nav className="crumb" aria-label={t('shell.where')}>
        {universe ? (
          <UniverseCrumb />
        ) : view === 'office' ? (
          <>
            <button type="button" className="crumb-link wm" onClick={() => s().setView('lobby')} aria-label={t('tab.lobby')}>
              {t('wm.space')}
            </button>
            <span className="crumb-sep" aria-hidden>
              ›
            </span>
            <b aria-current="page">{current?.name ?? (officeId ? t('topbar.emptyOffice') : t('topbar.pickOffice'))}</b>
          </>
        ) : !classic && (view === 'dashboard' || view === 'connections') ? (
          <b className="wm-inline" aria-label={here}>
            <span aria-hidden>{t(view === 'dashboard' ? 'wm.dashboard' : 'wm.connections')}</span>
          </b>
        ) : (
          <b aria-current="page" className={WORDMARK[view] ? 'wm' : undefined} aria-label={WORDMARK[view] ? here : undefined}>
            {WORDMARK[view] ? t(WORDMARK[view]) : here}
          </b>
        )}
      </nav>
      {(view === 'office' || universe) && <ModeTabs />}
      <div className="head-right">
        {REMOTE && <RemoteChip />}
        {/* brief-30 §42-1: the on / paused hint lives on the Mobile menu tab now (rail ≥ 760, bottom tab bar below) */}
        {universe && <FindButton onAssign={view === 'office' && officeId && !REMOTE ? () => s().openAssign(officeId) : null} />}
        {/* 주 버튼 1개: 프로젝트 = "일 맡기기" (하네스가 없으면 창이 "하네스 켜기" 안내를 보인다, brief-27 §3-1) */}
        {view === 'office' && officeId && !REMOTE && (
          <button type="button" className="btn head-primary hb" disabled={!!assignOff} title={assignOff} onClick={() => s().openAssign(officeId)} data-tour="handoff">
            <svg className="hb-plus" width="14" height="14" viewBox="0 0 14 14" aria-hidden>
              <path d="M7 2v10M2 7h10" stroke="currentColor" strokeWidth="2" strokeLinecap="square" />
            </svg>
            <span className="hb-text">{t('shell.assign')}</span>
          </button>
        )}
        <MenuButton label={t('shell.more')} items={more} className="head-more" icon={<PixelDots />} />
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
                <span className="foot-menu-label">{selfName(l)}</span>
                {/* the check column is kept on every row, so the names line up */}
                <span className="foot-menu-check" aria-hidden>
                  {lang === l && <LucideIcon name="check" size={14} />}
                </span>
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
      <button type="button" className={`foot-btn${useStore.getState().view === 'help' ? ' on' : ''}`} data-tour="help" onClick={() => useStore.getState().setView('help')} title={t('shell.help')} aria-label={t('shell.help')}>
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
