import { lazy, Suspense, useEffect } from 'react';
import { useStore, type View } from './store.ts';
import { TopBar } from './components/TopBar.tsx';
import { SidePanel } from './components/SidePanel.tsx';
import { ControlPanel } from './components/ControlPanel.tsx';
import { RepoPanel } from './components/RepoPanel.tsx';
import { pickMainAgent } from './control.ts';
import { agentsInOffice, buildOffices, formatHash, neighborOffice, parseHash, pickStartOffice } from './offices.ts';
import { OfficeView } from './office/OfficeView.tsx';
import { ShortcutHelp } from './components/ShortcutHelp.tsx';
import { chordTarget } from './shortcuts.ts';
// 오피스 외 뷰는 열 때 불러온다 (작업 그래프의 xyflow 등으로 첫 화면이 무거워지지 않게)
const Dashboard = lazy(() => import('./views/Dashboard.tsx').then((m) => ({ default: m.Dashboard })));
const TaskGraph = lazy(() => import('./views/TaskGraph.tsx').then((m) => ({ default: m.TaskGraph })));
const Connections = lazy(() => import('./views/Connections.tsx').then((m) => ({ default: m.Connections })));
const Lobby = lazy(() => import('./views/Lobby.tsx').then((m) => ({ default: m.Lobby })));

const isTyping = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT');
};

/** URL 해시 → 스토어 */
function applyHash(): boolean {
  const route = parseHash(location.hash);
  if (!route) return false;
  const s = useStore.getState();
  if (route.view === 'office') {
    if (route.officeId) s.enterOffice(route.officeId);
    else s.setView('office');
  } else s.setView(route.view as View);
  return true;
}

export function App() {
  const view = useStore((s) => s.view);
  const selected = useStore((s) => s.selectedAgentId);
  const officeId = useStore((s) => s.officeId);
  const repoOpen = useStore((s) => s.repoOpen);
  // 메인 에이전트는 오피스마다 따로
  const mainId = useStore((s) => pickMainAgent(s.officeId ? agentsInOffice(s.agents, s.officeId) : s.agents, s.mainPinned));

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

  // 시작 오피스: 해시에 없으면 마지막으로 본 오피스 → 일하는 에이전트가 가장 많은 오피스 (하나뿐이면 그 오피스)
  useEffect(() => {
    const pick = (s: ReturnType<typeof useStore.getState>) => {
      if (s.view !== 'office' || s.officeId || Object.keys(s.agents).length === 0) return;
      const start = pickStartOffice(buildOffices(s.agents, Date.now(), s.mainPinned), s.lastOfficeId);
      if (start) s.enterOffice(start);
    };
    pick(useStore.getState());
    return useStore.subscribe(pick);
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
      if (e.key === '/') {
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
      // 다른 뷰에서 Esc → 오피스
      if (e.key === 'Escape' && s.view !== 'office') s.setView('office');
      // [ ] → 이전/다음 오피스
      if ((e.key === '[' || e.key === ']') && (s.view === 'office' || s.view === 'lobby')) {
        const next = neighborOffice(buildOffices(s.agents, Date.now(), s.mainPinned), s.officeId, e.key === ']' ? 1 : -1);
        if (next) s.enterOffice(next);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="app">
      <TopBar />
      <main className="main">
        {/* 오피스는 다른 뷰로 가도 내리지 않는다 (Pixi 재초기화 방지) */}
        <OfficeView active={view === 'office'} />
        <Suspense fallback={<div className="view" />}>
          {view === 'lobby' && <Lobby />}
          {view === 'dashboard' && <Dashboard />}
          {view === 'graph' && <TaskGraph />}
          {view === 'connections' && <Connections />}
        </Suspense>
        {view === 'office' &&
          selected &&
          (selected === mainId ? <ControlPanel agentId={selected} officeId={officeId} /> : <SidePanel agentId={selected} />)}
        {view === 'office' && !selected && repoOpen && officeId && <RepoPanel officeId={officeId} />}
      </main>
      <ShortcutHelp />
    </div>
  );
}
