import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore, type View } from '../store.ts';
import { buildOffices, otherOfficeAlerts } from '../offices.ts';
import { useNow } from '../hooks.ts';
import { Brand, ConnStatus } from './Brand.tsx';

const TABS: { view: View; label: string }[] = [
  { view: 'lobby', label: '로비' },
  { view: 'office', label: '오피스' },
  { view: 'dashboard', label: '대시보드' },
  { view: 'graph', label: '작업 그래프' },
  { view: 'connections', label: '연결' },
];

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
  const menu = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!menu.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [open]);

  return (
    <header className="topbar">
      <div className="brand">
        <Brand />
        <div className="office-switch" ref={menu}>
          <button className="office-btn" onClick={() => setOpen((v) => !v)} aria-haspopup="listbox" aria-expanded={open} title="오피스 전환 ( [ / ] )">
            <span className="office-btn-name">{current?.name ?? (officeId ? '빈 오피스' : '오피스 선택')}</span>
            {current && <span className="muted"> · {current.total}</span>}
            <span className="caret">▾</span>
          </button>
          {open && (
            <ul className="office-menu" role="listbox">
              {offices.map((o) => (
                <li
                  key={o.id}
                  role="option"
                  aria-selected={o.id === officeId}
                  className={o.id === officeId ? 'on' : ''}
                  onClick={() => {
                    enterOffice(o.id);
                    setOpen(false);
                  }}
                >
                  <span className="om-name">{o.name}</span>
                  <span className="muted small">
                    {o.total}명{o.working ? ` · 일하는 중 ${o.working}` : ''}
                  </span>
                  {o.waiting > 0 && <span className="pill warn">대기 {o.waiting}</span>}
                  {o.errors > 0 && <span className="pill err">오류 {o.errors}</span>}
                </li>
              ))}
              <li
                className="om-lobby"
                onClick={() => {
                  setView('lobby');
                  setOpen(false);
                }}
              >
                🏢 로비 (전체 지도)
              </li>
            </ul>
          )}
        </div>
        {alerts.slice(0, 3).map((o) => (
          <button key={o.id} className="office-alert" onClick={() => enterOffice(o.id)} title={`${o.name} 오피스로`}>
            {o.name} · {o.waiting > 0 ? `대기 ${o.waiting}` : ''}
            {o.waiting > 0 && o.errors > 0 ? ' · ' : ''}
            {o.errors > 0 ? `오류 ${o.errors}` : ''}
          </button>
        ))}
      </div>
      <div className="topbar-right">
        <nav className="tabs">
          {TABS.map((t) => (
            <button key={t.view} className={`tab ${view === t.view ? 'active' : ''}`} onClick={() => setView(t.view)}>
              {t.label}
            </button>
          ))}
        </nav>
        {/* 연결 상태는 로고와 떼어 탭 영역 오른쪽 끝에 둔다 */}
        <ConnStatus connected={connected} />
      </div>
    </header>
  );
}
