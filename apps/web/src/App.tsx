import { Suspense, useEffect, useState } from 'react';
import { MasterPanel } from './universe/MasterPanel.tsx';
import { WaitingPop } from './universe/WaitingPop.tsx';
import { HandoffOffer } from './views/HandoffOffer.tsx';
import { TakeoverNotice } from './views/Takeover.tsx';
import { GoalDoneNotice } from './views/GoalDone.tsx';
import { ReconnectNotice } from './views/TeamReconnect.tsx';
import { shownMode, useStore, type View } from './store.ts';
import { Head, Rail } from './components/shell/Shell.tsx';
import { Starfield } from './components/shell/Starfield.tsx';
import { ActivityBar, LogView } from './components/shell/ActivityLog.tsx';
import { SidePanel } from './components/SidePanel.tsx';
import { ControlPanel } from './components/ControlPanel.tsx';
import { RepoPanel } from './components/RepoPanel.tsx';
import { Presence } from './components/Presence.tsx';
import { Toast } from './components/ui.tsx';
import { pickMainAgent } from './control.ts';
import { type Route, agentsInOffice, isMasterSel, buildOffices, formatHash, neighborOffice, parseHash, pickStartOffice, staleOfficeFallback } from './offices.ts';
import { OfficeView } from './office/OfficeView.tsx';
import { ShortcutHelp } from './components/ShortcutHelp.tsx';
import { chordTarget } from './shortcuts.ts';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { t } from './i18n/index.ts';
import { DisconnectedBanner, EmptyState } from './components/EmptyState.tsx';
import { pageTitle } from './desktopShell.ts';
import { AssignDialog } from './components/AssignDialog.tsx';
import { FirstRun } from './components/FirstRun.tsx';
import { useDisconnected, useStationEmpty } from './hooks.ts';
import { reconnectNow } from './ws.ts';
import { retryableLazy, RouteBoundary } from './routes.tsx';
import { allowedView, REMOTE } from './remote/mode.ts';
import { AddHomeHint, RemoteGate, RemoteTabs, RemoteUnreachable } from './remote/RemoteChrome.tsx';
import { watchPhoneStatus } from './remote/status.ts';
import { watchUiLang } from './api.ts';
import { shouldAutoTour, resumeStep } from './tour/engine.ts';
import { TourLayer } from './tour/Tour.tsx';
import { TipLayer } from './tour/Tips.tsx';
import { TOUR_STEPS } from './tour/steps.ts';
import { isTourActive, useTour } from './tour/store.ts';
// 오피스 외 뷰는 열 때 불러온다 (작업 그래프의 xyflow 등으로 첫 화면이 무거워지지 않게).
// 첫 연결 뒤 한가할 때 미리 받아 둔다: 조각도 같은 서버가 주므로, 끊긴 뒤 처음 여는 뷰가 오류 화면이 되지 않게
const routes = {
  dashboard: retryableLazy(() => import('./views/Dashboard.tsx').then((m) => ({ default: m.Dashboard }))),
  graph: retryableLazy(() => import('./views/TaskGraph.tsx').then((m) => ({ default: m.TaskGraph }))),
  connections: retryableLazy(() => import('./views/Connections.tsx').then((m) => ({ default: m.Connections }))),
  lobby: retryableLazy(() => import('./views/Lobby.tsx').then((m) => ({ default: m.Lobby }))),
  block: retryableLazy(() => import('./views/BlockView.tsx').then((m) => ({ default: m.BlockView }))),
  universe: retryableLazy(() => import('./universe/UniverseView.tsx').then((m) => ({ default: m.UniverseView }))),
  phone: retryableLazy(() => import('./remote/PhoneAccess.tsx').then((m) => ({ default: m.PhoneAccess }))),
  help: retryableLazy(() => import('./views/HelpPage.tsx').then((m) => ({ default: m.HelpPage }))),
  home: retryableLazy(() => import('./remote/RemoteHome.tsx').then((m) => ({ default: m.RemoteHome }))),
};
const PRELOAD_DELAY_MS = 1500;
/** onb-4: the hash the page was opened with (#/tour starts the guided tour) */
const BOOT_HASH = typeof location === 'undefined' ? '' : location.hash;

const isTyping = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT');
};

/** URL 해시 → 스토어 */
function applyHash(): boolean {
  const parsed = parseHash(location.hash);
  if (!parsed) return false;
  const view = allowedView(parsed.view as View, REMOTE);
  const route: Route = view === parsed.view ? parsed : ({ view } as Route);
  const s = useStore.getState();
  if (route.view === 'office') {
    if (route.officeId) s.enterOffice(route.officeId);
    else s.setView('office');
  } else s.setView(route.view as View);
  return true;
}

/** 없는 오피스로 판단하기 전 기다리는 시간 (어댑터가 에이전트를 채우는 동안) */
const STALE_OFFICE_MS = 2500;
const NOTICE_MS = 4000;

function Notice() {
  const notice = useStore((s) => s.notice);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => useStore.getState().notify(null), NOTICE_MS);
    return () => clearTimeout(t);
  }, [notice]);
  return (
    <Presence value={notice}>
      {(text) => (
        <Toast kind="warn" className="app-notice" role="status">
          {text}
        </Toast>
      )}
    </Presence>
  );
}

/** 재연결한 서버가 이 페이지를 연 때와 다른 빌드 → 새로고침 안내 */
function VersionBanner() {
  const newVersion = useStore((s) => s.newVersion);
  if (!newVersion) return null;
  return (
    <div className="version-banner" role="status">
      {t('app.newVersion')}{' '}
      <button className="btn sm primary" onClick={() => location.reload()}>
        {t('common.reload')}
      </button>
    </div>
  );
}

/** 지금 열린 오른쪽 패널 */
interface OpenPanel {
  kind: 'control' | 'side' | 'repo';
  id: string;
  officeId: string | null;
}

export function App() {
  return (
    <ErrorBoundary>
      {REMOTE ? (
        <RemoteGate>
          <AppMain />
        </RemoteGate>
      ) : (
        <AppMain />
      )}
    </ErrorBoundary>
  );
}

function AppMain() {
  const view = useStore((s) => s.view);
  const selected = useStore((s) => s.selectedAgentId);
  const officeId = useStore((s) => s.officeId);
  const classicTitle = useStore((s) => (s.officeId ? Object.values(s.agents).find((a) => a.office?.id === s.officeId)?.office?.name : undefined));
  const repoOpen = useStore((s) => s.repoOpen);
  const officeMode = useStore((s) => shownMode(s.officeMode, s.classicView));
  const classic = useStore((s) => s.classicView);
  // 메인 에이전트는 오피스마다 따로
  const mainId = useStore((s) => pickMainAgent(s.officeId ? agentsInOffice(s.agents, s.officeId) : s.agents, s.mainPinned));
  const disconnected = useDisconnected();
  // app-5: the page title follows the view and project (browser tab; the desktop window title copies it)
  useEffect(() => {
    if (!REMOTE) document.title = pageTitle(view, classicTitle);
  }, [view, classicTitle]);
  const connected = useStore((s) => s.connected);
  const empty = useStationEmpty();
  // 실패한 뷰 조각을 새로 만들 때마다 올려 다시 그린다
  const [, setRouteEpoch] = useState(0);
  const retryRoutes = () => {
    let changed = false;
    for (const r of Object.values(routes)) changed = r.reset() || changed;
    if (changed) setRouteEpoch((n) => n + 1);
  };

  // laptop: keep the "Phone access on" chip honest (sec-15 S1)
  useEffect(() => (REMOTE ? undefined : watchPhoneStatus()), []);
  // the steps sheet opens only on request (menu › Add to Home Screen, or the note on the phone home — qa-27 U12)
  const [addHome, setAddHome] = useState(false);
  // app language → server (result summaries are written in it, dev-70); again after a reconnect
  useEffect(() => (REMOTE || !connected ? undefined : watchUiLang()), [connected]);

  // 처음 연결되면 나머지 뷰 조각을 미리 받아 둔다
  useEffect(() => {
    if (!connected) return;
    const timer = setTimeout(() => {
      for (const r of Object.values(routes)) {
        r.reset();
        void r.preload();
      }
    }, PRELOAD_DELAY_MS);
    return () => clearTimeout(timer);
  }, [connected]);

  // 해시 ↔ 스토어 (새로고침해도 같은 화면, 뒤로 가기 동작)
  useEffect(() => {
    applyHash();
    const onHash = () => applyHash();
    window.addEventListener('hashchange', onHash);
    const unsub = useStore.subscribe((s, prev) => {
      if (s.view === prev.view && s.officeId === prev.officeId) return;
      if (s.view === 'office' && !s.officeId) return; // 오피스를 고르는 중
      const next = formatHash(s.view, s.officeId);
      if (location.hash !== next) location.hash = next;
    });
    return () => {
      window.removeEventListener('hashchange', onHash);
      unsub();
    };
  }, []);

  // onb-4: the guided tour starts by itself on a real first launch (onb-1 rules), resumes after a reload, and
  // #/tour (or the old #/welcome) starts it on purpose
  useEffect(() => {
    if (REMOTE) return;
    let store: Storage | undefined;
    try {
      store = localStorage;
    } catch {
      store = undefined;
    }
    // the hash this page was opened with (StrictMode runs effects twice; the first run already rewrote #/tour)
    const asked = /^#\/?(tour|welcome)\/?$/.test(BOOT_HASH);
    if (asked && /^#\/?(tour|welcome)\/?$/.test(location.hash)) history.replaceState(null, '', '#/office');
    const resume = resumeStep(store, TOUR_STEPS.length);
    const at = asked ? 0 : resume !== null ? resume : shouldAutoTour(store, BOOT_HASH, REMOTE) ? 0 : null;
    if (at === null) return;
    // wait for the first snapshot (stop 1 points at the planets), at most a few seconds
    const go = () => !isTourActive() && useTour.getState().start(at);
    if (useStore.getState().loaded) return void go();
    const timer = setTimeout(() => (unsub(), go()), 4000);
    const unsub = useStore.subscribe((st) => {
      if (!st.loaded) return;
      clearTimeout(timer);
      unsub();
      setTimeout(go, 600);
    });
    return () => {
      clearTimeout(timer);
      unsub();
    };
  }, []);

  // 시작 오피스: 해시에 없으면 마지막으로 본 오피스 → 일하는 에이전트가 가장 많은 오피스 (하나뿐이면 그 오피스).
  // #/graph로 새로고침해도 같은 규칙으로 오피스를 되살린다 — 보기는 그대로 (qa-10 N7: "오피스를 고르세요"로 떨어지지 않게)
  useEffect(() => {
    const pick = (s: ReturnType<typeof useStore.getState>) => {
      if ((s.view !== 'office' && s.view !== 'graph') || s.officeId || Object.keys(s.agents).length === 0) return;
      const start = pickStartOffice(buildOffices(s.agents, Date.now(), s.mainPinned, s.projects), s.lastOfficeId);
      if (!start) return;
      if (s.view === 'office') s.enterOffice(start);
      else useStore.setState({ officeId: start });
    };
    pick(useStore.getState());
    return useStore.subscribe(pick);
  }, []);

  // 없는 오피스(오래된 북마크·해시, 마지막 에이전트가 떠남) → 잠깐 기다렸다가 다른 오피스나 로비로.
  // 서버가 막 떠서 에이전트가 아직 들어오는 중일 수 있으니 바로 옮기지 않는다
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const missing = (s: ReturnType<typeof useStore.getState>) =>
      s.loaded && s.connected && s.view === 'office' && staleOfficeFallback(buildOffices(s.agents, Date.now(), s.mainPinned, s.projects), s.officeId);
    const check = (s: ReturnType<typeof useStore.getState>) => {
      if (!missing(s)) {
        clearTimeout(timer);
        timer = undefined;
        return;
      }
      if (timer) return;
      timer = setTimeout(() => {
        timer = undefined;
        const now = useStore.getState();
        const to = missing(now);
        if (!to) return;
        if ('officeId' in to) now.enterOffice(to.officeId);
        else now.setView('lobby');
        now.notify(t('app.officeNotFound'));
      }, STALE_OFFICE_MS);
    };
    check(useStore.getState());
    const unsub = useStore.subscribe(check);
    return () => {
      clearTimeout(timer);
      unsub();
    };
  }, []);

  useEffect(() => {
    let chordAt = 0; // 'g'를 누른 시각 (1초 안에 두 번째 키)
    const focusSearch = () => document.getElementById('dash-search')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target)) {
        if (e.key === 'Escape') (e.target as HTMLElement).blur();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const s = useStore.getState();
      if (e.key === '?') {
        s.setHelpOpen(!s.helpOpen);
        return;
      }
      if (e.key === 'Escape' && s.helpOpen) {
        s.setHelpOpen(false);
        return;
      }
      // 단축키 도움말이 떠 있는 동안 뒤 화면 단축키는 쉰다 (qa-14 N2)
      if (s.helpOpen) return;
      // the guided tour owns the keyboard while it runs (Esc = skip through its Esc layer)
      if (isTourActive()) return;
      // 검색 칸은 클래식 대시보드에만 있다. 우주 화면은 ⌘K 찾기를 쓴다 (qa-24 N2)
      if (e.key === '/' && s.classicView) {
        e.preventDefault();
        if (s.view !== 'dashboard') {
          s.setView('dashboard');
          setTimeout(focusSearch, 50); // 대시보드를 불러온 뒤
        } else focusSearch();
        return;
      }
      if (chordAt && Date.now() - chordAt < 1000) {
        chordAt = 0;
        const target = chordTarget(e.key);
        if (target) {
          if (target === 'office' && s.officeId) s.enterOffice(s.officeId);
          else s.setView(target);
          return;
        }
      }
      if (e.key === 'g') {
        chordAt = Date.now();
        return;
      }
      // 다른 뷰에서 Esc → 오피스 (우주 보기의 로비 = 은하 단계: 더 축소할 곳이 없다 — 우주 보기가 Esc를 맡는다)
      if (e.key === 'Escape' && s.view !== 'office' && !(s.view === 'lobby' && !s.classicView)) s.setView('office');
      // [ ] → 이전/다음 오피스
      if ((e.key === '[' || e.key === ']') && (s.view === 'office' || s.view === 'lobby')) {
        const next = neighborOffice(buildOffices(s.agents, Date.now(), s.mainPinned, s.projects), s.officeId, e.key === ']' ? 1 : -1);
        if (next) s.enterOffice(next);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const panel: OpenPanel | null =
    view !== 'office' ? null : selected ? { kind: selected === mainId || isMasterSel(selected) ? 'control' : 'side', id: selected, officeId } : repoOpen && officeId ? { kind: 'repo', id: officeId, officeId } : null;

  const Lobby = routes.lobby.get();
  const Dashboard = routes.dashboard.get();
  const TaskGraph = routes.graph.get();
  const Connections = routes.connections.get();
  const BlockView = routes.block.get();
  const UniverseView = routes.universe.get();
  const PhoneAccess = routes.phone.get();
  const HelpPage = routes.help.get();
  const RemoteHome = routes.home.get();
  const onOffice = view === 'office';
  // universe view: one zoomable picture for the lobby (galaxy) and the office (system → close-up), brief-25
  const universe = !classic && (view === 'lobby' || (onOffice && officeMode === 'universe'));
  const universeLive = !classic && (view === 'lobby' || onOffice);
  return (
    <div className={`app shell view-${view} ${onOffice || universe ? `mode-${universe ? 'universe' : officeMode}` : ''} ${panel ? 'has-panel' : ''}${REMOTE ? ' remote' : ''}${REMOTE && disconnected ? ' rm-stale' : ''}${classic ? '' : ' u-mode'}`}>
      <Starfield />
      {/* 키보드: Tab 순서를 보이는 순서(메뉴 → 머리 줄 → 내용)대로, 맨 앞에 "내용으로 건너뛰기" (qa-10 P2-11) */}
      <button type="button" className="skip-link" onClick={() => document.querySelector<HTMLElement>('main.main')?.focus()}>
        {t('shell.skip')}
      </button>
      {/* 떠 있는 유리 셸: 왼쪽 메뉴 + 머리 줄 (brief-13 §3-1) */}
      <Rail />
      <Head />
      <main className="main" tabIndex={-1}>
        {/* 오피스는 다른 뷰로 가도 내리지 않는다 (Pixi 재초기화 방지). 블록·기록 보기 동안은 멈춘다 */}
        {classic && <OfficeView active={onOffice && officeMode === 'office'} />}
        {/* classic project (station / block / log): the canvas is aria-hidden, so name the page (qa-24 C4, like the universe levels) */}
        {classic && onOffice && <h1 className="sr-only">{classicTitle ?? t('tab.office')}</h1>}
        <RouteBoundary connected={connected} onRetry={retryRoutes} resetKey={`${view === 'lobby' && !classic ? 'office' : view}:${officeMode}`}>
          <Suspense fallback={<div className="view" />}>
            {/* stays mounted between lobby ⇄ office ⇄ activity so the zoom is one continuous flight; paused when not shown */}
            {universeLive && <UniverseView active={universe} />}
            {onOffice && officeMode === 'block' && <BlockView />}
            {view === 'lobby' && classic && <Lobby />}
            {view === 'dashboard' && <Dashboard />}
            {view === 'graph' && <TaskGraph />}
            {view === 'connections' && !REMOTE && <Connections />}
            {view === 'phone' && !REMOTE && <PhoneAccess />}
            {/* dev-89: plain-language help (#/help) */}
            {view === 'help' && <HelpPage />}
            {view === 'home' && REMOTE && <RemoteHome />}
          </Suspense>
        </RouteBoundary>
        {onOffice && officeMode === 'log' && <LogView />}
        {(onOffice || universe) && officeMode !== 'log' && <ActivityBar />}
        {/* 오른쪽 패널: 닫을 때 비켜 사라지고, 열린 채 바꾸면 내용만 바뀐다 (brief-12). 다른 뷰로 가면 바로 내린다 */}
        <Presence value={panel} animateExit={onOffice || universeLive} swapKey={(p) => `${p.kind}:${p.id}`}>
          {(p) => (p.kind === 'control' ? (classic ? (isMasterSel(p.id) ? null : <ControlPanel agentId={p.id} officeId={p.officeId} />) : <MasterPanel agentId={p.id} officeId={p.officeId} />) : p.kind === 'side' ? <SidePanel agentId={p.id} /> : <RepoPanel officeId={p.id} />)}
        </Presence>
        {/* 연결된 AI가 없으면 정거장 그림 위 가운데에 환영 카드 */}
        {onOffice && !universe && empty && !REMOTE && <EmptyState overlay />}
        {/* 처음 쓸 때 "시작하기" 카드 (프로젝트 화면 왼쪽 위). 우주 보기는 자체 GettingStarted 카드 */}
        {classic && (onOffice || view === 'lobby') && !REMOTE && <FirstRun />}
        {/* 끊긴 동안: 마지막 데이터를 그대로 두고 어둡게 덮는다 (클릭은 통과) */}
        {disconnected && <div className="disconnected-dim" aria-hidden />}
      </main>
      {disconnected && (REMOTE ? <RemoteUnreachable /> : <DisconnectedBanner onReconnect={reconnectNow} />)}
      {REMOTE && <RemoteTabs onAddHome={() => setAddHome(true)} />}
      {REMOTE && addHome && <AddHomeHint onClose={() => setAddHome(false)} />}
      <ShortcutHelp />
      {!REMOTE && <AssignDialog />}
      {!REMOTE && <HandoffOffer />}
      {!REMOTE && <TakeoverNotice />}
      {/* qa-30 A3: the Master panel's own merge card asks the same thing — its "waiting for approval" note stays out of the way */}
      {!REMOTE && <GoalDoneNotice masterOpen={panel?.kind === 'control' && !classic ? (panel.officeId ?? null) : null} />}
      {!REMOTE && <ReconnectNotice />}
      <VersionBanner />
      {!classic && !REMOTE && <WaitingPop />}
      <Notice />
      {!REMOTE && <TourLayer />}
      {!REMOTE && <TipLayer />}
    </div>
  );
}
