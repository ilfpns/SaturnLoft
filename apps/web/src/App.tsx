import { lazy, Suspense, useEffect } from 'react';
import { useStore } from './store.ts';
import { TopBar } from './components/TopBar.tsx';
import { SidePanel } from './components/SidePanel.tsx';
import { ControlPanel } from './components/ControlPanel.tsx';
import { pickMainAgent } from './control.ts';
import { OfficeView } from './office/OfficeView.tsx';
// 오피스 외 뷰는 열 때 불러온다 (작업 그래프의 xyflow 등으로 첫 화면이 무거워지지 않게)
const Dashboard = lazy(() => import('./views/Dashboard.tsx').then((m) => ({ default: m.Dashboard })));
const TaskGraph = lazy(() => import('./views/TaskGraph.tsx').then((m) => ({ default: m.TaskGraph })));
const Connections = lazy(() => import('./views/Connections.tsx').then((m) => ({ default: m.Connections })));

export function App() {
  const view = useStore((s) => s.view);
  const selected = useStore((s) => s.selectedAgentId);
  const mainId = useStore((s) => pickMainAgent(s.agents, s.mainPinned));

  // 다른 뷰에서 Esc → 오피스 (입력창에서 누른 Esc는 입력 취소로 둔다)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) {
        t.blur();
        return;
      }
      const s = useStore.getState();
      if (s.view !== 'office') s.setView('office');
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
          {view === 'dashboard' && <Dashboard />}
          {view === 'graph' && <TaskGraph />}
          {view === 'connections' && <Connections />}
        </Suspense>
        {view === 'office' && selected && (selected === mainId ? <ControlPanel agentId={selected} /> : <SidePanel agentId={selected} />)}
      </main>
    </div>
  );
}
