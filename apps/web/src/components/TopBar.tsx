import { useStore, type View } from '../store.ts';

const TABS: { view: View; label: string }[] = [
  { view: 'office', label: '오피스' },
  { view: 'dashboard', label: '대시보드' },
  { view: 'graph', label: '작업 그래프' },
  { view: 'connections', label: '연결' },
];

export function TopBar() {
  const view = useStore((s) => s.view);
  const setView = useStore((s) => s.setView);
  const connected = useStore((s) => s.connected);
  const count = useStore((s) => Object.keys(s.agents).length);
  return (
    <header className="topbar">
      <div className="brand">
        <span className="brand-name">Oh-my-Agents</span>
        <span className={`conn ${connected ? 'on' : 'off'}`} title={connected ? '서버 연결됨' : '서버 연결 끊김 — 재연결 중'} />
        <span className="conn-text">{connected ? `${count} agents` : 'offline'}</span>
      </div>
      <nav className="tabs">
        {TABS.map((t) => (
          <button key={t.view} className={`tab ${view === t.view ? 'active' : ''}`} onClick={() => setView(t.view)}>
            {t.label}
          </button>
        ))}
      </nav>
    </header>
  );
}
