import { useStore, type View } from './store.ts';
import { TopBar } from './components/TopBar.tsx';
import { SidePanel } from './components/SidePanel.tsx';
import { Placeholder } from './components/Placeholder.tsx';
import { OfficeView } from './office/OfficeView.tsx';

const PLACEHOLDERS: Record<Exclude<View, 'office'>, string> = {
  dashboard: '대시보드',
  graph: '작업 그래프',
  connections: '연결 설정',
};

export function App() {
  const view = useStore((s) => s.view);
  const selected = useStore((s) => s.selectedAgentId);
  return (
    <div className="app">
      <TopBar />
      <main className="main">
        {/* 오피스는 다른 뷰로 가도 내리지 않는다 (Pixi 재초기화 방지) */}
        <OfficeView active={view === 'office'} />
        {view !== 'office' && <Placeholder title={PLACEHOLDERS[view]} />}
        {view === 'office' && selected && <SidePanel agentId={selected} />}
      </main>
    </div>
  );
}
